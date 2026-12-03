// Copied from the frontend (src/engine/passcode.ts) by `npm run sync:shared`. Do not edit here.
/**
 * Passcode matching for locked envelopes. Lenient on formatting so the
 * player is tested on finding the code, not on typing it: case, whitespace,
 * dashes, dots, slashes and diacritics are ignored ("BG-417-NI" = "bg417ni").
 */
export function normalizeCode(value: string): string {
  return value
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/gi, 'd')
    .toLowerCase()
    .replace(/[\s\-_./:]/g, '')
}

export function codeMatches(input: string, code: string): boolean {
  const n = normalizeCode(input)
  return n.length > 0 && n === normalizeCode(code)
}

/** Does `code` appear in this text (same leniency)? Used by the validator. */
export function codeAppearsIn(text: string, code: string): boolean {
  const n = normalizeCode(code)
  return n.length > 0 && normalizeCode(text).includes(n)
}
