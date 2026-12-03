// Copied from the frontend (src/engine/richText.ts) by `npm run sync:shared`. Do not edit here.
import type { ClueId, DocumentBlock, RichText } from '../types/scenario.js'

export type TextSegment = { kind: 'text'; text: string } | { kind: 'clue'; clueId: ClueId; text: string }

/** `[[clueId|visible phrase]]` */
const CLUE_MARKUP = /\[\[([\w-]+)\|([^\]]+)\]\]/g

export function parseRichText(input: RichText): TextSegment[] {
  const segments: TextSegment[] = []
  let cursor = 0
  for (const match of input.matchAll(CLUE_MARKUP)) {
    const start = match.index ?? 0
    if (start > cursor) segments.push({ kind: 'text', text: input.slice(cursor, start) })
    segments.push({ kind: 'clue', clueId: match[1], text: match[2] })
    cursor = start + match[0].length
  }
  if (cursor < input.length) segments.push({ kind: 'text', text: input.slice(cursor) })
  return segments
}

/** Text as the player reads it, markup removed. */
export function plainText(input: RichText): string {
  return input.replace(CLUE_MARKUP, '$2')
}

export function clueRefsIn(input: RichText): ClueId[] {
  return [...input.matchAll(CLUE_MARKUP)].map((m) => m[1])
}

/** Every rich-text string inside a block tree. */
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

export function clueRefsInBlocks(blocks: DocumentBlock[]): ClueId[] {
  return textsInBlocks(blocks).flatMap(clueRefsIn)
}
