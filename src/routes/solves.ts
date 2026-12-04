import { Router } from 'express'
import type { AccountStore } from '../accounts.js'
import { requireUser, userFromRequest, type AuthedRequest } from './auth.js'

const SCENARIO_ID = /^[a-z0-9][a-z0-9-]{0,99}$/
/** Below this a "solve" can't be real reading; above it the clock was clearly wrong. */
const MIN_MS = 30_000
const MAX_MS = 30 * 86_400_000

/** "ana.petrovic@gmail.com" → "ana***@gmail.com": recognisable to its owner, not a mailing list. */
export function maskEmail(email: string): string {
  const [local, domain = ''] = email.split('@')
  return `${local.slice(0, Math.min(3, Math.max(1, local.length - 1)))}***@${domain}`
}

/** Case times: players report their first solve; anyone can read the fastest. */
export function solvesRouter(accounts: AccountStore): Router {
  const router = Router()

  /** Body `{ elapsedMs }`. 201 when recorded, 200 when the player had already solved it (first time is kept). */
  router.post('/:scenarioId', requireUser(accounts), async (req: AuthedRequest, res) => {
    const scenarioId = String(req.params.scenarioId)
    const elapsedMs = Number(req.body?.elapsedMs)
    if (!SCENARIO_ID.test(scenarioId)) {
      res.status(400).json({ error: 'Invalid case id.' })
      return
    }
    if (!Number.isFinite(elapsedMs) || elapsedMs < MIN_MS || elapsedMs > MAX_MS) {
      res.status(400).json({ error: 'Invalid solve time.' })
      return
    }
    const recorded = await accounts.recordSolve(req.user!.id, scenarioId, elapsedMs)
    res.status(recorded ? 201 : 200).json({ recorded })
  })

  /** `?limit=10`. Logged-in players also get their own entry as `you`. */
  router.get('/:scenarioId', async (req, res) => {
    const scenarioId = String(req.params.scenarioId)
    if (!SCENARIO_ID.test(scenarioId)) {
      res.status(400).json({ error: 'Invalid case id.' })
      return
    }
    const limit = Math.min(50, Math.max(1, Number(req.query.limit) || 10))
    const user = await userFromRequest(accounts, req)
    const board = await accounts.leaderboard(scenarioId, limit, user?.id)
    const entry = (r: (typeof board.top)[number]) => ({
      rank: r.rank,
      player: maskEmail(r.email),
      elapsedMs: r.elapsedMs,
      solvedAt: r.solvedAt,
      you: r.userId === user?.id,
    })
    res.json({ total: board.total, top: board.top.map(entry), you: board.mine ? entry(board.mine) : null })
  })

  return router
}
