import { createApp } from './app'
import { loadConfig } from './config'
import { openCaseStore } from './db'

const config = loadConfig()
const store = openCaseStore(config.databasePath)
const app = createApp(store, config)

const server = app.listen(config.port, () => {
  console.log(`Noir Casefiles API on http://localhost:${config.port}`)
  console.log(`  database: ${config.databasePath} (${store.list().length} cases)`)
  console.log(`  writes:   ${config.adminToken ? 'enabled (admin token set)' : 'DISABLED — set ADMIN_TOKEN to allow saving cases'}`)
  console.log(`  CORS:     ${config.corsOrigins.join(', ')}`)
})

function shutdown() {
  server.close(() => {
    store.close()
    process.exit(0)
  })
}
process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)
