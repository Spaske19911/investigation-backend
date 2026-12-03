import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { createClient, type Row } from '@libsql/client'
import { resolveDifficulty } from './shared/engine/difficulty.js'
import type { Scenario } from './shared/types/scenario.js'

/** What the case library lists, without the full case. */
export interface CaseSummary {
  id: string
  episode: number
  title: string
  tagline: string
  setting: string
  /** Declared 1–10 level, or null when the case doesn't set one. */
  difficulty: number | null
  /** The level the game shows (declared, or inferred from the case's size). */
  level: number
  counts: { documents: number; clues: number; envelopes: number; suspects: number }
  createdAt: string
  updatedAt: string
}

export interface StoredCase {
  summary: CaseSummary
  scenario: Scenario
}

const SUMMARY_COLUMNS = 'id, episode, title, tagline, setting, difficulty, level, counts, created_at, updated_at'

function toSummary(row: Row): CaseSummary {
  return {
    id: String(row.id),
    episode: Number(row.episode),
    title: String(row.title),
    tagline: String(row.tagline),
    setting: String(row.setting),
    difficulty: row.difficulty === null ? null : Number(row.difficulty),
    level: Number(row.level),
    counts: JSON.parse(String(row.counts)),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  }
}

export type CaseStore = ReturnType<typeof openCaseStore>

/**
 * Opens the case store. `url` is a libSQL URL:
 *   file:./data/noir.db        local SQLite file (development)
 *   libsql://<db>.turso.io     Turso, hosted (Vercel and other serverless hosts)
 *   :memory:                   tests
 */
export function openCaseStore(url: string, authToken?: string) {
  // Vercel has no lasting disk: without a hosted database every query fails with this reason
  // (shown by /health) instead of the function crashing at startup.
  const configError =
    url.startsWith('file:') && process.env.VERCEL
      ? 'No database configured. Set TURSO_DATABASE_URL and TURSO_AUTH_TOKEN (or DATABASE_URL) in the Vercel project.'
      : null
  if (configError) url = ':memory:'
  else if (url.startsWith('file:')) mkdirSync(dirname(url.slice('file:'.length)), { recursive: true })
  const db = createClient({ url, authToken: authToken || undefined })

  // Created on first use, so a cold serverless start costs one round trip.
  let ready: Promise<unknown> | null = null
  const init = () =>
    (ready ??= db
      .execute(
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
      )
      .catch((e) => {
        ready = null
        throw e
      }))

  const query = async (sql: string, args: Record<string, string | number | null> | (string | number)[] = []) => {
    if (configError) throw new Error(configError)
    await init()
    return db.execute({ sql, args })
  }

  return {
    async list(): Promise<CaseSummary[]> {
      const rs = await query(`SELECT ${SUMMARY_COLUMNS} FROM cases ORDER BY episode, title`)
      return rs.rows.map(toSummary)
    },

    /** Every case in full, in library order. */
    async listFull(): Promise<StoredCase[]> {
      const rs = await query('SELECT * FROM cases ORDER BY episode, title')
      return rs.rows.map((row) => ({ summary: toSummary(row), scenario: JSON.parse(String(row.data)) }))
    },

    async count(): Promise<number> {
      const rs = await query('SELECT COUNT(*) AS n FROM cases')
      return Number(rs.rows[0].n)
    },

    async get(id: string): Promise<StoredCase | undefined> {
      const row = (await query('SELECT * FROM cases WHERE id = ?', [id])).rows[0]
      return row && { summary: toSummary(row), scenario: JSON.parse(String(row.data)) }
    },

    async exists(id: string): Promise<boolean> {
      return (await query('SELECT 1 FROM cases WHERE id = ?', [id])).rows.length > 0
    },

    /** Inserts or replaces. The scenario must already be validated. */
    async save(scenario: Scenario): Promise<{ summary: CaseSummary; created: boolean }> {
      const created = !(await this.exists(scenario.id))
      await query(
        `INSERT INTO cases (id, episode, title, tagline, setting, difficulty, level, counts, data, created_at, updated_at)
         VALUES (:id, :episode, :title, :tagline, :setting, :difficulty, :level, :counts, :data, :now, :now)
         ON CONFLICT(id) DO UPDATE SET
           episode = excluded.episode, title = excluded.title, tagline = excluded.tagline,
           setting = excluded.setting, difficulty = excluded.difficulty, level = excluded.level,
           counts = excluded.counts, data = excluded.data, updated_at = excluded.updated_at`,
        {
          id: scenario.id,
          episode: scenario.episode,
          title: scenario.title,
          tagline: scenario.tagline,
          setting: scenario.setting,
          difficulty: scenario.difficulty ?? null,
          level: resolveDifficulty(scenario),
          counts: JSON.stringify({
            documents: scenario.documents.length,
            clues: scenario.clues.length,
            envelopes: scenario.envelopes?.length ?? 0,
            suspects: scenario.suspects.length,
          }),
          data: JSON.stringify(scenario),
          now: new Date().toISOString(),
        },
      )
      return { summary: (await this.get(scenario.id))!.summary, created }
    },

    async remove(id: string): Promise<boolean> {
      return (await query('DELETE FROM cases WHERE id = ?', [id])).rowsAffected > 0
    },

    close() {
      db.close()
    },
  }
}
