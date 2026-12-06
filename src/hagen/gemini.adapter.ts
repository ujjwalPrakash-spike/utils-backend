import { Injectable } from '@nestjs/common';
import { spawn } from 'node:child_process';
import * as os from 'node:os';
import { z } from 'zod';
import { AppConfigService } from '../config/app-config.service';

export const GEMINI_ADAPTER = Symbol('GEMINI_ADAPTER');

export const geminiOutputSchema = z.object({
  summary: z.string().min(1),
  recommendation: z.string().min(1),
  optionNotes: z.record(z.string(), z.string()).optional(),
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

export interface GeminiGenerateResponse {
  model: string;
  output: GeminiStructuredOutput;
  tokenUsage: {
    promptTokens?: number;
    completionTokens?: number;
    totalTokens?: number;
  } | null;
}

export interface GeminiAdapter {
  generateStructured(
    req: GeminiGenerateRequest,
  ): Promise<GeminiGenerateResponse>;
}

/**
 * Invokes the local Gemini CLI as an isolated subprocess with stdin input,
 * timeout enforcement, tool execution disabled, and strict JSON validation.
 */
@Injectable()
export class TerminalGeminiAdapter implements GeminiAdapter {
  constructor(private readonly config: AppConfigService) {}

  async generateStructured(
    req: GeminiGenerateRequest,
  ): Promise<GeminiGenerateResponse> {
    const { apiKey, cliPath, model, timeoutMs } = this.config.gemini;
    if (!apiKey) {
      throw new GeminiAdapterError(
        'credential',
        'GEMINI_API_KEY is not configured.',
      );
    }

    const payload = JSON.stringify({
      systemInstruction: req.systemInstruction,
      userPrompt: req.userPrompt,
      context: req.context,
      ...(req.repairFeedback ? { repairFeedback: req.repairFeedback } : {}),
    });

    const stdout = await this.execCli(
      cliPath,
      model,
      apiKey,
      payload,
      timeoutMs,
    );

    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(stdout);
    } catch {
      throw new GeminiAdapterError(
        'malformed_output',
        'Gemini CLI returned non-JSON output.',
      );
    }

    const validated = geminiOutputSchema.safeParse(parsedJson);
    if (!validated.success) {
      throw new GeminiAdapterError(
        'malformed_output',
        `Gemini output failed schema validation: ${validated.error.issues.map((i) => i.message).join('; ')}`,
      );
    }

    return {
      model,
      output: validated.data,
      tokenUsage: null,
    };
  }

  private execCli(
    cliPath: string,
    model: string,
    apiKey: string,
    stdinPayload: string,
    timeoutMs: number,
  ): Promise<string> {
    return new Promise((resolve, reject) => {
      const child = spawn(cliPath, ['-m', model, '--output-format', 'json'], {
        cwd: os.tmpdir(),
        env: {
          PATH: process.env.PATH ?? '',
          HOME: os.tmpdir(),
          GEMINI_API_KEY: apiKey,
        },
        stdio: ['pipe', 'pipe', 'pipe'],
      });

      let stdout = '';
      let stderr = '';
      let settled = false;

      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          child.kill('SIGKILL');
          reject(
            new GeminiAdapterError(
              'transient',
              `Gemini CLI timed out after ${timeoutMs}ms.`,
            ),
          );
        }
      }, timeoutMs);

      child.stdout.on('data', (chunk: Buffer) => {
        stdout += chunk.toString('utf8');
      });
      child.stderr.on('data', (chunk: Buffer) => {
        stderr += chunk.toString('utf8');
      });

      child.on('error', (err) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(
            new GeminiAdapterError(
              'transient',
              `Gemini CLI spawn error: ${err.message}`,
            ),
          );
        }
      });

      child.on('close', (code) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);

        if (code === 0) {
          resolve(stdout.trim());
          return;
        }

        const lower = stderr.toLowerCase();
        if (
          lower.includes('401') ||
          lower.includes('403') ||
          lower.includes('api key') ||
          lower.includes('unauthenticated')
        ) {
          reject(
            new GeminiAdapterError(
              'credential',
              'Gemini authentication failed.',
            ),
          );
          return;
        }
        if (lower.includes('429') || lower.includes('rate limit')) {
          reject(
            new GeminiAdapterError(
              'rate_limit',
              'Gemini rate limit exceeded.',
              5000,
            ),
          );
          return;
        }
        reject(
          new GeminiAdapterError(
            'transient',
            `Gemini CLI exited with code ${code ?? 'unknown'}.`,
          ),
        );
      });

      child.stdin.write(stdinPayload);
      child.stdin.end();
    });
  }
}
