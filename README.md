# Dockstation

A personal study planner for civil engineering prep, placement practice, and social commitments. It brings progress and deadlines into one calendar. Hagen, the optional Gemini-powered assistant, can explain the plan and preview calendar changes for you to approve.

The backend uses NestJS, PostgreSQL, and Drizzle. The browser app uses Next.js. Hagen uses LangGraph and the Google GenAI SDK.

## Quick start

Use Node.js 24 with npm, Git, and Docker Compose. If you downloaded the source ZIP, skip the clone commands and open the extracted `Dockstation` directory.

```bash
mkdir Dockstation
cd Dockstation
git clone https://github.com/ujjwalPrakash-spike/utils-backend.git utils
git clone https://github.com/ujjwalPrakash-spike/Dockstation.git dockstation-frontend
```

### 1. Start the backend

From the `Dockstation` directory:

```bash
cd utils
npm ci
cp .env.example .env
```

Set `POSTGRES_PASSWORD` in `.env` to a local password before starting PostgreSQL. Add your Gemini API key to `GEMINI_API_KEY` to enable Hagen. Set `GEMINI_MODEL` to a model available to your key if needed. Manual planning and progress tracking work with an empty key.

```bash
docker compose up -d --wait postgres
npm run db:migrate
npm run owner:provision
npm run seed:demo
npm run start:dev
```

The password prompt requires an interactive terminal. Use the password you enter there to sign in. The demo creates a sample workspace on an empty database. Skip `npm run seed:demo` if you want to create your own plan from scratch.

### 2. Start the frontend

In a second terminal, open the `Dockstation` directory and run:

```bash
cd dockstation-frontend
npm ci
cp .env.example .env.local
npm run dev -- --hostname 127.0.0.1 --port 3001
```

Open [http://127.0.0.1:3001](http://127.0.0.1:3001). The frontend proxies same-origin API requests to the backend on port 3000.

### 3. Try the workflow

- In **CE Prep**, open Statics and log a lecture.
- In **Placement Prep**, open the sample DSA sheet and tick off a solved question.
- Open **Calendar** to see the study blocks and buffer days. Open **Social Life** to add a contact or plan.
- With Gemini enabled, ask **Hagen** “What should I work on this week?” For a calendar change, try “Plan one placement question tomorrow.” Review the proposal before using **Apply**.

See the [usage guide](docs/usage.md) for setting up your own plan, the API entry points, and troubleshooting.

## Development checks

```bash
npm test -- --runInBand
npm run test:e2e
npm run build
```

Run these from `utils`. The end-to-end suite uses the separate database named by `POSTGRES_TEST_DB`. The Compose initialization script creates the default `dockstation_test` database on a fresh volume.

Keep `.env` and database backups local. With Hagen enabled, Gemini receives prompts and the workspace context needed to answer them.
