# Hagen conversation API

The authenticated chat reads the existing run tree. This release adds no tables or migration.

- `GET /hagen/conversations?offset=0` returns up to 30 conversation branches with their root and latest run IDs, root prompt titles, status, last update and a pagination offset.
- `GET /hagen/conversations/:runId` returns the selected run and its ancestors in chronological order, with their proposals and verified receipts. Use the last run ID as `parentRunId` for the next message.
- Run responses expose a checkpoint projection with tool names, recorded outcomes and bounded schedule forecast fields. They omit raw checkpoint context, tool arguments and prompts. Proposal options in conversation responses omit the internal scheduler payload.
- Use the existing proposal approval endpoint with the exact option ID. The reserved option ID `dismiss` declines a pending proposal that has no keep-current option. Both operations retain the existing idempotency and concurrency checks.

No provider requests are made to render or reopen a conversation.
