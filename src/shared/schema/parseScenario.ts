// Copied from the frontend (src/schema/parseScenario.ts) by `npm run sync:shared`. Do not edit here.
import { CLUE_MARKUP } from '../engine/richText.js'
import { validateScenario } from '../engine/validateScenario.js'
import type { Scenario } from '../types/scenario.js'
import { ScenarioSchemaTyped } from './scenarioSchema.js'

export type ParseResult =
  | { ok: true; scenario: Scenario; warnings: string[]; acts: { envelopeId: string; openedBy: string }[] }
  | { ok: false; errors: string[]; warnings: string[] }

/** Pull a JSON object out of LLM output: strips ```json fences and surrounding prose. */
export function extractJson(text: string): string {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/)
  const body = fenced ? fenced[1] : text
  const start = body.indexOf('{')
  const end = body.lastIndexOf('}')
  return start >= 0 && end > start ? body.slice(start, end + 1) : body.trim()
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/**
 * Converts a case written with inline `[[clueId|phrase]]` markup to plain-text
 * documents: the markup is stripped and each phrase is added to that clue's
 * `matchPhrases`. Cases without markup are returned unchanged.
 */
export function migrateClueMarkup(value: unknown): unknown {
  if (!isRecord(value) || !Array.isArray(value.documents) || !Array.isArray(value.clues)) return value
  const found = new Map<string, string[]>()
  let changed = false
  const strip = (node: unknown): unknown => {
    if (typeof node === 'string') {
      if (!node.includes('[[')) return node
      return node.replace(CLUE_MARKUP, (_, id: string, phrase: string) => {
        changed = true
        found.set(id, [...(found.get(id) ?? []), phrase.trim().slice(0, 160)])
        return phrase
      })
    }
    if (Array.isArray(node)) return node.map(strip)
    if (isRecord(node)) return Object.fromEntries(Object.entries(node).map(([k, v]) => [k, strip(v)]))
    return node
  }
  const documents = value.documents.map(strip)
  if (!changed) return value
  const clues = value.clues.map((clue) => {
    if (!isRecord(clue) || typeof clue.id !== 'string' || !found.has(clue.id)) return clue
    const existing = Array.isArray(clue.matchPhrases) ? (clue.matchPhrases as unknown[]).filter((x) => typeof x === 'string') : []
    return { ...clue, matchPhrases: [...new Set([...existing, ...found.get(clue.id)!])].slice(0, 6) }
  })
  return { ...value, documents, clues }
}

/**
 * The single entry point for untrusted case data (pasted, uploaded, generated,
 * or read from IndexedDB). Accepts raw text or an already-parsed value.
 */
export function parseScenario(input: unknown): ParseResult {
  let value = input
  if (typeof input === 'string') {
    try {
      value = JSON.parse(extractJson(input))
    } catch (e) {
      return { ok: false, errors: [`Not valid JSON: ${(e as Error).message}`], warnings: [] }
    }
  }

  const parsed = ScenarioSchemaTyped.safeParse(migrateClueMarkup(value))
  if (!parsed.success) {
    const errors = parsed.error.issues.slice(0, 40).map((issue) => {
      const path = issue.path.length ? issue.path.join('.') : '(root)'
      return `${path}: ${issue.message}`
    })
    return { ok: false, errors, warnings: [] }
  }

  const report = validateScenario(parsed.data)
  if (report.errors.length) return { ok: false, errors: report.errors, warnings: report.warnings }
  return { ok: true, scenario: parsed.data, warnings: report.warnings, acts: report.acts }
}
