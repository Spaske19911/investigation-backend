// Copied from the frontend (src/types/game.ts) by `npm run sync:shared`. Do not edit here.
import type { ClueCategory, ClueId, DocumentId, EnvelopeId, QuestionId, RuleId, Scenario } from './scenario.js'

/** Runtime / persisted player state (as opposed to authored scenario data). */

export interface Point {
  x: number
  y: number
}

export interface Viewport {
  x: number
  y: number
  zoom: number
}

export interface Size {
  width: number
  height: number
}

export interface BoardCard {
  /** Card id: the clue's id when the pin matched a clue, otherwise "note_…". */
  clueId: ClueId
  /** The text the player pinned (older saves may lack it: the clue's label is shown). */
  excerpt?: string
  /** Document the text was pinned from. */
  sourceDocumentId?: DocumentId
  /** "<documentId>:<block>" of the block it was pinned from (see pinSegments); marks that block as pinned. */
  blockKey?: string
  /** Top-left corner in board (world) coordinates. */
  x: number
  y: number
  rotation: number
  z: number
  /** Co-op: the player who pinned it. */
  pinnedBy?: string
}

export interface Connection {
  id: string
  from: ClueId
  to: ClueId
}

/** Everything the player has done in one scenario. Persisted per scenario id. */
export interface CaseProgress {
  cards: Record<ClueId, BoardCard>
  extractionOrder: ClueId[]
  connections: Connection[]
  unlockedEnvelopeIds: EnvelopeId[]
  triggeredRuleIds: RuleId[]
  readDocumentIds: DocumentId[]
  deductionAnswers: Record<QuestionId, string>
  /** Complete reports submitted. */
  attempts: number
  /** Wrong reports submitted. */
  strikes: number
  /** Epoch ms until which the closing report can't be submitted (review penalty). */
  lockedUntil: number
  solved: boolean
  /** The player gave up and viewed the solution. */
  revealed: boolean
  /** Player's own sticky notes on pinned cards. */
  cardNotes: Record<ClueId, string>
  briefingSeen: boolean
  viewport: Viewport
  /** Time spent on the case (ms), counted only while it is open and the player is active. */
  elapsedMs: number
  /** Final time when the case was solved; null until then. */
  solvedMs: number | null
  /** Envelopes whose hint (or passcode hint) the player chose to read. */
  hintsUsed: EnvelopeId[]
}

export type WorkspaceView = 'desk' | 'split' | 'board'

export type DeskSelection = { kind: 'document'; id: DocumentId } | { kind: 'envelope'; id: EnvelopeId }

export type ToastTone = 'clue' | 'info' | 'warning' | 'insight' | 'conspiracy'

export interface Toast {
  id: string
  tone: ToastTone
  title: string
  message?: string
}

export type ExtractResult = 'added' | 'duplicate' | 'unknown'

export interface EnvelopeReveal {
  via: 'rule' | 'passcode'
  ruleId?: RuleId
  envelopeIds: EnvelopeId[]
}

/** Session-only corkboard filter. */
export interface BoardFilter {
  query: string
  /** Empty = all categories. */
  categories: ClueCategory[]
}

/** Where a case in the library came from. */
/** server = stored on the case server (VITE_API_URL), shared by every device. */
export type CaseOrigin = 'builtin' | 'file' | 'server' | 'imported'

export interface LibraryEntry {
  scenario: Scenario
  origin: CaseOrigin
  addedAt?: number
  /** Online cases: the player who uploaded it (null = added with the admin key). */
  ownerId?: string | null
}
