/**
 * Entry point. On Vercel the default export is the request handler; anywhere
 * else (npm run dev / npm start) the app also listens on PORT.
 */
import express from 'express'
import { createApp } from './createApp.js'
import { loadConfig } from './config.js'
import { openCaseStore } from './db.js'

const config = loadConfig()
const store = openCaseStore(config.databaseUrl, config.databaseAuthToken)
const app = createApp(store, config, express())

export default app

if (!process.env.VERCEL) {
  if (process.env.NODE_ENV === 'production' && !config.databaseUrl.startsWith('file:') && !config.databaseAuthToken)
    console.warn('DATABASE_AUTH_TOKEN is empty; a hosted database will refuse the connection.')
  const server = app.listen(config.port, () => {
    console.log(`Noir Casefiles API on http://localhost:${config.port}`)
    console.log(`  database: ${config.databaseUrl}`)
    console.log(`  writes:   ${config.adminToken ? 'enabled (admin token set)' : 'DISABLED — set ADMIN_TOKEN to allow saving cases'}`)
    console.log(`  CORS:     ${config.corsOrigins.join(', ')}`)
  })
  const shutdown = () =>
    server.close(() => {
      store.close()
      process.exit(0)
    })
  process.on('SIGINT', shutdown)
  process.on('SIGTERM', shutdown)
}
