// Copied from the frontend (src/engine/rules.ts) by `npm run sync:shared`. Do not edit here.
import type { Connection } from '../types/game.js'
import type { ClueId, ConnectionRule, EnvelopeId, RuleId } from '../types/scenario.js'

/** Order-independent key for a pair of clues. */
export function pairKey(a: ClueId, b: ClueId): string {
  return a < b ? `${a}::${b}` : `${b}::${a}`
}

export function connectionKeySet(connections: Connection[]): Set<string> {
  return new Set(connections.map((c) => pairKey(c.from, c.to)))
}

export function isRuleSatisfied(rule: ConnectionRule, keys: Set<string>): boolean {
  const { allOf = [], anyOf = [] } = rule.when
  if (allOf.length === 0 && anyOf.length === 0) return false
  const allOk = allOf.every(([a, b]) => keys.has(pairKey(a, b)))
  const anyOk = anyOf.length === 0 || anyOf.some(([a, b]) => keys.has(pairKey(a, b)))
  return allOk && anyOk
}

/** Rules that are satisfied by the current strings and have not fired before. */
export function findNewlyTriggeredRules(
  rules: ConnectionRule[],
  connections: Connection[],
  alreadyTriggered: RuleId[],
): ConnectionRule[] {
  const keys = connectionKeySet(connections)
  return rules.filter((rule) => !alreadyTriggered.includes(rule.id) && isRuleSatisfied(rule, keys))
}

/**
 * Envelopes the fired rules open. Envelopes in `codeLocked` (they have a
 * passcode) are skipped: those open only when the player types the code.
 */
export function envelopesUnlockedBy(
  rules: ConnectionRule[],
  alreadyUnlocked: EnvelopeId[],
  codeLocked: ReadonlySet<EnvelopeId> = new Set(),
): EnvelopeId[] {
  const ids = rules.flatMap((r) => r.effects.unlockEnvelopeIds ?? [])
  return [...new Set(ids)].filter((id) => !alreadyUnlocked.includes(id) && !codeLocked.has(id))
}

/** Pair keys belonging to rules the player has already triggered — drawn as "insight" strings. */
export function insightPairKeys(rules: ConnectionRule[], triggered: RuleId[]): Set<string> {
  const keys = new Set<string>()
  for (const rule of rules) {
    if (!triggered.includes(rule.id)) continue
    for (const [a, b] of [...(rule.when.allOf ?? []), ...(rule.when.anyOf ?? [])]) keys.add(pairKey(a, b))
  }
  return keys
}
