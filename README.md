# Borregos Performance

Plataforma interna de análisis y scouting del voleibol de Borregos Monterrey (código: VolleyScope).

Volleyball scouting and performance-analysis platform: live match coding, rotation
and zone analysis, video synchronisation, opponent scouting and reports — built
around a single append-only match event log from which every statistic is derived.

- Architecture, schema, workflows, risks and roadmap: [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)
- Phase progress: [`docs/PHASE-1.md`](docs/PHASE-1.md)
- Sistema de diseño y logo oficial: [`docs/DESIGN-SYSTEM.md`](docs/DESIGN-SYSTEM.md)
- **Aplicación de Windows (un solo .exe)**: [`docs/WINDOWS-APP.md`](docs/WINDOWS-APP.md) — compilar con `scripts/build-windows.sh`

## Layout

| Path | What |
|---|---|
| `packages/domain` | Pure TypeScript volleyball rules shared by server and browser (positions, lineup validation, rotation). |
| `apps/api` | Fastify + PostgreSQL API. SQL migrations in `apps/api/migrations`. |
| `apps/web` | React + Vite single-page app (dark analytics UI). |
| `apps/desktop` | Windows app: Tauri 2 window + Rust/SQLite local server, one `.exe`. |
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

## Usarlo en un partido (un solo ordenador, móviles por Wi-Fi)

```bash
pnpm --filter @volleyscope/web build
```

```bash
pnpm --filter @volleyscope/api start
```

La API sirve también la web en el puerto 4000 y escucha en toda la red local. Abre
`http://localhost:4000` en el ordenador; los móviles/iPad de la misma Wi-Fi usan el QR que aparece
en la pantalla en vivo. Ver [`docs/LIVE-SCOUTING.md`](docs/LIVE-SCOUTING.md) y el motor de rotación en [`docs/ROTATION.md`](docs/ROTATION.md). Celulares como cámaras inalámbricas y transmisión en vivo (YouTube, Facebook, Instagram, TikTok…) con marcador: [`docs/CAMERAS-STREAMING.md`](docs/CAMERAS-STREAMING.md). Opcional: `PUBLIC_URL` para
fijar la dirección que se codifica en el QR.

## Tests

```bash
pnpm test
```

Vision module (Python service for Visión → Modelos, running the volleyball_analytics stack, see
[`docs/VISION.md`](docs/VISION.md)): `cd vision && .venv/bin/python -m pytest -q`; its e2e is
`node e2e/vision-stack.mjs` with the API started with `VISION_PYTHON=<python of that environment>` and the stack
models in `<DATA_DIR>/vision/models/stack/` (all but «cancha», plus «numeros» with `easyocr==1.7.2` installed in that
environment for the «Jugadores» steps). Live vision (phase E): `CAMERA=<clip.y4m> node e2e/vision-live.mjs <url>`,
same server, started with `VISION_LIVE_MAX_LAG_MS=600000` on a machine without a GPU.

Runs domain unit tests and API integration tests (the latter against the
`volleyscope_test` database, which is wiped per test file; override with
`TEST_DATABASE_URL`).

End-to-end (build the web app and start the API as above):

```bash
node e2e/phase1.mjs http://localhost:4000
```

```bash
node e2e/live.mjs http://localhost:4000
```
