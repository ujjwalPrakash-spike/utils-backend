import { Annotation, END, START, StateGraph } from '@langchain/langgraph';
import type { LocalDate } from '../planning/date-utils';
import type { GeminiAdapter, GeminiStructuredOutput } from './gemini.adapter';
import type { HagenOptionSummary } from './hagen-context.service';
import type { HagenIntentKind } from './hagen-intent';

export const HagenGraphState = Annotation.Root({
  runId: Annotation<string>(),
  trigger: Annotation<string>(),
  originalRequest: Annotation<string>(),
  asOfDate: Annotation<LocalDate>(),
  intent: Annotation<HagenIntentKind>(),
  alreadyFree: Annotation<boolean>(),
  missingPlan: Annotation<boolean>(),
  targetDates: Annotation<LocalDate[]>(),
  compactContext: Annotation<Record<string, unknown>>(),
  deterministicSummary: Annotation<string | null>(),
  deterministicRecommendation: Annotation<string | null>(),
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

  const understandNode = async (state: HagenGraphStateType) => {
    if (deps.onStep) await deps.onStep('understood', state);
    return {};
  };

  const retrieveNode = async (state: HagenGraphStateType) => {
    if (deps.onStep) await deps.onStep('retrieved', state);
    return {};
  };

  const dispatchNode = async (state: HagenGraphStateType) => {
    if (deps.onStep) await deps.onStep('scheduled', state);
    return {};
  };

  const composeNode = async (state: HagenGraphStateType) => {
    // Structured-event path (chapter_completed) or missing-plan guard
    if (state.trigger === 'chapter_completed') {
      return {
        explanation: {
          summary:
            'First-pass chapter completion recorded; revision suggestion is ready for approval.',
          recommendation: 'Approve the suggested revision date when ready.',
        },
        model: 'deterministic-policy',
        tokenUsage: null,
      };
    }

    if (state.missingPlan && state.deterministicSummary) {
      return {
        explanation: {
          summary: state.deterministicSummary,
          recommendation:
            state.deterministicRecommendation ??
            'Create a Base Plan before requesting schedule changes.',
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
            'You are Hagen, a calm, human planning assistant inside Dockstation. Talk like a helpful human partner—warm, plain English, and concise (2–4 short sentences). Never dump raw internal IDs or status codes like "CE-04-L", "CE-04-P-part1", "at_risk", or "NC-001" when plain names (like "Engineering Mechanics · Part 1" or "at risk") work. Use ONLY facts in the provided JSON context; never invent dates, counts, or person details. Return a single JSON object with keys "summary" (string) and "recommendation" (string).',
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
    .addNode('understand', understandNode)
    .addNode('retrieve', retrieveNode)
    .addNode('dispatch', dispatchNode)
    .addNode('compose', composeNode)
    .addEdge(START, 'understand')
    .addEdge('understand', 'retrieve')
    .addEdge('retrieve', 'dispatch')
    .addEdge('dispatch', 'compose')
    .addEdge('compose', END)
    .compile();
}
