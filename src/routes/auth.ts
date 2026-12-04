import { Router, type Request, type RequestHandler } from 'express'
import type { AccountStore, User } from '../accounts.js'
import { dummyHash, hashPassword, verifyPassword } from '../passwords.js'

export const PASSWORD_MIN = 8
const PASSWORD_MAX = 200
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

/** Lower-cased and trimmed, so "Ana@X.com " and "ana@x.com" are one account. */
const normalizeEmail = (value: unknown) => (typeof value === 'string' ? value.trim().toLowerCase() : '')

export interface AuthedRequest extends Request {
  user?: User
  token?: string
}

const bearer = (req: Request) => /^Bearer\s+(.+)$/i.exec(req.get('authorization') ?? '')?.[1].trim() ?? ''

/** The logged-in player, if the request carries a valid session token (optional login). */
export async function userFromRequest(accounts: AccountStore, req: Request): Promise<User | undefined> {
  const token = bearer(req)
  return token ? accounts.userForToken(token) : undefined
}

/** Requires `Authorization: Bearer <session token>`; sets req.user. */
export function requireUser(accounts: AccountStore): RequestHandler {
  return async (req: AuthedRequest, res, next) => {
    const token = bearer(req)
    const user = token ? await accounts.userForToken(token) : undefined
    if (!user) {
      res.status(401).json({ error: 'Please log in again.', loggedOut: true })
      return
    }
    req.user = user
    req.token = token
    next()
  }
}

/**
 * Slows down password guessing: at most `limit` attempts per IP in `windowMs`.
 * In memory, so each server instance counts separately; enough to stop scripts.
 */
function rateLimit(limit: number, windowMs: number): RequestHandler {
  const hits = new Map<string, { count: number; resetAt: number }>()
  return (req, res, next) => {
    const now = Date.now()
    const key = req.ip ?? 'unknown'
    const entry = hits.get(key)
    if (!entry || entry.resetAt <= now) {
      hits.set(key, { count: 1, resetAt: now + windowMs })
      if (hits.size > 10_000) for (const [k, v] of hits) if (v.resetAt <= now) hits.delete(k)
      next()
      return
    }
    if (++entry.count > limit) {
      res.set('Retry-After', String(Math.ceil((entry.resetAt - now) / 1000)))
      res.status(429).json({ error: 'Too many attempts. Wait a few minutes and try again.' })
      return
    }
    next()
  }
}

export function authRouter(accounts: AccountStore): Router {
  const router = Router()
  const limited = rateLimit(20, 15 * 60_000)

  router.post('/register', limited, async (req, res) => {
    const email = normalizeEmail(req.body?.email)
    const password = typeof req.body?.password === 'string' ? req.body.password : ''
    if (!EMAIL.test(email) || email.length > 254) {
      res.status(400).json({ error: 'Enter a valid email address.', field: 'email' })
      return
    }
    if (password.length < PASSWORD_MIN || password.length > PASSWORD_MAX) {
      res.status(400).json({ error: `The password needs at least ${PASSWORD_MIN} characters.`, field: 'password' })
      return
    }
    const user = await accounts.createUser(email, await hashPassword(password))
    if (!user) {
      res.status(409).json({ error: 'An account with this email already exists. Log in instead.', field: 'email' })
      return
    }
    const session = await accounts.createSession(user.id)
    res.status(201).json({ user, ...session })
  })

  router.post('/login', limited, async (req, res) => {
    const email = normalizeEmail(req.body?.email)
    const password = typeof req.body?.password === 'string' ? req.body.password : ''
    const found = email ? await accounts.findUserByEmail(email) : undefined
    // Same work and same answer whether the email or the password is wrong.
    const ok = await verifyPassword(password.slice(0, PASSWORD_MAX), found?.passwordHash ?? (await dummyHash()))
    if (!found || !ok) {
      res.status(401).json({ error: 'Wrong email or password.' })
      return
    }
    const { passwordHash: _hash, ...user } = found
    void _hash
    const session = await accounts.createSession(user.id)
    res.json({ user, ...session })
  })

  router.get('/me', requireUser(accounts), (req: AuthedRequest, res) => {
    res.json({ user: req.user })
  })

  router.post('/logout', requireUser(accounts), async (req: AuthedRequest, res) => {
    await accounts.deleteSession(req.token!)
    res.status(204).end()
  })

  return router
}
