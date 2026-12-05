// Copied from the frontend (src/engine/deduction.ts) by `npm run sync:shared`. Do not edit here.
import type { DeductionSheet, QuestionId } from '../types/scenario.js'

/**
 * Suspect questions that name different people: one suspect can't be both
 * the killer and the accomplice, or the killer and the cleared suspect.
 */
export const EXCLUSIVE_SUSPECT_QUESTIONS: readonly QuestionId[] = ['killer', 'accomplice', 'cleared']

/** Pairs of exclusive questions the player has answered with the same suspect. */
export function findRoleConflicts(sheet: DeductionSheet, answers: Record<QuestionId, string>): [QuestionId, QuestionId][] {
  const ids = sheet.questions.filter((q) => q.source === 'suspect' && EXCLUSIVE_SUSPECT_QUESTIONS.includes(q.id)).map((q) => q.id)
  const conflicts: [QuestionId, QuestionId][] = []
  for (let i = 0; i < ids.length; i++)
    for (let j = i + 1; j < ids.length; j++)
      if (answers[ids[i]] && answers[ids[i]] === answers[ids[j]]) conflicts.push([ids[i], ids[j]])
  return conflicts
}

/** Review cooldown after the n-th wrong report: 15 s, 30 s, 60 s, then 120 s. */
export function penaltySeconds(strikes: number): number {
  return strikes <= 0 ? 0 : Math.min(120, 15 * 2 ** (strikes - 1))
}

export type TemplatePart = { kind: 'text'; text: string } | { kind: 'blank'; questionId: QuestionId }

export function parseTemplate(template: string): TemplatePart[] {
  const parts: TemplatePart[] = []
  let cursor = 0
  for (const match of template.matchAll(/\{\{([\w-]+)\}\}/g)) {
    const start = match.index ?? 0
    if (start > cursor) parts.push({ kind: 'text', text: template.slice(cursor, start) })
    parts.push({ kind: 'blank', questionId: match[1] })
    cursor = start + match[0].length
  }
  if (cursor < template.length) parts.push({ kind: 'text', text: template.slice(cursor) })
  return parts
}

export interface DeductionResult {
  total: number
  correctIds: QuestionId[]
  incorrectIds: QuestionId[]
  unansweredIds: QuestionId[]
  solved: boolean
}

export function evaluateDeduction(sheet: DeductionSheet, answers: Record<QuestionId, string>): DeductionResult {
  const correctIds: QuestionId[] = []
  const incorrectIds: QuestionId[] = []
  const unansweredIds: QuestionId[] = []
  for (const q of sheet.questions) {
    const answer = answers[q.id]
    if (!answer) unansweredIds.push(q.id)
    else if (q.correctAnswerIds.includes(answer)) correctIds.push(q.id)
    else incorrectIds.push(q.id)
  }
  return {
    total: sheet.questions.length,
    correctIds,
    incorrectIds,
    unansweredIds,
    solved: incorrectIds.length === 0 && unansweredIds.length === 0,
  }
}
