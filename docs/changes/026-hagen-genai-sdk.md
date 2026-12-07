# Pass 026 — Official @google/genai SDK Adapter

## What Changed
- Installed `@google/genai` in `utils` and replaced `TerminalGeminiAdapter` (`src/hagen/gemini.adapter.ts`) with `SdkGeminiAdapter` using `GoogleGenAI` server-side.
- Removed the runtime dependency on a globally installed `gemini` CLI executable (`GEMINI_CLI_PATH` / `cliPath` removed from `env.schema.ts`, `app-config.service.ts`, and `.env.example`).
- Bound `SdkGeminiAdapter` in `src/hagen/hagen.module.ts`, enforcing `GEMINI_TIMEOUT_MS`, structured JSON validation (`zod`), token usage extraction (`usageMetadata`), and sanitized error classification (`credential`, `rate_limit` with `retryAfterMs`, `transient`, `malformed_output`).
- Updated `GEMINI_MODEL` to `gemini-3.5-flash-lite` in `env.schema.ts`, `.env.example`, and `.env` because live verification against Google's API returned `404` (`models/gemini-2.5-flash-lite is no longer available to new users. Please update your code to use models/gemini-3.5-flash-lite`).

## Verification
- **Live SDK Verification**: Verified one minimal fictional request through `SdkGeminiAdapter.generateStructured` using `GEMINI_API_KEY` and `gemini-3.5-flash-lite` (`model: "gemini-3.5-flash-lite"`, `tokenUsage: { promptTokens: 51, completionTokens: 58, totalTokens: 109 }`, `hasSummary: true`, `hasRec: true`).
- **Mocked / Automated Tests**: `npm run build` and `POSTGRES_DB=dockstation_test npm run test:e2e -- test/hagen-weekly-review.e2e-spec.ts` (`5/5` passed).
