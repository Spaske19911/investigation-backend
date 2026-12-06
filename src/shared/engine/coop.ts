// Copied from the frontend (src/engine/coop.ts) by `npm run sync:shared`. Do not edit here.
import type { Connection } from '../types/game.js'
import type { ActionResult, DocumentAccess, RoomAction, RoomEvent, RoomPlayer, RoomState } from '../types/coop.js'
import { COOP_ROLE_IDS, type CoopRoleId, type DocumentId, type DocumentKind, type Scenario } from '../types/scenario.js'
import { evaluateDeduction, findRoleConflicts, penaltySeconds } from './deduction.js'
import { rotationFor } from './layout.js'
import { codeMatches } from './passcode.js'
import { blockPins, foldText } from './richText.js'
import { envelopesUnlockedBy, findNewlyTriggeredRules, pairKey } from './rules.js'

/**
 * Co-op rules, shared by the game and the server. The server runs every
 * change through `applyRoomAction`, so a player's browser can't open what
 * its role may not read or skip the rules.
 */

export const MIN_PLAYERS = 2
export const MAX_PLAYERS = 4
/** A player not heard from for this long is offline (their sign-off isn't awaited). */
export const ONLINE_MS = 45_000
const MAX_EVENTS = 60
const MAX_EXCERPT = 280
const clip = (text: string) => (text.length > MAX_EXCERPT ? `${text.slice(0, MAX_EXCERPT - 1).trimEnd()}…` : text)
const MAX_CARDS = 200

/** Longest chat message, in characters. */
export const CHAT_MAX_LENGTH = 500

export const ROLE_INFO: Record<CoopRoleId, { name: string; holds: string }> = {
  'field-detective': { name: 'Field Detective', holds: 'Police and scene reports' },
  interrogator: { name: 'Interrogator', holds: 'Interviews and statements' },
  'tech-analyst': { name: 'Digital Forensics Analyst', holds: 'Phone records, logs and receipts' },
  'forensic-med': { name: 'Medical Examiner', holds: 'Forensic reports, letters and personal papers' },
}

const KIND_ROLE: Record<DocumentKind, CoopRoleId> = {
  'police-report': 'field-detective',
  transcript: 'interrogator',
  'phone-log': 'tech-analyst',
  receipt: 'tech-analyst',
  forensic: 'forensic-med',
  letter: 'forensic-med',
}

/**
 * Which role holds each document: the document's own "role", else by kind.
 * A role left with no starting file takes one from the role holding the most,
 * so nobody sits idle in Act 1.
 */
export function documentRoles(scenario: Scenario): Map<DocumentId, CoopRoleId> {
  const roles = new Map(scenario.documents.map((d) => [d.id, d.role ?? KIND_ROLE[d.kind]]))
  const starting = scenario.documents.filter((d) => !d.envelopeId)
  for (const needy of COOP_ROLE_IDS) {
    if (starting.some((d) => roles.get(d.id) === needy)) continue
    const counts = COOP_ROLE_IDS.map((r) => ({ r, docs: starting.filter((d) => roles.get(d.id) === r && !d.role) }))
    const donor = counts.sort((a, b) => b.docs.length - a.docs.length)[0]
    if (donor && donor.docs.length >= 2) roles.set(donor.docs[donor.docs.length - 1].id, needy)
  }
  return roles
}

/** Roles per player by room size: 4 = one each, 3 = the last player takes two, 2 = two each. */
export function roleSplit(players: number): CoopRoleId[][] {
  if (players <= 1) return [[...COOP_ROLE_IDS]]
  if (players === 2) return [['field-detective', 'forensic-med'], ['interrogator', 'tech-analyst']]
  if (players === 3) return [['field-detective'], ['interrogator'], ['tech-analyst', 'forensic-med']]
  return COOP_ROLE_IDS.map((r) => [r])
}

/* ------------------------------------------------------------------ */
/* Room lifecycle                                                      */
/* ------------------------------------------------------------------ */

export function createRoomState(code: string, scenario: Scenario, host: { id: string; name: string }, now: number): RoomState {
  return {
    code,
    caseId: scenario.id,
    caseTitle: scenario.title,
    episode: scenario.episode,
    status: 'lobby',
    hostId: host.id,
    players: [{ id: host.id, name: host.name, roles: [], joinedAt: now }],
    createdAt: now,
    startedAt: null,
    endedAt: null,
    cards: {},
    order: [],
    connections: [],
    unlockedEnvelopeIds: [],
    triggeredRuleIds: [],
    hintsUsed: [],
    answers: {},
    signedOff: [],
    attempts: 0,
    strikes: 0,
    lockedUntil: 0,
    lastReport: null,
    events: [],
    seq: 0,
  }
}

