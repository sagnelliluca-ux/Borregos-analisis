# VolleyScope

Volleyball scouting and performance-analysis platform: live match coding, rotation
and zone analysis, video synchronisation, opponent scouting and reports — built
around a single append-only match event log from which every statistic is derived.

- Architecture, schema, workflows, risks and roadmap: [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)
- Phase progress: [`docs/PHASE-1.md`](docs/PHASE-1.md)

## Layout

| Path | What |
|---|---|
| `packages/domain` | Pure TypeScript volleyball rules shared by server and browser (positions, lineup validation, rotation). |
| `apps/api` | Fastify + PostgreSQL API. SQL migrations in `apps/api/migrations`. |
| `apps/web` | React + Vite single-page app (dark analytics UI). |
| `e2e` | Browser end-to-end smoke tests (Playwright). |

## Run locally

Requirements: Node 22+, pnpm 10, PostgreSQL 16 (or Docker).

```bash
docker compose up -d db
```

```bash
pnpm install
```

```bash
pnpm migrate
```

Start the API (port 4000) and the web app (port 5173, proxies `/api`) in two terminals:

```bash
pnpm dev:api
```

```bash
pnpm dev:web
```

Open http://localhost:5173 and choose **Create a workspace**.

## Tests

```bash
pnpm test
```

Runs domain unit tests and API integration tests (the latter against the
`volleyscope_test` database, which is wiped per test file; override with
`TEST_DATABASE_URL`).

End-to-end (needs the API and a built web app running, e.g. `pnpm --filter @volleyscope/web build && pnpm --filter @volleyscope/web preview`):

```bash
node e2e/phase1.mjs http://localhost:4173
```
