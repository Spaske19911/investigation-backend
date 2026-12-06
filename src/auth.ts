import { createHash, timingSafeEqual } from 'node:crypto'
import type { Request, RequestHandler } from 'express'

const digest = (s: string) => createHash('sha256').update(s).digest()

/** True when the request carries the admin token (false if none is configured). */
export function isAdminRequest(adminToken: string, req: Request): boolean {
  if (!adminToken) return false
  const match = /^Bearer\s+(.+)$/i.exec(req.get('authorization') ?? '')
  return Boolean(match) && timingSafeEqual(digest(match![1].trim()), digest(adminToken))
}

/**
 * Writes need `Authorization: Bearer <ADMIN_TOKEN>`. With no token configured
 * the API is read-only, so a forgotten env var never leaves writes open.
 */
export function requireAdmin(adminToken: string): RequestHandler {
  const expected = adminToken ? digest(adminToken) : null
  return (req, res, next) => {
    if (!expected) {
      res.status(503).json({ error: 'Writes are disabled: ADMIN_TOKEN is not set on the server.' })
      return
    }
    const match = /^Bearer\s+(.+)$/i.exec(req.get('authorization') ?? '')
    if (!match || !timingSafeEqual(digest(match[1].trim()), expected)) {
      res.status(401).json({ error: 'Missing or wrong admin token.' })
      return
    }
    next()
  }
}
