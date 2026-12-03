import { existsSync } from 'node:fs'

// Load .env if present (Node's built-in loader; real env vars win).
if (existsSync('.env')) process.loadEnvFile('.env')

function list(value: string | undefined, fallback: string[]): string[] {
  const items = value
    ?.split(',')
    .map((s) => s.trim())
    .filter(Boolean)
  return items?.length ? items : fallback
}

export interface Config {
  port: number
  databasePath: string
  /** Bearer token for writes. Empty = writes disabled (read-only API). */
  adminToken: string
  /** Allowed browser origins; ["*"] allows any. */
  corsOrigins: string[]
  /** Case ids that belong to cases built into the game and can't be stored. */
  reservedIds: string[]
  bodyLimit: string
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  return {
    port: Number(env.PORT) || 8787,
    databasePath: env.DATABASE_PATH || './data/noir.db',
    adminToken: env.ADMIN_TOKEN ?? '',
    corsOrigins: list(env.CORS_ORIGINS, ['http://localhost:5173']),
    reservedIds: list(env.RESERVED_IDS, ['harbor-lights']),
    bodyLimit: env.BODY_LIMIT || '5mb',
  }
}
