import { ApiError, GoogleGenAI, ThinkingLevel } from '@google/genai';
import { z } from 'zod';
import { AppConfigService } from '../config/app-config.service';
import { SdkGeminiAdapter } from './gemini.adapter';

jest.mock('@google/genai', () => ({
  ...jest.requireActual('@google/genai'),
  GoogleGenAI: jest.fn(),
}));
jest.mock('../config/app-config.service', () => ({
  AppConfigService: class AppConfigService {},
}));

describe('Hagen model fallback', () => {
  const generateContent = jest.fn();
  const primary = 'gemini-3.5-flash-lite';
  const secondary = 'gemini-3.1-flash-lite';
  const gemma = 'gemma-4-31b-it';
  const request = {
    systemInstruction: 'Return a JSON decision.',
    userPrompt: 'Review my plan.',
    context: {},
    schema: z.object({ summary: z.string() }),
  };
  const modelsCalled = () =>
    generateContent.mock.calls.map(([request]) => request.model);
  const limit = (seconds: number) =>
    new ApiError({ status: 429, message: `Retry in ${seconds}s` });
  let adapter: SdkGeminiAdapter;

  beforeEach(() => {
    generateContent.mockReset();
    jest
      .mocked(GoogleGenAI)
      .mockImplementation(
        () => ({ models: { generateContent } }) as unknown as GoogleGenAI,
      );
    adapter = new SdkGeminiAdapter({
      gemini: { apiKey: 'fixture', model: 'gemini-3.5-flash', timeoutMs: 1000 },
    } as AppConfigService);
    jest.spyOn(Date, 'now').mockReturnValue(10_000);
  });

  afterEach(() => jest.restoreAllMocks());

  it('falls back in order on a 429 and invalid output, then skips a cooling model', async () => {
    generateContent
      .mockRejectedValueOnce(limit(60))
      .mockResolvedValueOnce({ text: '{"unexpected":true}' })
      .mockResolvedValueOnce({ text: '```json\n{"summary":"Ready"}\n```' })
      .mockResolvedValueOnce({ text: '{"summary":"Ready again"}' });

    expect(await adapter.generateJson(request)).toMatchObject({
      model: gemma,
      output: { summary: 'Ready' },
    });
    expect(modelsCalled()).toEqual([primary, secondary, gemma]);
    expect(generateContent.mock.calls[2][0].config).toMatchObject({
      systemInstruction: expect.stringContaining('Return only JSON'),
      thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
    });
    expect(generateContent.mock.calls[2][0].config).not.toHaveProperty(
      'responseMimeType',
    );
    expect(await adapter.generateJson(request)).toMatchObject({
      model: secondary,
    });
    expect(modelsCalled()).toEqual([primary, secondary, gemma, secondary]);
  });

  it('uses the earliest retry time when every model is rate limited', async () => {
    generateContent
      .mockRejectedValueOnce(limit(60))
      .mockRejectedValueOnce(limit(45))
      .mockRejectedValueOnce(limit(30));
    await expect(adapter.generateJson(request)).rejects.toMatchObject({
      category: 'rate_limit',
      retryAfterMs: 30_000,
    });
    expect(modelsCalled()).toEqual([primary, secondary, gemma]);
  });

  it('stops on an invalid API key and when the caller cancels', async () => {
    generateContent.mockRejectedValueOnce(
      new ApiError({ status: 400, message: 'API_KEY_INVALID' }),
    );
    await expect(adapter.generateJson(request)).rejects.toMatchObject({
      category: 'credential',
    });
    expect(modelsCalled()).toEqual([primary]);

    const controller = new AbortController();
    const reason = new Error('Cancelled');
    generateContent.mockImplementationOnce(() => {
      controller.abort(reason);
      return Promise.reject(reason);
    });
    await expect(
      adapter.generateJson({ ...request, signal: controller.signal }),
    ).rejects.toBe(reason);
    expect(modelsCalled()).toEqual([primary, primary]);
  });
});
