# Dockstation Screen-to-API Matrix (Phase 6 Handoff)

All endpoints except `POST /auth/login` require the `HttpOnly`, `SameSite=Lax` session cookie (`dockstation_session`) and return `Cache-Control: no-store`. All mutations reject disallowed cross-origin `Origin` headers with `403`.

## 1. Sign-In (`/login`)
| Action | Endpoint & Payload | Success UI Change | Empty / Pending / Stale / Failed |
|---|---|---|---|
| Submit owner password | `POST /auth/login` `{ "password": "..." }` | Sets session cookie, navigates to Home (`/`) | `401` invalid/locked -> inline error; `429` throttled -> retry countdown |
| Check current session | `GET /auth/me` | Hydrates session metadata (`deviceLabel`, `expiresAt`) | `401` -> redirect to `/login` |
| Sign out | `POST /auth/logout` | Clears cookie, redirects to `/login` | `401` -> already signed out, redirect to `/login` |

## 2. Home — "The Week Ahead" (`/`)
| Action | Endpoint & Payload | Success UI Change | Empty / Pending / Stale / Failed |
|---|---|---|---|
| Load CE current chapter & levels | `GET /ce/home` | Renders `currentChapter` (`CE-GEO-04`, EOD deadline, `nextAction`) and 5 CE readiness levels | `currentChapter: null` -> show "Create Base Plan / Add Chapter" empty state |
| Load Placement summary | `GET /placement/summary?sheetId=<ID>` | Renders `uniqueSolvedCount`, `nextProblem`, `estimatedFinishDate` / `forecastStatus` | `forecastStatus: 'insufficient_history'` or `'no_recent_solves'` -> show honest unknown forecast |
| Load Social Home summary | `GET /social/home?privacy=<bool>` | Renders `pinnedPerson`, `openFollowUpCount`, `nextConfirmedPlan` | `pinnedPerson: null` -> show quiet-week / no-pin state; `privacy=true` redacts names/descriptions |
| Load Weekly Briefing banner | `GET /weekly-review?privacy=<bool>` | Renders workspace verdicts, `usableSlackDays`, `nextDecision` | Immediate deterministic facts always render even when `proseStatus: 'deterministic_only'` |

## 3. CE Prep & Chapters (`/ce`, `/ce/chapters/:id`)
| Action | Endpoint & Payload | Success UI Change | Empty / Pending / Stale / Failed |
|---|---|---|---|
| Browse ordered chapters | `GET /ce/chapters` | Renders subjects, chapter pass, confidence, `nextAction`, approved deadline | `[]` -> empty state prompting `POST /ce/chapters` |
| Open chapter detail | `GET /ce/chapters/:id` | Shows scope, `sourceReference`, assignments (`completedCount/targetCount`), `nextSequentialItem`, revisions, sessions | `404` -> not-found banner |
| Add/edit assignment resource | `POST /ce/chapters/:id/assignments` / `PATCH /ce/assignments/:id` | Updates assignment list & target counts | `400` if `targetCount < completedCount` -> inline validation error |
| Log multi-item study burst | `POST /ce/sessions` `{ chapterId, actualDate, manualConfidence?, clientRequestId, items: [...] }` | Updates `completedCount`, `nextSequentialItem` (`Q19`), `manualConfidence` | `clientRequestId` retry returns `idempotent: true`; `400` rolls back entire burst atomically |
| Correct a study session | `PATCH /ce/sessions/:id` `{ clientRequestId, items: [...] }` | Recomputes totals (`17/25`, `Q18`), preserves confidence & deadline, surfaces `consequences` if completion undermined | `400` out-of-bounds -> inline validation error |
| Confirm first-pass completion | `POST /ce/chapters/:id/complete` `{ actualDate, intervalDays }` | Sets `firstPassCompletedOn`, creates 1 pending revision + `proposalId` + durable `hagenRunId` | `400` if incomplete (e.g. `17/25`); retry is idempotent |
| Complete an approved revision | `POST /ce/revisions/:id/complete` `{ actualDate }` | Marks revision `completed`, advances `first_revision` readiness | `400` if not `approved`; retry is idempotent |
| Record mock assessment | `POST /ce/assessments` `{ exam, paper, actualDate, timed, score, maximum }` | Updates `GET /ce/readiness` exam level basis | `400` if `score > maximum` |

## 4. Calendar & CE Calendar (`/calendar`)
| Action | Endpoint & Payload | Success UI Change | Empty / Pending / Stale / Failed |
|---|---|---|---|
| Load overall / CE calendar | `GET /calendar?from=YYYY-MM-DD&to=YYYY-MM-DD&workspace=ce&privacy=<bool>` | Renders date agenda with `purpose` (`study`, `contingency`, `protected_revision`, `unavailable`), `usedUnits`/`remainingUnits`, `items`, `socialItems` | Empty range -> show "No capacity horizon defined"; `privacy=true` redacts social contacts |
| Compare Base vs Current | `GET /plans/compare` | Shows `agreedDeadline`, `completedOn`, `completedLate`, `daysLate`, `postponementCount`, `wasPostponed` | `404` if no Base Plan |
| Update day availability | `PATCH /plans/current/capacity` `{ date, capacityUnits, purpose, reason }` | Forks `v2` if `v1` was `base`, updates date availability | Invalidates affected pending proposals (`409` on stale approve) |

