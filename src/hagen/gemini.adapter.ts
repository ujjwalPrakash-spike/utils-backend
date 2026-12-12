import { GoogleGenAI, Type, type Schema } from '@google/genai';
import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import { AppConfigService } from '../config/app-config.service';

export const GEMINI_ADAPTER = Symbol('GEMINI_ADAPTER');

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
  | 'transient'
  | 'rate_limit'
  | 'credential'
  | 'malformed_output';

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
  generateJson?<T>(
    req: GeminiJsonRequest<T>,
  ): Promise<GeminiJsonResponse<T>>;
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

    const ai = new GoogleGenAI({ apiKey });
    const promptPayload = JSON.stringify({
      userPrompt: req.userPrompt,
      context: req.context,
      ...(req.repairFeedback ? { repairFeedback: req.repairFeedback } : {}),
    });

    const secondaryModel =
      model === 'gemini-3.5-flash'
        ? 'gemini-3.5-flash-lite'
        : 'gemini-3.5-flash';
    const candidateModels = [...new Set([model, secondaryModel].filter(Boolean))];

    let rawText = '';
    let resolvedModel = model;
    let tokenUsage: GeminiTokenUsage | null = null;
    let lastError: GeminiAdapterError | null = null;

    for (const candidateModel of candidateModels) {
      try {
        const response = await Promise.race([
          ai.models.generateContent({
            model: candidateModel,
            contents: promptPayload,
            config: {
              systemInstruction: req.systemInstruction,
              responseMimeType: 'application/json',
              ...(req.responseSchema
                ? { responseSchema: req.responseSchema }
                : {}),
              temperature: 0.2,
            },
          }),
          new Promise<never>((_, reject) =>
            setTimeout(
              () =>
                reject(
                  new GeminiAdapterError(
                    'transient',
                    `Gemini SDK request timed out after ${timeoutMs}ms.`,
                  ),
                ),
              timeoutMs,
            ),
          ),
        ]);

        rawText = response.text ?? '';
        resolvedModel = response.modelVersion || candidateModel;
        if (response.usageMetadata) {
          tokenUsage = {
            promptTokens: response.usageMetadata.promptTokenCount,
            completionTokens: response.usageMetadata.candidatesTokenCount,
            totalTokens: response.usageMetadata.totalTokenCount,
          };
        }
        lastError = null;
        break;
      } catch (err) {
        if (err instanceof GeminiAdapterError) {
          lastError = err;
          if (err.category === 'credential' || err.category === 'rate_limit') {
            throw err;
          }
          continue;
        }
        const msg = err instanceof Error ? err.message : String(err);
        const lower = msg.toLowerCase();
        if (
          lower.includes('401') ||
          lower.includes('403') ||
          lower.includes('api key') ||
          lower.includes('api_key_invalid') ||
          lower.includes('permission_denied') ||
          lower.includes('unauthenticated')
        ) {
          throw new GeminiAdapterError(
            'credential',
            'Gemini authentication failed.',
          );
        }
        if (
          lower.includes('404') ||
          lower.includes('no longer available') ||
          lower.includes('not found')
        ) {
          lastError = new GeminiAdapterError(
            'credential',
            `Gemini model configuration error: ${msg.slice(0, 160)}`,
          );
          continue;
        }
        if (
          lower.includes('429') ||
          lower.includes('rate limit') ||
          lower.includes('resource_exhausted') ||
          lower.includes('quota')
        ) {
          throw new GeminiAdapterError(
            'rate_limit',
            'Gemini rate limit exceeded.',
            parseRetryAfterMs(err) ?? 15000,
          );
        }
        lastError = new GeminiAdapterError(
          'transient',
          `Gemini SDK error: ${msg.slice(0, 200)}`,
        );
        continue;
      }
    }

    if (lastError) {
      throw lastError;
    }

    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(stripJsonFences(rawText));
    } catch {
      throw new GeminiAdapterError(
        'malformed_output',
        'Gemini SDK returned non-JSON output.',
      );
    }

    let validated = req.schema.safeParse(parsedJson);
    if (
      !validated.success &&
      Array.isArray(parsedJson) &&
      parsedJson.length === 1 &&
      parsedJson[0] !== null &&
      typeof parsedJson[0] === 'object' &&
      !Array.isArray(parsedJson[0])
    ) {
      const unwrapped = req.schema.safeParse(parsedJson[0]);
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

    return {
      model: resolvedModel,
      output: validated.data,
      tokenUsage,
    };
  }
}
