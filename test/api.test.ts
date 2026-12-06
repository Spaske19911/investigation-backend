import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { after, before, describe, test } from 'node:test'
import { createApp } from '../src/createApp.js'
import { loadConfig } from '../src/config.js'
import { openAccountStore } from '../src/accounts.js'
import { openDatabase } from '../src/database.js'
import { openCaseStore } from '../src/db.js'
import { openRoomStore } from '../src/rooms.js'
import { migrateClueMarkup } from '../src/shared/schema/parseScenario.js'

const TOKEN = 'test-token'
const fixture = JSON.parse(readFileSync(new URL('./fixtures/case.json', import.meta.url), 'utf8'))
/** What the server stores: older [[clue|phrase]] markup is converted to plain text + matchPhrases. */
const stored = migrateClueMarkup(fixture)

const database = openDatabase(':memory:')
const stores = { cases: openCaseStore(database), accounts: openAccountStore(database), rooms: openRoomStore(database) }
const config = { ...loadConfig({}), adminToken: TOKEN }
let base = ''
let close = () => {}

before(async () => {
  const server = createApp(stores, config).listen(0)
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
const json = (res: Response): Promise<Json> => res.json()

const call = (method: string, path: string, body?: unknown, token: string | null = TOKEN) =>
  fetch(base + path, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
  })

describe('cases API', () => {
  test('health', async () => {
    const res = await call('GET', '/health')
    assert.equal(res.status, 200)
    assert.deepEqual(await json(res), { ok: true, cases: 0, writes: true })
  })

  test('writes need the admin token', async () => {
    assert.equal((await call('POST', '/api/cases', fixture, null)).status, 401)
    assert.equal((await call('POST', '/api/cases', fixture, 'wrong')).status, 401)
  })

  test('rejects an invalid case with the validator errors', async () => {
    const res = await call('POST', '/api/cases', { ...fixture, clues: [] })
    assert.equal(res.status, 422)
    const body = await json(res)
    assert.ok(body.errors.length > 0)
  })

  test('rejects broken JSON', async () => {
    const res = await call('POST', '/api/cases', '{"id": ')
    assert.equal(res.status, 400)
  })

  test('creates, lists and reads a case', async () => {
    const res = await call('POST', '/api/cases', { scenario: fixture })
    assert.equal(res.status, 201)
    const created = await json(res)
    assert.equal(created.case.id, fixture.id)
    assert.equal(created.case.level, fixture.difficulty ?? created.case.level)

    const list = await json(await call('GET', '/api/cases'))
    assert.deepEqual(
      list.cases.map((c: { id: string }) => c.id),
      [fixture.id],
    )
    assert.equal(list.cases[0].scenario, undefined, 'list has summaries only')

    const full = await json(await call('GET', '/api/cases?full=1'))
    assert.deepEqual(full.cases[0].scenario, stored)
    assert.equal(full.cases[0].summary.id, fixture.id)

    const one = await json(await call('GET', `/api/cases/${fixture.id}`))
    assert.deepEqual(one.scenario, stored)
  })

  test('a second create conflicts; overwrite or PUT replaces', async () => {
    assert.equal((await call('POST', '/api/cases', fixture)).status, 409)
    const changed = { ...fixture, title: 'Retitled' }
    const res = await call('POST', '/api/cases?overwrite=1', changed)
    assert.equal(res.status, 200)
    assert.equal((await json(res)).created, false)
    assert.equal((await call('PUT', `/api/cases/${fixture.id}`, fixture)).status, 200)
    assert.equal((await call('PUT', '/api/cases/other-id', fixture)).status, 400)
  })

  test('built-in ids are refused', async () => {
    const res = await call('POST', '/api/cases', { ...fixture, id: 'harbor-lights' })
    assert.equal(res.status, 409)
  })

  test('validate is a dry run', async () => {
    const res = await call('POST', '/api/cases/validate', { ...fixture, id: 'dry-run' }, null)
    assert.equal(res.status, 200)
    assert.equal((await call('GET', '/api/cases/dry-run')).status, 404)
  })

  test('deletes', async () => {
    assert.equal((await call('DELETE', `/api/cases/${fixture.id}`)).status, 204)
    assert.equal((await call('GET', `/api/cases/${fixture.id}`)).status, 404)
    assert.equal((await call('DELETE', `/api/cases/${fixture.id}`)).status, 404)
  })
})

describe('players add cases', () => {
  const register = async (email: string) =>
    (await json(await call('POST', '/api/auth/register', { email, password: 'lozinka-123' }, null))).token as string
  const mine = (id: string) => ({ ...fixture, id })

  test('a logged-in player adds a case for everyone; only they (or the admin) can replace or delete it', async () => {
    const ana = await register('cases-ana@example.com')
    const bo = await register('cases-bo@example.com')
    const added = await call('POST', '/api/cases', mine('anas-case'), ana)
    assert.equal(added.status, 201)
    assert.ok((await json(added)).case.ownerId)
    // everyone sees it
    const listed = await json(await call('GET', '/api/cases', undefined, null))
    assert.ok(listed.cases.some((c: { id: string }) => c.id === 'anas-case'))

    // Bo can't replace or delete it
    const boPost = await call('POST', '/api/cases?overwrite=1', mine('anas-case'), bo)
    assert.equal(boPost.status, 403)
    assert.equal((await json(boPost)).exists, true)
    assert.equal((await call('PUT', '/api/cases/anas-case', mine('anas-case'), bo)).status, 403)
    assert.equal((await call('DELETE', '/api/cases/anas-case', undefined, bo)).status, 403)
    // Ana is asked first, then may replace
    const again = await call('POST', '/api/cases', mine('anas-case'), ana)
    assert.equal(again.status, 409)
    assert.equal((await json(again)).canReplace, true)
    assert.equal((await call('POST', '/api/cases?overwrite=1', mine('anas-case'), ana)).status, 200)
    // a case added with the admin key belongs to no player
    assert.equal((await call('PUT', '/api/cases/admins-case', mine('admins-case'))).status, 201)
    assert.equal((await call('DELETE', '/api/cases/admins-case', undefined, ana)).status, 403)
    // the admin may delete anything; the owner may delete their own
    assert.equal((await call('DELETE', '/api/cases/admins-case')).status, 204)
    assert.equal((await call('DELETE', '/api/cases/anas-case', undefined, ana)).status, 204)
  })
})

describe('without ADMIN_TOKEN', () => {
  test('players can still add cases; anonymous writes are refused', async () => {
    const ro = createApp(stores, { ...config, adminToken: '' }).listen(0)
    try {
      await new Promise((r) => ro.once('listening', r))
      const url = `http://127.0.0.1:${(ro.address() as AddressInfo).port}/api/cases`
      const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' }, body: '{}' })
      assert.equal(res.status, 401)
    } finally {
      ro.close()
    }
  })
})
