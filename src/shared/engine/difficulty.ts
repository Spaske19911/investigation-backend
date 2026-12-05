// Copied from the frontend (src/engine/difficulty.ts) by `npm run sync:shared`. Do not edit here.
import type { Scenario } from '../types/scenario.js'

/**
 * Standard 1–10 difficulty scale.
 *
 * A case may declare `difficulty`; legacy cases that omit it get a level
 * inferred from their structure (see `inferDifficulty`).
 */

export type DifficultyLevel = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10
export type DifficultyTier = 'intro' | 'easy' | 'medium' | 'hard' | 'extreme'
export type DifficultyColor = 'emerald' | 'sky' | 'amber' | 'orange' | 'rose'

export interface DifficultyMeta {
  level: DifficultyLevel
  tier: DifficultyTier
  /** Serbian tier name, e.g. "Težak". */
  tierLabel: string
  /** Rough play time, e.g. "25–35 min". */
  estimatedMinutes: string
  /** Tailwind colour family of the tier. */
  badgeColor: DifficultyColor
  /** Ready-made class strings. Written out in full so Tailwind's scanner sees them. */
  classes: {
    /** Filled meter segment / solid badge background. */
    fill: string
    /** Text on light paper. */
    text: string
    /** Text on the dark UI chrome. */
    textOnDark: string
    /** Subtle badge: tinted background + ring. */
    soft: string
  }
}

interface TierDef extends Omit<DifficultyMeta, 'level'> {
  max: DifficultyLevel
}

const TIERS: TierDef[] = [
  {
    max: 2,
    tier: 'intro',
    tierLabel: 'Početni (Uvod)',
    estimatedMinutes: '5–10 min',
    badgeColor: 'emerald',
    classes: { fill: 'bg-emerald-600', text: 'text-emerald-800', textOnDark: 'text-emerald-300', soft: 'bg-emerald-600/10 ring-emerald-700/40' },
  },
  {
    max: 4,
    tier: 'easy',
    tierLabel: 'Lak',
    estimatedMinutes: '10–15 min',
    badgeColor: 'sky',
    classes: { fill: 'bg-sky-600', text: 'text-sky-800', textOnDark: 'text-sky-300', soft: 'bg-sky-600/10 ring-sky-700/40' },
  },
  {
    max: 6,
    tier: 'medium',
    tierLabel: 'Srednji',
    estimatedMinutes: '15–25 min',
    badgeColor: 'amber',
    classes: { fill: 'bg-amber-500', text: 'text-amber-800', textOnDark: 'text-amber-300', soft: 'bg-amber-500/10 ring-amber-700/40' },
  },
  {
    max: 8,
    tier: 'hard',
    tierLabel: 'Težak',
    estimatedMinutes: '25–35 min',
    badgeColor: 'orange',
    classes: { fill: 'bg-orange-600', text: 'text-orange-800', textOnDark: 'text-orange-300', soft: 'bg-orange-600/10 ring-orange-700/40' },
  },
  {
    max: 9,
    tier: 'extreme',
    tierLabel: 'Ekstremni maraton',
    estimatedMinutes: '35–50 min',
    badgeColor: 'rose',
    classes: { fill: 'bg-rose-700', text: 'text-rose-800', textOnDark: 'text-rose-300', soft: 'bg-rose-700/10 ring-rose-800/40' },
  },
  {
    max: 10,
    tier: 'extreme',
    tierLabel: 'Epski slučaj',
    estimatedMinutes: '60–90 min',
    badgeColor: 'rose',
    classes: { fill: 'bg-rose-800', text: 'text-rose-900', textOnDark: 'text-rose-300', soft: 'bg-rose-800/10 ring-rose-900/40' },
  },
]

export function clampDifficulty(n: number): DifficultyLevel {
  return Math.min(10, Math.max(1, Math.round(Number.isFinite(n) ? n : 3))) as DifficultyLevel
}

export function getDifficultyMeta(difficulty: number): DifficultyMeta {
  const level = clampDifficulty(difficulty)
  const { max: _max, ...tier } = TIERS.find((t) => level <= t.max)!
  return { level, ...tier }
}

type DifficultyShape = Pick<Scenario, 'envelopes' | 'clues' | 'deduction'>

/**
 * Fallback for cases without `difficulty`:
 * 10 for a 4+-envelope case with 35+ clues, 9 for a 3+-envelope case with 20+ clues,
 * 6 with an accomplice or a passcode, otherwise 3.
 */
export function inferDifficulty(s: DifficultyShape): DifficultyLevel {
  if (s.envelopes.length >= 4 && s.clues.length >= 35) return 10
  if (s.envelopes.length >= 3 && s.clues.length >= 20) return 9
  const accomplice = s.deduction.questions.some((q) => q.id === 'accomplice')
  const passcode = s.envelopes.some((e) => e.passcode)
  return accomplice || passcode ? 6 : 3
}

/** The level to show and filter by: declared if present, inferred otherwise. */
export function resolveDifficulty(s: DifficultyShape & Pick<Scenario, 'difficulty'>): DifficultyLevel {
  return s.difficulty === undefined ? inferDifficulty(s) : clampDifficulty(s.difficulty)
}

/* ------------------------------------------------------------------ */
/* Library filter                                                      */
/* ------------------------------------------------------------------ */

export type DifficultyFilter = 'all' | 'easy' | 'medium' | 'hard' | 'extreme'

export const DIFFICULTY_FILTERS: { id: DifficultyFilter; label: string; min: number; max: number }[] = [
  { id: 'all', label: 'Svi', min: 1, max: 10 },
  { id: 'easy', label: 'Laki (1–4)', min: 1, max: 4 },
  { id: 'medium', label: 'Srednji (5–6)', min: 5, max: 6 },
  { id: 'hard', label: 'Teški (7–8)', min: 7, max: 8 },
  { id: 'extreme', label: 'Ekstremni (9–10)', min: 9, max: 10 },
]

export function matchesDifficultyFilter(level: number, filter: DifficultyFilter): boolean {
  const f = DIFFICULTY_FILTERS.find((x) => x.id === filter)!
  return level >= f.min && level <= f.max
}

/** Target level for the AI prompt, from the prompt panel's choices. */
export function promptDifficultyLevel(choice: 'easy' | 'medium' | 'hard', opts: { accomplice?: boolean; marathon?: boolean; epic?: boolean } = {}): DifficultyLevel {
  if (opts.epic) return 10
  if (opts.marathon) return 9
  const base = { easy: 3, medium: 5, hard: 7 }[choice]
  return clampDifficulty(opts.accomplice ? base + 1 : base)
}
