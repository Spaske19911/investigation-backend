import assert from 'node:assert/strict'
import type { AddressInfo } from 'node:net'
import { after, before, describe, test } from 'node:test'
import { openAccountStore } from '../src/accounts.js'
import { createApp } from '../src/createApp.js'
import { loadConfig } from '../src/config.js'
import { openDatabase } from '../src/database.js'
import { openCaseStore } from '../src/db.js'
import { askPartner, PartnerError, type CallModel, type GeminiRequest, type PartnerRequest } from '../src/partner.js'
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

const input: PartnerRequest = {
  context: {
    title: 'Test',
    suspects: [{ id: 's1', name: 'Ana', role: 'Wife', description: '' }],
    documents: [{ id: 'd1', title: 'Report', text: 'She was in town.' }],
    board: [
      { id: 'card1', text: 'Alibi: at the cinema' },
      { id: 'card2', text: 'Phone in the harbour cell at 22:10' },
      { id: 'card3', text: 'Coffee receipt' },
    ],
    connections: [{ a: 'card3', b: 'card1' }],
    sealedEnvelopes: [{ label: 'Part 2', title: 'Autopsy' }],
  },
  messages: [{ role: 'player', text: 'Her alibi says cinema, but her phone was at the harbour. Tie them.' }],
}

const fn = (clueIdA: string, clueIdB: string) => ({ functionCall: { name: 'connect_clues', args: { clueIdA, clueIdB, reason: 'r' } } })

describe('AI partner', () => {
  test('needs login; without a key it says it is off', async () => {
    const anon = await fetch(base + '/api/partner', { method: 'POST' })
    assert.equal(anon.status, 401)
    const token = (
      (await (
        await fetch(base + '/api/auth/register', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ email: 'p@example.com', password: 'lozinka-123' }),
        })
      ).json()) as { token: string }
    ).token
    const res = await fetch(base + '/api/partner', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify(input),
    })
    assert.equal(res.status, 503)
  })

  test('draws only strings between board cards that are not tied yet, then answers', async () => {
    const seen: GeminiRequest[] = []
    let turn = 0
    const call: CallModel = async (_m, body) => {
      seen.push(structuredClone(body))
      if (turn++ === 0) return { role: 'model', parts: [fn('card1', 'card2'), fn('card1', 'card3'), fn('card1', 'c_secret')] }
      return { role: 'model', parts: [{ text: 'thinking', thought: true }, { text: 'Cinema, my foot.' }] }
    }
    const out = await askPartner(input, ['m'], call)
    assert.equal(out.reply, 'Cinema, my foot.')
    assert.deepEqual(out.connections, [{ a: 'card1', b: 'card2', reason: 'r' }])
    const responses = seen[1].contents.at(-1)!.parts.map((p) => p.functionResponse!.response)
    assert.ok(responses[0].result)
    assert.match(String(responses[1].result), /already/)
    assert.ok(responses[2].error)
    // The case JSON is in the system prompt; nothing like a solution is.
    assert.match(seen[0].systemInstruction.parts[0].text, /"board"/)
  })

  test('keeps the strings when the model fails after drawing them', async () => {
    let turn = 0
    const call: CallModel = async () => {
      if (turn++ === 0) return { role: 'model', parts: [fn('card1', 'card2')] }
      throw new PartnerError('busy', 502, true)
    }
    const out = await askPartner(input, ['a', 'b'], call, 0)
    assert.equal(turn, 3) // the first call, then the same model twice
    assert.deepEqual(out.connections.map((c) => c.a + c.b), ['card1card2'])
    assert.ok(out.reply)
  })

  test('falls back to the next model when one is busy', async () => {
    const used: string[] = []
    const call: CallModel = async (model) => {
      used.push(model)
      if (model === 'a') throw new PartnerError('busy', 502, true)
      return { role: 'model', parts: [{ text: 'ok' }] }
    }
    assert.equal((await askPartner(input, ['a', 'b'], call)).reply, 'ok')
    assert.deepEqual(used, ['a', 'b'])
  })
})