function addEvent(state: RoomState, event: Omit<RoomEvent, 'seq'>): RoomState {
  const seq = state.seq + 1
  return { ...state, seq, events: [...state.events, { ...event, seq }].slice(-MAX_EVENTS) }
}

export const findPlayer = (state: RoomState, id: string) => state.players.find((p) => p.id === id)

type Step = { state: RoomState } | { error: string; status: number }

/** Joins the lobby, or rejoins a room the player is already in (any status). */
export function joinRoom(state: RoomState, player: { id: string; name: string }, now: number): Step {
  const existing = findPlayer(state, player.id)
  if (existing) {
    if (existing.name === player.name) return { state }
    return { state: { ...state, players: state.players.map((p) => (p.id === player.id ? { ...p, name: player.name } : p)) } }
  }
  if (state.status !== 'lobby') return { error: 'This investigation has already started.', status: 409 }
  if (state.players.length >= MAX_PLAYERS) return { error: `The room is full (${MAX_PLAYERS} players).`, status: 409 }
  const next = { ...state, players: [...state.players, { id: player.id, name: player.name, roles: [], joinedAt: now }] }
  return { state: addEvent(next, { at: now, kind: 'join', by: player.id, title: `${player.name} joined the room` }) }
}

/** Leaving the lobby frees the seat (the next player becomes host). Mid-case, the player's files stay with their role. */
export function leaveRoom(state: RoomState, playerId: string, now: number): RoomState {
  const player = findPlayer(state, playerId)
  if (!player || state.status !== 'lobby') return state
  const players = state.players.filter((p) => p.id !== playerId)
  const hostId = state.hostId === playerId ? (players[0]?.id ?? state.hostId) : state.hostId
  return addEvent({ ...state, players, hostId }, { at: now, kind: 'leave', by: playerId, title: `${player.name} left the room` })
}

/** The host starts: roles are dealt by join order. */
export function startRoom(state: RoomState, playerId: string, now: number): Step {
  if (state.hostId !== playerId) return { error: 'Only the host can start the investigation.', status: 403 }
  if (state.status !== 'lobby') return { error: 'The investigation has already started.', status: 409 }
  if (state.players.length < MIN_PLAYERS) return { error: `At least ${MIN_PLAYERS} players are needed.`, status: 409 }
  const split = roleSplit(state.players.length)
  const players: RoomPlayer[] = state.players.map((p, i) => ({ ...p, roles: split[i] }))
  return {
    state: addEvent({ ...state, players, status: 'playing', startedAt: now }, { at: now, kind: 'start', by: playerId, title: 'The investigation has begun' }),
  }
}

/* ------------------------------------------------------------------ */
/* What a player may read                                              */
/* ------------------------------------------------------------------ */

const isOver = (state: RoomState) => state.status === 'solved' || state.status === 'failed'

export function documentAccess(scenario: Scenario, state: RoomState, playerId: string): Record<DocumentId, DocumentAccess> {
  const roles = documentRoles(scenario)
  const mine = new Set(findPlayer(state, playerId)?.roles ?? [])
  const out: Record<DocumentId, DocumentAccess> = {}
  for (const doc of scenario.documents) {
    const role = roles.get(doc.id)!
    const sealed = Boolean(doc.envelopeId && !state.unlockedEnvelopeIds.includes(doc.envelopeId))
    out[doc.id] = {
      readable: isOver(state) || (!sealed && mine.has(role)),
      roles: [role],
      heldBy: state.players.filter((p) => p.roles.includes(role)).map((p) => p.name),
    }
  }
  return out
}

/**
 * The case as one player may see it. During play the answers, the clue list,
 * locked codes, unfired rules and other roles' files are removed; once the
 * case is over everyone gets the whole file (for the solution page).
 */
export function caseForPlayer(scenario: Scenario, state: RoomState, playerId: string): { scenario: Scenario; access: Record<DocumentId, DocumentAccess> } {
  const access = documentAccess(scenario, state, playerId)
  if (isOver(state)) return { scenario, access }
  const unlocked = new Set(state.unlockedEnvelopeIds)
  const filtered: Scenario = {
    ...scenario,
    suspects: scenario.suspects.map(({ involvement: _hidden, ...s }) => s),
    documents: scenario.documents.map((d) => (access[d.id].readable ? d : { ...d, blocks: [] })),
    // No clues: the server decides whether a pin is a clue or a note, so the browser can't tell which blocks matter.
    clues: [],
    envelopes: scenario.envelopes.map((e) => ({
      ...e,
      revealText: unlocked.has(e.id) ? e.revealText : '',
      passcode: e.passcode && { prompt: e.passcode.prompt, code: '', hint: e.passcode.hint },
    })),
    rules: scenario.rules.filter((r) => state.triggeredRuleIds.includes(r.id)),
    deduction: { ...scenario.deduction, questions: scenario.deduction.questions.map((q) => ({ ...q, correctAnswerIds: [] })) },
    solution: { headline: '', summary: [] },
  }
  return { scenario: filtered, access }
}

