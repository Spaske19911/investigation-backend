# Noir Casefiles — backend

A small API that stores cases, so every computer and phone sees the same case
library. Built with Express and TypeScript. Cases are kept in SQLite through Node's built-in
`node:sqlite`, so there is nothing native to install.

Every case is checked with **the game's own validator**, the same rules as the
in-app importer. The validator is copied from the frontend into `src/shared/`.

## Run it

```bash
npm install
cp .env.example .env        # then set ADMIN_TOKEN (openssl rand -hex 32)
npm run seed                # optional: load ../investigation/src/data/scenarios/generated/*.json
npm run dev                 # http://localhost:8787
```

Node 22.13 or newer is required (`node:sqlite`).

| Script | What it does |
| --- | --- |
| `npm run dev` | Starts the API and restarts it when files change |
| `npm run build` / `npm start` | Bundles to `dist/server.js` / runs it |
| `npm test` | API tests (in-memory database) |
| `npm run seed -- [files or folders]` | Loads case JSON files into the database; invalid ones are skipped and listed |
| `npm run sync:shared` | Copies the case schema and validator from the frontend again |

## API

Reads are public. Writes need `Authorization: Bearer <ADMIN_TOKEN>`. If
`ADMIN_TOKEN` isn't set, the API is read-only: writes return 503.

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/health` | `{ ok, cases, writes }` |
| GET | `/api/cases` | Library: summaries only (id, episode, title, tagline, setting, difficulty, level, counts, dates) |
| GET | `/api/cases/:id` | `{ summary, scenario }`, the full case |
| POST | `/api/cases/validate` | Dry run: `{ ok, warnings, acts }` or `{ ok: false, errors }` |
| POST | `/api/cases` | 🔒 Add a case. 201; 409 if the id exists (add `?overwrite=1` to replace) |
| PUT | `/api/cases/:id` | 🔒 Create or replace; the id must match the case's `id` |
| DELETE | `/api/cases/:id` | 🔒 204 / 404 |

The body can be the case itself or `{ "scenario": … }`.

Errors:
- 400: the body is not valid JSON;
- 401: the token is missing or wrong;
- 409: the id is already taken, or belongs to a case built into the game;
- 413: the body is too large;
- 422: the case fails validation, with the full `errors` and `warnings` lists.

```bash
curl -X POST localhost:8787/api/cases \
  -H "Authorization: Bearer $ADMIN_TOKEN" -H "Content-Type: application/json" \
  --data @my-case.json
```

## Keeping the validator in sync

`src/shared/` holds copies of the frontend's `types/scenario.ts`,
`schema/scenarioSchema.ts`, `schema/parseScenario.ts` and
`engine/{validateScenario,difficulty,passcode,richText}.ts`. After changing
any of them in the game, run `npm run sync:shared`. Set `FRONTEND_DIR` if the
frontend isn't at `../investigation`.

## Deploy

Any Node host with a **persistent disk** works, for example Render, Railway or
Fly.io with a volume. A Docker image is included:

```bash
docker build -t noir-casefiles-api .
docker run -p 8787:8787 -v noir-data:/data -e ADMIN_TOKEN=… -e CORS_ORIGINS=https://your-app.vercel.app noir-casefiles-api
```

Set `CORS_ORIGINS` to the game's URL. Serverless platforms such as Vercel
functions have no lasting disk, so they need another database instead of the
SQLite file.
