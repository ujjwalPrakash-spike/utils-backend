import { Annotation, END, START, StateGraph } from '@langchain/langgraph';
import type { LocalDate } from '../planning/date-utils';
import type { GeminiAdapter, GeminiStructuredOutput } from './gemini.adapter';
import type { HagenOptionSummary } from './hagen-context.service';

export const HagenGraphState = Annotation.Root({
  runId: Annotation<string>(),
  trigger: Annotation<string>(),
  originalRequest: Annotation<string>(),
  asOfDate: Annotation<LocalDate>(),
  alreadyFree: Annotation<boolean>(),
  targetDates: Annotation<LocalDate[]>(),
  compactContext: Annotation<Record<string, unknown>>(),
  options: Annotation<HagenOptionSummary[]>(),
  explanation: Annotation<GeminiStructuredOutput | null>(),
  model: Annotation<string | null>(),
  tokenUsage: Annotation<{
    promptTokens?: number;
    completionTokens?: number;
    totalTokens?: number;
  } | null>(),
  repairAttempts: Annotation<number>(),
});

export type HagenGraphStateType = typeof HagenGraphState.State;

export function buildHagenLangGraph(deps: {
  geminiAdapter: GeminiAdapter;
  onStep?: (step: string, state: HagenGraphStateType) => Promise<void>;
}) {
  const MAX_REPAIR_ATTEMPTS = 2;

  const prepareNode = async (state: HagenGraphStateType) => {
    if (deps.onStep) await deps.onStep('prepared', state);
    return {};
  };

  const scheduleNode = async (state: HagenGraphStateType) => {
    if (deps.onStep) await deps.onStep('scheduled', state);
    return {};
  };

  const explainNode = async (state: HagenGraphStateType) => {
    // Structured-event path (chapter_completed) bypasses prompt rewrite / Gemini prose
    if (state.trigger === 'chapter_completed') {
      return {
        explanation: {
          summary:
            'First-pass chapter completion recorded; deterministic revision suggestion is ready for approval.',
          recommendation: 'Approve the suggested revision date when ready.',
        },
        model: 'deterministic-policy',
        tokenUsage: null,
      };
    }

    let repairFeedback: string | undefined;
    let attempts = state.repairAttempts ?? 0;

    while (true) {
      try {
        const res = await deps.geminiAdapter.generateStructured({
          systemInstruction:
            'You are Hagen, Dockstation planning advisor. Explain the deterministic schedule options concisely using only the provided JSON context. Return valid JSON matching {summary, recommendation, optionNotes}.',
          userPrompt: state.originalRequest,
          context: state.compactContext,
          repairFeedback,
        });
        return {
          explanation: res.output,
          model: res.model,
          tokenUsage: res.tokenUsage,
          repairAttempts: attempts,
        };
      } catch (err: unknown) {
        const isMalformed =
          err instanceof Error &&
          'category' in err &&
          (err as { category: string }).category === 'malformed_output';

        if (isMalformed && attempts < MAX_REPAIR_ATTEMPTS) {
          attempts++;
          repairFeedback = `Previous response was invalid (${err.message}). Return ONLY valid JSON with summary and recommendation.`;
          continue;
        }
        throw err;
      }
    }
  };

  return new StateGraph(HagenGraphState)
    .addNode('prepare', prepareNode)
    .addNode('schedule', scheduleNode)
    .addNode('explain', explainNode)
    .addEdge(START, 'prepare')
    .addEdge('prepare', 'schedule')
    .addEdge('schedule', 'explain')
    .addEdge('explain', END)
    .compile();
}
