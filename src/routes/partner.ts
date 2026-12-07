import { Router, type RequestHandler } from 'express'
import type { AccountStore } from '../accounts.js'
import type { Config } from '../config.js'
import { askPartner, geminiCaller, PartnerError, partnerRequest, type CallModel } from '../partner.js'
import { requireUser, type AuthedRequest } from './auth.js'

/** Per player, in memory (each server instance counts separately): keeps one player from spending the key. */
function perUserLimit(perMinute: number, perDay: number): RequestHandler {
  const minute = new Map<string, { count: number; resetAt: number }>()
  const day = new Map<string, { count: number; resetAt: number }>()
  const hit = (map: typeof minute, key: string, windowMs: number, limit: number, now: number) => {
    const entry = map.get(key)
    if (!entry || entry.resetAt <= now) {
      map.set(key, { count: 1, resetAt: now + windowMs })
      return true
    }
    entry.count++
    return entry.count <= limit
  }
  return (req: AuthedRequest, res, next) => {
    const now = Date.now()
    const key = req.user!.id
    if (!hit(minute, key, 60_000, perMinute, now) || !hit(day, key, 86_400_000, perDay, now)) {
      res.status(429).json({ error: 'Your partner needs a smoke break. Give it a minute.' })
      return
    }
    next()
  }
}

/** POST /api/partner — one chat turn with the AI partner (logged-in players). */
export function partnerRouter(accounts: AccountStore, config: Config, call?: CallModel): Router {
  const router = Router()
  router.use(requireUser(accounts))

  router.get('/', (_req, res) => {
    res.json({ available: Boolean(config.geminiApiKey || call) })
  })

  router.post('/', perUserLimit(12, 400), async (req: AuthedRequest, res) => {
    const caller = call ?? (config.geminiApiKey ? geminiCaller(config.geminiApiKey) : undefined)
    if (!caller) {
      res.status(503).json({ error: 'The AI partner is not set up on this server (GEMINI_API_KEY).' })
      return
    }
    const parsed = partnerRequest.safeParse(req.body)
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid request.' })
      return
    }
    try {
      res.json(await askPartner(parsed.data, config.geminiModels, caller))
    } catch (e) {
      if (e instanceof PartnerError) res.status(e.status).json({ error: e.message })
      else throw e
    }
  })

  return router
}