## 5. Placement Prep (`/placement`)
| Action | Endpoint & Payload | Success UI Change | Empty / Pending / Stale / Failed |
|---|---|---|---|
| Load sheet & summary | `GET /placement/sheets/:id` + `GET /placement/summary?sheetId=<ID>` | Renders sections, problems, 3 measures (`uniqueSolvedCount`, `qualifyingRevisitCount`, `qualifyingTimedSetCount`), `nextCompanionMilestone`, forecast | `insufficient_history` / `no_recent_solves` -> show required pace and "Unknown finish date" |
| Log DSA burst | `POST /placement/sessions` `{ sheetId, actualDate, isTimedSet, timedScorePct?, clientRequestId, attempts: [...] }` | Updates unique solves, revisits, timed sets, and forecast | `clientRequestId` retry returns `idempotent: true` |
| Correct an attempt | `PATCH /placement/attempts/:id` `{ outcome, note? }` | Recalculates `uniqueSolvedCount` and forecast | `404` -> not found |
| Import external attempts | `POST /placement/imports` `{ sheetId, items: [...] }` | Reports `importedCount`, `deduplicatedCount`, `matchedCount` | `400` if `matchExistingAttemptId` mismatches problem |

## 6. Social Life (`/social`)
| Action | Endpoint & Payload | Success UI Change | Empty / Pending / Stale / Failed |
|---|---|---|---|
| Load people-by-week board | `GET /social/people-by-week?from=...&to=...&privacy=<bool>` | Renders per-person row with `unscheduled` ideas, dated `days` items, `dueFollowUpCount` | `privacy=true` redacts names/descriptions; quiet week shows empty day cells |
| Log atomic interaction | `POST /social/interactions` `{ personId, actualDate, experience, privateReflection?, completePlanId?, newPlan?, clientRequestId }` | Saves journal entry, closes promise (`dueFollowUpCount` -1), adds confirmed plan to calendar | `400` on cross-person `completePlanId` rolls back entire save; retry is idempotent |
| Move / cancel / confirm plan | `PATCH /social/plans/:id` `{ kind?, state?, scheduledDate?, description? }` | Updates same record on people-by-week and calendar | `404` -> not found |
| Edit / pin / archive person | `PATCH /social/people/:id` `{ name?, stage?, rating?, pinnedToHome?, archived? }` | Updates person metadata; archived journals remain readable via `GET /social/people/:id` | Single Home pin enforced in DB |

## 7. Hagen Briefing & Plan Review (`/review`)
| Action | Endpoint & Payload | Success UI Change | Empty / Pending / Stale / Failed |
|---|---|---|---|
| Load Weekly Briefing | `GET /weekly-review?privacy=<bool>` | Shows CE, Placement, Social verdicts, `usableSlackDays`, `stillOpenOverdue`, `completedLate`, `deliberatelyPostponedCount`, `nextDecision` | Unchanged opens return `cached: true`; newly overdue milestone invalidates automatically |
| Submit Hagen request | `POST /hagen/runs` `{ trigger, originalRequest, parentRunId?, clientRequestId? }` | Returns `202` `{ run: { id, status: 'queued' } }` immediately; UI polls `GET /hagen/runs/:id` | `retry_wait` shows `nextRetryAt`; `paused_credential` shows repair/resume prompt; `alreadyFree: true` shows no proposal; `needsClarification: true` shows question |
| Cancel / Resume run | `POST /hagen/runs/:id/cancel` / `POST /hagen/runs/:id/resume` | Transitions run to `cancelled` or `queued` | Safe if run already finished |
| Approve Hagen option | `POST /hagen/proposals/:id/approve` `{ optionId, idempotencyKey, approvalReason }` | Applies `opt_free_days` / `opt_approve_revision` atomically or dismisses via `opt_keep_current`; updates calendar | `409` if stale -> prompt user to re-run preview; retry is idempotent |

## Unsupported Actions & Prioritized Gaps for Phase 7
1. **No blocking gaps** for any everyday workflow (Auth, Planning, CE, Placement, Social, Weekly Review, Hagen).
2. **Non-blocking / Future Phase 7+ enhancements**:
   - *Sheet listing endpoint (`GET /placement/sheets`)*: Currently `PlacementController` exposes `GET /placement/sheets/:id` and `GET /placement/summary?sheetId=...`; `GET /weekly-review` discovers the primary sheet automatically, while a dedicated `GET /placement/sheets` list endpoint can be added trivially in Phase 7 if multi-sheet switching is desired.
   - *Live `gemini` CLI smoke test*: Pending local installation/authentication of the `gemini` CLI binary.
