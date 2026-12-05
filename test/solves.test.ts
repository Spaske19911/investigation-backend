import assert from 'node:assert/strict'
import type { AddressInfo } from 'node:net'
import { after, before, describe, test } from 'node:test'
import { openAccountStore } from '../src/accounts.js'
import { createApp } from '../src/createApp.js'
import { loadConfig } from '../src/config.js'
import { openDatabase } from '../src/database.js'
import { openCaseStore } from '../src/db.js'
import { openRoomStore } from '../src/rooms.js'
import { maskEmail } from '../src/routes/solves.js'

const database = openDatabase(':memory:')
const app = createApp({ cases: openCaseStore(database), accounts: openAccountStore(database), rooms: openRoomStore(database) }, loadConfig({}))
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
const player = async (email: string) => (await call('POST', '/api/auth/register', { email, password: 'lozinka-123' })).body.token as string

const MIN = 60_000

describe('solves & leaderboard', () => {
  test('masks emails', () => {
    assert.equal(maskEmail('ana.petrovic@gmail.com'), 'ana***@gmail.com')
    assert.equal(maskEmail('jo@x.rs'), 'j***@x.rs')
  })

  test('needs login to submit, rejects silly times', async () => {
    assert.equal((await call('POST', '/api/solves/harbor-lights', { elapsedMs: 10 * MIN })).status, 401)
    const t = await player('ana.petrovic@gmail.com')
    assert.equal((await call('POST', '/api/solves/harbor-lights', { elapsedMs: 5000 }, t)).status, 400)
    assert.equal((await call('POST', '/api/solves/harbor-lights', { elapsedMs: 'fast' }, t)).status, 400)
  })

  test('ranks first solves; a later replay does not replace the first time', async () => {
    const ana = (await call('POST', '/api/auth/login', { email: 'ana.petrovic@gmail.com', password: 'lozinka-123' })).body.token
    const marko = await player('marko@example.com')
    const jovana = await player('jovana@example.com')
    assert.equal((await call('POST', '/api/solves/harbor-lights', { elapsedMs: 20 * MIN }, ana)).status, 201)
    assert.equal((await call('POST', '/api/solves/harbor-lights', { elapsedMs: 12 * MIN }, marko)).status, 201)
    assert.equal((await call('POST', '/api/solves/harbor-lights', { elapsedMs: 31 * MIN }, jovana)).status, 201)
    // Ana replays faster after a reset: ignored
    const replay = await call('POST', '/api/solves/harbor-lights', { elapsedMs: 2 * MIN }, ana)
    assert.equal(replay.status, 200)
    assert.equal(replay.body.recorded, false)

    const board = await call('GET', '/api/solves/harbor-lights?limit=2', undefined, jovana)
    assert.equal(board.body.total, 3)
    assert.deepEqual(
      board.body.top.map((e: Json) => [e.rank, e.player, e.elapsedMs]),
      [
        [1, 'mar***@example.com', 12 * MIN],
        [2, 'ana***@gmail.com', 20 * MIN],
      ],
    )
    // Jovana is outside the top 2 but sees her own place
    assert.deepEqual([board.body.you.rank, board.body.you.you], [3, true])
    assert.equal(JSON.stringify(board.body).includes('jovana@'), false, 'no full emails')
  })

  test('readable without login; other cases are separate', async () => {
    const pub = await call('GET', '/api/solves/harbor-lights')
    assert.equal(pub.body.top.length, 3)
    assert.equal(pub.body.you, null)
    assert.equal((await call('GET', '/api/solves/other-case')).body.total, 0)
  })
})
