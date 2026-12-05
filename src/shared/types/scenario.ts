// Copied from the frontend (src/types/scenario.ts) by `npm run sync:shared`. Do not edit here.
/**
 * Scenario schema — everything that makes up one case (episode).
 *
 * The engine never hard-codes case content: add a new file under
 * `src/data/scenarios/`, register it in `src/data/scenarios/index.ts`,
 * and the desk, board, unlock rules and deduction sheet all work from it.
 */

export type ScenarioId = string
export type DocumentId = string
export type ClueId = string
export type SuspectId = string
export type EnvelopeId = string
export type RuleId = string
export type QuestionId = string

/* ------------------------------------------------------------------ */
/* Rich text                                                           */
/* ------------------------------------------------------------------ */

/**
 * Plain document text, exactly as the player reads it. No markup: any
 * sentence or selection can be pinned, and clues are recognised by their
 * `matchPhrases` (see engine/richText).
 */
export type RichText = string

/* ------------------------------------------------------------------ */
/* People                                                              */
/* ------------------------------------------------------------------ */

/**
 * The suspect's true part in the crime. Author/validation metadata only:
 * the game never shows it to the player.
 */
export type SuspectInvolvement = 'killer' | 'accomplice' | 'innocent' | 'red-herring'

export interface Suspect {
  id: SuspectId
  name: string
  role: string
  description: string
  involvement?: SuspectInvolvement
}

export interface Victim {
  name: string
  description: string
}

/* ------------------------------------------------------------------ */
/* Documents                                                           */
/* ------------------------------------------------------------------ */

export type DocumentKind =
  | 'police-report'
  | 'transcript'
  | 'phone-log'
  | 'receipt'
  | 'letter'
  | 'forensic'

export type DocumentBlock =
  | { type: 'heading'; text: RichText }
  | { type: 'paragraph'; text: RichText }
  | { type: 'fields'; fields: { label: string; value: RichText }[] }
  | { type: 'dialogue'; lines: { speaker: string; text: RichText }[] }
  | { type: 'table'; columns: string[]; rows: RichText[][] }
  | { type: 'stamp'; text: string; tone?: 'red' | 'blue' }
  /** Handwritten margin note from the investigating officer. */
  | { type: 'note'; text: RichText }
  | { type: 'signature'; name: string; role?: string }
  | { type: 'divider' }
  /** Groups blocks, e.g. one paper slip among several in an evidence bag. */
  | { type: 'section'; title: string; variant?: 'slip' | 'plain'; blocks: DocumentBlock[] }

export interface DocumentItem {
  id: DocumentId
  kind: DocumentKind
  /** Full title shown on the paper. */
  title: string
  /** Short label for the folder tab. */
  tabLabel: string
  /** Letterhead / issuing body. */
  issuer: string
  reference: string
  date: string
  /** Optional rubber stamp in the header, e.g. "CONFIDENTIAL". */
  classification?: string
  /** Documents with an envelope stay hidden until that envelope is unsealed. */
  envelopeId?: EnvelopeId
  /** Co-op: the investigator role that holds this file (default: chosen by its kind). */
  role?: CoopRoleId
  blocks: DocumentBlock[]
}

/** Co-op investigator roles; each one reads its own share of the case file. */
export type CoopRoleId = 'field-detective' | 'interrogator' | 'tech-analyst' | 'forensic-med'
export const COOP_ROLE_IDS: readonly CoopRoleId[] = ['field-detective', 'interrogator', 'tech-analyst', 'forensic-med']

/* ------------------------------------------------------------------ */
/* Clues                                                               */
/* ------------------------------------------------------------------ */

export type ClueCategory = 'time' | 'evidence' | 'alibi' | 'statement' | 'location' | 'motive' | 'person'

export interface ClueNode {
  id: ClueId
  /** Short headline printed on the Clue Card. */
  label: string
  /** One-line annotation under the headline. */
  detail: string
  category: ClueCategory
  /** The document whose text contains this clue. */
  sourceDocumentId: DocumentId
  /**
   * Exact phrases from the source document's text that identify this clue. A pin
   * (clicked sentence or selection) from that document that contains, or covers
   * most of, one of them becomes this clue's card.
   */
  matchPhrases?: string[]
  /** Suspects this clue concerns (shown as tags on the card). */
  suspectIds?: SuspectId[]
  /**
   * A true fact that leads nowhere. Hidden during play; revealed in the
   * post-game breakdown so the player sees which leads were traps.
   */
  isRedHerring?: boolean
}

