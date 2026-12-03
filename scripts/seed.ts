/**
 * Loads case JSON files into the database (insert or replace by id).
 *
 *   npm run seed                       # the frontend's generated cases
 *   npm run seed -- path/to/a.json dir/   # specific files or folders
 *
 * Files that fail validation are skipped and reported.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { loadConfig } from '../src/config.js'
import { openDatabase } from '../src/database.js'
import { openCaseStore } from '../src/db.js'
import { parseScenario } from '../src/shared/schema/parseScenario.js'

const config = loadConfig()
const targets = process.argv.slice(2)
if (!targets.length) targets.push(resolve(process.env.FRONTEND_DIR ?? '../investigation', 'src/data/scenarios/generated'))

const files = targets.flatMap((t) =>
  statSync(t).isDirectory()
    ? readdirSync(t)
        .filter((f) => f.endsWith('.json'))
        .map((f) => join(t, f))
    : [t],
)

const database = openDatabase(config.databaseUrl, config.databaseAuthToken)
const store = openCaseStore(database)
let saved = 0
for (const file of files) {
  const text = readFileSync(file, 'utf8')
  if (!text.trim()) {
    console.log(`– ${basename(file)}: empty, skipped`)
    continue
  }
  const result = parseScenario(text)
  if (!result.ok) {
    console.log(`✗ ${basename(file)}: ${result.errors.length} error(s), skipped`)
    for (const e of result.errors.slice(0, 5)) console.log(`    ${e}`)
    continue
  }
  if (config.reservedIds.includes(result.scenario.id)) {
    console.log(`– ${basename(file)}: "${result.scenario.id}" is built into the game, skipped`)
    continue
  }
  const { created, summary } = await store.save(result.scenario)
  saved++
  console.log(`✓ ${basename(file)} → ${summary.id} (Ep. ${summary.episode}, level ${summary.level}) ${created ? 'added' : 'replaced'}`)
}
database.close()
console.log(`\n${saved}/${files.length} cases saved to ${config.databaseUrl}`)
