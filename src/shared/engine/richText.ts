// Copied from the frontend (src/engine/richText.ts) by `npm run sync:shared`. Do not edit here.
import type { ClueId, ClueNode, DocumentBlock, DocumentId, RichText } from '../types/scenario.js'

/**
 * Documents are plain text. Only a whole reading unit that holds a clue can be
 * pinned: a sentence of a paragraph or note, a dialogue line, a table row, a
 * form field or a heading. A unit holds a clue when it contains (most of) one
 * of the clue's `matchPhrases` from the same document.
 *
 * Cases written before this used inline `[[clueId|phrase]]` markup. It is
 * converted on load (see migrateClueMarkup); `plainText` strips any leftovers.
 */
export const CLUE_MARKUP = /\[\[([\w-]+)\|([^\]]+)\]\]/g

/** Text as the player reads it (legacy markup removed). */
export function plainText(input: RichText): string {
  return input.replace(CLUE_MARKUP, '$2')
}

/** Every text string inside a block tree. */
export function textsInBlocks(blocks: DocumentBlock[]): RichText[] {
  const out: RichText[] = []
  for (const block of blocks) {
    switch (block.type) {
      case 'heading':
      case 'paragraph':
      case 'note':
        out.push(block.text)
        break
      case 'fields':
        block.fields.forEach((f) => out.push(f.value))
        break
      case 'dialogue':
        block.lines.forEach((l) => out.push(l.text))
        break
      case 'table':
        block.rows.forEach((row) => out.push(...row))
        break
      case 'section':
        out.push(...textsInBlocks(block.blocks))
        break
      case 'stamp':
      case 'signature':
      case 'divider':
        break
    }
  }
  return out
}

/** All readable text of a document, one string per text unit. */
export const documentTexts = (blocks: DocumentBlock[]) => textsInBlocks(blocks).map(plainText)

/** Lowercase, no diacritics, punctuation collapsed to single spaces: for tolerant matching. */
export function foldText(s: string): string {
  return s
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/đ/g, 'd')
    .replace(/ß/g, 'ss')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
}

/** Words after which a period does not end a sentence. */
const ABBREVIATIONS = new Set([
  'mr', 'mrs', 'ms', 'dr', 'st', 'no', 'nr', 'vs', 'etc', 'approx', 'inc', 'ltd', 'jr', 'sr', 'prof', 'det', 'insp', 'sgt', 'lt', 'capt',
  'br', 'ul', 'tel', 'sv', 'gosp', 'gđa', 'gđica', 'ing', 'inž', 'npr', 'tzv', 'tj', 'itd', 'ca', 'god', 'str', 'bul',
])

/**
 * Splits text into sentences. The pieces concatenate back to the input exactly
 * (whitespace stays at the end of each piece), so rendering them loses nothing.
 */
export function splitSentences(text: string): string[] {
  const pieces: string[] = []
  let start = 0
  for (const m of text.matchAll(/[.!?…]+["'”’»)\]]*\s+/g)) {
    const end = (m.index ?? 0) + m[0].length
    const next = text[end]
    if (!next || /\p{Ll}/u.test(next)) continue // "… and so on. then" is not a new sentence
    if (m[0][0] === '.') {
      const word = /([\p{L}.]+)$/u.exec(text.slice(start, m.index))?.[1] ?? ''
      const last = word.split('.').filter(Boolean).pop() ?? ''
      if (last.length === 1 || ABBREVIATIONS.has(last.toLowerCase())) continue // "D.I. Calloway", "Dr. Hale"
    }
    pieces.push(text.slice(start, end))
    start = end
  }
  if (start < text.length) pieces.push(text.slice(start))
  return pieces
}

/** Length of the longest common substring (both inputs already folded). */
function commonRun(a: string, b: string): { length: number; at: number } {
  let best = { length: 0, at: -1 }
  let prev = new Array<number>(b.length + 1).fill(0)
  for (let i = 1; i <= a.length; i++) {
    const row = new Array<number>(b.length + 1).fill(0)
    for (let j = 1; j <= b.length; j++) {
      if (a[i - 1] === b[j - 1]) {
        row[j] = prev[j - 1] + 1
        if (row[j] > best.length) best = { length: row[j], at: i - row[j] }
      }
    }
    prev = row
  }
  return best
}

/** How much of a phrase a pin must cover to count as that clue. */
const MIN_COVERAGE = 0.6
const MIN_CHARS = 8

/**
 * Clues in `docId` whose match phrases the pinned text covers, in reading order
 * of the pin. A phrase counts when the pin contains it, or overlaps at least
 * 60% of it (so a selection that clips a word at either end still works).
 */
export function matchingClues(clues: readonly ClueNode[], docId: DocumentId, text: string): ClueId[] {
  const pin = foldText(plainText(text))
  if (!pin) return []
  const hits: { id: ClueId; at: number; coverage: number }[] = []
  for (const clue of clues) {
    if (clue.sourceDocumentId !== docId) continue
    let best: { at: number; coverage: number } | null = null
    for (const phrase of clue.matchPhrases ?? []) {
      const f = foldText(phrase)
      if (!f) continue
      const inside = pin.indexOf(f)
      const run = inside >= 0 ? { length: f.length, at: inside } : commonRun(pin, f)
      if (run.length < Math.min(f.length, Math.max(MIN_CHARS, Math.ceil(f.length * MIN_COVERAGE)))) continue
      const coverage = run.length / f.length
      if (!best || coverage > best.coverage || (coverage === best.coverage && run.at < best.at)) best = { at: run.at, coverage }
    }
    if (best) hits.push({ id: clue.id, ...best })
  }
  return hits.sort((a, b) => a.at - b.at || b.coverage - a.coverage).map((h) => h.id)
}

/** One pinnable unit of a document: what is matched against the clues, and what the card shows. */
export interface PinSegment {
  /** Text matched against match phrases. */
  text: string
  /** The card's excerpt. */
  excerpt: string
}

/** A table row as a card excerpt: non-empty cells joined with " · ". */
export const rowExcerpt = (cells: RichText[]) => cells.map((c) => plainText(c).trim()).filter(Boolean).join(' · ')

/** Every unit a player could click, in reading order (see the module comment). */
export function pinSegments(blocks: DocumentBlock[]): PinSegment[] {
  const out: PinSegment[] = []
  const whole = (text: string, excerpt = text) => out.push({ text, excerpt })
  for (const block of blocks) {
    switch (block.type) {
      case 'heading':
        whole(plainText(block.text))
        break
      case 'paragraph':
      case 'note':
        for (const sentence of splitSentences(plainText(block.text))) if (sentence.trim()) whole(sentence.trim())
        break
      case 'fields':
        block.fields.forEach((f) => whole(plainText(f.value), `${f.label}: ${plainText(f.value)}`))
        break
      case 'dialogue':
        block.lines.forEach((l) => whole(plainText(l.text), `${l.speaker}: ${plainText(l.text)}`))
        break
      case 'table':
        block.rows.forEach((row) => whole(row.map(plainText).join(' '), rowExcerpt(row)))
        break
      case 'section':
        out.push(...pinSegments(block.blocks))
        break
      case 'stamp':
      case 'signature':
      case 'divider':
        break
    }
  }
  return out
}
