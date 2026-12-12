import {
  ApiError,
  GoogleGenAI,
  ThinkingLevel,
  Type,
  type Schema,
} from '@google/genai';
import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import { AppConfigService } from '../config/app-config.service';

export const GEMINI_ADAPTER = Symbol('GEMINI_ADAPTER');
const FLASH_LITE = 'gemini-3.5-flash-lite';
const GEMMA = 'gemma-4-31b-it';

export const geminiOutputSchema = z.object({
  summary: z.string().min(1),
  recommendation: z.string().min(1),
  optionNotes: z.preprocess(
    (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : undefined),
    z.record(z.string(), z.string()).optional(),
  ),
});

export type GeminiStructuredOutput = z.infer<typeof geminiOutputSchema>;

export type GeminiErrorCategory =
  'transient' | 'rate_limit' | 'credential' | 'malformed_output';

export class GeminiAdapterError extends Error {
  constructor(
    public readonly category: GeminiErrorCategory,
    message: string,
    public readonly retryAfterMs?: number,
  ) {
    super(message);
    this.name = 'GeminiAdapterError';
  }
}

export interface GeminiGenerateRequest {
  systemInstruction: string;
  userPrompt: string;
  context: Record<string, unknown>;
  repairFeedback?: string;
}

export interface GeminiTokenUsage {
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
}

export interface GeminiGenerateResponse {
  model: string;
  output: GeminiStructuredOutput;
  tokenUsage: GeminiTokenUsage | null;
}

export interface GeminiJsonRequest<T> {
  systemInstruction: string;
  userPrompt: string;
  context: Record<string, unknown>;
  schema: z.ZodType<T>;
  responseSchema?: Schema;
  signal?: AbortSignal;
  maxOutputTokens?: number;
  repairFeedback?: string;
}

export interface GeminiJsonResponse<T> {
  model: string;
  output: T;
  tokenUsage: GeminiTokenUsage | null;
}

export interface GeminiAdapter {
  generateStructured(
    req: GeminiGenerateRequest,
  ): Promise<GeminiGenerateResponse>;
  generateJson?<T>(req: GeminiJsonRequest<T>): Promise<GeminiJsonResponse<T>>;
}

function stripJsonFences(raw: string): string {
  const trimmed = raw.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
  return fenced ? fenced[1].trim() : trimmed;
}

function parseRetryAfterMs(err: unknown): number | undefined {
  const msg = err instanceof Error ? err.message : String(err);
  const secMatch = /retry(?:Delay|_after| in)?[^\d]*(\d+(?:\.\d+)?)\s*s/i.exec(
    msg,
  );
  if (secMatch) {
    return Math.max(1000, Math.ceil(Number(secMatch[1]) * 1000));
  }
  return undefined;
}

/**
 * Invokes Google's official @google/genai SDK server-side with timeout
 * enforcement, structured JSON validation, and sanitized error classification.
 */
@Injectable()
export class SdkGeminiAdapter implements GeminiAdapter {
  private readonly modelCooldowns = new Map<string, number>();

  constructor(private readonly config: AppConfigService) {}

