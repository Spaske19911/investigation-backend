import { randomBytes, randomInt } from 'node:crypto'
import { Router, type Response } from 'express'
import type { AccountStore } from '../accounts.js'
import type { CaseStore } from '../db.js'
import type { RoomStore } from '../rooms.js'
import {
  CHAT_MAX_LENGTH,
  ONLINE_MS,
  applyRoomAction,
  caseForPlayer,
  createRoomState,
  findPlayer,
  joinRoom,
  leaveRoom,
  parseRoomAction,
  startRoom,
} from '../shared/engine/coop.js'
import { parseScenario } from '../shared/schema/parseScenario.js'
import type { ActionResult, RoomState } from '../shared/types/coop.js'
import type { Scenario } from '../shared/types/scenario.js'
import { requireUser, type AuthedRequest } from './auth.js'

/** No I or O: they read as 1 and 0. */
const LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ'
const CODE = /^[A-Z]{2}-\d{4}$/

export const newRoomCode = () =>
  `${LETTERS[randomInt(LETTERS.length)]}${LETTERS[randomInt(LETTERS.length)]}-${String(randomInt(10_000)).padStart(4, '0')}`

/** "gh4821", "GH 4821" and "gh-4821" are all GH-4821. */
export function normalizeRoomCode(value: unknown): string | null {
  const raw = String(value ?? '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
  const code = `${raw.slice(0, 2)}-${raw.slice(2)}`
  return CODE.test(code) ? code : null
}

/** 1–24 characters; defaults to the start of the player's email. */
function displayName(value: unknown, email: string): string {
  const name = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, 24) : ''
  return name || email.split('@')[0].slice(0, 24)
}

const newId = (prefix: string) => `${prefix}${Date.now().toString(36)}${randomBytes(3).toString('hex')}`

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message)
  }
}

/**
 * Co-op rooms. Every change goes through the shared engine here, so the
 * browser never decides what a player may read or what a string unlocks.
 * Players poll GET /:code about once a second; it is read-only unless the room changed.
 */
