import assert from 'node:assert/strict'
import type { AddressInfo } from 'node:net'
import { after, before, describe, test } from 'node:test'
import { openAccountStore } from '../src/accounts.js'
import { createApp } from '../src/createApp.js'
import { loadConfig } from '../src/config.js'
import { openDatabase } from '../src/database.js'
import { openCaseStore } from '../src/db.js'
import { openRoomStore } from '../src/rooms.js'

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
  return { status: res.status, body: res.status === 204 ? null : await res.json() }
}

let token = ''

describe('accounts', () => {
  test('register validates input', async () => {
    assert.equal((await call('POST', '/api/auth/register', { email: 'not-an-email', password: 'longenough' })).status, 400)
    const short = await call('POST', '/api/auth/register', { email: 'ana@example.com', password: 'short' })
    assert.equal(short.status, 400)
    assert.equal(short.body.field, 'password')
  })

  test('register returns a session; the password is not echoed', async () => {
    const res = await call('POST', '/api/auth/register', { email: '  Ana@Example.com ', password: 'tajna-lozinka' })
    assert.equal(res.status, 201)
    assert.equal(res.body.user.email, 'ana@example.com')
    assert.ok(res.body.token.length > 30)
    assert.equal(JSON.stringify(res.body).includes('tajna'), false)
    token = res.body.token
  })

  test('the same email cannot register twice (any case)', async () => {
    const res = await call('POST', '/api/auth/register', { email: 'ANA@example.com', password: 'another-password' })
    assert.equal(res.status, 409)
  })

  test('login: wrong password and unknown email give the same answer', async () => {
    const wrong = await call('POST', '/api/auth/login', { email: 'ana@example.com', password: 'wrong-password' })
    const unknown = await call('POST', '/api/auth/login', { email: 'nobody@example.com', password: 'tajna-lozinka' })
    assert.equal(wrong.status, 401)
    assert.deepEqual(wrong.body, unknown.body)
  })

  test('login with the right password', async () => {
    const res = await call('POST', '/api/auth/login', { email: 'ana@example.com', password: 'tajna-lozinka' })
    assert.equal(res.status, 200)
    assert.equal(res.body.user.email, 'ana@example.com')
  })

  test('me needs a valid token', async () => {
    assert.equal((await call('GET', '/api/auth/me')).status, 401)
    assert.equal((await call('GET', '/api/auth/me', undefined, 'forged-token')).status, 401)
    const me = await call('GET', '/api/auth/me', undefined, token)
    assert.equal(me.body.user.email, 'ana@example.com')
  })
})

describe('progress', () => {
  const data = { cards: {}, extractionOrder: ['c_tod'], solved: false }

  test('needs login', async () => {
    assert.equal((await call('GET', '/api/progress')).status, 401)
  })

  test('saves and reads back per case', async () => {
    assert.equal((await call('PUT', '/api/progress/harbor-lights', { data, updatedAt: 1000 }, token)).status, 200)
    const res = await call('GET', '/api/progress', undefined, token)
    assert.deepEqual(res.body.progress['harbor-lights'], { data, updatedAt: 1000 })
  })

  test('an older copy does not overwrite a newer one', async () => {
    const stale = await call('PUT', '/api/progress/harbor-lights', { data: { old: true }, updatedAt: 500 }, token)
    assert.equal(stale.status, 409)
    assert.equal(stale.body.updatedAt, 1000)
    const res = await call('GET', '/api/progress', undefined, token)
    assert.deepEqual(res.body.progress['harbor-lights'].data, data)
  })

  test('rejects bad input', async () => {
    assert.equal((await call('PUT', '/api/progress/harbor-lights', { data: [1, 2] }, token)).status, 400)
    assert.equal((await call('PUT', '/api/progress/Bad%20Id', { data }, token)).status, 400)
  })

  test("players don't see each other's progress", async () => {
    const other = await call('POST', '/api/auth/register', { email: 'marko@example.com', password: 'marko-lozinka' })
    const res = await call('GET', '/api/progress', undefined, other.body.token)
    assert.deepEqual(res.body.progress, {})
  })

  test('delete', async () => {
    assert.equal((await call('DELETE', '/api/progress/harbor-lights', undefined, token)).status, 204)
    assert.deepEqual((await call('GET', '/api/progress', undefined, token)).body.progress, {})
  })

  test('logout ends the session', async () => {
    assert.equal((await call('POST', '/api/auth/logout', undefined, token)).status, 204)
    assert.equal((await call('GET', '/api/auth/me', undefined, token)).status, 401)
  })
})

describe('login limit', () => {
  test('too many attempts from one address are refused', async () => {
    let last = 0
    for (let i = 0; i < 22; i++) last = (await call('POST', '/api/auth/login', { email: 'x@example.com', password: 'whatever1' })).status
    assert.equal(last, 429)
  })
})