/* ------------------------------------------------------------------ */
/* Actions                                                             */
/* ------------------------------------------------------------------ */

const str = (v: unknown, max: number) => (typeof v === 'string' && v.length > 0 && v.length <= max ? v : null)
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? Math.max(-1e6, Math.min(1e6, v)) : null)

/** Checks an action sent by a browser; null if it is malformed. */
export function parseRoomAction(raw: unknown): RoomAction | null {
  if (!raw || typeof raw !== 'object') return null
  const a = raw as Record<string, unknown>
  switch (a.type) {
    case 'PIN_TEXT': {
      const documentId = str(a.documentId, 100)
      const text = str(a.text, 5000)
      const x = num(a.x)
      const y = num(a.y)
      const blockKey = a.blockKey === undefined ? undefined : str(a.blockKey, 200)
      if (blockKey === null) return null
      return documentId && text && x !== null && y !== null ? { type: a.type, documentId, text, x, y, ...(blockKey ? { blockKey } : {}) } : null
    }
    case 'MOVE_CARDS': {
      if (!Array.isArray(a.moves) || a.moves.length === 0 || a.moves.length > MAX_CARDS) return null
      const moves = a.moves.map((m: Record<string, unknown>) => ({ id: str(m?.id, 100), x: num(m?.x), y: num(m?.y) }))
      if (moves.some((m) => !m.id || m.x === null || m.y === null)) return null
      return { type: a.type, moves: moves as { id: string; x: number; y: number }[] }
    }
    case 'REMOVE_CARD': {
      const id = str(a.id, 100)
      return id ? { type: a.type, id } : null
    }
    case 'CONNECT': {
      const x = str(a.a, 100)
      const y = str(a.b, 100)
      return x && y ? { type: a.type, a: x, b: y } : null
    }
    case 'DISCONNECT': {
      const connectionId = str(a.connectionId, 100)
      return connectionId ? { type: a.type, connectionId } : null
    }
    case 'UNLOCK_ENVELOPE': {
      const envelopeId = str(a.envelopeId, 100)
      const code = str(a.code, 100)
      return envelopeId && code ? { type: a.type, envelopeId, code } : null
    }
    case 'REVEAL_HINT': {
      const envelopeId = str(a.envelopeId, 100)
      return envelopeId ? { type: a.type, envelopeId } : null
    }
    case 'UPDATE_DEDUCTION': {
      const questionId = str(a.questionId, 100)
      const value = typeof a.value === 'string' && a.value.length <= 100 ? a.value : null
      return questionId && value !== null ? { type: a.type, questionId, value } : null
    }
    case 'SIGN_OFF_DEDUCTION':
      return typeof a.signed === 'boolean' ? { type: a.type, signed: a.signed } : null
    default:
      return null
  }
}

export interface ActionContext {
  now: number
  /** Ids of players seen recently (always includes the acting player). */
  online: string[]
  /** New ids for strings and note cards (the server passes random ones). */
  newId: (prefix: string) => string
}

const short = (text: string, max = 90) => (text.length > max ? `${text.slice(0, max - 1)}…` : text)
const fail = (state: RoomState, error: string, status = 409) => ({ state, result: { ok: false as const, error, status } })

