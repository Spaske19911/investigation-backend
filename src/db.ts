import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { resolveDifficulty } from './shared/engine/difficulty'
import type { Scenario } from './shared/types/scenario'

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

interface Row {
  id: string
  episode: number
  title: string
  tagline: string
  setting: string
  difficulty: number | null
  level: number
  counts: string
  data: string
  created_at: string
  updated_at: string
}

const SUMMARY_COLUMNS = 'id, episode, title, tagline, setting, difficulty, level, counts, created_at, updated_at'

function toSummary(row: Omit<Row, 'data'>): CaseSummary {
  return {
    id: row.id,
    episode: row.episode,
    title: row.title,
    tagline: row.tagline,
    setting: row.setting,
    difficulty: row.difficulty,
    level: row.level,
    counts: JSON.parse(row.counts),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

export type CaseStore = ReturnType<typeof openCaseStore>

/** Opens (and creates if needed) the SQLite case store. Pass ":memory:" for tests. */
export function openCaseStore(path: string) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true })
  const db = new DatabaseSync(path)
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS cases (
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
    );
  `)

  const listStmt = db.prepare(`SELECT ${SUMMARY_COLUMNS} FROM cases ORDER BY episode, title`)
  const getStmt = db.prepare(`SELECT * FROM cases WHERE id = ?`)
  const existsStmt = db.prepare(`SELECT 1 FROM cases WHERE id = ?`)
  const deleteStmt = db.prepare(`DELETE FROM cases WHERE id = ?`)
  const upsertStmt = db.prepare(`
    INSERT INTO cases (id, episode, title, tagline, setting, difficulty, level, counts, data, created_at, updated_at)
    VALUES (:id, :episode, :title, :tagline, :setting, :difficulty, :level, :counts, :data, :now, :now)
    ON CONFLICT(id) DO UPDATE SET
      episode = excluded.episode, title = excluded.title, tagline = excluded.tagline,
      setting = excluded.setting, difficulty = excluded.difficulty, level = excluded.level,
      counts = excluded.counts, data = excluded.data, updated_at = excluded.updated_at
  `)

  return {
    list(): CaseSummary[] {
      return (listStmt.all() as unknown as Omit<Row, 'data'>[]).map(toSummary)
    },

    get(id: string): StoredCase | undefined {
      const row = getStmt.get(id) as unknown as Row | undefined
      return row && { summary: toSummary(row), scenario: JSON.parse(row.data) }
    },

    exists(id: string): boolean {
      return existsStmt.get(id) !== undefined
    },

    /** Inserts or replaces. The scenario must already be validated. */
    save(scenario: Scenario): { summary: CaseSummary; created: boolean } {
      const created = !this.exists(scenario.id)
      upsertStmt.run({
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
      })
      return { summary: this.get(scenario.id)!.summary, created }
    },

    remove(id: string): boolean {
      return Number(deleteStmt.run(id).changes) > 0
    },

    close() {
      db.close()
    },
  }
}
