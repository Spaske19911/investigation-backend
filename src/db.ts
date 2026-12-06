import type { Row } from '@libsql/client'
import type { Database } from './database.js'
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
  /** Account that added the case in the game; null for cases added with the admin key. */
  ownerId: string | null
  createdAt: string
  updatedAt: string
}

export interface StoredCase {
  summary: CaseSummary
  scenario: Scenario
}

const SUMMARY_COLUMNS = 'id, episode, title, tagline, setting, difficulty, level, counts, created_at, updated_at, (SELECT user_id FROM case_owners WHERE case_id = cases.id) AS owner_id'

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
    ownerId: row.owner_id === null || row.owner_id === undefined ? null : String(row.owner_id),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  }
}

export type CaseStore = ReturnType<typeof openCaseStore>

/** The case library, stored in the `cases` table. */
export function openCaseStore(database: Database) {
  const query = database.query

  return {
    async list(): Promise<CaseSummary[]> {
      const rs = await query(`SELECT ${SUMMARY_COLUMNS} FROM cases ORDER BY episode, title`)
      return rs.rows.map(toSummary)
    },

    /** Every case in full, in library order. */
    async listFull(): Promise<StoredCase[]> {
      const rs = await query(`SELECT ${SUMMARY_COLUMNS}, data FROM cases ORDER BY episode, title`)
      return rs.rows.map((row) => ({ summary: toSummary(row), scenario: JSON.parse(String(row.data)) }))
    },

    async count(): Promise<number> {
      const rs = await query('SELECT COUNT(*) AS n FROM cases')
      return Number(rs.rows[0].n)
    },

    async get(id: string): Promise<StoredCase | undefined> {
      const row = (await query(`SELECT ${SUMMARY_COLUMNS}, data FROM cases WHERE id = ?`, [id])).rows[0]
      return row && { summary: toSummary(row), scenario: JSON.parse(String(row.data)) }
    },

    async exists(id: string): Promise<boolean> {
      return (await query('SELECT 1 FROM cases WHERE id = ?', [id])).rows.length > 0
    },

    /** The account that added the case, null if none (admin), undefined if there is no such case. */
    async owner(id: string): Promise<string | null | undefined> {
      const row = (await query('SELECT (SELECT user_id FROM case_owners WHERE case_id = cases.id) AS owner_id FROM cases WHERE id = ?', [id])).rows[0]
      return row ? (row.owner_id === null ? null : String(row.owner_id)) : undefined
    },

    /** Inserts or replaces. The scenario must already be validated. `ownerId` is recorded for a new case only. */
    async save(scenario: Scenario, ownerId?: string): Promise<{ summary: CaseSummary; created: boolean }> {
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
      if (created && ownerId) await query('INSERT OR REPLACE INTO case_owners (case_id, user_id) VALUES (?, ?)', [scenario.id, ownerId])
      return { summary: (await this.get(scenario.id))!.summary, created }
    },

    async remove(id: string): Promise<boolean> {
      await query('DELETE FROM case_owners WHERE case_id = ?', [id])
      return (await query('DELETE FROM cases WHERE id = ?', [id])).rowsAffected > 0
    },
  }
}
