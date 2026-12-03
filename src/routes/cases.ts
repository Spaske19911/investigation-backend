import { Router, type Response } from 'express'
import { requireAdmin } from '../auth'
import type { Config } from '../config'
import type { CaseStore } from '../db'
import { parseScenario } from '../shared/schema/parseScenario'
import type { Scenario } from '../shared/types/scenario'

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

export function casesRouter(store: CaseStore, config: Config): Router {
  const router = Router()
  const admin = requireAdmin(config.adminToken)

  /** Library listing: summaries only. */
  router.get('/', (_req, res) => {
    res.json({ cases: store.list() })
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

  router.get('/:id', (req, res) => {
    const found = store.get(req.params.id)
    if (!found) {
      res.status(404).json({ error: `No case "${req.params.id}".` })
      return
    }
    res.json(found)
  })

  /** Create. 409 if the id is taken; send `?overwrite=1` (or use PUT) to replace. */
  router.post('/', admin, (req, res) => {
    const parsed = readCase(req.body, res, config)
    if (!parsed) return
    const overwrite = req.query.overwrite === '1' || req.query.overwrite === 'true'
    if (!overwrite && store.exists(parsed.scenario.id)) {
      res.status(409).json({ error: `A case "${parsed.scenario.id}" already exists.`, exists: true })
      return
    }
    const { summary, created } = store.save(parsed.scenario)
    res.status(created ? 201 : 200).json({ case: summary, created, warnings: parsed.warnings })
  })

  /** Create or replace the case with this id. */
  router.put('/:id', admin, (req, res) => {
    const parsed = readCase(req.body, res, config)
    if (!parsed) return
    if (parsed.scenario.id !== req.params.id) {
      res.status(400).json({ error: `The URL says "${req.params.id}" but the case's id is "${parsed.scenario.id}".` })
      return
    }
    const { summary, created } = store.save(parsed.scenario)
    res.status(created ? 201 : 200).json({ case: summary, created, warnings: parsed.warnings })
  })

  router.delete('/:id', admin, (req, res) => {
    if (!store.remove(String(req.params.id))) {
      res.status(404).json({ error: `No case "${req.params.id}".` })
      return
    }
    res.status(204).end()
  })

  return router
}
