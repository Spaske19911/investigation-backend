import { Router, type RequestHandler, type Response } from 'express'
import type { AccountStore } from '../accounts.js'
import { isAdminRequest } from '../auth.js'
import type { Config } from '../config.js'
import type { CaseStore } from '../db.js'
import { parseScenario } from '../shared/schema/parseScenario.js'
import type { Scenario } from '../shared/types/scenario.js'
import { userFromRequest, type AuthedRequest } from './auth.js'

interface WriterRequest extends AuthedRequest {
  admin?: boolean
}

/**
 * Writes need the admin token or a logged-in player's session. Players add
 * cases for everyone; only the player who added a case (or the admin) may
 * replace or delete it.
 */
function requireWriter(config: Config, accounts: AccountStore): RequestHandler {
  return async (req: WriterRequest, res, next) => {
    if (isAdminRequest(config.adminToken, req)) {
      req.admin = true
      return next()
    }
    const user = await userFromRequest(accounts, req)
    if (!user) {
      res.status(401).json({ error: 'Log in to add cases (or use the admin key).', loggedOut: true })
      return
    }
    req.user = user
    next()
  }
}

/** May this request replace or delete the case? (`owner` from CaseStore.owner) */
const mayChange = (req: WriterRequest, owner: string | null) => Boolean(req.admin) || (owner !== null && owner === req.user?.id)
const NOT_YOURS = 'Only the player who added this case (or the admin) can change or delete it. Give your case another id.'

/**
 * Validates a request body as a case. Accepts the case itself or
 * `{ "scenario": … }` (the shape the frontend's save endpoint uses).
 */
function readCase(body: unknown, res: Response, config: Config): { scenario: Scenario; warnings: string[] } | null {
  const input = body && typeof body === 'object' && 'scenario' in body ? (body as { scenario: unknown }).scenario : body
  const result = parseScenario(input)
  if (!result.ok) {
    res.status(422).json({ error: 'The case is not valid.', errors: result.errors, warnings: result.warnings })
    return null
  }
  if (config.reservedIds.includes(result.scenario.id)) {
    res.status(409).json({ error: `"${result.scenario.id}" is a case built into the game. Give the case another id.` })
    return null
  }
  return { scenario: result.scenario, warnings: result.warnings }
}

export function casesRouter(store: CaseStore, config: Config, accounts: AccountStore): Router {
  const router = Router()
  const writer = requireWriter(config, accounts)

  /** Library listing: summaries, or `?full=1` for `{ summary, scenario }` of every case. */
  router.get('/', async (req, res) => {
    const full = req.query.full === '1' || req.query.full === 'true'
    res.json({ cases: full ? await store.listFull() : await store.list() })
  })

  /** Dry run: would this case be accepted? Nothing is stored. */
  router.post('/validate', (req, res) => {
    const result = parseScenario(req.body && typeof req.body === 'object' && 'scenario' in req.body ? req.body.scenario : req.body)
    res.status(result.ok ? 200 : 422).json(
      result.ok
        ? { ok: true, id: result.scenario.id, warnings: result.warnings, acts: result.acts }
        : { ok: false, errors: result.errors, warnings: result.warnings },
    )
  })

  router.get('/:id', async (req, res) => {
    const found = await store.get(req.params.id)
    if (!found) {
      res.status(404).json({ error: `No case "${req.params.id}".` })
      return
    }
    res.json(found)
  })

  /** Create. 409 if the id is taken; send `?overwrite=1` (or use PUT) to replace. */
  router.post('/', writer, async (req: WriterRequest, res) => {
    const parsed = readCase(req.body, res, config)
    if (!parsed) return
    const overwrite = req.query.overwrite === '1' || req.query.overwrite === 'true'
    const owner = await store.owner(parsed.scenario.id)
    if (owner !== undefined && !mayChange(req, owner)) {
      res.status(403).json({ error: `A case "${parsed.scenario.id}" already exists. ${NOT_YOURS}`, exists: true, canReplace: false })
      return
    }
    if (!overwrite && owner !== undefined) {
      res.status(409).json({ error: `A case "${parsed.scenario.id}" already exists.`, exists: true, canReplace: true })
      return
    }
    const { summary, created } = await store.save(parsed.scenario, req.user?.id)
    res.status(created ? 201 : 200).json({ case: summary, created, warnings: parsed.warnings })
  })

  /** Create or replace the case with this id. */
  router.put('/:id', writer, async (req: WriterRequest, res) => {
    const parsed = readCase(req.body, res, config)
    if (!parsed) return
    if (parsed.scenario.id !== req.params.id) {
      res.status(400).json({ error: `The URL says "${req.params.id}" but the case's id is "${parsed.scenario.id}".` })
      return
    }
    const owner = await store.owner(parsed.scenario.id)
    if (owner !== undefined && !mayChange(req, owner)) {
      res.status(403).json({ error: NOT_YOURS })
      return
    }
    const { summary, created } = await store.save(parsed.scenario, req.user?.id)
    res.status(created ? 201 : 200).json({ case: summary, created, warnings: parsed.warnings })
  })

  router.delete('/:id', writer, async (req: WriterRequest, res) => {
    const owner = await store.owner(String(req.params.id))
    if (owner !== undefined && !mayChange(req, owner)) {
      res.status(403).json({ error: NOT_YOURS })
      return
    }
    if (!(await store.remove(String(req.params.id)))) {
      res.status(404).json({ error: `No case "${req.params.id}".` })
      return
    }
    res.status(204).end()
  })

  return router
}
