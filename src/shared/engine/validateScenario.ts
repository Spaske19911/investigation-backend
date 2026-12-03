// Copied from the frontend (src/engine/validateScenario.ts) by `npm run sync:shared`. Do not edit here.
import type { ClueId, EnvelopeId, Scenario } from '../types/scenario.js'
import { getDifficultyMeta, inferDifficulty } from './difficulty.js'
import { codeAppearsIn, normalizeCode } from './passcode.js'
import { clueRefsInBlocks, plainText, textsInBlocks } from './richText.js'

export interface ScenarioReport {
  /** The case is broken or unsolvable; it must not be played. */
  errors: string[]
  /** Playable, but probably not what the author intended. */
  warnings: string[]
  /** How each envelope opens in the simulated playthrough, in order. */
  acts: { envelopeId: EnvelopeId; openedBy: string }[]
}

const CLUE_MARKUP = /\[\[([\w-]+)\|([^\]]+)\]\]/g

function duplicates(ids: string[]): string[] {
  const seen = new Set<string>()
  return [...new Set(ids.filter((id) => (seen.has(id) ? true : (seen.add(id), false))))]
}

/**
 * Checks a structurally valid scenario for broken references AND playability:
 * starting from the documents available at the beginning, it simulates which
 * clues can be found and which envelopes can be opened, then confirms that
 * every deduction answer is reachable.
 */
