import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { createClient, type InArgs, type ResultSet } from '@libsql/client'

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS cases (
    id          TEXT PRIMARY KEY,
    episode     INTEGER NOT NULL,
    title       TEXT NOT NULL,
    tagline     TEXT NOT NULL,
    setting     TEXT NOT NULL,
    difficulty  INTEGER,
    level       INTEGER NOT NULL,
    counts      TEXT NOT NULL,
    data        TEXT NOT NULL,
    created_at  TEXT NOT NULL,
    updated_at  TEXT NOT NULL
  )`,
  // Who added each case through the game (cases loaded with the admin key or the seed script have no row).
  `CREATE TABLE IF NOT EXISTS case_owners (
    case_id  TEXT PRIMARY KEY,
    user_id  TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS users (
    id             TEXT PRIMARY KEY,
    email          TEXT NOT NULL UNIQUE,
    password_hash  TEXT NOT NULL,
    created_at     TEXT NOT NULL
  )`,
  // Only a SHA-256 of each session token is stored: a leaked database holds no usable logins.
  `CREATE TABLE IF NOT EXISTS sessions (
    token_hash  TEXT PRIMARY KEY,
    user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at  TEXT NOT NULL,
    expires_at  TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id)`,
  // A player's progress on one case: the game's own JSON, stored as-is.
  `CREATE TABLE IF NOT EXISTS progress (
    user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    scenario_id  TEXT NOT NULL,
    data         TEXT NOT NULL,
    updated_at   INTEGER NOT NULL,
    PRIMARY KEY (user_id, scenario_id)
  )`,
  // Each player's FIRST solve of a case (a replay after a reset already knows the answer).
  `CREATE TABLE IF NOT EXISTS solves (
    user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    scenario_id  TEXT NOT NULL,
    elapsed_ms   INTEGER NOT NULL,
    solved_at    TEXT NOT NULL,
    PRIMARY KEY (user_id, scenario_id)
  )`,
  `CREATE INDEX IF NOT EXISTS solves_board ON solves(scenario_id, elapsed_ms)`,
  // Co-op rooms: the case is copied in when the room opens, so later edits can't break a game.
  `CREATE TABLE IF NOT EXISTS rooms (
    code        TEXT PRIMARY KEY,
    scenario    TEXT NOT NULL,
    state       TEXT NOT NULL,
    version     INTEGER NOT NULL,
    updated_at  INTEGER NOT NULL
  )`,
  // When each player was last heard from (kept apart so polling doesn't bump the room's version).
  `CREATE TABLE IF NOT EXISTS room_presence (
    code       TEXT NOT NULL,
    player_id  TEXT NOT NULL,
    last_seen  INTEGER NOT NULL,
    PRIMARY KEY (code, player_id)
  )`,
  // Room chat, apart from the room's state so a message doesn't resend the whole board.
  `CREATE TABLE IF NOT EXISTS room_messages (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    code       TEXT NOT NULL,
    player_id  TEXT NOT NULL,
    name       TEXT NOT NULL,
    text       TEXT NOT NULL,
    at         INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS room_messages_by_room ON room_messages(code, id)`,
]

export type Database = ReturnType<typeof openDatabase>

/**
 * Opens the database. `url` is a libSQL URL:
 *   file:./data/noir.db        local SQLite file (development)
 *   libsql://<db>.turso.io     Turso, hosted (Vercel and other serverless hosts)
 *   :memory:                   tests
 */
export function openDatabase(url: string, authToken?: string) {
  // Vercel has no lasting disk: without a hosted database every query fails with this reason
  // (shown by /health) instead of the function crashing at startup.
  const configError =
    url.startsWith('file:') && process.env.VERCEL
      ? 'No database configured. Set TURSO_DATABASE_URL and TURSO_AUTH_TOKEN (or DATABASE_URL) in the Vercel project.'
      : null
  if (configError) url = ':memory:'
  else if (url.startsWith('file:')) mkdirSync(dirname(url.slice('file:'.length)), { recursive: true })
  const client = createClient({ url, authToken: authToken || undefined })

  // Tables are created on first use, so a cold serverless start costs one round trip.
  let ready: Promise<unknown> | null = null
  const init = () =>
    (ready ??= client.batch(SCHEMA, 'write').catch((e) => {
      ready = null
      throw e
    }))

  return {
    async query(sql: string, args: InArgs = []): Promise<ResultSet> {
      if (configError) throw new Error(configError)
      await init()
      return client.execute({ sql, args })
    },
    close() {
      client.close()
    },
  }
}