/* ------------------------------------------------------------------ */
/* Unlocks                                                             */
/* ------------------------------------------------------------------ */

/**
 * A lock the player opens by typing a code (safe combination, PIN, plate…).
 * An envelope with a passcode opens ONLY by its code, never by a rule.
 * Matching ignores case, spaces, dashes, dots and diacritics.
 *
 * Puzzle rule: the code is worked out from facts in two or more documents
 * (`sources`) and is never printed ready-made anywhere in the case.
 */
export interface EnvelopePasscode {
  /** Question on the lock, e.g. "4-digit PIN of the USB stick". */
  prompt: string
  code: string
  /** Offered after a few wrong attempts. */
  hint?: string
  /** Documents (2+) whose facts together give the code; lets the validator check it is reachable. */
  sources?: DocumentId[]
  /** How the code is derived. For the author and the post-game breakdown; never shown while locked. */
  solution?: string
}

export interface SealedEnvelope {
  id: EnvelopeId
  title: string
  /** e.g. "Part 2" */
  label: string
  /** Atmospheric line on the sealed envelope, e.g. "Sealed by order of the prosecutor." Never names clues. */
  sealedText?: string
  /** Optional nudge, shown only when the player asks for help. Must not say which clues to combine. */
  hint?: string
  /** Shown when the seal breaks. */
  revealText: string
  /** Optional: can also (or only) be opened by typing this code. */
  passcode?: EnvelopePasscode
}

/** An unordered pair of clues tied together with red string. */
export type ClueConnection = readonly [ClueId, ClueId]

/** A rubber-stamp badge put on a clue card when a rule fires (e.g. "CONSPIRACY"). */
export interface RevealTag {
  clueId: ClueId
  badge: string
}

export interface RuleEffects {
  unlockEnvelopeIds?: EnvelopeId[]
  revealTag?: RevealTag
}

export interface ConnectionRule {
  id: RuleId
  title: string
  message: string
  /**
   * Fires once, when every `allOf` pair is connected AND (if given)
   * at least one `anyOf` pair is connected. Pairs are order-independent.
   */
  when: {
    allOf?: ClueConnection[]
    anyOf?: ClueConnection[]
  }
  effects: RuleEffects
}

/* ------------------------------------------------------------------ */
/* Final deduction                                                     */
/* ------------------------------------------------------------------ */

/**
 * Question ids with engine meaning. Any other id is allowed and is simply
 * checked against its correctAnswerIds.
 *   killer, accomplice, cleared: source "suspect"; mutually exclusive answers
 *   motive, evidence:            source "clue"
 * "accomplice" is optional: cases without it keep the classic 4 questions.
 */
export type KnownQuestionId = 'killer' | 'accomplice' | 'motive' | 'evidence' | 'cleared'

/** Where a blank's dropdown options come from. */
export type DeductionAnswerSource = 'suspect' | 'clue'

export interface DeductionQuestion {
  id: QuestionId
  /** Short label, e.g. "Killer". */
  label: string
  source: DeductionAnswerSource
  /** Any of these ids is accepted as correct. */
  correctAnswerIds: string[]
  placeholder?: string
}

export interface DeductionSheet {
  intro: string
  /** Sentence(s) with `{{questionId}}` blanks. */
  template: string
  questions: DeductionQuestion[]
  /**
   * Optional strike limit. After this many wrong reports the case goes cold
   * and the player can only reveal the solution or restart. Every wrong
   * report also starts an escalating review cooldown, limit or not.
   */
  maxAttempts?: number
}

export interface CaseSolution {
  headline: string
  summary: string[]
}

/* ------------------------------------------------------------------ */
/* Scenario root                                                       */
/* ------------------------------------------------------------------ */

export interface Scenario {
  id: ScenarioId
  episode: number
  /**
   * Standard difficulty, integer 1–10 (1–2 intro, 3–4 easy, 5–6 medium,
   * 7–8 hard, 9–10 extreme marathon). Optional for backward compatibility:
   * when omitted the game infers it (see engine/difficulty.ts).
   */
  difficulty?: number
  title: string
  tagline: string
  setting: string
  briefing: string[]
  victim: Victim
  suspects: Suspect[]
  documents: DocumentItem[]
  clues: ClueNode[]
  envelopes: SealedEnvelope[]
  rules: ConnectionRule[]
  deduction: DeductionSheet
  solution: CaseSolution
}
