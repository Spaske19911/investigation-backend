// Copied from the frontend (src/engine/layout.ts) by `npm run sync:shared`. Do not edit here.
import type { BoardCard, Point, Size, Viewport } from '../types/game.js'
import type { ClueId } from '../types/scenario.js'

export const CARD_WIDTH = 224
/** Approximate rendered height, used for placement and fitting. */
export const CARD_HEIGHT = 150
/** The pin sits at the top centre of the card; strings attach there. */
export const PIN_OFFSET_Y = 10

export const MIN_ZOOM = 0.3
export const MAX_ZOOM = 2.2

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))

/** Deterministic slight tilt per clue so the board looks hand-pinned. */
export function rotationFor(id: ClueId): number {
  let h = 0
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) | 0
  return ((Math.abs(h) % 70) - 35) / 10
}

export function pinPosition(card: Pick<BoardCard, 'x' | 'y'>): Point {
  return { x: card.x + CARD_WIDTH / 2, y: card.y + PIN_OFFSET_Y }
}

export function screenToWorld(point: Point, vp: Viewport): Point {
  return { x: (point.x - vp.x) / vp.zoom, y: (point.y - vp.y) / vp.zoom }
}

export function visibleCenter(size: Size, vp: Viewport): Point {
  return screenToWorld({ x: size.width / 2, y: size.height / 2 }, vp)
}

function overlaps(a: Point, b: Point): boolean {
  return Math.abs(a.x - b.x) < CARD_WIDTH + 16 && Math.abs(a.y - b.y) < CARD_HEIGHT + 16
}

/** Find a free top-left position near `center`, spiralling outward on a grid. */
export function findFreeSpot(existing: BoardCard[], center: Point): Point {
  const origin = { x: center.x - CARD_WIDTH / 2, y: center.y - CARD_HEIGHT / 2 }
  const stepX = CARD_WIDTH + 36
  const stepY = CARD_HEIGHT + 40
  for (let ring = 0; ring < 12; ring++) {
    for (let gy = -ring; gy <= ring; gy++) {
      for (let gx = -ring; gx <= ring; gx++) {
        if (Math.max(Math.abs(gx), Math.abs(gy)) !== ring) continue
        const candidate = { x: origin.x + gx * stepX, y: origin.y + gy * stepY }
        if (!existing.some((c) => overlaps(c, candidate))) return candidate
      }
    }
  }
  return { x: origin.x + (Math.random() - 0.5) * 200, y: origin.y + (Math.random() - 0.5) * 200 }
}

/** Neat grid layout in extraction order. */
export function arrangeInGrid(order: ClueId[], start: Point = { x: 0, y: 0 }): Record<ClueId, Point> {
  const cols = Math.max(2, Math.ceil(Math.sqrt(order.length * 1.6)))
  const out: Record<ClueId, Point> = {}
  order.forEach((id, i) => {
    out[id] = {
      x: start.x + (i % cols) * (CARD_WIDTH + 56),
      y: start.y + Math.floor(i / cols) * (CARD_HEIGHT + 70),
    }
  })
  return out
}

/** Zoom by `factor`, keeping the world point under `screenPoint` fixed. */
export function zoomAt(vp: Viewport, screenPoint: Point, factor: number): Viewport {
  const zoom = clamp(vp.zoom * factor, MIN_ZOOM, MAX_ZOOM)
  const k = zoom / vp.zoom
  return {
    zoom,
    x: screenPoint.x - (screenPoint.x - vp.x) * k,
    y: screenPoint.y - (screenPoint.y - vp.y) * k,
  }
}

/** Viewport that frames every card. */
export function fitViewport(cards: BoardCard[], size: Size, padding = 80): Viewport {
  if (cards.length === 0) return { x: size.width / 2 - CARD_WIDTH / 2, y: size.height / 2 - CARD_HEIGHT / 2, zoom: 1 }
  const minX = Math.min(...cards.map((c) => c.x))
  const minY = Math.min(...cards.map((c) => c.y))
  const maxX = Math.max(...cards.map((c) => c.x + CARD_WIDTH))
  const maxY = Math.max(...cards.map((c) => c.y + CARD_HEIGHT))
  const zoom = clamp(
    Math.min((size.width - padding * 2) / (maxX - minX), (size.height - padding * 2) / (maxY - minY)),
    MIN_ZOOM,
    1.2,
  )
  return {
    zoom,
    x: size.width / 2 - ((minX + maxX) / 2) * zoom,
    y: size.height / 2 - ((minY + maxY) / 2) * zoom,
  }
}

/** A hanging-string quadratic Bézier between two pins. */
export function stringPath(a: Point, b: Point): { d: string; mid: Point } {
  const dist = Math.hypot(b.x - a.x, b.y - a.y)
  const sag = Math.min(110, 18 + dist * 0.16)
  // Near-vertical strings would sag along their own line; bow them sideways instead.
  const verticality = dist === 0 ? 0 : 1 - Math.abs(b.x - a.x) / dist
  const cx = (a.x + b.x) / 2 + sag * 0.6 * verticality
  const cy = (a.y + b.y) / 2 + sag * (1 - 0.6 * verticality)
  return {
    d: `M ${a.x} ${a.y} Q ${cx} ${cy} ${b.x} ${b.y}`,
    // Point on the curve at t = 0.5
    mid: { x: (a.x + b.x) / 4 + cx / 2, y: (a.y + b.y) / 4 + cy / 2 },
  }
}
