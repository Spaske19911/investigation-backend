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
  /** libSQL URL: file:… locally, libsql://… for Turso (needed on Vercel). */
  databaseUrl: string
  databaseAuthToken: string
  /** Bearer token for writes. Empty = writes disabled (read-only API). */
  adminToken: string
  /** Allowed browser origins; ["*"] allows any. */
  corsOrigins: string[]
  /** Case ids that belong to cases built into the game and can't be stored. */
  reservedIds: string[]
  bodyLimit: string
  /** Gemini API key for the AI partner. Empty = the partner is off (503). */
  geminiApiKey: string
  /** Models tried in order (the next one when a model is busy). */
  geminiModels: string[]
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  return {
    port: Number(env.PORT) || 8787,
    // TURSO_* are the names Vercel's Turso integration sets.
    databaseUrl: env.DATABASE_URL || env.TURSO_DATABASE_URL || 'file:./data/noir.db',
    databaseAuthToken: env.DATABASE_AUTH_TOKEN || env.TURSO_AUTH_TOKEN || '',
    adminToken: env.ADMIN_TOKEN ?? '',
    // Default: any site. Safe here: reads are public, and writes need the admin key in the
    // Authorization header (never a cookie), which a foreign site can't supply.
    corsOrigins: list(env.CORS_ORIGINS, ['*']).map((o) => o.replace(/\/+$/, '')), // browsers send no trailing slash
    reservedIds: list(env.RESERVED_IDS, ['harbor-lights']),
    bodyLimit: env.BODY_LIMIT || '5mb',
    geminiApiKey: env.GEMINI_API_KEY ?? '',
    geminiModels: list(env.GEMINI_MODELS, ['gemini-3.5-flash-lite', 'gemini-3.5-flash']),
  }
}
