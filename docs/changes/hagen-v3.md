# Hagen chapter schedules and workspace reads

Hagen’s chapter tool resolves a chapter and its linked active-pass study work in the current plan. A signed shift uses the approved chapter milestone when one exists. The simulator reserves all unrelated work before allocating the chapter’s remaining effort.

- `date` and `shiftDays` specify an approved deadline. The forecast can finish before that date.
- `finishBy` specifies the latest acceptable completion. If the current forecast already meets it, Hagen returns the existing schedule.
- `earliest` forecasts completion without creating a proposal. An unmet target can return a feasible alternative for review.

Approval checks the plan and facts again and verifies the persisted schedule. The proposal includes the chapter’s scope and expected deadline. Chapter rescheduling does not edit study history or change unrelated allocations. The underlying scheduler is deterministic and greedy, so a blocked allocation does not establish that wider redistribution is impossible.

The `reschedule_milestones` tool works on a subject, workspace, explicit selection, or the whole plan when asked. An optional filter selects work by its current approved due date. It supports finishing by a date, shifting a selection earlier or later by an exact number of calendar days, setting exact milestone deadlines, and swapping two milestones. Without a move objective it gives a read-only forecast. `swap_chapters` exchanges two chapters' deadline and work slots together. The existing tools cover chapter ordering and freeing selected dates.

Finish-by requests retain allocations that already meet the date. Exact shifts preserve the spacing of future work and the original past allocations. Fixed work, dependency conflicts, unavailable days and insufficient capacity prevent a proposal. Feasible proposals require explicit approval and revalidation.

Calendar DSA counts come from linked problem records and unique problem IDs per date. The recommendation uses sheet-wide positions when unique. For section-relative positions it uses the original plan’s section starts and the recognized NeetCode sequence when appropriate. Ambiguous section order yields no automatic recommendation.

## Optional relational reads

Use a dedicated login role named `dockstation_hagen_reader`, without role memberships, write privileges or `BYPASSRLS`. Create it in the daily PostgreSQL installation only after taking a verified backup. Set the password in an interactive `psql` session.

```sql
CREATE ROLE dockstation_hagen_reader LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
\password dockstation_hagen_reader
```

From the backend repository, build and generate the grants. Review the generated table and column grants before applying them to the Dockstation database through the existing administrative `psql` connection.

```bash
npm run build
node scripts/print-hagen-reader-grants.cjs > /tmp/dockstation-hagen-reader-grants.sql
```

Apply that file with `psql -v ON_ERROR_STOP=1`. Set `HAGEN_QUERY_USER=dockstation_hagen_reader` and `HAGEN_QUERY_PASSWORD` in Bebop’s private Dockstation environment file. On restart, the existing query tool uses a dedicated pool and read-only transactions. It supports one unambiguous declared foreign-key join and grouped counts, without accepting raw SQL, arbitrary joins, CTEs or subqueries. Set neither variable to retain the existing single-table query behavior.

## Optional Python worker

Build the local image from the backend repository. The backend service account must have access to the local Docker daemon. Leave the feature disabled if that prerequisite is unavailable or the worker has not passed its isolation checks on the deployment host.

```bash
docker build -t dockstation-hagen-python:1 sandbox/python
```

Set `HAGEN_PYTHON_ENABLED=true` in the private Dockstation environment file and restart or deploy. Hagen sends bounded JSON on stdin and receives bounded JSON on stdout. Generated code runs in the worker, which has no application credentials, host volume mounts or network access. The worker uses Python’s standard library. The backend pins the local image tag, disables pulls at runtime, and specifies a non-root user and process, memory, CPU, time and output limits. Python results remain advisory and scheduling mutations still go through the ordinary approval transaction.

## Deployment

This update does not add a Drizzle migration. Commit the relevant backend and frontend files, then run `bash utils/scripts/deploy-bebop.sh --check && bash utils/scripts/deploy-bebop.sh --deploy` from the Dockstation project root in Bebop’s regular terminal. The existing updater verifies a database backup before switching releases.
