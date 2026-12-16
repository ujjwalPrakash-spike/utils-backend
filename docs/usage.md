# Using Dockstation

Follow the [quick start](../README.md#quick-start) to open Dockstation. It is a single-owner workspace with one password for the account.

## Plan and track a week

| Where | What you can do |
| --- | --- |
| Home | See the next chapter, the week ahead, and the placement and social summaries. |
| CE Prep | Open a chapter, log lecture or practice progress, and review follow-up revisions. |
| Placement Prep | Browse a sheet, record solves, and see remaining work and pace. |
| Calendar | See scheduled work across the workspaces and review study capacity and contingency days. |
| Social Life | Add people and log confirmed plans or follow-ups. |
| Ask Hagen | Ask about your current plan or request a change. Review the dates, capacity, and affected milestones in the proposal. **Apply** saves it. **Dismiss** closes it. |

The sample workspace uses dates relative to when you load it. It comes with a 14-day calendar. For your own workspace, include enough future capacity in your base plan to cover your goals.

## Start with your own plan

Skip the demo seed. Once the database is migrated and your owner is provisioned, create a base plan through the API. The current UI is geared towards working with an existing plan.

Use these endpoints at `http://127.0.0.1:3001/api`. Authenticate with `POST /auth/login`, sending a JSON object with your owner `password`, then keep the returned session cookie for subsequent calls.

| Method and path | What to send |
| --- | --- |
| `POST /plans/base` | Goals, milestones, dependencies, and calendar capacity. Use the example below as a starting point. |
| `POST /ce/chapters` | A chapter’s `code`, `subject`, `chapterOrder`, `title`, `syllabusScope`, and the plan’s `milestoneCode`. |
| `POST /ce/chapters/:id/assignments` | The chapter’s resources and counts, such as `kind: "lectures"`, `resourceName`, and `targetCount`. |
| `POST /placement/sheets` | A sheet with its `code`, `title`, `startDate`, `targetDate`, and ordered `problems`. Link each scheduled problem to a `milestoneCode`. |

### Example base plan

Replace the dates with your own upcoming dates. Goal indices start at zero. A capacity unit is one study day, and capacity and estimates accept half-day increments.

```json
{
  "goals": [
    {
      "workspace": "ce",
      "title": "Initial syllabus",
      "outcome": "Complete a first pass through statics",
      "targetDate": "2027-01-08",
      "isProtected": true
    }
  ],
  "milestones": [
    {
      "code": "CE-STATICS",
      "title": "Statics",
      "goalIndex": 0,
      "startDate": "2027-01-04",
      "dueDate": "2027-01-06",
      "estimateDays": 1.5
    }
  ],
  "dependencies": [],
  "capacities": [
    { "date": "2027-01-04", "capacityUnits": 1 },
    { "date": "2027-01-05", "capacityUnits": 0.5 },
    { "date": "2027-01-06", "capacityUnits": 1 },
    { "date": "2027-01-07", "capacityUnits": 1 },
    { "date": "2027-01-08", "capacityUnits": 1, "purpose": "contingency" }
  ]
}
```

## Troubleshooting

- **Sign-in page reports the backend is unavailable.** Check that the NestJS process is running on port 3000 and that the frontend’s `DOCKSTATION_API_URL` matches it. Restart the frontend after changing `.env.local`.
- **Login succeeds but the session disappears.** For this local HTTP setup, keep backend `NODE_ENV=development`. Production mode uses secure cookies.
- **PostgreSQL cannot bind to port 5432.** Pick an unused `POSTGRES_PORT` in `utils/.env` and start Compose again.
- **The starter plan reports that data already exists.** Open the existing workspace, or point Dockstation to a fresh database to try the demo.
- **Hagen reports a provider error.** Check the backend’s `GEMINI_API_KEY`, model access, and quota. The manual planner works independently of Gemini.
