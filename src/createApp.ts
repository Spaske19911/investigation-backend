import cors from 'cors'
import express, { type ErrorRequestHandler, type Express } from 'express'
import type { Config } from './config.js'
import type { CaseStore } from './db.js'
import { casesRouter } from './routes/cases.js'

/** Sets up routes on `app` (server.ts passes its own, so Vercel sees the express import there). */
export function createApp(store: CaseStore, config: Config, app: Express = express()) {
  app.disable('x-powered-by')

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
    res.json({ name: 'Noir Casefiles API', health: '/health', cases: '/api/cases' })
  })
  app.use('/api/cases', casesRouter(store, config))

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
