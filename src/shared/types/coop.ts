// Copied from the frontend (src/types/coop.ts) by `npm run sync:shared`. Do not edit here.
import type { Connection } from './game.js'
import type { ClueId, CoopRoleId, DocumentId, EnvelopeId, QuestionId, RuleId, ScenarioId } from './scenario.js'

/**
 * Co-op rooms: 2–4 players share one evidence board, but each reads only the
 * files their investigator role holds. The server keeps the room's state and
 * applies every change (engine/coop.ts); players only ever see it filtered.
 */

export type RoomStatus = 'lobby' | 'playing' | 'solved' | 'failed'

export interface RoomPlayer {
  /** The player's account id. */
  id: string
  name: string
  /** Empty until the host starts the investigation. */
  roles: CoopRoleId[]
  joinedAt: number
}

/** A card on the shared board. Its id is the clue's id when the pin matched one, otherwise "note_…". */
export interface RoomCard {
  id: ClueId
  excerpt: string
  sourceDocumentId: DocumentId
  /** "<documentId>:<block>" of the block it was pinned from. */
  blockKey?: string
  x: number
  y: number
  rotation: number
  z: number
  pinnedBy: string
}

export type RoomEventKind = 'join' | 'leave' | 'start' | 'pin' | 'insight' | 'envelope' | 'report' | 'solved' | 'failed'

/** One line of the room's activity feed (players see it as toasts). */
export interface RoomEvent {
  seq: number
  at: number
  kind: RoomEventKind
  /** Who did it (null: the room itself). */
  by: string | null
  title: string
  message?: string
  ruleId?: RuleId
  envelopeIds?: EnvelopeId[]
  via?: 'rule' | 'passcode'
  conspiracy?: boolean
}

export interface ReportOutcome {
  at: number
  correct: number
  total: number
  solved: boolean
}

export interface RoomState {
  code: string
  caseId: ScenarioId
  caseTitle: string
  episode: number
  status: RoomStatus
  hostId: string
  players: RoomPlayer[]
  createdAt: number
  startedAt: number | null
  endedAt: number | null

  cards: Record<ClueId, RoomCard>
  order: ClueId[]
  connections: Connection[]
  unlockedEnvelopeIds: EnvelopeId[]
  triggeredRuleIds: RuleId[]
  hintsUsed: EnvelopeId[]

  /** The shared draft of the closing report. */
  answers: Record<QuestionId, string>
  /** Players who signed the current draft; any change to an answer clears it. */
  signedOff: string[]
  attempts: number
  strikes: number
  lockedUntil: number
  lastReport: ReportOutcome | null

  events: RoomEvent[]
  seq: number
}

/** What a player may do to the room (POST /api/rooms/:code/action). */
export type RoomAction =
  /** `text`: the whole block clicked (paragraph, note, line, row or field). The server decides clue(s) or note. */
  | { type: 'PIN_TEXT'; documentId: DocumentId; text: string; x: number; y: number; blockKey?: string }
  | { type: 'MOVE_CARDS'; moves: { id: ClueId; x: number; y: number }[] }
  | { type: 'REMOVE_CARD'; id: ClueId }
  | { type: 'CONNECT'; a: ClueId; b: ClueId }
  | { type: 'DISCONNECT'; connectionId: string }
  | { type: 'UNLOCK_ENVELOPE'; envelopeId: EnvelopeId; code: string }
  | { type: 'REVEAL_HINT'; envelopeId: EnvelopeId }
  | { type: 'UPDATE_DEDUCTION'; questionId: QuestionId; value: string }
  | { type: 'SIGN_OFF_DEDUCTION'; signed: boolean }

export type ActionResult =
  | { ok: true; outcome?: 'added' | 'duplicate' | 'opened' | 'wrong-code' | 'signed' | 'filed'; cardId?: ClueId }
  | { ok: false; error: string; status?: number }

/** How a player sees one document of the case. */
export interface DocumentAccess {
  /** The player holds the file and it is not sealed: its text is included. */
  readable: boolean
  /** Roles that hold it. */
  roles: CoopRoleId[]
  /** Names of the players holding it. */
  heldBy: string[]
}

/** A line in the room's chat. Ids grow across all rooms, so "everything after id N" is one query. */
export interface ChatMessage {
  id: number
  /** The sender's account id. */
  by: string
  /** The sender's name when they wrote it (kept if they later leave). */
  name: string
  text: string
  at: number
}
