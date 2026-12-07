# Noir Casefiles — backend

A small API that stores cases, so every computer and phone sees the same case
library. Built with Express and TypeScript. Cases are kept in SQLite through libSQL: a
local file in development, and [Turso](https://turso.tech), hosted SQLite, on Vercel.

Every case is checked with **the game's own validator**, the same rules as the
in-app importer. The validator is copied from the frontend into `src/shared/`.

## Run it

```bash
npm install
cp .env.example .env        # then set ADMIN_TOKEN (openssl rand -hex 32)
npm run seed                # optional: load ../investigation/src/data/scenarios/generated/*.json
npm run dev                 # http://localhost:8787
```

Node 22 or newer is required.

| Script | What it does |
| --- | --- |
| `npm run dev` | Starts the API and restarts it when files change |
| `npm run build` / `npm start` | Bundles to `dist/server.js` / runs it |
| `npm test` | API tests (in-memory database) |
| `npm run check` | Type check + tests (needs dev dependencies; the build doesn't) |
| `npm run seed -- [files or folders]` | Loads case JSON files into the database; invalid ones are skipped and listed |
| `npm run sync:shared` | Copies the case schema and validator from the frontend again |

## API

Reads are public. Case writes need `Authorization: Bearer <token>`, where the
token is either a player's session token or the `ADMIN_TOKEN`:

- Any logged-in player can add a case; it appears for everyone and the player
  becomes its owner (`ownerId` in the summary).
- Only the owner, or the admin token, can replace or delete it. Others get 403.
  A case added with the admin token has no owner, so only the admin can change it.
- Without a token: 401.

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/health` | `{ ok, cases, writes }` |
| GET | `/api/cases` | Library: summaries only (id, episode, title, tagline, setting, difficulty, level, counts, dates). `?full=1` returns `{ summary, scenario }` for every case |
| GET | `/api/cases/:id` | `{ summary, scenario }`, the full case |
| POST | `/api/cases/validate` | Dry run: `{ ok, warnings, acts }` or `{ ok: false, errors }` |
| POST | `/api/cases` | 🔒 Add a case. 201; 409 if the id exists and you may replace it (add `?overwrite=1`); 403 if it belongs to someone else |
| PUT | `/api/cases/:id` | 🔒 Create or replace; the id must match the case's `id` |
| DELETE | `/api/cases/:id` | 🔒 204 / 403 / 404 |

The body can be the case itself or `{ "scenario": … }`.

### AI partner

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/api/partner` | 🔑 `{ available }`: whether `GEMINI_API_KEY` is set |
| POST | `/api/partner` | 🔑 One chat turn: `{ context, messages }` → `{ reply, connections }`. 503 without a key, 429 past 12 a minute or 400 a day per player |

The game sends only what the player can see: open documents, board cards under
neutral ids (`card1`, `card2`…), strings, suspects without their role in the
crime, and the titles of sealed envelopes. The partner (Gemini, prompt in
`src/partner.ts`) answers in the language the player writes in and may call `connect_clues`; the server
keeps only strings between two board cards that aren't tied yet and returns them
for the game to draw. Models are tried in order (`GEMINI_MODELS`, default
`gemini-3.5-flash-lite,gemini-3.5-flash`), moving on when one is busy or
takes over 30 s.

### Accounts and progress

| Method | Path | Notes |
| --- | --- | --- |
| POST | `/api/auth/register` | `{ email, password }` (password ≥ 8 characters). Returns 201 `{ user, token, expiresAt }`, or 409 if the email is taken |
| POST | `/api/auth/login` | `{ email, password }`. Returns `{ user, token, expiresAt }`, or 401 "Wrong email or password." |
| GET | `/api/auth/me` | 🔑 `{ user }` |
| POST | `/api/auth/logout` | 🔑 Ends this session (204) |
| GET | `/api/progress` | 🔑 `{ progress: { [caseId]: { data, updatedAt } } }` |
| PUT | `/api/progress/:caseId` | 🔑 `{ data, updatedAt }`. 409 if the server's copy is newer |
| DELETE | `/api/progress/:caseId` | 🔑 204 |

| POST | `/api/solves/:caseId` | 🔑 `{ elapsedMs }`. Records the player's **first** solve (201). A later solve returns 200 and keeps the first time. Times under 30 s are rejected |
| GET | `/api/solves/:caseId` | Leaderboard: `{ total, top: [{ rank, player, elapsedMs, solvedAt, you }], you }`. `?limit=` up to 50. `player` is a shortened email (`ana***@gmail.com`). With a token, the response also includes your own place in `you` |

🔑 = `Authorization: Bearer <token>` from register or login.

Solve times are reported by the game, so a player who edits their client could
submit a fake time. That's acceptable for a friendly leaderboard, but it isn't
proof of a real time.

- **Passwords:** hashed with scrypt from Node's crypto module and never stored in plain text.
- **Sessions:** last 30 days. Only a SHA-256 hash of each token is stored, so a copy of
  the database contains no usable logins.
- **Login limit:** register and login allow 20 attempts per 15 minutes per IP address.
- **Emails:** compared in lower case, so `Ana@X.com` and `ana@x.com` are one account.
- **Tables:** `users`, `sessions`, `progress` and `solves` are created automatically.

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

### Co-op rooms

| Method | Path | Notes |
| --- | --- | --- |
| POST | `/api/rooms` | 🔑 `{ name, caseId }` for a case stored here, or `{ name, scenario }` for any valid case. Returns 201 `{ code, version, state }` |
| GET | `/api/rooms/:code` | 🔑 `?v=<version>`, optionally `&m=<message id>`. Members get `{ member: true, version, state?, presence, messages?, now }`, where `state` is included only if it changed, and `messages` (chat after that id, or the latest 100 for `m=0`) only when `m` is given. Others get `{ member: false, preview }` |
| POST | `/api/rooms/:code/join` | 🔑 `{ name }`. Lobby only, at most 4 players. Rejoining is always allowed |
| POST | `/api/rooms/:code/start` | 🔑 Host only, at least 2 players. Deals the roles |
| POST | `/api/rooms/:code/leave` | 🔑 Frees the seat in the lobby. Mid-case the player stays a member |
| POST | `/api/rooms/:code/chat` | 🔑 `{ text }`, up to 500 characters. Members only. Returns 201 `{ message }` |
| GET | `/api/rooms/:code/case` | 🔑 The case as this player may see it, plus `access` (who holds each file) |
| POST | `/api/rooms/:code/action` | 🔑 `{ action }`: `PIN_TEXT` (`{ documentId, text, x, y, blockKey? }`: a whole block of a file the player holds; one card per clue it holds, else a note; a block pins once), `MOVE_CARDS`, `REMOVE_CARD`, `CONNECT`, `DISCONNECT`, `UNLOCK_ENVELOPE`, `REVEAL_HINT`, `UPDATE_DEDUCTION` or `SIGN_OFF_DEDUCTION`. Returns `{ result, version, state }` |

- The room logic is `src/shared/engine/coop.ts`, which is shared with the game.
- Every change is a compare-and-swap on the room's `version`, retried when two
  players act at once.
- Polling is read-only unless the room changed. Presence is written at most
  every 10 s per player.
- Tables `rooms`, `room_presence` and `room_messages` are created automatically.
  Rooms and their chat are removed 48 hours after the room's last change. Chat
  lives in its own table, so a message doesn't change the room's `version`.
- The room keeps its own copy of the case, so editing or deleting the case later
  doesn't break a game in progress.
- On Vercel each poll is one function call: four players for an hour is about
  15,000 calls.

## Keeping the validator in sync

`src/shared/` holds copies of the frontend's `types/{scenario,game,coop}.ts`,
`schema/scenarioSchema.ts`, `schema/parseScenario.ts` and
`engine/{validateScenario,difficulty,passcode,richText,rules,deduction,layout,coop}.ts`. After changing
any of them in the game, run `npm run sync:shared`. Set `FRONTEND_DIR` if the
frontend isn't at `../investigation`.

## Deploy to Vercel

1. **Create the database.** In the Vercel project go to Storage, then Marketplace, then **Turso**, and
   connect a database. This sets `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN`.
   Or create one at turso.tech and set `DATABASE_URL` and `DATABASE_AUTH_TOKEN` yourself.
2. **Environment variables** (Project, then Settings, then Environment Variables):
   - `ADMIN_TOKEN`: `openssl rand -hex 32`
   - `CORS_ORIGINS` (optional): by default any site may read; set the game's URL to allow only it
   - `GEMINI_API_KEY` (optional): turns on the AI partner
3. **Deploy.** Vercel detects Express from `src/server.ts`, which exports the app,
   so no `vercel.json` or build settings are needed.
4. **Load the cases** into the hosted database from your machine:
   ```bash
   DATABASE_URL=libsql://… DATABASE_AUTH_TOKEN=… npm run seed
   ```
5. Check `https://<api>.vercel.app/health`. It should show `{"ok":true,"cases":N,"writes":true}`.

Vercel functions have no lasting disk, so a `file:` database **doesn't work
there**. The API would start, but saved cases would disappear.

## Deploy elsewhere (a Node server with a disk)

On Render, Railway or Fly.io with a volume, a local file is enough:
`DATABASE_URL=file:/data/noir.db`. Use the build command `npm install && npm run build`
and the start command `npm start`. The build only bundles with esbuild, so it works
even when the host skips devDependencies. Type checking is `npm run check`.

A Docker image is included:

```bash
docker build -t noir-casefiles-api .
docker run -p 8787:8787 -v noir-data:/data -e ADMIN_TOKEN=… -e CORS_ORIGINS=https://your-app.vercel.app noir-casefiles-api
```
