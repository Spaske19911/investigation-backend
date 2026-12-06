// Copied from the frontend (src/engine/validateScenario.ts) by `npm run sync:shared`. Do not edit here.
import type { ClueId, EnvelopeId, Scenario } from '../types/scenario.js'
import { getDifficultyMeta, inferDifficulty } from './difficulty.js'
import { codeAppearsIn, normalizeCode } from './passcode.js'
import { documentTexts, foldText, matchingClues, pinSegments, textsInBlocks } from './richText.js'

export interface ScenarioReport {
  /** The case is broken or unsolvable; it must not be played. */
  errors: string[]
  /** Playable, but probably not what the author intended. */
  warnings: string[]
  /** How each envelope opens in the simulated playthrough, in order. */
  acts: { envelopeId: EnvelopeId; openedBy: string }[]
}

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

  /* ---- documents: plain text ---- */
  for (const doc of s.documents) {
    if (doc.envelopeId && !envelopeIds.has(doc.envelopeId))
      errors.push(`Document "${doc.id}" uses unknown envelope "${doc.envelopeId}".`)
    for (const text of textsInBlocks(doc.blocks)) {
      if (text.includes('[[') || text.includes(']]'))
        errors.push(`Document "${doc.id}" contains markup: ${JSON.stringify(text.slice(0, 80))}. Documents are plain text; put the clue's phrase in its matchPhrases.`)
    }
  }

  /* ---- clues: each one is found by its match phrases in its own document ---- */
  const docFolded = new Map(s.documents.map((d) => [d.id, documentTexts(d.blocks).map(foldText).join('\n')]))
  const phraseOwner = new Map<string, ClueId>()
  for (const clue of s.clues) {
    if (!docIds.has(clue.sourceDocumentId)) errors.push(`Clue "${clue.id}" has unknown sourceDocumentId "${clue.sourceDocumentId}".`)
    clue.suspectIds?.forEach((id) => suspectIds.has(id) || errors.push(`Clue "${clue.id}" tags unknown suspect "${id}".`))
    const phrases = clue.matchPhrases ?? []
    if (phrases.length === 0) {
      errors.push(`Clue "${clue.id}" has no matchPhrases; the player could never pin it. Copy 1–3 exact phrases from "${clue.sourceDocumentId}".`)
      continue
    }
    const text = docFolded.get(clue.sourceDocumentId) ?? ''
    for (const phrase of phrases) {
      const f = foldText(phrase)
      if (!f) {
        errors.push(`Clue "${clue.id}": match phrase ${JSON.stringify(phrase)} has no letters or digits.`)
        continue
      }
      if (docIds.has(clue.sourceDocumentId) && !text.includes(f))
        errors.push(`Clue "${clue.id}": match phrase ${JSON.stringify(phrase)} is not in the text of "${clue.sourceDocumentId}". Copy it exactly from the document.`)
      if (f.length < 8) warnings.push(`Clue "${clue.id}": match phrase ${JSON.stringify(phrase)} is very short and may match by accident.`)
      const owner = phraseOwner.get(`${clue.sourceDocumentId}\u0000${f}`)
      if (owner && owner !== clue.id)
        errors.push(`Clues "${owner}" and "${clue.id}" share the match phrase ${JSON.stringify(phrase)} in "${clue.sourceDocumentId}"; a pin can't tell them apart.`)
      phraseOwner.set(`${clue.sourceDocumentId}\u0000${f}`, clue.id)
    }
  }
  /*
   * Only whole units are clickable (a sentence, dialogue line, table row, form field, heading),
   * so every clue must be held by at least one of them.
   */
  const reachable = new Set<ClueId>()
  for (const doc of s.documents) {
    for (const segment of pinSegments(doc.blocks)) {
      const hits = matchingClues(s.clues, doc.id, segment.text)
      hits.forEach((id) => reachable.add(id))
      if (hits.length > 1)
        warnings.push(`"${doc.id}": one sentence or row holds clues ${hits.join(', ')}. Give each clue its own sentence or row.`)
    }
  }
  for (const clue of s.clues) {
    if (docIds.has(clue.sourceDocumentId) && clue.matchPhrases?.length && !reachable.has(clue.id))
      errors.push(
        `Clue "${clue.id}" can't be pinned: no single sentence, dialogue line, table row or field of "${clue.sourceDocumentId}" contains its match phrase. Keep each phrase inside one sentence.`,
      )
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
  const cluesIn = (docId: string) => s.clues.filter((c) => c.sourceDocumentId === docId).map((c) => c.id)
  const docPlainText = (d: (typeof s.documents)[number]) => documentTexts(d.blocks).join('\n')

  const unlocked = new Set<EnvelopeId>()
  const openedBy = new Map<EnvelopeId, string>()
  const firedRules = new Set<string>()

  /* ---- passcode puzzles ----
   * A passcode envelope opens only when the player types the code. The code
   * must be WORKED OUT from facts in 2+ documents (passcode.sources), never
   * printed ready-made. Older cases without sources still load, with warnings.
   */
  const docById = new Map(s.documents.map((d) => [d.id, d]))
  const codeLocked = new Set(s.envelopes.filter((e) => e.passcode).map((e) => e.id))
  for (const rule of s.rules) {
    for (const env of rule.effects.unlockEnvelopeIds ?? []) {
      if (codeLocked.has(env))
        errors.push(`Rule "${rule.id}" opens "${env}", which has a passcode. A passcode envelope opens only by its code; remove it from the rule.`)
    }
  }
  /** Source documents per passcode envelope (validated); undefined = legacy case without sources. */
  const passcodeSources = new Map<EnvelopeId, string[]>()
  for (const env of s.envelopes) {
    const pc = env.passcode
    if (!pc) continue
    if (normalizeCode(pc.code).length < 3) warnings.push(`Envelope "${env.id}" has a very short passcode; it can be guessed.`)
    const printedIn = s.documents.filter((d) => d.envelopeId !== env.id && codeAppearsIn(docPlainText(d), pc.code)).map((d) => d.id)
    const inClues = s.clues.filter((c) => codeAppearsIn(`${c.label}\n${c.detail}`, pc.code)).map((c) => c.id)

    if (pc.sources) {
      const sources = [...new Set(pc.sources)]
      for (const id of sources) {
        const doc = docById.get(id)
        if (!doc) errors.push(`Envelope "${env.id}": passcode source "${id}" is not a document.`)
        else if (doc.envelopeId === env.id) errors.push(`Envelope "${env.id}": passcode source "${id}" is sealed inside the envelope itself (circular).`)
      }
      if (sources.length < 2)
        errors.push(`Envelope "${env.id}": the passcode must be worked out from at least 2 documents; list them in passcode.sources.`)
      if (printedIn.length)
        errors.push(`Envelope "${env.id}": the code "${pc.code}" is printed ready-made in ${printedIn.join(', ')}. Players must work it out; give only the facts that lead to it.`)
      if (inClues.length)
        errors.push(`Envelope "${env.id}": the code "${pc.code}" appears in clue ${inClues.join(', ')}. No clue may state the code.`)
      passcodeSources.set(env.id, sources.filter((id) => docById.has(id)))
    } else {
      warnings.push(`Envelope "${env.id}": add passcode.sources (the 2+ documents the code is worked out from) so the case can be checked.`)
      if (printedIn.length)
        warnings.push(`Envelope "${env.id}": the code "${pc.code}" is printed ready-made in ${printedIn.join(', ')}; players can copy it instead of working it out.`)
      const onlyInside = !printedIn.length && s.documents.some((d) => d.envelopeId === env.id && codeAppearsIn(docPlainText(d), pc.code))
      if (onlyInside) {
        errors.push(`Envelope "${env.id}": its passcode "${pc.code}" is printed only inside the envelope itself (circular).`)
      } else if (!printedIn.length) {
        // Derived, but we can't tell from what: assume it is available from the start.
        unlocked.add(env.id)
        openedBy.set(env.id, 'passcode (derived)')
      }
    }
    if (!pc.solution) warnings.push(`Envelope "${env.id}": add passcode.solution (how the code is derived) for the post-game breakdown.`)
  }

  /* ---- envelope hints must not tell the player what to combine ---- */
  const COMBINE = /\b(connect|combine|link|tie|pair|match|pove[zž]|spoj|kombinuj|uve[zž])/i
  for (const env of s.envelopes) {
    for (const [field, text] of [['hint', env.hint], ['sealedText', env.sealedText]] as const) {
      if (text && COMBINE.test(text))
        warnings.push(`Envelope "${env.id}": its ${field} tells the player what to combine. Keep it atmospheric; the player must find the connection.`)
    }
  }

  let available = new Set<ClueId>()
  for (;;) {
    const docs = s.documents.filter((d) => !d.envelopeId || unlocked.has(d.envelopeId))
    available = new Set(docs.flatMap((d) => cluesIn(d.id)))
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
      if (!env.passcode || unlocked.has(env.id)) continue
      const sources = passcodeSources.get(env.id)
      if (sources) {
        if (sources.length && sources.every((id) => docs.some((d) => d.id === id))) open(env.id, 'passcode (worked out)')
      } else if (codeAppearsIn(readable, env.passcode.code)) open(env.id, 'passcode')
    }
    if (!progressed) break
  }

  for (const env of s.envelopes) {
    if (!s.documents.some((d) => d.envelopeId === env.id)) warnings.push(`Envelope "${env.id}" contains no documents.`)
    if (unlocked.has(env.id)) continue
    const unlockers = env.passcode ? [] : s.rules.filter((r) => r.effects.unlockEnvelopeIds?.includes(env.id))
    if (unlockers.length === 0 && !env.passcode) {
      errors.push(`Envelope "${env.id}" has no rule that unlocks it and no passcode.`)
      continue
    }
    const reasons: string[] = []
    for (const rule of unlockers) {
      const pairs = [...(rule.when.allOf ?? []), ...(rule.when.anyOf ?? [])]
      const missing = [...new Set(pairs.flat())].filter((id) => clueIds.has(id) && !available.has(id))
      for (const id of missing) {
        const sealedIn = docById.get(s.clues.find((c) => c.id === id)?.sourceDocumentId ?? '')?.envelopeId
        reasons.push(
          sealedIn === env.id
            ? `rule "${rule.id}" needs "${id}", which is sealed inside "${env.id}" itself (circular)`
            : sealedIn
              ? `rule "${rule.id}" needs "${id}", sealed in "${sealedIn}", which never opens`
              : `rule "${rule.id}" needs "${id}", whose document is never available`,
        )
      }
    }
    if (env.passcode) {
      const sources = passcodeSources.get(env.id)
      reasons.push(
        sources
          ? `the passcode needs ${sources.filter((id) => !s.documents.some((d) => d.id === id && (!d.envelopeId || unlocked.has(d.envelopeId)))).join(', ') || 'its sources'}, which never open`
          : `its passcode only appears in documents that are locked behind it`,
      )
    }
    if (errors.some((e) => e.startsWith(`Envelope "${env.id}": its passcode`))) continue
    errors.push(`Envelope "${env.id}" can never be opened: ${reasons.join('; ') || 'its rules can never all be satisfied'}.`)
  }
  for (const clue of s.clues) {
    if (docIds.has(clue.sourceDocumentId) && !available.has(clue.id)) errors.push(`Clue "${clue.id}" is unreachable in play.`)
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
      s.documents.filter((d) => d.envelopeId).flatMap((d) => cluesIn(d.id)),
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