export function roomsRouter(rooms: RoomStore, cases: CaseStore, accounts: AccountStore): Router {
  const router = Router()
  router.use(requireUser(accounts))

  const send = (res: Response, e: unknown) => {
    if (e instanceof HttpError) res.status(e.status).json({ error: e.message })
    else throw e
  }

  const codeOf = (req: AuthedRequest) => {
    const code = normalizeRoomCode(req.params.code)
    if (!code) throw new HttpError(400, 'Room codes look like GH-4821.')
    return code
  }

  /** Read–change–write with retries: another player's change in between just means try again. */
  async function mutate<R>(code: string, change: (state: RoomState, scenario: Scenario) => { state: RoomState; result: R }) {
    for (let attempt = 0; attempt < 8; attempt++) {
      const room = await rooms.get(code)
      if (!room) throw new HttpError(404, `No room ${code}. Check the code, or ask the host for a new one.`)
      const { state, result } = change(room.state, room.scenario)
      if (state === room.state) return { state, version: room.version, result }
      if (await rooms.update(code, room.version, state, Date.now())) return { state, version: room.version + 1, result }
    }
    throw new HttpError(503, 'The room is busy. Try again.')
  }

  const online = async (code: string, me: string) => {
    const seen = await rooms.presence(code)
    const now = Date.now()
    return [...new Set([me, ...Object.entries(seen).filter(([, t]) => now - t < ONLINE_MS).map(([id]) => id)])]
  }

  /** Body `{ caseId }` for a case on this server, or `{ scenario }` for one the host has locally; plus `{ name }`. */
  router.post('/', async (req: AuthedRequest, res) => {
    const user = req.user!
    let scenario: Scenario | undefined
    if (typeof req.body?.caseId === 'string' && !req.body.scenario) {
      scenario = (await cases.get(req.body.caseId))?.scenario as Scenario | undefined
      if (!scenario) return void res.status(404).json({ error: `No case "${req.body.caseId}" on the server.` })
    } else {
      const parsed = parseScenario(req.body?.scenario)
      if (!parsed.ok) return void res.status(422).json({ error: 'The case is not valid.', errors: parsed.errors })
      scenario = parsed.scenario
    }
    const now = Date.now()
    for (let attempt = 0; attempt < 10; attempt++) {
      const state = createRoomState(newRoomCode(), scenario, { id: user.id, name: displayName(req.body?.name, user.email) }, now)
      if (await rooms.create(state, scenario, now)) {
        await rooms.touch(state.code, user.id, now)
        return void res.status(201).json({ code: state.code, version: 1, state })
      }
    }
    res.status(503).json({ error: 'Could not find a free room code. Try again.' })
  })

  /**
   * `?v=<version>`: the state is sent only when it changed. Members get the
   * whole room; anyone else (about to join) only who is in it.
   * `&m=<message id>`: also the chat messages after that id (0: the latest ones).
   */
  router.get('/:code', async (req: AuthedRequest, res) => {
    try {
      const code = codeOf(req)
      const me = req.user!.id
      const known = Number(req.query.v) || 0
      const polled = await rooms.poll(code, me, known)
      if (!polled) throw new HttpError(404, `No room ${code}. Check the code, or ask the host for a new one.`)
      if (!polled.member) {
        const { caseTitle, episode, status, players, hostId } = (await rooms.get(code))!.state
        const preview = { code, caseTitle, episode, status, hostId, players: players.map((p) => ({ id: p.id, name: p.name })) }
        return void res.json({ member: false, preview })
      }
      const state = polled.state
      const after = req.query.m === undefined ? null : Math.max(0, Number(req.query.m) || 0)
      const [, presence, messages] = await Promise.all([
        rooms.touch(code, me, Date.now()),
        rooms.presence(code),
        after === null ? undefined : rooms.messages(code, after),
      ])
      res.json({ member: true, version: polled.version, ...(state ? { state } : {}), presence, ...(messages ? { messages } : {}), now: Date.now() })
    } catch (e) {
      send(res, e)
    }
  })

  router.post('/:code/join', async (req: AuthedRequest, res) => {
    try {
      const code = codeOf(req)
      const user = req.user!
      const name = displayName(req.body?.name, user.email)
      const out = await mutate(code, (state) => {
        const step = joinRoom(state, { id: user.id, name }, Date.now())
        if ('error' in step) throw new HttpError(step.status, step.error)
        return { state: step.state, result: null }
      })
      await rooms.touch(code, user.id, Date.now())
      res.json({ version: out.version, state: out.state })
    } catch (e) {
      send(res, e)
    }
  })

  router.post('/:code/leave', async (req: AuthedRequest, res) => {
    try {
      const code = codeOf(req)
      const out = await mutate(code, (state) => ({ state: leaveRoom(state, req.user!.id, Date.now()), result: null }))
      res.json({ version: out.version })
    } catch (e) {
      send(res, e)
    }
  })

  router.post('/:code/start', async (req: AuthedRequest, res) => {
    try {
      const code = codeOf(req)
      const out = await mutate(code, (state) => {
        const step = startRoom(state, req.user!.id, Date.now())
        if ('error' in step) throw new HttpError(step.status, step.error)
        return { state: step.state, result: null }
      })
      res.json({ version: out.version, state: out.state })
    } catch (e) {
      send(res, e)
    }
  })

  /** Body `{ text }`: a chat message to the room. Replies with the stored message. */
  router.post('/:code/chat', async (req: AuthedRequest, res) => {
    try {
      const code = codeOf(req)
      const me = req.user!.id
      const text = typeof req.body?.text === 'string' ? req.body.text.replace(/\r\n?/g, '\n').replace(/\n{3,}/g, '\n\n').trim() : ''
      if (!text) throw new HttpError(400, 'Write something first.')
      if (text.length > CHAT_MAX_LENGTH) throw new HttpError(413, `Messages can be at most ${CHAT_MAX_LENGTH} characters.`)
      const name = await rooms.seat(code, me)
      if (name === undefined) throw new HttpError(404, `No room ${code}.`)
      if (name === null) throw new HttpError(403, 'You are not in this room.')
      const now = Date.now()
      const [message] = await Promise.all([rooms.say(code, me, name, text, now), rooms.touch(code, me, now)])
      res.status(201).json({ message })
    } catch (e) {
      send(res, e)
    }
  })

  /** The case as this player may see it: other roles' files and every answer are left out until the case ends. */
  router.get('/:code/case', async (req: AuthedRequest, res) => {
    try {
      const code = codeOf(req)
      const room = await rooms.get(code)
      if (!room) throw new HttpError(404, `No room ${code}.`)
      if (!findPlayer(room.state, req.user!.id)) throw new HttpError(403, 'You are not in this room.')
      if (room.state.status === 'lobby') throw new HttpError(409, 'The investigation has not started yet.')
      res.set('Cache-Control', 'no-store')
      res.json({ version: room.version, ...caseForPlayer(room.scenario, room.state, req.user!.id) })
    } catch (e) {
      send(res, e)
    }
  })

  /** Body `{ action }` (see RoomAction). Replies with the result and the room's new state. */
  router.post('/:code/action', async (req: AuthedRequest, res) => {
    try {
      const code = codeOf(req)
      const me = req.user!.id
      const action = parseRoomAction(req.body?.action)
      if (!action) throw new HttpError(400, 'Unknown or malformed action.')
      const present = action.type === 'SIGN_OFF_DEDUCTION' ? await online(code, me) : [me]
      const out = await mutate<ActionResult>(code, (state, scenario) =>
        applyRoomAction(state, scenario, me, action, { now: Date.now(), online: present, newId }),
      )
      await rooms.touch(code, me, Date.now())
      const status = out.result.ok ? 200 : (out.result.status ?? 409)
      res.status(status).json({ result: out.result, version: out.version, state: out.state })
    } catch (e) {
      send(res, e)
    }
  })

  return router
}
