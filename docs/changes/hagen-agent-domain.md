# Hagen domain rules

| Tables | Rules and operations |
| --- | --- |
| owner_credentials, sessions | Single owner, cookie sessions and CSRF remain enforced by Nest guards and the frontend proxy. Exclude credentials and sessions from agent queries. |
| goals, plan_versions | A singleton base and a singleton current version. Approved plans retain their parent and the base reference. Read snapshots through PlanningRepository. |
| milestones, milestone_schedule, milestone_dependencies, day_capacity | Milestones have stable identities and plan versions have distinct schedule, dependency and capacity rows. Dates are Kolkata calendar days. Fixed deadlines and protected goals constrain forecast placement. Dependency handoffs start the next day. Estimates and capacity are in half-day increments. Contingency and protected revision slots have separate eligibility. |
| progress_entries, change_events, schedule_proposals | PlanningService posts progress and updates remaining estimates in the same transaction. Corrections update domain state and retain audit history. A schedule proposal must match the active version and fact revision before approval creates a new version. |
| ce_chapters, ce_assignments, ce_sessions, ce_session_items | A chapter has an active pass and can link to a milestone. Counted resources belong to a particular chapter and pass. CeService.logStudyBurst accepts delta or cumulative counts, checks bounds, and writes session items and bookmarks in one transaction. A count alone never confirms a pass. Corrections use the original session. |
| assessment_results, ce_revisions | Assessments inform readiness. CeService confirms first pass only with completed assignments, then prepares a revision. One pending revision per chapter is permitted. A revision must be approved before completion. |
| dsa_sheets, dsa_problems, dsa_sessions, dsa_attempts | A sheet owns its ordered problems. PlacementService validates attempts against the sheet, deduplicates imports and computes progress from attempt history. |
| people, social_plans, social_entries | A person owns plans and interactions. SocialService enforces single home pin, archival, status, and the plan/interaction relationship. Social calendar rows are overlaid with the planning calendar. |
| weekly_reviews | Read models are keyed by date, privacy and plan fact revision. Use WeeklyReviewService for the normal weekly briefing. |
| hagen_runs, hagen_proposals, hagen_memory | Runs retain parent turns, retries, lease tokens and persisted tool results. Proposals require a separate approval action. Memories retain evidence and confirmation state. |

The checked-in migrations 0000–0008 establish these domains in sequence and add Hagen's run, proposal, and memory constraints. The tool agent stores its checkpoint in the existing run context JSON so existing runs and migrations need no data rewrite. Use the existing CE, placement, social and planning controllers and E2E fixtures as the domain contract. The frontend continues to use the authenticated proxy, run lifecycle and proposal review endpoints.

## Tool execution contract

- The LangGraph loop alternates a model decision with a typed tool call. Every accepted tool result is checkpointed in Hagen's run record. The worker resumes from that checkpoint after provider failure or lease recovery. The unmodified user turn, previous turns, context references, proposal statuses, and confirmed preferences are passed as structured data.
- The query tool accepts a bounded SELECT specification. It resolves identifiers from an explicit schema allowlist and binds values. Authentication data, worker state, and private journal text are unavailable through this interface. The calculation tool interprets a small stack program over numbers and prior JSON results. It offers no filesystem, network, subprocess, or general interpreter access.
- Routine writes invoke domain services under a run lock. The run checkpoint, mutation, and verified receipt commit together. Invalid input and verification failures roll back the tool savepoint. A retry uses the existing checkpoint and cannot replay an identical mutation within the run.
- Schedule tools return simulations or pending proposals. Approval is a separate authenticated call. It checks the proposal state, current version, current facts, and elapsed dates. It re-reads the saved schedule before returning a receipt. The solver may offer an earlier feasible finish that falls short of the target.
- Each tool description and JSON input schema is generated from the same registry the worker executes. A result is data, a verified receipt, a proposal, or an actionable error. Model decisions, tool calls, time, SQL statements, result sizes and calculator instructions are bounded.

## Fixture benchmark

Run against a new disposable PostgreSQL database whose name ends in `_test`. Set both `POSTGRES_DB` and `POSTGRES_TEST_DB` to that name before starting Jest. The suite migrates and resets its fixture tables and refuses to use a differently configured database pool.

```sh
POSTGRES_DB=dockstation_hagen_test POSTGRES_TEST_DB=dockstation_hagen_test \
  npm run test:e2e -- --runTestsByPath test/hagen-agent.e2e-spec.ts
```

By default this exercises real domain writes, approvals and retries using a scripted provider. To measure model decision accuracy separately, supply a Gemini key and set `HAGEN_BENCHMARK_LIVE=1` with the same synthetic database. Provider failure cases use the scripted mode. These are distinct measurements.

To enforce the 80% live acceptance target, run `bash scripts/hagen-live-benchmark.sh` with those same disposable database settings and a configured model provider. The script reports passed and executed cases, excludes skips, and fails below 80% or when fewer than 20 cases ran. A scripted pass or a backup replay does not count toward this target.

Placement cadence proposals show distinct unsolved questions per date. They reserve half a study day per question, may split placement batches, and shift excess placement work past the window if there is room. They preserve non-placement allocations. Approval rechecks problem membership and solved status before changing the calendar. A question that moved to a new milestone keeps its existing problem ID and attempt history.
