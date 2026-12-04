import { createHash, randomBytes, randomUUID } from 'node:crypto'
import type { Database } from './database.js'

export interface User {
  id: string
  email: string
  createdAt: string
}

export interface ProgressEntry {
  /** The game's progress object for one case, stored as-is. */
  data: unknown
  /** Client time (epoch ms) of the change; the newer copy wins when devices sync. */
  updatedAt: number
}

/** How long a login lasts. */
export const SESSION_DAYS = 30

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex')

export type AccountStore = ReturnType<typeof openAccountStore>

/** Users, login sessions and per-case progress. */
export function openAccountStore(database: Database) {
  const query = database.query

  const toUser = (row: Record<string, unknown>): User => ({
    id: String(row.id),
    email: String(row.email),
    createdAt: String(row.created_at),
  })

  return {
    /** Returns null when the email is taken. `email` must already be normalised. */
    async createUser(email: string, passwordHash: string): Promise<User | null> {
      const user = { id: randomUUID(), email, createdAt: new Date().toISOString() }
      try {
        await query('INSERT INTO users (id, email, password_hash, created_at) VALUES (?, ?, ?, ?)', [
          user.id,
          user.email,
          passwordHash,
          user.createdAt,
        ])
      } catch (e) {
        if (/UNIQUE/i.test(String((e as Error).message))) return null
        throw e
      }
      return user
    },

    async findUserByEmail(email: string): Promise<(User & { passwordHash: string }) | undefined> {
      const row = (await query('SELECT * FROM users WHERE email = ?', [email])).rows[0]
      return row && { ...toUser(row), passwordHash: String(row.password_hash) }
    },

    /** Starts a session; returns the token the client keeps (only its hash is stored). */
    async createSession(userId: string): Promise<{ token: string; expiresAt: string }> {
      const token = randomBytes(32).toString('base64url')
      const now = new Date()
      const expiresAt = new Date(now.getTime() + SESSION_DAYS * 86_400_000).toISOString()
      await query('INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)', [
        sha256(token),
        userId,
        now.toISOString(),
        expiresAt,
      ])
      return { token, expiresAt }
    },

    /** The user a session token belongs to, if it exists and hasn't expired. */
    async userForToken(token: string): Promise<User | undefined> {
      const row = (
        await query(
          `SELECT users.* FROM sessions JOIN users ON users.id = sessions.user_id
           WHERE sessions.token_hash = ? AND sessions.expires_at > ?`,
          [sha256(token), new Date().toISOString()],
        )
      ).rows[0]
      return row && toUser(row)
    },

    async deleteSession(token: string): Promise<void> {
      await query('DELETE FROM sessions WHERE token_hash = ? OR expires_at <= ?', [sha256(token), new Date().toISOString()])
    },

    async getProgress(userId: string): Promise<Record<string, ProgressEntry>> {
      const rs = await query('SELECT scenario_id, data, updated_at FROM progress WHERE user_id = ?', [userId])
      return Object.fromEntries(
        rs.rows.map((row) => [String(row.scenario_id), { data: JSON.parse(String(row.data)), updatedAt: Number(row.updated_at) }]),
      )
    },

    /** Saves unless the stored copy is newer; returns what is stored afterwards. */
    async putProgress(userId: string, scenarioId: string, entry: ProgressEntry): Promise<{ saved: boolean; updatedAt: number }> {
      const rs = await query(
        `INSERT INTO progress (user_id, scenario_id, data, updated_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(user_id, scenario_id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at
         WHERE excluded.updated_at >= progress.updated_at`,
        [userId, scenarioId, JSON.stringify(entry.data), entry.updatedAt],
      )
      if (rs.rowsAffected > 0) return { saved: true, updatedAt: entry.updatedAt }
      const row = (await query('SELECT updated_at FROM progress WHERE user_id = ? AND scenario_id = ?', [userId, scenarioId])).rows[0]
      return { saved: false, updatedAt: Number(row?.updated_at ?? 0) }
    },

    /** Records the first solve only; returns false if the player had already solved this case. */
    async recordSolve(userId: string, scenarioId: string, elapsedMs: number): Promise<boolean> {
      const rs = await query(
        'INSERT INTO solves (user_id, scenario_id, elapsed_ms, solved_at) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING',
        [userId, scenarioId, Math.round(elapsedMs), new Date().toISOString()],
      )
      return rs.rowsAffected > 0
    },

    /** Fastest first-solves of a case, plus the given player's own entry (even outside the top). */
    async leaderboard(scenarioId: string, limit: number, userId?: string) {
      const rs = await query(
        `SELECT solves.user_id, users.email, solves.elapsed_ms, solves.solved_at,
                RANK() OVER (ORDER BY solves.elapsed_ms) AS rank
         FROM solves JOIN users ON users.id = solves.user_id
         WHERE solves.scenario_id = ?
         ORDER BY solves.elapsed_ms, solves.solved_at`,
        [scenarioId],
      )
      const rows = rs.rows.map((row) => ({
        rank: Number(row.rank),
        userId: String(row.user_id),
        email: String(row.email),
        elapsedMs: Number(row.elapsed_ms),
        solvedAt: String(row.solved_at),
      }))
      return { total: rows.length, top: rows.slice(0, limit), mine: userId ? rows.find((r) => r.userId === userId) : undefined }
    },

    async deleteProgress(userId: string, scenarioId: string): Promise<void> {
      await query('DELETE FROM progress WHERE user_id = ? AND scenario_id = ?', [userId, scenarioId])
    },
  }
}
