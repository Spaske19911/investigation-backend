import assert from 'node:assert/strict'
import type { AddressInfo } from 'node:net'
import { after, before, describe, test } from 'node:test'
import { openAccountStore } from '../src/accounts.js'
import { createApp } from '../src/createApp.js'
import { loadConfig } from '../src/config.js'
import { openDatabase } from '../src/database.js'
import { openCaseStore } from '../src/db.js'
import { openRoomStore } from '../src/rooms.js'
import { normalizeRoomCode } from '../src/routes/rooms.js'
import { applyRoomAction, createRoomState, documentRoles, joinRoom, roleSplit, startRoom } from '../src/shared/engine/coop.js'
import { parseScenario } from '../src/shared/schema/parseScenario.js'
import type { Scenario } from '../src/shared/types/scenario.js'
import fixture from './fixtures/case.json' with { type: 'json' }

const database = openDatabase(':memory:')
const app = createApp(
  { cases: openCaseStore(database), accounts: openAccountStore(database), rooms: openRoomStore(database) },
  loadConfig({}),
)
let base = ''
let close = () => {}
before(async () => {
  const server = app.listen(0)
  await new Promise((r) => server.once('listening', r))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  close = () => server.close()
})
after(() => {
  close()
  database.close()
})

// oxlint-disable-next-line no-explicit-any
type Json = any
async function call(method: string, path: string, body?: unknown, token?: string): Promise<{ status: number; body: Json }> {
  const res = await fetch(base + path, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  return { status: res.status, body: await res.json() }
}
const register = async (email: string) => (await call('POST', '/api/auth/register', { email, password: 'lozinka-123' })).body as { token: string; user: { id: string } }

const parsed = parseScenario(fixture)
if (!parsed.ok) throw new Error('fixture invalid')
const scenario: Scenario = parsed.scenario
const phrase = (clueId: string) => scenario.clues.find((c) => c.id === clueId)!.matchPhrases![0]
const doc = (id: string) => (b: Json) => b.scenario.documents.find((d: Json) => d.id === id)

describe('co-op engine', () => {
  test('deals roles by room size and gives every role a starting file', () => {
    assert.deepEqual(roleSplit(2), [['field-detective', 'forensic-med'], ['interrogator', 'tech-analyst']])
    assert.equal(roleSplit(3)[2].length, 2)
    assert.equal(roleSplit(4).length, 4)
    const roles = documentRoles(scenario)
    assert.equal(roles.get('doc-police'), 'field-detective')
    assert.equal(roles.get('doc-transcript'), 'interrogator')
    // forensic-med had only sealed files, so it takes one of the tech analyst's two starting files
    const starting = scenario.documents.filter((d) => !d.envelopeId).map((d) => roles.get(d.id))
    assert.ok(starting.includes('forensic-med'))
  })

  test('a block holding two clues pins both, each with its own sentence', () => {
    const byDoc = new Map<string, string[]>()
    for (const c of scenario.clues) byDoc.set(c.sourceDocumentId, [...(byDoc.get(c.sourceDocumentId) ?? []), c.id])
    const [docId, ids] = [...byDoc].find(([, list]) => list.length >= 2)!
    let state = createRoomState('AB-1234', scenario, { id: 'a', name: 'Ana' }, 0)
    state = (joinRoom(state, { id: 'b', name: 'Bo' }, 0) as { state: typeof state }).state
    state = (startRoom(state, 'a', 0) as { state: typeof state }).state
    const holder = state.players.find((p) => p.roles.includes(documentRoles(scenario).get(docId)!))!.id
    const text = `${phrase(ids[0])}. ${phrase(ids[1])}.`
    const ctx = { now: 1, online: [holder], newId: (p: string) => `${p}x` }
    const step = applyRoomAction(state, scenario, holder, { type: 'PIN_TEXT', documentId: docId, text, blockKey: `${docId}:9`, x: 0, y: 0 }, ctx)
    assert.deepEqual(step.state.order.slice().sort(), [ids[0], ids[1]].sort())
    assert.ok(step.state.cards[ids[0]].excerpt.length < text.length)
    assert.equal(step.state.events.filter((e) => e.kind === 'pin').length, 1)
  })

  test('a wrong report costs a strike and locks the form; the last strike turns the case cold', () => {
    let state = createRoomState('AB-1234', { ...scenario, deduction: { ...scenario.deduction, maxAttempts: 2 } }, { id: 'a', name: 'Ana' }, 0)
    const s2 = { ...scenario, deduction: { ...scenario.deduction, maxAttempts: 2 } }
    state = (joinRoom(state, { id: 'b', name: 'Bo' }, 0) as { state: typeof state }).state
    state = (startRoom(state, 'a', 0) as { state: typeof state }).state
    const ctx = (now: number, online = ['a']) => ({ now, online, newId: (p: string) => `${p}x${now}` })
    const answers = { killer: 'milica', accomplice: 'jelena', cleared: 'bora' }
    for (const [questionId, value] of Object.entries(answers))
      state = applyRoomAction(state, s2, 'a', { type: 'UPDATE_DEDUCTION', questionId, value }, ctx(1)).state
    // clue answers need cards on the board
    state = { ...state, cards: { c_motive: { id: 'c_motive', excerpt: 'm', sourceDocumentId: 'doc-letter', x: 0, y: 0, rotation: 0, z: 1, pinnedBy: 'a' }, c_parking: { id: 'c_parking', excerpt: 'p', sourceDocumentId: 'doc-records', x: 0, y: 0, rotation: 0, z: 2, pinnedBy: 'a' } } }
    state = applyRoomAction(state, s2, 'a', { type: 'UPDATE_DEDUCTION', questionId: 'motive', value: 'c_motive' }, ctx(1)).state
    state = applyRoomAction(state, s2, 'a', { type: 'UPDATE_DEDUCTION', questionId: 'evidence', value: 'c_parking' }, ctx(1)).state

    // Bo is online and hasn't signed: nothing is filed yet
    let step = applyRoomAction(state, s2, 'a', { type: 'SIGN_OFF_DEDUCTION', signed: true }, ctx(2, ['a', 'b']))
    assert.equal(step.result.ok && step.result.outcome, 'signed')
    step = applyRoomAction(step.state, s2, 'b', { type: 'SIGN_OFF_DEDUCTION', signed: true }, ctx(3, ['a', 'b']))
    assert.equal(step.result.ok && step.result.outcome, 'filed')
    state = step.state
    assert.equal(state.strikes, 1)
    assert.deepEqual(state.lastReport, { at: 3, correct: 4, total: 5, solved: false })
    assert.ok(state.lockedUntil > 3)
    assert.deepEqual(state.signedOff, [])
    // locked for review
    assert.equal(applyRoomAction(state, s2, 'a', { type: 'SIGN_OFF_DEDUCTION', signed: true }, ctx(4)).result.ok, false)
    // Bo went offline: Ana alone files the second (wrong) report and the case goes cold
    step = applyRoomAction(state, s2, 'a', { type: 'SIGN_OFF_DEDUCTION', signed: true }, ctx(state.lockedUntil + 1, ['a']))
    assert.equal(step.state.status, 'failed')
    assert.equal(step.state.strikes, 2)
  })
})

describe('rooms API', () => {
  let ana: { token: string; user: { id: string } }
  let marko: { token: string; user: { id: string } }
  let code = ''

  test('needs login', async () => {
    assert.equal((await call('POST', '/api/rooms', { scenario: fixture })).status, 401)
  })

  test('host opens a room, a second player joins, only the host starts', async () => {
    ana = await register('ana@example.com')
    marko = await register('marko@example.com')
    const created = await call('POST', '/api/rooms', { scenario: fixture, name: 'Ana' }, ana.token)
    assert.equal(created.status, 201)
    code = created.body.code
    assert.match(code, /^[A-Z]{2}-\d{4}$/)
    assert.equal(normalizeRoomCode(code.toLowerCase().replace('-', ' ')), code)

    const preview = await call('GET', `/api/rooms/${code}`, undefined, marko.token)
    assert.equal(preview.body.member, false)
    assert.equal(preview.body.preview.players.length, 1)
    assert.equal(preview.body.preview.caseTitle, scenario.title)

    const joined = await call('POST', `/api/rooms/${code}/join`, { name: 'Marko' }, marko.token)
    assert.equal(joined.status, 200)
    assert.equal(joined.body.state.players.length, 2)

    assert.equal((await call('GET', `/api/rooms/${code}/case`, undefined, ana.token)).status, 409) // not started
    assert.equal((await call('POST', `/api/rooms/${code}/start`, {}, marko.token)).status, 403)
    const started = await call('POST', `/api/rooms/${code}/start`, {}, ana.token)
    assert.equal(started.body.state.status, 'playing')
    assert.deepEqual(started.body.state.players.map((p: Json) => p.roles), roleSplit(2))
    // the game has begun: nobody new can join
    const late = await register('late@example.com')
    assert.equal((await call('POST', `/api/rooms/${code}/join`, {}, late.token)).status, 409)
  })

  test('polling sends the state only when it changed', async () => {
    const first = await call('GET', `/api/rooms/${code}`, undefined, ana.token)
    assert.ok(first.body.state)
    const again = await call('GET', `/api/rooms/${code}?v=${first.body.version}`, undefined, ana.token)
    assert.equal(again.body.state, undefined)
    assert.equal(again.body.version, first.body.version)
    assert.ok(again.body.presence[ana.user.id])
  })

  test('each player gets only their own files, and never the answers', async () => {
    const mine = (await call('GET', `/api/rooms/${code}/case`, undefined, ana.token)).body
    assert.ok(doc('doc-police')(mine).blocks.length > 0)
    assert.equal(doc('doc-transcript')(mine).blocks.length, 0)
    assert.deepEqual(mine.access['doc-transcript'].heldBy, ['Marko'])
    assert.equal(doc('doc-alarm')(mine).blocks.length, 0) // sealed
    assert.deepEqual(mine.scenario.clues, [])
    assert.deepEqual(mine.scenario.rules, [])
    assert.ok(mine.scenario.deduction.questions.every((q: Json) => q.correctAnswerIds.length === 0))
    assert.ok(mine.scenario.suspects.every((s: Json) => !('involvement' in s)))
    assert.equal(mine.scenario.solution.headline, '')
  })

  test('pins: whole blocks from your own files; clue or note decided by the server; one pin per block', async () => {
    const action = (token: string, a: Json) => call('POST', `/api/rooms/${code}/action`, { action: a }, token)
    const blocked = await action(ana.token, { type: 'PIN_TEXT', documentId: 'doc-transcript', text: phrase('c_nikola_alibi'), x: 0, y: 0 })
    assert.equal(blocked.status, 403)

    const alibi = await action(marko.token, { type: 'PIN_TEXT', documentId: 'doc-transcript', text: phrase('c_nikola_alibi'), x: 10, y: 10 })
    assert.equal(alibi.body.result.cardId, 'c_nikola_alibi')
    const parkingDoc = scenario.clues.find((c) => c.id === 'c_parking')!.sourceDocumentId
    const pinner = alibi.body.state.players.find((p: Json) => p.roles.includes(documentRoles(scenario).get(parkingDoc)))
    const parkingToken = pinner.id === ana.user.id ? ana.token : marko.token
    const parking = await action(parkingToken, { type: 'PIN_TEXT', documentId: parkingDoc, text: phrase('c_parking'), x: 300, y: 10 })
    assert.equal(parking.body.result.cardId, 'c_parking')
    // A block that holds no clue becomes a note; the same block can't be pinned twice
    const policeHolder = alibi.body.state.players.find((p: Json) => p.roles.includes(documentRoles(scenario).get('doc-police')))
    const policeToken = policeHolder.id === ana.user.id ? ana.token : marko.token
    const plain = { type: 'PIN_TEXT', documentId: 'doc-police', text: 'Some words that match no clue at all here', blockKey: 'doc-police:3', x: 0, y: 200 }
    const note = await action(policeToken, plain)
    assert.match(note.body.result.cardId, /^note_/)
    assert.equal(note.body.state.cards[note.body.result.cardId].blockKey, 'doc-police:3')
    assert.equal((await action(policeToken, plain)).body.result.outcome, 'duplicate')
    // A different block holding a clue that is already up still pins, as a plain card
    const again = await action(marko.token, { type: 'PIN_TEXT', documentId: 'doc-transcript', text: phrase('c_nikola_alibi'), blockKey: 'doc-transcript:9', x: 0, y: 0 })
    assert.equal(again.body.result.outcome, 'added')
    assert.match(again.body.result.cardId, /^note_/)
    // Old clients (no block key): the same clue again is a duplicate
    const dup = await action(marko.token, { type: 'PIN_TEXT', documentId: 'doc-transcript', text: phrase('c_nikola_alibi'), x: 0, y: 0 })
    assert.equal(dup.body.result.outcome, 'duplicate')
    assert.equal(dup.body.result.cardId, 'c_nikola_alibi')
    // The feed says the same for clues and notes
    const pins = note.body.state.events.filter((e: Json) => e.kind === 'pin')
    assert.ok(pins.every((e: Json) => /pinned a card$/.test(e.title)))
    assert.equal((await action(ana.token, { type: 'BOGUS' })).status, 400)
  })

  test('a string from either player opens the envelope for the whole room', async () => {
    const res = await call('POST', `/api/rooms/${code}/action`, { action: { type: 'CONNECT', a: 'c_nikola_alibi', b: 'c_parking' } }, ana.token)
    assert.equal(res.status, 200)
    assert.deepEqual(res.body.state.unlockedEnvelopeIds, ['env-part2'])
    const event = res.body.state.events.at(-1)
    assert.equal(event.kind, 'envelope')
    assert.deepEqual(event.envelopeIds, ['env-part2'])

    const holder = documentRoles(scenario).get('doc-letter')
    const forAna = (await call('GET', `/api/rooms/${code}/case`, undefined, ana.token)).body
    const forMarko = (await call('GET', `/api/rooms/${code}/case`, undefined, marko.token)).body
    const anaHolds = res.body.state.players.find((p: Json) => p.id === ana.user.id).roles.includes(holder)
    const [reader, other] = anaHolds ? [forAna, forMarko] : [forMarko, forAna]
    assert.ok(doc('doc-letter')(reader).blocks.length > 0)
    assert.equal(doc('doc-letter')(other).blocks.length, 0)
    assert.deepEqual(reader.scenario.rules.map((r: Json) => r.id), ['r-nikola-lie'])
  })

  test('chat: members write, every member reads what is new; nobody else can', async () => {
    const say = (token: string, text: unknown) => call('POST', `/api/rooms/${code}/chat`, { text }, token)
    const first = await say(ana.token, '  Check the parking stub.\r\n\r\n\r\nNow.  ')
    assert.equal(first.status, 201)
    assert.equal(first.body.message.text, 'Check the parking stub.\n\nNow.')
    assert.equal(first.body.message.by, ana.user.id)
    assert.equal((await say(marko.token, 'On it')).status, 201)
    assert.equal((await say(marko.token, '   ')).status, 400)
    assert.equal((await say(marko.token, 'x'.repeat(501))).status, 413)
    const stranger = await register('chat-stranger@example.com')
    assert.equal((await say(stranger.token, 'hi')).status, 403)

    const all = (await call('GET', `/api/rooms/${code}?v=0&m=0`, undefined, marko.token)).body.messages
    assert.deepEqual(all.map((m: Json) => m.text), ['Check the parking stub.\n\nNow.', 'On it'])
    const after = (await call('GET', `/api/rooms/${code}?v=0&m=${all[0].id}`, undefined, ana.token)).body.messages
    assert.deepEqual(after.map((m: Json) => m.text), ['On it'])
    // Without ?m the poll stays as it was
    assert.equal((await call('GET', `/api/rooms/${code}?v=0`, undefined, ana.token)).body.messages, undefined)
  })

  test('the report is filed only when everyone present has signed; then the full case is shown', async () => {
    const action = (token: string, a: Json) => call('POST', `/api/rooms/${code}/action`, { action: a }, token)
    const letterHolder = documentRoles(scenario).get('doc-letter')
    const state = (await call('GET', `/api/rooms/${code}`, undefined, ana.token)).body.state
    const motiveToken = state.players.find((p: Json) => p.id === ana.user.id).roles.includes(letterHolder) ? ana.token : marko.token
    await action(motiveToken, { type: 'PIN_TEXT', documentId: 'doc-letter', text: phrase('c_motive'), x: 0, y: 400 })

    const answers = { killer: 'nikola', accomplice: 'jelena', motive: 'c_motive', evidence: 'c_parking', cleared: 'bora' }
    for (const [questionId, value] of Object.entries(answers)) assert.equal((await action(ana.token, { type: 'UPDATE_DEDUCTION', questionId, value })).status, 200)
    assert.equal((await action(ana.token, { type: 'UPDATE_DEDUCTION', questionId: 'evidence', value: 'c_not_pinned' })).status, 400)

    const first = await action(ana.token, { type: 'SIGN_OFF_DEDUCTION', signed: true })
    assert.equal(first.body.result.outcome, 'signed')
    // Marko changes an answer: Ana must sign again
    await action(marko.token, { type: 'UPDATE_DEDUCTION', questionId: 'cleared', value: 'milica' })
    const reset = await action(marko.token, { type: 'UPDATE_DEDUCTION', questionId: 'cleared', value: 'bora' })
    assert.deepEqual(reset.body.state.signedOff, [])
    await action(marko.token, { type: 'SIGN_OFF_DEDUCTION', signed: true })
    const filed = await action(ana.token, { type: 'SIGN_OFF_DEDUCTION', signed: true })
    assert.equal(filed.body.result.outcome, 'filed')
    assert.equal(filed.body.state.status, 'solved')

    const full = (await call('GET', `/api/rooms/${code}/case`, undefined, marko.token)).body
    assert.equal(full.scenario.clues.length, scenario.clues.length)
    assert.ok(full.scenario.solution.headline.length > 0)
    assert.equal((await action(ana.token, { type: 'REMOVE_CARD', id: 'c_motive' })).status, 409) // closed
  })
})
