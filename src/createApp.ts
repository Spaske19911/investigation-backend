import cors from 'cors'
import express, { type ErrorRequestHandler, type Express } from 'express'
import type { Config } from './config.js'
import type { AccountStore } from './accounts.js'
import type { CaseStore } from './db.js'
import { authRouter } from './routes/auth.js'
import { casesRouter } from './routes/cases.js'
import { partnerRouter } from './routes/partner.js'
import { progressRouter } from './routes/progress.js'
import { roomsRouter } from './routes/rooms.js'
import type { RoomStore } from './rooms.js'
import { solvesRouter } from './routes/solves.js'

export interface Stores {
  cases: CaseStore
  accounts: AccountStore
  rooms: RoomStore
}

/** Sets up routes on `app` (server.ts passes its own, so Vercel sees the express import there). */
export function createApp({ cases: store, accounts, rooms }: Stores, config: Config, app: Express = express()) {
  app.disable('x-powered-by')
  // Behind Vercel's (or any host's) proxy: req.ip is the player's address, for the login limit.
  app.set('trust proxy', 1)

  app.use(
    cors({
      origin: config.corsOrigins.includes('*') ? true : config.corsOrigins,
      methods: ['GET', 'POST', 'PUT', 'DELETE'],
      allowedHeaders: ['Content-Type', 'Authorization'],
      maxAge: 600,
    }),
  )
  app.use(express.json({ limit: config.bodyLimit }))

  app.get('/health', async (_req, res) => {
    try {
      res.json({ ok: true, cases: await store.count(), writes: Boolean(config.adminToken) })
    } catch (e) {
      res.status(503).json({ ok: false, error: `Database unavailable: ${(e as Error).message}`, writes: Boolean(config.adminToken) })
    }
  })
  app.get('/', (_req, res) => {
    res.json({ name: 'Noir Casefiles API', health: '/health', cases: '/api/cases', rooms: '/api/rooms' })
  })
  app.use('/api/cases', casesRouter(store, config, accounts))
  app.use('/api/auth', authRouter(accounts))
  app.use('/api/progress', progressRouter(accounts))
  app.use('/api/solves', solvesRouter(accounts))
  app.use('/api/rooms', roomsRouter(rooms, store, accounts))
  app.use('/api/partner', partnerRouter(accounts, config))

  app.use((req, res) => {
    res.status(404).json({ error: `No route ${req.method} ${req.path}` })
  })

  const onError: ErrorRequestHandler = (err, _req, res, _next) => {
    const status = typeof err?.status === 'number' ? err.status : 500
    if (status === 400 && err?.type === 'entity.parse.failed') {
      res.status(400).json({ error: `Not valid JSON: ${err.message}` })
      return
    }
    if (status === 413) {
      res.status(413).json({ error: `The case is too large (limit ${config.bodyLimit}).` })
      return
    }
    if (status >= 500) console.error(err)
    res.status(status).json({ error: status >= 500 ? 'Internal server error' : String(err?.message ?? err) })
  }
  app.use(onError)

  return app
}