export function validateScenario(s: Scenario): ScenarioReport {
  const errors: string[] = []
  const warnings: string[] = []

  const clueIds = new Set(s.clues.map((c) => c.id))
  const envelopeIds = new Set(s.envelopes.map((e) => e.id))
  const suspectIds = new Set(s.suspects.map((x) => x.id))
  const docIds = new Set(s.documents.map((d) => d.id))

  /* ---- unique ids ---- */
  const dupChecks: [string, string[]][] = [
    ['document', s.documents.map((d) => d.id)],
    ['clue', s.clues.map((c) => c.id)],
    ['suspect', s.suspects.map((x) => x.id)],
    ['envelope', s.envelopes.map((e) => e.id)],
    ['rule', s.rules.map((r) => r.id)],
    ['question', s.deduction.questions.map((q) => q.id)],
  ]
  for (const [kind, ids] of dupChecks) duplicates(ids).forEach((id) => errors.push(`Duplicate ${kind} id "${id}".`))

  /* ---- documents & markup ---- */
  const referenced = new Set<ClueId>()
  for (const doc of s.documents) {
    if (doc.envelopeId && !envelopeIds.has(doc.envelopeId))
      errors.push(`Document "${doc.id}" uses unknown envelope "${doc.envelopeId}".`)
    for (const text of textsInBlocks(doc.blocks)) {
      if (text.replace(CLUE_MARKUP, '').includes('[['))
        errors.push(`Malformed clue markup in "${doc.id}": ${JSON.stringify(text.slice(0, 80))}. Use [[clueId|phrase]].`)
    }
    for (const ref of clueRefsInBlocks(doc.blocks)) {
      referenced.add(ref)
      const clue = s.clues.find((c) => c.id === ref)
      if (!clue) errors.push(`Document "${doc.id}" marks up unknown clue "${ref}".`)
      else if (clue.sourceDocumentId !== doc.id)
        errors.push(`Clue "${ref}" is marked up in "${doc.id}" but its sourceDocumentId is "${clue.sourceDocumentId}".`)
    }
  }

  /* ---- clues ---- */
  for (const clue of s.clues) {
    if (!docIds.has(clue.sourceDocumentId)) errors.push(`Clue "${clue.id}" has unknown sourceDocumentId "${clue.sourceDocumentId}".`)
    if (!referenced.has(clue.id)) errors.push(`Clue "${clue.id}" is never marked up as [[${clue.id}|…]] in any document.`)
    clue.suspectIds?.forEach((id) => suspectIds.has(id) || errors.push(`Clue "${clue.id}" tags unknown suspect "${id}".`))
  }

  /* ---- rules ---- */
  for (const rule of s.rules) {
    const pairs = [...(rule.when.allOf ?? []), ...(rule.when.anyOf ?? [])]
    if (pairs.length === 0) errors.push(`Rule "${rule.id}" has no conditions.`)
    for (const [a, b] of pairs) {
      if (!clueIds.has(a) || !clueIds.has(b)) errors.push(`Rule "${rule.id}" references unknown clue in [${a}, ${b}].`)
      if (a === b) errors.push(`Rule "${rule.id}" connects clue "${a}" to itself.`)
    }
    rule.effects.unlockEnvelopeIds?.forEach(
      (id) => envelopeIds.has(id) || errors.push(`Rule "${rule.id}" unlocks unknown envelope "${id}".`),
    )
  }

  /* ---- deduction sheet ---- */
  const blanks = [...s.deduction.template.matchAll(/\{\{([\w-]+)\}\}/g)].map((m) => m[1])
  for (const q of s.deduction.questions) {
    if (!blanks.includes(q.id)) errors.push(`Question "${q.id}" has no {{${q.id}}} blank in the template.`)
    const pool = q.source === 'clue' ? clueIds : suspectIds
    q.correctAnswerIds.forEach((id) => pool.has(id) || errors.push(`Question "${q.id}" expects unknown ${q.source} "${id}".`))
  }
  for (const blank of new Set(blanks)) {
    if (!s.deduction.questions.some((q) => q.id === blank)) errors.push(`Template blank {{${blank}}} has no matching question.`)
  }

  /* ---- roles: killer / accomplice / cleared ---- */
  const question = (id: string) => s.deduction.questions.find((q) => q.id === id)
  const answers = (id: string) => question(id)?.correctAnswerIds ?? []
  const overlap = (a: string[], b: string[]) => a.filter((x) => b.includes(x))
  for (const id of ['killer', 'accomplice', 'cleared']) {
    const q = question(id)
    if (q && q.source !== 'suspect') errors.push(`Question "${id}" must have source "suspect".`)
  }
  const rolePairs: [string, string][] = [
    ['killer', 'accomplice'],
    ['killer', 'cleared'],
    ['accomplice', 'cleared'],
  ]
  for (const [a, b] of rolePairs) {
    const shared = overlap(answers(a), answers(b))
    if (shared.length) errors.push(`Questions "${a}" and "${b}" share correct answer(s): ${shared.join(', ')}. One suspect can't fill both roles.`)
  }

  /* ---- involvement metadata (optional) must agree with the answers ---- */
  const involvement = new Map(s.suspects.map((x) => [x.id, x.involvement]))
  const expect = (qid: string, allowed: string[]) => {
    for (const sid of answers(qid)) {
      const inv = involvement.get(sid)
      if (inv && !allowed.includes(inv))
        errors.push(`Suspect "${sid}" is an answer to "${qid}" but has involvement "${inv}".`)
    }
  }
  expect('killer', ['killer'])
  expect('accomplice', ['accomplice'])
  expect('cleared', ['innocent', 'red-herring'])
  for (const x of s.suspects) {
    if (x.involvement === 'killer' && !answers('killer').includes(x.id))
      warnings.push(`Suspect "${x.id}" is marked as killer but is not a correct answer to "killer".`)
    if (x.involvement === 'accomplice') {
      if (!question('accomplice')) errors.push(`Suspect "${x.id}" is marked as accomplice but the deduction has no "accomplice" question.`)
      else if (!answers('accomplice').includes(x.id))
        warnings.push(`Suspect "${x.id}" is marked as accomplice but is not a correct answer to "accomplice".`)
    }
  }

  /* ---- badges ---- */
  for (const rule of s.rules) {
    const tag = rule.effects.revealTag
    if (tag && !clueIds.has(tag.clueId)) errors.push(`Rule "${rule.id}" puts a badge on unknown clue "${tag.clueId}".`)
  }

  /* ---- playability simulation ----
   * Acts open in order: starting documents → rules / passcodes → envelope
   * documents → more rules… A rule may use clues from any envelope opened
   * earlier (env-part2 clues can open env-part3); only circular chains fail.
   */
  const envelopeOfClue = new Map<ClueId, EnvelopeId | undefined>()
  for (const doc of s.documents) for (const ref of clueRefsInBlocks(doc.blocks)) envelopeOfClue.set(ref, doc.envelopeId)
  const docPlainText = (d: (typeof s.documents)[number]) => textsInBlocks(d.blocks).map(plainText).join('\n')

  const unlocked = new Set<EnvelopeId>()
  const openedBy = new Map<EnvelopeId, string>()
  const firedRules = new Set<string>()

  // A passcode that appears in no other document can't be "found"; assume the
  // author means it to be derived and treat it as available from the start.
  for (const env of s.envelopes) {
    if (!env.passcode) continue
    if (normalizeCode(env.passcode.code).length < 3) warnings.push(`Envelope "${env.id}" has a very short passcode; it can be guessed.`)
    const visible = s.documents.some((d) => d.envelopeId !== env.id && codeAppearsIn(docPlainText(d), env.passcode!.code))
    const onlyInside = !visible && s.documents.some((d) => d.envelopeId === env.id && codeAppearsIn(docPlainText(d), env.passcode!.code))
    if (onlyInside) {
      errors.push(`Envelope "${env.id}": its passcode "${env.passcode.code}" is printed only inside the envelope itself (circular).`)
    } else if (!visible) {
      warnings.push(`Passcode of "${env.id}" ("${env.passcode.code}") doesn't appear in any other document. Make sure players can derive it.`)
      unlocked.add(env.id)
      openedBy.set(env.id, 'passcode (derived)')
    }
  }

  let available = new Set<ClueId>()
  for (;;) {
    const docs = s.documents.filter((d) => !d.envelopeId || unlocked.has(d.envelopeId))
    available = new Set(docs.flatMap((d) => clueRefsInBlocks(d.blocks)).filter((id) => clueIds.has(id)))
    const ok = ([a, b]: readonly [string, string]) => available.has(a) && available.has(b)
    let progressed = false
    const open = (env: EnvelopeId, how: string) => {
      if (unlocked.has(env)) return
      unlocked.add(env)
      openedBy.set(env, how)
      progressed = true
    }
    for (const rule of s.rules) {
      if (firedRules.has(rule.id)) continue
      const { allOf = [], anyOf = [] } = rule.when
      if (allOf.length + anyOf.length === 0) continue
      if (allOf.every(ok) && (anyOf.length === 0 || anyOf.some(ok))) {
        firedRules.add(rule.id)
        for (const env of rule.effects.unlockEnvelopeIds ?? []) open(env, `rule "${rule.id}"`)
      }
    }
    const readable = docs.map(docPlainText).join('\n')
    for (const env of s.envelopes) {
      if (env.passcode && !unlocked.has(env.id) && codeAppearsIn(readable, env.passcode.code)) open(env.id, 'passcode')
    }
    if (!progressed) break
  }

  for (const env of s.envelopes) {
    if (!s.documents.some((d) => d.envelopeId === env.id)) warnings.push(`Envelope "${env.id}" contains no documents.`)
    if (unlocked.has(env.id)) continue
    const unlockers = s.rules.filter((r) => r.effects.unlockEnvelopeIds?.includes(env.id))
    if (unlockers.length === 0 && !env.passcode) {
      errors.push(`Envelope "${env.id}" has no rule that unlocks it and no passcode.`)
      continue
    }
    const reasons: string[] = []
    for (const rule of unlockers) {
      const pairs = [...(rule.when.allOf ?? []), ...(rule.when.anyOf ?? [])]
      const missing = [...new Set(pairs.flat())].filter((id) => clueIds.has(id) && !available.has(id))
      for (const id of missing) {
        const sealedIn = envelopeOfClue.get(id)
        reasons.push(
          sealedIn === env.id
            ? `rule "${rule.id}" needs "${id}", which is sealed inside "${env.id}" itself (circular)`
            : sealedIn
              ? `rule "${rule.id}" needs "${id}", sealed in "${sealedIn}", which never opens`
              : `rule "${rule.id}" needs "${id}", which is never marked up`,
        )
      }
    }
    if (env.passcode) reasons.push(`its passcode only appears in documents that are locked behind it`)
    if (errors.some((e) => e.startsWith(`Envelope "${env.id}": its passcode`))) continue
    errors.push(`Envelope "${env.id}" can never be opened: ${reasons.join('; ') || 'its rules can never all be satisfied'}.`)
  }
  for (const clue of s.clues) {
    if (referenced.has(clue.id) && !available.has(clue.id)) errors.push(`Clue "${clue.id}" is unreachable in play.`)
  }
  for (const rule of s.rules) {
    if (!firedRules.has(rule.id)) warnings.push(`Rule "${rule.id}" can never fire with reachable clues.`)
  }
  for (const q of s.deduction.questions) {
    if (q.source === 'clue' && !q.correctAnswerIds.some((id) => available.has(id)))
      errors.push(`Question "${q.id}": no correct answer is reachable, so the case can't be solved.`)
  }

  /* ---- red herrings ---- */
  const herrings = new Set(s.clues.filter((c) => c.isRedHerring).map((c) => c.id))
  for (const q of s.deduction.questions) {
    for (const id of q.correctAnswerIds)
      if (herrings.has(id)) errors.push(`Clue "${id}" is marked isRedHerring but is a correct answer to "${q.id}".`)
  }
  for (const rule of s.rules) {
    const used = [...(rule.when.allOf ?? []), ...(rule.when.anyOf ?? [])].flat().filter((id) => herrings.has(id))
    if (used.length && rule.effects.unlockEnvelopeIds?.length)
      warnings.push(`Rule "${rule.id}" unlocks an envelope using red-herring clue(s) ${used.join(', ')}; a trap shouldn't open the next act.`)
  }
  /* ---- design warnings ---- */
  if (s.clues.length < 6) warnings.push(`Only ${s.clues.length} clues; 8–12 makes a better board.`)
  if (s.envelopes.length > 0) {
    const envelopeClues = new Set(
      s.documents.filter((d) => d.envelopeId).flatMap((d) => clueRefsInBlocks(d.blocks)),
    )
    const needsEnvelope = s.deduction.questions.some(
      (q) => q.source === 'clue' && q.correctAnswerIds.every((id) => envelopeClues.has(id)),
    )
    if (!needsEnvelope) warnings.push('No deduction answer depends on the sealed envelope, so opening it is optional.')
  }

  /* ---- difficulty sanity check (advisory: authors may rate their own case) ---- */
  if (s.difficulty !== undefined) {
    const expected = inferDifficulty(s)
    if (Math.abs(s.difficulty - expected) >= 4) {
      warnings.push(
        `difficulty ${s.difficulty} ("${getDifficultyMeta(s.difficulty).tierLabel}") looks off for a case with ${s.clues.length} clues and ${s.envelopes.length} envelope(s); its structure suggests about ${expected}.`,
      )
    }
  }

  return { errors, warnings, acts: [...openedBy].map(([envelopeId, how]) => ({ envelopeId, openedBy: how })) }
}
