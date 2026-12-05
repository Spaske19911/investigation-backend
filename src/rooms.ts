import type { Database } from './database.js'
import type { ChatMessage, RoomState } from './shared/types/coop.js'
import type { Scenario } from './shared/types/scenario.js'

/** Rooms untouched for this long are deleted when a new room opens. */
export const ROOM_TTL_MS = 48 * 3_600_000
/** Presence is written at most this often per player (polling stays read-only in between). */
const PRESENCE_EVERY_MS = 10_000
/** A first poll gets this many of the latest messages; later polls get what is new, up to this many. */
export const CHAT_PAGE = 100

export type RoomStore = ReturnType<typeof openRoomStore>

export interface StoredRoom {
  state: RoomState
  version: number
  scenario: Scenario
}

/** Co-op rooms. Every change is a compare-and-swap on `version`, so two players can't overwrite each other. */
export function openRoomStore(database: Database) {
  const query = database.query
  // Parsed cases per room (a warm serverless instance skips re-parsing a big case on every action).
  const cases = new Map<string, Scenario>()

  const scenarioFor = (code: string, raw: unknown) => {
    let scenario = cases.get(code)
    if (!scenario) {
      scenario = JSON.parse(String(raw)) as Scenario
      if (cases.size > 50) cases.clear()
      cases.set(code, scenario)
    }
    return scenario
  }

  return {
    /** False if the code is taken. */
    async create(state: RoomState, scenario: Scenario, now: number): Promise<boolean> {
      await query('DELETE FROM room_presence WHERE code IN (SELECT code FROM rooms WHERE updated_at < ?)', [now - ROOM_TTL_MS])
      await query('DELETE FROM room_messages WHERE code IN (SELECT code FROM rooms WHERE updated_at < ?)', [now - ROOM_TTL_MS])
      await query('DELETE FROM rooms WHERE updated_at < ?', [now - ROOM_TTL_MS])
      const rs = await query(
        'INSERT INTO rooms (code, scenario, state, version, updated_at) VALUES (?, ?, ?, 1, ?) ON CONFLICT DO NOTHING',
        [state.code, JSON.stringify(scenario), JSON.stringify(state), now],
      )
      return rs.rowsAffected > 0
    },

    async get(code: string): Promise<StoredRoom | undefined> {
      const row = (await query('SELECT scenario, state, version FROM rooms WHERE code = ?', [code])).rows[0]
      return row && { state: JSON.parse(String(row.state)), version: Number(row.version), scenario: scenarioFor(code, row.scenario) }
    },

    /**
     * The room's version, whether `playerId` is in it, and the state only if
     * the version differs from `known` (so an unchanged room costs one small read).
     */
    async poll(code: string, playerId: string, known: number): Promise<{ version: number; member: boolean; state?: RoomState } | undefined> {
      const row = (
        await query(
          `SELECT version,
                  EXISTS (SELECT 1 FROM json_each(rooms.state, '$.players') WHERE json_extract(value, '$.id') = ?) AS member,
                  CASE WHEN version = ? THEN NULL ELSE state END AS state
           FROM rooms WHERE code = ?`,
          [playerId, known, code],
        )
      ).rows[0]
      if (!row) return undefined
      return { version: Number(row.version), member: Boolean(Number(row.member)), ...(row.state ? { state: JSON.parse(String(row.state)) } : {}) }
    },

    /** Saves if nobody changed the room since `version` was read. */
    async update(code: string, version: number, state: RoomState, now: number): Promise<boolean> {
      const rs = await query('UPDATE rooms SET state = ?, version = version + 1, updated_at = ? WHERE code = ? AND version = ?', [
        JSON.stringify(state),
        now,
        code,
        version,
      ])
      return rs.rowsAffected > 0
    },

    async touch(code: string, playerId: string, now: number): Promise<void> {
      await query(
        `INSERT INTO room_presence (code, player_id, last_seen) VALUES (?, ?, ?)
         ON CONFLICT(code, player_id) DO UPDATE SET last_seen = excluded.last_seen
         WHERE room_presence.last_seen < ?`,
        [code, playerId, now, now - PRESENCE_EVERY_MS],
      )
    },

    /** The player's name in the room; null if they aren't in it, undefined if there is no such room. */
    async seat(code: string, playerId: string): Promise<string | null | undefined> {
      const row = (
        await query(
          `SELECT (SELECT json_extract(value, '$.name') FROM json_each(rooms.state, '$.players')
                   WHERE json_extract(value, '$.id') = ?) AS name
           FROM rooms WHERE code = ?`,
          [playerId, code],
        )
      ).rows[0]
      if (!row) return undefined
      return row.name === null ? null : String(row.name)
    },

    async say(code: string, playerId: string, name: string, text: string, at: number): Promise<ChatMessage> {
      const rs = await query('INSERT INTO room_messages (code, player_id, name, text, at) VALUES (?, ?, ?, ?, ?)', [code, playerId, name, text, at])
      return { id: Number(rs.lastInsertRowid), by: playerId, name, text, at }
    },

    /** Messages after id `after`, oldest first; with `after` 0, the latest page. */
    async messages(code: string, after: number): Promise<ChatMessage[]> {
      const rs =
        after > 0
          ? await query('SELECT id, player_id, name, text, at FROM room_messages WHERE code = ? AND id > ? ORDER BY id LIMIT ?', [code, after, CHAT_PAGE])
          : await query('SELECT id, player_id, name, text, at FROM room_messages WHERE code = ? ORDER BY id DESC LIMIT ?', [code, CHAT_PAGE])
      const list = rs.rows.map((r) => ({ id: Number(r.id), by: String(r.player_id), name: String(r.name), text: String(r.text), at: Number(r.at) }))
      return after > 0 ? list : list.reverse()
    },

    async presence(code: string): Promise<Record<string, number>> {
      const rs = await query('SELECT player_id, last_seen FROM room_presence WHERE code = ?', [code])
      return Object.fromEntries(rs.rows.map((r) => [String(r.player_id), Number(r.last_seen)]))
    },
  }
}
