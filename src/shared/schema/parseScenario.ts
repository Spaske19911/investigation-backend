// Copied from the frontend (src/schema/parseScenario.ts) by `npm run sync:shared`. Do not edit here.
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

  const parsed = ScenarioSchemaTyped.safeParse(value)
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
