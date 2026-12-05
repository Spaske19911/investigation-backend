/**
 * Copies the case schema and validator from the frontend project into
 * src/shared, so the API accepts exactly the cases the game accepts.
 *
 *   npm run sync:shared                     # frontend at ../investigation
 *   FRONTEND_DIR=/path/to/app npm run sync:shared
 *
 * Run it whenever the frontend's scenario types, schema or validator change.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const frontend = resolve(root, process.env.FRONTEND_DIR ?? '../investigation')

const FILES = [
  'types/scenario.ts',
  'types/game.ts',
  'types/coop.ts',
  'schema/scenarioSchema.ts',
  'schema/parseScenario.ts',
  'engine/validateScenario.ts',
  'engine/difficulty.ts',
  'engine/passcode.ts',
  'engine/richText.ts',
  'engine/rules.ts',
  'engine/deduction.ts',
  'engine/layout.ts',
  'engine/coop.ts',
]

const HEADER = '// Copied from the frontend (src/{file}) by `npm run sync:shared`. Do not edit here.\n'

for (const file of FILES) {
  const from = resolve(frontend, 'src', file)
  const to = resolve(root, 'src/shared', file)
  // Node ES modules need explicit extensions: './scenario' → './scenario.js'
  const source = readFileSync(from, 'utf8').replace(/((?:from|import)\s+['"])(\.{1,2}\/[^'"]+?)(?<!\.js)(['"])/g, '$1$2.js$3')
  mkdirSync(dirname(to), { recursive: true })
  writeFileSync(to, HEADER.replace('{file}', file) + source)
  console.log(`✓ ${file}`)
}
console.log(`\nSynced ${FILES.length} files from ${frontend}`)
