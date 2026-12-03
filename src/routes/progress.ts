import { Router } from 'express'
import type { AccountStore } from '../accounts.js'
import { requireUser, type AuthedRequest } from './auth.js'

/** One case's progress may not exceed this (the board of a big case is ~50 KB). */
const MAX_PROGRESS_BYTES = 512 * 1024
const SCENARIO_ID = /^[a-z0-9][a-z0-9-]{0,99}$/

/** The logged-in player's progress, one entry per case. */
export function progressRouter(accounts: AccountStore): Router {
  const router = Router()
  router.use(requireUser(accounts))

  /** `{ progress: { [caseId]: { data, updatedAt } } }` */
  router.get('/', async (req: AuthedRequest, res) => {
    res.json({ progress: await accounts.getProgress(req.user!.id) })
  })

  /** Body `{ data, updatedAt }`. A copy older than the stored one is ignored (409 with the stored time). */
  router.put('/:scenarioId', async (req: AuthedRequest, res) => {
    const scenarioId = String(req.params.scenarioId)
    const { data, updatedAt } = req.body ?? {}
    if (!SCENARIO_ID.test(scenarioId)) {
      res.status(400).json({ error: 'Invalid case id.' })
      return
    }
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      res.status(400).json({ error: '`data` must be the progress object.' })
      return
    }
    if (JSON.stringify(data).length > MAX_PROGRESS_BYTES) {
      res.status(413).json({ error: 'Progress is too large.' })
      return
    }
    const time = Number.isFinite(updatedAt) ? Number(updatedAt) : Date.now()
    const result = await accounts.putProgress(req.user!.id, scenarioId, { data, updatedAt: time })
    res.status(result.saved ? 200 : 409).json(result)
  })

  router.delete('/:scenarioId', async (req: AuthedRequest, res) => {
    await accounts.deleteProgress(req.user!.id, String(req.params.scenarioId))
    res.status(204).end()
  })

  return router
}