/** Applies one player's action. Pure: returns the next state (or the same one) and what happened. */
export function applyRoomAction(
  state: RoomState,
  scenario: Scenario,
  playerId: string,
  action: RoomAction,
  ctx: ActionContext,
): { state: RoomState; result: ActionResult } {
  const player = findPlayer(state, playerId)
  if (!player) return fail(state, 'You are not in this room.', 403)
  if (state.status !== 'playing') return fail(state, state.status === 'lobby' ? 'The investigation has not started yet.' : 'This case is closed.')
  const { now } = ctx

  switch (action.type) {
    case 'PIN_TEXT': {
      const access = documentAccess(scenario, state, playerId)[action.documentId]
      if (!access?.readable) return fail(state, 'That file is not in your hands.', 403)
      const text = action.text.replace(/\s+/g, ' ').trim()
      if (!text) return fail(state, 'Nothing to pin.', 400)
      const blockKey = action.blockKey?.startsWith(`${action.documentId}:`) ? action.blockKey : undefined
      const cards = Object.values(state.cards)
      const sameBlock = blockKey ? cards.find((c) => c.blockKey === blockKey) : undefined
      if (sameBlock) return { state, result: { ok: true, outcome: 'duplicate', cardId: sameBlock.id } }
      // One card per clue the block holds that isn't on the board yet; otherwise a plain card
      // (no clue, or its clue was pinned from another block). Every block can be pinned once.
      const pins = blockPins(scenario.clues, action.documentId, text).map((p) => ({ ...p, excerpt: clip(p.excerpt) }))
      const fresh = pins.filter((p) => !state.cards[p.clueId])
      const excerpt = clip(text)
      if (!blockKey && fresh.length === 0) {
        // Old clients without block keys: dedupe by clue, then by text.
        if (pins.length > 0) return { state, result: { ok: true, outcome: 'duplicate', cardId: pins[0].clueId } }
        const twin = cards.find((c) => c.sourceDocumentId === action.documentId && foldText(c.excerpt) === foldText(excerpt))
        if (twin) return { state, result: { ok: true, outcome: 'duplicate', cardId: twin.id } }
      }
      const list = fresh.length ? fresh : [{ clueId: ctx.newId('note_'), excerpt }]
      if (state.order.length + list.length > MAX_CARDS) return fail(state, 'The board is full.')
      let z = cards.reduce((m, c) => Math.max(m, c.z), 0)
      const added = Object.fromEntries(
        list.map((p, i) => [
          p.clueId,
          {
            id: p.clueId,
            excerpt: p.excerpt,
            sourceDocumentId: action.documentId,
            ...(blockKey ? { blockKey } : {}),
            x: action.x + i * 36,
            y: action.y + i * 36,
            rotation: rotationFor(p.clueId),
            z: ++z,
            pinnedBy: playerId,
          },
        ]),
      )
      const next = { ...state, cards: { ...state.cards, ...added }, order: [...state.order, ...list.map((p) => p.clueId)] }
      // Same message for clues and notes: the feed must not reveal which pins matter.
      return {
        state: addEvent(next, { at: now, kind: 'pin', by: playerId, title: `${player.name} pinned a card`, message: short(excerpt) }),
        result: { ok: true, outcome: 'added', cardId: list[0].clueId },
      }
    }

    case 'MOVE_CARDS': {
      const cards = { ...state.cards }
      let top = Object.values(cards).reduce((m, c) => Math.max(m, c.z), 0)
      let changed = false
      for (const m of action.moves) {
        const card = cards[m.id]
        if (!card) continue
        cards[m.id] = { ...card, x: m.x, y: m.y, z: action.moves.length === 1 && card.z !== top ? ++top : card.z }
        changed = true
      }
      return { state: changed ? { ...state, cards } : state, result: { ok: true } }
    }

    case 'REMOVE_CARD': {
      if (!state.cards[action.id]) return { state, result: { ok: true } }
      const { [action.id]: _gone, ...cards } = state.cards
      void _gone
      return {
        state: {
          ...state,
          cards,
          order: state.order.filter((c) => c !== action.id),
          connections: state.connections.filter((c) => c.from !== action.id && c.to !== action.id),
        },
        result: { ok: true },
      }
    }

    case 'CONNECT': {
      const { a, b } = action
      if (a === b || !state.cards[a] || !state.cards[b]) return fail(state, 'Both cards must be on the board.', 400)
      if (state.connections.some((c) => pairKey(c.from, c.to) === pairKey(a, b))) return { state, result: { ok: true, outcome: 'duplicate' } }
      const connections: Connection[] = [...state.connections, { id: ctx.newId('str-'), from: a, to: b }]
      const fired = findNewlyTriggeredRules(scenario.rules, connections, state.triggeredRuleIds)
      const codeLocked = new Set(scenario.envelopes.filter((e) => e.passcode).map((e) => e.id))
      const opened = envelopesUnlockedBy(fired, state.unlockedEnvelopeIds, codeLocked)
      let next: RoomState = {
        ...state,
        connections,
        triggeredRuleIds: [...state.triggeredRuleIds, ...fired.map((r) => r.id)],
        unlockedEnvelopeIds: [...state.unlockedEnvelopeIds, ...opened],
      }
      for (const rule of fired) {
        const unlocks = (rule.effects.unlockEnvelopeIds ?? []).filter((e) => opened.includes(e))
        next = addEvent(next, {
          at: now,
          kind: unlocks.length ? 'envelope' : 'insight',
          by: playerId,
          title: rule.title,
          message: rule.message,
          ruleId: rule.id,
          ...(unlocks.length ? { envelopeIds: unlocks, via: 'rule' as const } : {}),
          ...(rule.effects.revealTag ? { conspiracy: true } : {}),
        })
      }
      return { state: next, result: { ok: true, outcome: 'added' } }
    }

    case 'DISCONNECT':
      return { state: { ...state, connections: state.connections.filter((c) => c.id !== action.connectionId) }, result: { ok: true } }

    case 'UNLOCK_ENVELOPE': {
      const envelope = scenario.envelopes.find((e) => e.id === action.envelopeId)
      if (!envelope?.passcode) return fail(state, 'That envelope has no code lock.', 400)
      if (state.unlockedEnvelopeIds.includes(envelope.id)) return { state, result: { ok: true, outcome: 'opened' } }
      if (!codeMatches(action.code, envelope.passcode.code)) return { state, result: { ok: true, outcome: 'wrong-code' } }
      const next = { ...state, unlockedEnvelopeIds: [...state.unlockedEnvelopeIds, envelope.id] }
      return {
        state: addEvent(next, {
          at: now,
          kind: 'envelope',
          by: playerId,
          title: `${player.name} cracked the code`,
          message: `${envelope.title} · ${envelope.label} is open.`,
          envelopeIds: [envelope.id],
          via: 'passcode',
        }),
        result: { ok: true, outcome: 'opened' },
      }
    }

    case 'REVEAL_HINT':
      if (!scenario.envelopes.some((e) => e.id === action.envelopeId) || state.hintsUsed.includes(action.envelopeId)) return { state, result: { ok: true } }
      return { state: { ...state, hintsUsed: [...state.hintsUsed, action.envelopeId] }, result: { ok: true } }

    case 'UPDATE_DEDUCTION': {
      const question = scenario.deduction.questions.find((q) => q.id === action.questionId)
      if (!question) return fail(state, 'No such question.', 400)
      const valid =
        action.value === '' ||
        (question.source === 'suspect' ? scenario.suspects.some((s) => s.id === action.value) : Boolean(state.cards[action.value]))
      if (!valid) return fail(state, 'That answer is not available.', 400)
      if ((state.answers[question.id] ?? '') === action.value) return { state, result: { ok: true } }
      const { [question.id]: _old, ...rest } = state.answers
      void _old
      // A changed answer is a new report: everyone signs again.
      return { state: { ...state, answers: action.value ? { ...rest, [question.id]: action.value } : rest, signedOff: [] }, result: { ok: true } }
    }

    case 'SIGN_OFF_DEDUCTION': {
      if (!action.signed) return { state: { ...state, signedOff: state.signedOff.filter((p) => p !== playerId) }, result: { ok: true } }
      const { deduction } = scenario
      if (now < state.lockedUntil) return fail(state, 'The report is locked for review. Try again in a moment.')
      const result = evaluateDeduction(deduction, state.answers)
      if (result.unansweredIds.length > 0) return fail(state, 'Fill in every blank before signing.', 400)
      if (findRoleConflicts(deduction, state.answers).length > 0) return fail(state, 'One suspect fills two roles in the report.', 400)
      const signedOff = state.signedOff.includes(playerId) ? state.signedOff : [...state.signedOff, playerId]
      const waiting = state.players.filter((p) => ctx.online.includes(p.id) && !signedOff.includes(p.id))
      if (waiting.length > 0) return { state: { ...state, signedOff }, result: { ok: true, outcome: 'signed' } }

      // Everyone present has signed: the report is filed.
      const report = { at: now, correct: result.correctIds.length, total: result.total, solved: result.solved }
      let next: RoomState = { ...state, signedOff: [], attempts: state.attempts + 1, lastReport: report }
      if (result.solved) {
        next = addEvent({ ...next, status: 'solved', endedAt: now }, { at: now, kind: 'solved', by: null, title: 'Case closed', message: 'The report holds up.' })
      } else {
        const strikes = state.strikes + 1
        const cold = deduction.maxAttempts !== undefined && strikes >= deduction.maxAttempts
        next = { ...next, strikes, lockedUntil: now + penaltySeconds(strikes) * 1000 }
        next = cold
          ? addEvent({ ...next, status: 'failed', endedAt: now }, { at: now, kind: 'failed', by: null, title: 'The case has gone cold', message: `${strikes} wrong reports.` })
          : addEvent(next, { at: now, kind: 'report', by: null, title: 'Report rejected', message: `${report.correct} of ${report.total} answers are correct.` })
      }
      return { state: next, result: { ok: true, outcome: 'filed' } }
    }
  }
}