  async generateStructured(
    req: GeminiGenerateRequest,
  ): Promise<GeminiGenerateResponse> {
    return this.generateJson({
      systemInstruction: req.systemInstruction,
      userPrompt: req.userPrompt,
      context: req.context,
      schema: geminiOutputSchema,
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          summary: { type: Type.STRING },
          recommendation: { type: Type.STRING },
        },
        required: ['summary', 'recommendation'],
      },
      repairFeedback: req.repairFeedback,
    });
  }

  async generateJson<T>(
    req: GeminiJsonRequest<T>,
  ): Promise<GeminiJsonResponse<T>> {
    const { apiKey, model, timeoutMs } = this.config.gemini;
    if (!apiKey) {
      throw new GeminiAdapterError(
        'credential',
        'GEMINI_API_KEY is not configured.',
      );
    }

    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: { retryOptions: { attempts: 1 } },
    });
    const promptPayload = JSON.stringify({
      userPrompt: req.userPrompt,
      context: req.context,
      ...(req.repairFeedback ? { repairFeedback: req.repairFeedback } : {}),
    });

    const primary = model === 'gemini-3.5-flash' ? FLASH_LITE : model;
    const candidates = new Set([primary, 'gemini-3.1-flash-lite', GEMMA]);
    let retryAt = Infinity;
    let recoverableError: GeminiAdapterError | undefined;

    for (const candidate of candidates) {
      req.signal?.throwIfAborted();
      const modelRetryAt = this.modelCooldowns.get(candidate);
      if (modelRetryAt && modelRetryAt > Date.now()) {
        retryAt = Math.min(retryAt, modelRetryAt);
        continue;
      }

      try {
        const timeout = AbortSignal.timeout(timeoutMs);
        const signal = req.signal
          ? AbortSignal.any([timeout, req.signal])
          : timeout;
        const response = await ai.models.generateContent({
          model: candidate,
          contents: promptPayload,
          config: {
            ...(candidate === GEMMA
              ? {
                  systemInstruction:
                    req.systemInstruction +
                    '\nReturn only JSON matching this schema: ' +
                    JSON.stringify(
                      req.responseSchema ??
                        z.toJSONSchema(req.schema, { unrepresentable: 'any' }),
                    ),
                  thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
                }
              : {
                  systemInstruction: req.systemInstruction,
                  responseMimeType: 'application/json',
                  ...(req.responseSchema
                    ? { responseSchema: req.responseSchema }
                    : {}),
                }),
            temperature: 0.2,
            maxOutputTokens: req.maxOutputTokens ?? 2048,
            abortSignal: signal,
          },
        });
        req.signal?.throwIfAborted();
        const output = this.validateResponse(response.text ?? '', req.schema);
        return {
          model: response.modelVersion || candidate,
          output,
          tokenUsage: response.usageMetadata
            ? {
                promptTokens: response.usageMetadata.promptTokenCount,
                completionTokens: response.usageMetadata.candidatesTokenCount,
                totalTokens: response.usageMetadata.totalTokenCount,
              }
            : null,
        };
      } catch (err) {
        req.signal?.throwIfAborted();
        const status = err instanceof ApiError ? err.status : undefined;
        const message = (
          err instanceof Error ? err.message : String(err)
        ).toLowerCase();
        if (
          status === 401 ||
          /\b401\b|api[_ ]key[_ ]invalid|api key not valid|unauthenticated/.test(
            message,
          )
        ) {
          throw new GeminiAdapterError(
            'credential',
            'Gemini authentication failed.',
          );
        }
        if (
          status === 429 ||
          /\b429\b|rate limit|resource_exhausted|quota/.test(message)
        ) {
          const until = Date.now() + (parseRetryAfterMs(err) ?? 15_000);
          this.modelCooldowns.set(candidate, until);
          retryAt = Math.min(retryAt, until);
          continue;
        }
        if (
          status === 403 ||
          status === 404 ||
          /\b(?:403|404)\b|permission_denied|not found|no longer available/.test(
            message,
          )
        ) {
          continue;
        }
        recoverableError =
          err instanceof GeminiAdapterError
            ? err
            : new GeminiAdapterError(
                'transient',
                'Gemini request failed or timed out.',
              );
      }
    }

    if (recoverableError) throw recoverableError;
    if (Number.isFinite(retryAt)) {
      throw new GeminiAdapterError(
        'rate_limit',
        'Gemini model fallbacks are rate limited or unavailable.',
        Math.max(1000, retryAt - Date.now()),
      );
    }
    throw new GeminiAdapterError(
      'credential',
      'None of the configured Gemini models are available.',
    );
  }

  private validateResponse<T>(rawText: string, schema: z.ZodType<T>): T {
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(stripJsonFences(rawText));
    } catch {
      throw new GeminiAdapterError(
        'malformed_output',
        'Gemini SDK returned non-JSON output.',
      );
    }

    let validated = schema.safeParse(parsedJson);
    if (
      !validated.success &&
      Array.isArray(parsedJson) &&
      parsedJson.length === 1 &&
      parsedJson[0] !== null &&
      typeof parsedJson[0] === 'object' &&
      !Array.isArray(parsedJson[0])
    ) {
      const unwrapped = schema.safeParse(parsedJson[0]);
      if (unwrapped.success) {
        validated = unwrapped;
      }
    }
    if (!validated.success) {
      throw new GeminiAdapterError(
        'malformed_output',
        `Gemini output failed schema validation: ${validated.error.issues.map((i) => i.message).join('; ')}`,
      );
    }

    return validated.data;
  }
}
