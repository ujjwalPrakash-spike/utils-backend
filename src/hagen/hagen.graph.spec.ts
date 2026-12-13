import type { GeminiAdapter } from './gemini.adapter';
import { runHagenAgent } from './hagen.graph';

jest.mock('../config/app-config.service', () => ({
  AppConfigService: class {},
}));

describe('Hagen execution budget', () => {
  it('returns an existing verified preview when the model token budget is exhausted', async () => {
    const generateJson = jest.fn();
    const execute = jest.fn();
    const save = jest.fn().mockResolvedValue(undefined);
    const result = await runHagenAgent({
      adapter: { generateJson } as unknown as GeminiAdapter,
      request: 'Please plan one DSA question per day',
      context: {},
      catalog: [],
      signal: new AbortController().signal,
      save,
      execute,
      checkpoint: {
        tokenUsage: { totalTokens: 80_000 },
        exchanges: [
          {
            call: {
              kind: 'tool',
              name: 'schedule_placement_cadence',
              args: {},
            },
            result: {
              data: { feasible: true },
              proposal: {
                basePlanVersionId: 'head',
                factRevision: 'revision',
                options: [],
              },
            },
          },
        ],
      },
    });
    expect(result.checkpoint.finish?.outcome).toBe('approval_required');
    expect(generateJson).not.toHaveBeenCalled();
    expect(execute).not.toHaveBeenCalled();
    expect(save).toHaveBeenCalledTimes(1);
  });
});
