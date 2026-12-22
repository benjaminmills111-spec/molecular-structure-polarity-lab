import { ELEMENTS } from '../data/elements'
import type { ResolvedMolecule } from '../model/geometry'
import { formatFormalCharge, loneMetalValenceDots } from '../model/formalCharge'
import { ionFragments, type IonFragment } from '../model/ionic'
import {
  findAllHeavyRings,
  placeAllHeavyRings,
  ringAtomSet,
} from '../model/rings'

interface Pt {
  x: number
  y: number
}

const W = 240
const H = 180
const CX = W / 2
const CY = H / 2

/** Minimum bond length in Lewis SVG units. */
const BOND_STEP = 64
/** Minimum center-to-center gap between sibling atoms — grow radius instead of bunching. */
const MIN_SIBLING_SEP = 52
/** Extra clearance when seating hydrogens so Fill H cannot crush the skeleton. */
const MIN_H_SEP = 44
/** Slightly shorter than heavy bonds — keeps methyl/methylene fans tidy. */
const H_BOND = 56
/** How far an H label must sit from any other drawn bond line. */
const H_ON_BOND_CLEAR = 22
/** How far an H's own bond line must pass from any other atom label. */
const H_LINE_CLEAR = 18
/** Crowded-H search: angle step, steps each way, and 10-unit stretches tried. */
const H_SWING_STEP = (6 * Math.PI) / 180
const H_SWING_STEPS = 30
const H_STRETCH_STEPS = 4
/** Smallest angle between an H and the parent's other bonds. */
const H_MIN_FAN = (28 * Math.PI) / 180
/** Crowded-H relaxation: push radii from atoms / bond lines, step, H reach range. */
const H_RELAX_ATOM = 46
const H_RELAX_BOND = 24
const H_RELAX_STEP = 0.3
const H_RELAX_ITERS = 160
const H_RELAX_MIN_R = 44
const H_RELAX_MAX_R = 78

/** Distance from `p` to the segment a–b. */
function segmentPointDist(p: Pt, a: Pt, b: Pt): number {
  const dx = b.x - a.x
  const dy = b.y - a.y
  const len2 = dx * dx + dy * dy
  const t = len2 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2)) : 0
  return Math.hypot(p.x - (a.x + dx * t), p.y - (a.y + dy * t))
}

/** True when segments a–b and c–d properly cross. */
function segmentsCross(a: Pt, b: Pt, c: Pt, d: Pt): boolean {
  const side = (p: Pt, q: Pt, r: Pt) =>
    Math.sign((q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x))
  return side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0
}

/** Unsigned angle between two directions, 0…π. */
function angleGap(a: number, b: number): number {
  const d = Math.abs(normAngle(a) - normAngle(b))
  return d > Math.PI ? Math.PI * 2 - d : d
}

function deg(d: number): number {
  return (d * Math.PI) / 180
}

function normAngle(a: number): number {
  const twoPi = Math.PI * 2
  return ((a % twoPi) + twoPi) % twoPi
}

/**
 * Bond length long enough that consecutive angles stay at least MIN_SIBLING_SEP apart.
 * Crowded wedges expand outward instead of overlapping.
 */
function radiusForAngles(angles: number[]): number {
  if (angles.length <= 1) return BOND_STEP
  let minGap = Infinity
  const sorted = [...angles].map(normAngle).sort((a, b) => a - b)
  for (let i = 0; i < sorted.length; i++) {
    let gap = sorted[(i + 1) % sorted.length] - sorted[i]
    if (gap <= 0) gap += Math.PI * 2
    minGap = Math.min(minGap, gap)
  }
  if (!Number.isFinite(minGap) || minGap < 1e-3) return BOND_STEP * 1.6
  const need = MIN_SIBLING_SEP / (2 * Math.sin(minGap / 2))
  return Math.max(BOND_STEP, need)
}

/**
 * Standard textbook angles for N ligands around one central atom.
 * Keeps common shapes (bent, trigonal, tetrahedral drawing) simple.
 */
function ligandAngles(count: number, centralLonePairs: number): number[] {
  if (count <= 0) return []
  if (count === 1) return [0]
  if (count === 2) {
    return centralLonePairs > 0 ? [deg(35), deg(145)] : [deg(180), 0]
  }
  if (count === 3) return [deg(-90), deg(30), deg(150)]
  if (count === 4) return [deg(-90), 0, deg(90), deg(180)]
  if (count === 5) {
    return [deg(-90), deg(-18), deg(54), deg(126), deg(198)]
  }
  const out: number[] = []
  for (let i = 0; i < count; i++) {
    out.push(deg(-90) + (i * Math.PI * 2) / count)
  }
  return out
}

/**
 * Even angles for children ahead of a parent bond (simple chain / branch drawing).
 * Wider wedges for more children so the diagram spreads instead of packing.
 */
function forwardChildAngles(forward: number, count: number): number[] {
  if (count <= 0) return []
  if (count === 1) return [forward]
  if (count === 2) return [forward - deg(60), forward + deg(60)]
  if (count === 3) return [forward - deg(75), forward, forward + deg(75)]
  // Open the wedge as branching grows so siblings can sit at BOND_STEP without colliding.
  const half = deg(Math.min(120, 35 + 18 * (count - 2)))
  return Array.from(
    { length: count },
    (_, i) => forward - half + (2 * half * i) / (count - 1),
  )
}

/** Fixed upper-right angle for formal charges (SVG y-down). */
const FORMAL_CHARGE_ANGLE = -Math.PI / 4
const LP_DOT_DIST = 17
const LP_DOT_SEP = 3.2
const LP_DOT_R = 2.2
/** Right, left, top, bottom: the order single valence dots fill an atom's sides. */
const VALENCE_DOT_SIDES = [0, Math.PI, -Math.PI / 2, Math.PI / 2]
const FC_BASE_DIST = 15.5
const FC_PAD = 9
/** Space between neighboring ions written side by side. */
const ION_ROW_GAP = 16
/** Bracket clearance around an ion's atoms (clears lone-pair dots). */
const BRACKET_PAD = 25
/** Room right of a bracket for its charge superscript. */
const BRACKET_CHARGE_ROOM = 20
/** Half-width of a bare (unbracketed) ion label, and room for its charge. */
const BARE_ION_LEFT = 14
const BARE_ION_RIGHT = 32

/** Monatomic cations read as Na⁺ with no brackets; every other ion gets [ ]. */
function ionIsBracketed(frag: IonFragment): boolean {
  return !(frag.atoms.length === 1 && frag.role !== 'anion')
}

/**
 * Write the ions side by side, cations first (Na⁺ [CH₃COO]⁻), each keeping its
 * own drawn shape and vertically centered, with room for brackets and charges
 * so a counter-ion never sits inside another ion's brackets.
 */
function layoutIonsInRow(fragments: IonFragment[], pos: Map<number, Pt>) {
  const order = { cation: 0, neutral: 1, anion: 2 } as const
  const sorted = fragments
    .map((frag, i) => ({ frag, i }))
    .sort((a, b) => order[a.frag.role] - order[b.frag.role] || a.i - b.i)
  let cursor = 0
  for (const { frag } of sorted) {
    const pts = frag.atoms.map((i) => pos.get(i)).filter((p): p is Pt => !!p)
    if (!pts.length) continue
    const minX = Math.min(...pts.map((p) => p.x))
    const maxX = Math.max(...pts.map((p) => p.x))
    const midY = (Math.min(...pts.map((p) => p.y)) + Math.max(...pts.map((p) => p.y))) / 2
    const bracketed = ionIsBracketed(frag)
    const padL = bracketed ? BRACKET_PAD : BARE_ION_LEFT
    const padR = bracketed ? BRACKET_PAD + BRACKET_CHARGE_ROOM : BARE_ION_RIGHT
    const dx = cursor + padL - minX
    for (const i of frag.atoms) {
      const p = pos.get(i)
      if (p) pos.set(i, { x: p.x + dx, y: p.y - midY })
    }
    cursor += padL + (maxX - minX) + padR + ION_ROW_GAP
  }
}

function formalChargeDistance(lonePairDirs: number[]): number {
  if (!lonePairDirs.length) return FC_BASE_DIST

  const dots: Pt[] = []
  for (const ang of lonePairDirs) {
    const mx = Math.cos(ang) * LP_DOT_DIST
    const my = Math.sin(ang) * LP_DOT_DIST
    const tx = -Math.sin(ang) * LP_DOT_SEP
    const ty = Math.cos(ang) * LP_DOT_SEP
    dots.push({ x: mx + tx, y: my + ty }, { x: mx - tx, y: my - ty })
  }

  const overlaps = (d: number) => {
    const fx = Math.cos(FORMAL_CHARGE_ANGLE) * d
    const fy = Math.sin(FORMAL_CHARGE_ANGLE) * d
    const minGap = LP_DOT_R + FC_PAD
    for (const p of dots) {
      if (Math.hypot(fx - p.x, fy - p.y) < minGap) return true
    }
    return false
  }

  let dist = FC_BASE_DIST
  if (!overlaps(dist)) return dist
  while (overlaps(dist) && dist < 32) dist += 0.5
  return dist + 1.5
}

/** Pick open angular directions around an atom for `lpCount` lone-pair dot pairs. */
function lonePairAngles(
  atomPos: Pt,
  neighborPositions: Pt[],
  lpCount: number,
): number[] {
  if (lpCount <= 0) return []
  if (neighborPositions.length === 0) {
    return [deg(-90), 0, deg(90), deg(180)].slice(0, lpCount)
  }
  if (neighborPositions.length === 1) {
    const bondAngle = Math.atan2(
      neighborPositions[0].y - atomPos.y,
      neighborPositions[0].x - atomPos.x,
    )
    const away = bondAngle + Math.PI
    if (lpCount === 1) return [away]
    if (lpCount === 2) return [away - deg(55), away + deg(55)]
    return [away, away - deg(90), away + deg(90)]
  }

  const sorted = neighborPositions
    .map((p) => normAngle(Math.atan2(p.y - atomPos.y, p.x - atomPos.x)))
    .sort((a, b) => a - b)

  const gaps: { start: number; span: number }[] = []
  for (let i = 0; i < sorted.length; i++) {
    const a = sorted[i]
    const b = i + 1 < sorted.length ? sorted[i + 1] : sorted[0] + Math.PI * 2
    gaps.push({ start: a, span: b - a })
  }
  gaps.sort((a, b) => b.span - a.span)

  const result: number[] = []
  if (gaps[0].span >= deg(140) && lpCount >= 2) {
    for (let i = 0; i < lpCount; i++) {
      const frac = (i + 1) / (lpCount + 1)
      result.push(gaps[0].start + gaps[0].span * frac)
    }
    return result
  }

  for (let i = 0; i < lpCount; i++) {
    const g = gaps[i % gaps.length]
    result.push(g.start + g.span * 0.5)
  }
  return result
}

function escapeXml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

/** Center content in an expandable viewBox (scroll when large — never shrink atoms). */
function fitPositions(
  pos: Map<number, Pt>,
  pad = 40,
): { svgW: number; svgH: number } {
  let minX = Infinity
  let maxX = -Infinity
  let minY = Infinity
  let maxY = -Infinity
  for (const p of pos.values()) {
    minX = Math.min(minX, p.x)
    maxX = Math.max(maxX, p.x)
    minY = Math.min(minY, p.y)
    maxY = Math.max(maxY, p.y)
  }
  const svgW = Math.max(W, Math.ceil(maxX - minX + pad * 2))
  const svgH = Math.max(H, Math.ceil(maxY - minY + pad * 2))
  const midX = (minX + maxX) / 2
  const midY = (minY + maxY) / 2
  for (const [idx, p] of pos.entries()) {
    pos.set(idx, {
      x: svgW / 2 + (p.x - midX),
      y: svgH / 2 + (p.y - midY),
    })
  }
  return { svgW, svgH }
}

function isHydrogen(el: string): boolean {
  return el === 'H'
}

function buildAdj(
  atomIndices: Iterable<number>,
  bonds: ResolvedMolecule['bonds'],
  allow: Set<number>,
): Map<number, number[]> {
  const adj = new Map<number, number[]>()
  for (const idx of atomIndices) adj.set(idx, [])
  for (const b of bonds) {
    if (!allow.has(b.a) || !allow.has(b.b)) continue
    adj.get(b.a)?.push(b.b)
    adj.get(b.b)?.push(b.a)
  }
  return adj
}

/** Centroid of placed ring atoms (for outward H placement). */
function ringCentroid(pos: Map<number, Pt>, ringSet: Set<number>): Pt | null {
  let x = 0
  let y = 0
  let n = 0
  for (const idx of ringSet) {
    const p = pos.get(idx)
    if (!p) continue
    x += p.x
    y += p.y
    n++
  }
  if (!n) return null
  return { x: x / n, y: y / n }
}

/** Angle from ring center through the atom — exterior radial for cyclic drawings. */
function outwardAngle(pp: Pt, centroid: Pt): number {
  return Math.atan2(pp.y - centroid.y, pp.x - centroid.x)
}

/**
 * Seat hydrogens with textbook local geometry around the heavy skeleton.
 * Methyl = fan opposite the bond; methylene = one H in each side gap.
 * Ring atoms keep H outside the ring (never packed into the interior wedge).
 */
function placeHydrogens(
  atoms: ResolvedMolecule['atoms'],
  bonds: ResolvedMolecule['bonds'],
  pos: Map<number, Pt>,
  ringSet: Set<number> = new Set(),
): void {
  const byParent = new Map<number, number[]>()
  for (const a of atoms) {
    if (!isHydrogen(a.element) || pos.has(a.index)) continue
    let parent = -1
    for (const b of bonds) {
      if (b.a === a.index) {
        parent = b.b
        break
      }
      if (b.b === a.index) {
        parent = b.a
        break
      }
    }
    if (parent < 0 || !pos.has(parent)) continue
    const list = byParent.get(parent) ?? []
    list.push(a.index)
    byParent.set(parent, list)
  }

  const atomByIndex = new Map(atoms.map((a) => [a.index, a]))
  const centroid = ringSet.size ? ringCentroid(pos, ringSet) : null
  /**
   * True when an H at `pt` (bonded to `parent`) would crowd an atom, sit on a
   * drawn bond, run its own bond over an atom, or cross another bond.
   */
  const overlaps = (pt: Pt, parent: number, ignore: Set<number>) => {
    const pp = pos.get(parent)!
    for (const [idx, q] of pos) {
      if (idx === parent || ignore.has(idx)) continue
      if (Math.hypot(pt.x - q.x, pt.y - q.y) < MIN_H_SEP) return true
      if (segmentPointDist(q, pp, pt) < H_LINE_CLEAR) return true
    }
    for (const b of bonds) {
      if (b.ionic || b.a === parent || b.b === parent) continue
      if (ignore.has(b.a) || ignore.has(b.b)) continue
      const pa = pos.get(b.a)
      const pb = pos.get(b.b)
      if (!pa || !pb) continue
      if (segmentPointDist(pt, pa, pb) < H_ON_BOND_CLEAR) return true
      if (segmentsCross(pp, pt, pa, pb)) return true
    }
    return false
  }

  const parents = [...byParent.keys()].sort((a, b) => {
    const da = byParent.get(a)?.length ?? 0
    const db = byParent.get(b)?.length ?? 0
    return db - da || a - b
  })

  for (const parent of parents) {
    const hydrogens = byParent.get(parent)!
    const pp = pos.get(parent)!
    const parentAtom = atomByIndex.get(parent)
    const occupied: number[] = []
    for (const b of bonds) {
      const other = b.a === parent ? b.b : b.b === parent ? b.a : -1
      if (other < 0 || hydrogens.includes(other)) continue
      const op = pos.get(other)
      if (!op) continue
      occupied.push(Math.atan2(op.y - pp.y, op.x - pp.x))
    }

    const onRing = ringSet.has(parent) && centroid !== null
    const hAngles = onRing
      ? ringHydrogenAngles(occupied, hydrogens.length, pp, centroid!)
      : hydrogenAngles(
          occupied,
          hydrogens.length,
          parentAtom?.lonePairs ?? 0,
        )
    const reach = Math.max(H_BOND, radiusForAngles([...occupied, ...hAngles]))
    const placedH = new Set<number>()
    const usedAngles = [...occupied]

    hydrogens.forEach((hIdx, i) => {
      const ideal = hAngles[i] ?? i * ((Math.PI * 2) / hydrogens.length)
      const at = (a: number, r: number): Pt => ({
        x: pp.x + Math.cos(a) * r,
        y: pp.y + Math.sin(a) * r,
      })
      let ang = ideal
      let pt = at(ang, reach)

      if (overlaps(pt, parent, placedH)) {
        // Swing toward the closest open direction (staying off the parent's own
        // bonds and out of a ring), stretching a little only when needed.
        let best: { a: number; r: number; cost: number } | null = null
        for (let k = 1; k <= H_SWING_STEPS; k++) {
          for (const a of [ideal - k * H_SWING_STEP, ideal + k * H_SWING_STEP]) {
            if (onRing && centroid && isTowardCentroid(a, pp, centroid)) continue
            if (usedAngles.some((u) => angleGap(a, u) < H_MIN_FAN)) continue
            for (let s = 0; s < H_STRETCH_STEPS; s++) {
              const cost = k + s * 2.5
              if (best && cost >= best.cost) break
              if (!overlaps(at(a, reach + s * 10), parent, placedH)) {
                best = { a, r: reach + s * 10, cost }
                break
              }
            }
          }
        }
        if (best) {
          ang = best.a
          pt = at(best.a, best.r)
        } else {
          for (let s = 1; s < H_STRETCH_STEPS; s++) {
            pt = at(ang, reach + s * 10)
            if (!overlaps(pt, parent, placedH)) break
          }
        }
      }

      pos.set(hIdx, pt)
      placedH.add(hIdx)
      usedAngles.push(ang)
    })
  }

  relaxHydrogens(bonds, pos, byParent)
}

/**
 * Nudge crowded hydrogens apart: each H is pushed off nearby atoms and drawn
 * bond lines (its parent's other bonds included, which fans it open), then
 * kept within a short reach of its parent. Uncrowded H never move.
 */
function relaxHydrogens(
  bonds: ResolvedMolecule['bonds'],
  pos: Map<number, Pt>,
  byParent: Map<number, number[]>,
): void {
  const parentOf = new Map<number, number>()
  for (const [parent, hs] of byParent) for (const h of hs) parentOf.set(h, parent)
  if (!parentOf.size) return
  const segments = bonds.filter((b) => !b.ionic && pos.has(b.a) && pos.has(b.b))

  for (let iter = 0; iter < H_RELAX_ITERS; iter++) {
    let moved = false
    for (const [h, parent] of parentOf) {
      const p = pos.get(h)!
      const pp = pos.get(parent)!
      let fx = 0
      let fy = 0
      for (const [idx, q] of pos) {
        if (idx === h || idx === parent) continue
        const d = Math.hypot(p.x - q.x, p.y - q.y) || 0.01
        if (d < H_RELAX_ATOM) {
          fx += ((p.x - q.x) / d) * (H_RELAX_ATOM - d)
          fy += ((p.y - q.y) / d) * (H_RELAX_ATOM - d)
        }
      }
      for (const b of segments) {
        if (b.a === h || b.b === h) continue
        const a = pos.get(b.a)!
        const c = pos.get(b.b)!
        const dx = c.x - a.x
        const dy = c.y - a.y
        const len2 = dx * dx + dy * dy || 1
        const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2))
        const nx = a.x + dx * t
        const ny = a.y + dy * t
        const d = Math.hypot(p.x - nx, p.y - ny) || 0.01
        if (d < H_RELAX_BOND) {
          fx += ((p.x - nx) / d) * (H_RELAX_BOND - d)
          fy += ((p.y - ny) / d) * (H_RELAX_BOND - d)
        }
      }
      if (Math.abs(fx) + Math.abs(fy) < 0.05) continue
      moved = true
      let x = p.x + fx * H_RELAX_STEP
      let y = p.y + fy * H_RELAX_STEP
      const r = Math.hypot(x - pp.x, y - pp.y) || 1
      const clamped = Math.max(H_RELAX_MIN_R, Math.min(H_RELAX_MAX_R, r))
      x = pp.x + ((x - pp.x) / r) * clamped
      y = pp.y + ((y - pp.y) / r) * clamped
      pos.set(h, { x, y })
    }
    if (!moved) break
  }

  // Any H bond still crossing another bond moves to the roomiest non-crossing
  // spot around its parent, preferring small turns.
  const crosses = (h: number, at: Pt, pp: Pt) =>
    segments.some((b) => {
      const parent = parentOf.get(h)
      if (b.a === h || b.b === h || b.a === parent || b.b === parent) return false
      return segmentsCross(pp, at, pos.get(b.a)!, pos.get(b.b)!)
    })
  const room = (h: number, at: Pt, pp: Pt) => {
    let worst = Infinity
    const parent = parentOf.get(h)
    for (const [idx, q] of pos) {
      if (idx === h || idx === parent) continue
      worst = Math.min(worst, Math.hypot(at.x - q.x, at.y - q.y) / H_RELAX_ATOM)
      worst = Math.min(worst, segmentPointDist(q, pp, at) / H_LINE_CLEAR)
    }
    for (const b of segments) {
      if (b.a === h || b.b === h) continue
      worst = Math.min(worst, segmentPointDist(at, pos.get(b.a)!, pos.get(b.b)!) / H_RELAX_BOND)
    }
    return Math.min(worst, 1)
  }
  for (const [h, parent] of parentOf) {
    const pp = pos.get(parent)!
    const p = pos.get(h)!
    if (!crosses(h, p, pp)) continue
    const home = Math.atan2(p.y - pp.y, p.x - pp.x)
    let best: { at: Pt; score: number } | null = null
    for (let k = 1; k <= 30; k++) {
      for (const a of [home - k * H_SWING_STEP, home + k * H_SWING_STEP]) {
        for (const r of [H_BOND, H_RELAX_MIN_R, H_RELAX_MAX_R]) {
          const at = { x: pp.x + Math.cos(a) * r, y: pp.y + Math.sin(a) * r }
          if (crosses(h, at, pp)) continue
          const score = room(h, at, pp) - k * 0.01
          if (!best || score > best.score) best = { at, score }
        }
      }
    }
    if (best) pos.set(h, best.at)
  }
}

/** True when a direction from `pp` points into the ring (toward centroid). */
function isTowardCentroid(ang: number, pp: Pt, centroid: Pt): boolean {
  const outward = outwardAngle(pp, centroid)
  let d = Math.abs(normAngle(ang) - normAngle(outward))
  if (d > Math.PI) d = Math.PI * 2 - d
  return d > Math.PI / 2
}

/**
 * Hydrogens on ring atoms stay outside the polygon.
 * Ring CH₂ → both H in the exterior fan; ring CH → one H on the radial.
 */
function ringHydrogenAngles(
  occupied: number[],
  count: number,
  pp: Pt,
  centroid: Pt,
): number[] {
  if (count <= 0) return []
  const outward = outwardAngle(pp, centroid)

  // Typical ring methylene / methine: ignore cramped interior wedge.
  if (occupied.length <= 2) {
    if (count === 1) return [outward]
    if (count === 2) return [outward - deg(50), outward + deg(50)]
    if (count === 3) {
      return [outward - deg(70), outward, outward + deg(70)]
    }
    const half = deg(Math.min(110, 40 + 18 * (count - 1)))
    return Array.from(
      { length: count },
      (_, i) =>
        count === 1
          ? outward
          : outward - half + (2 * half * i) / (count - 1),
    )
  }

  // Substituted ring atom: fill outward gaps first, never interior if avoidable.
  const gaps = angularGaps(occupied)
  const outwardGaps = gaps.filter((g) => !isTowardCentroid(g.mid, pp, centroid))
  const pool = outwardGaps.length ? outwardGaps : gaps
  if (count === 1) return [pool[0].mid]

  const alloc = pool.map(() => 0)
  for (let left = count; left > 0; left--) {
    let best = 0
    for (let i = 1; i < pool.length; i++) {
      const score = (idx: number) =>
        pool[idx].span / (alloc[idx] + 1) +
        (alloc[idx] === 0 ? pool[idx].span * 0.01 : 0)
      if (score(i) > score(best)) best = i
    }
    alloc[best]++
  }
  const slots: number[] = []
  for (let gi = 0; gi < pool.length; gi++) {
    const n = alloc[gi]
    if (!n) continue
    const g = pool[gi]
    for (let k = 0; k < n; k++) {
      slots.push(g.start + (g.span * (k + 1)) / (n + 1))
    }
  }
  return slots
}

/** Open wedges between already-placed (heavy) neighbor directions. */
function angularGaps(
  occupied: number[],
): { start: number; span: number; mid: number }[] {
  if (!occupied.length) {
    return [{ start: -Math.PI / 2, span: Math.PI * 2, mid: 0 }]
  }
  const sorted = occupied.map(normAngle).sort((a, b) => a - b)
  const gaps: { start: number; span: number; mid: number }[] = []
  for (let i = 0; i < sorted.length; i++) {
    const a = sorted[i]
    const b = i + 1 < sorted.length ? sorted[i + 1] : sorted[0] + Math.PI * 2
    const span = b - a
    gaps.push({ start: a, span, mid: a + span / 2 })
  }
  return gaps.sort((a, b) => b.span - a.span)
}

/**
 * Textbook H directions from heavy-neighbor angles.
 * Methylene gets one H per side gap; methyl fans opposite the single bond.
 */
function hydrogenAngles(
  occupied: number[],
  count: number,
  centralLonePairs = 0,
): number[] {
  if (count <= 0) return []
  if (occupied.length === 0) return ligandAngles(count, centralLonePairs)

  // Terminal (–CH3 / –OH / –NH2…): fan opposite the heavy bond.
  if (occupied.length === 1) {
    const away = occupied[0] + Math.PI
    if (count === 1) return [away]
    if (count === 2) {
      const half = centralLonePairs > 0 ? deg(55) : deg(52)
      return [away - half, away + half]
    }
    if (count === 3) return [away - deg(70), away, away + deg(70)]
    const margin = deg(28)
    const start = occupied[0] + margin
    const open = Math.PI * 2 - 2 * margin
    return Array.from(
      { length: count },
      (_, i) => start + (open * (i + 1)) / (count + 1),
    )
  }

  const gaps = angularGaps(occupied)
  if (count === 1) return [gaps[0].mid]

  // One H per largest gap first (methylene = up + down), then subdivide.
  const alloc = gaps.map(() => 0)
  for (let left = count; left > 0; left--) {
    let best = 0
    for (let i = 1; i < gaps.length; i++) {
      const score = (idx: number) =>
        gaps[idx].span / (alloc[idx] + 1) +
        (alloc[idx] === 0 ? gaps[idx].span * 0.01 : 0)
      if (score(i) > score(best)) best = i
    }
    alloc[best]++
  }

  const slots: number[] = []
  for (let gi = 0; gi < gaps.length; gi++) {
    const n = alloc[gi]
    if (!n) continue
    const g = gaps[gi]
    for (let k = 0; k < n; k++) {
      slots.push(g.start + (g.span * (k + 1)) / (n + 1))
    }
  }
  return slots
}

/**
 * Place heavy-atom rings as regular polygons, then attach heavy side chains with
 * simple forward wedges (hydrogens are seated afterward).
 */
function layoutCyclic(
  atoms: ResolvedMolecule['atoms'],
  bonds: ResolvedMolecule['bonds'],
  rings: number[][],
  pos: Map<number, Pt>,
): void {
  const ringSet = ringAtomSet(rings)
  const heavy = new Set(
    atoms.filter((a) => !isHydrogen(a.element)).map((a) => a.index),
  )
  const adj = buildAdj(heavy, bonds, heavy)

  const ringPos = placeAllHeavyRings(
    rings,
    () => 1.4,
    { adj },
  )
  const scale = BOND_STEP / 1.4
  for (const [idx, p] of ringPos) {
    pos.set(idx, { x: p[0] * scale, y: p[1] * scale })
  }

  const parentAngle = new Map<number, number>()
  const queue = [...ringSet]
  const visited = new Set(ringSet)
  for (const idx of ringSet) {
    const p = pos.get(idx)
    if (!p) continue
    parentAngle.set(idx, Math.atan2(p.y, p.x))
  }

  while (queue.length) {
    const cur = queue.shift()!
    const cp = pos.get(cur)
    if (!cp) continue
    const children = (adj.get(cur) ?? []).filter((nb) => !visited.has(nb))
    if (!children.length) continue

    const radial = parentAngle.get(cur) ?? Math.atan2(cp.y, cp.x)
    const childAngles = forwardChildAngles(radial, children.length)
    const reach = radiusForAngles(childAngles)

    children.forEach((child, i) => {
      visited.add(child)
      const ang = childAngles[i] ?? radial
      pos.set(child, {
        x: cp.x + Math.cos(ang) * reach,
        y: cp.y + Math.sin(ang) * reach,
      })
      parentAngle.set(child, ang)
      queue.push(child)
    })
  }
}

/**
 * Simple BFS tree over heavy atoms only: even angles around the root, then
 * even forward wedges. Hydrogens are attached afterward in open gaps.
 */
function layoutTree(
  atoms: ResolvedMolecule['atoms'],
  bonds: ResolvedMolecule['bonds'],
  rootIdx: number,
  pos: Map<number, Pt>,
): void {
  const heavy = new Set(
    atoms.filter((a) => !isHydrogen(a.element)).map((a) => a.index),
  )
  if (!heavy.has(rootIdx)) {
    // All-hydrogen edge case — fall back to full graph.
    heavy.clear()
    for (const a of atoms) heavy.add(a.index)
  }
  const adj = buildAdj(heavy, bonds, heavy)

  const rootAtom = atoms.find((a) => a.index === rootIdx)
  pos.set(rootIdx, { x: 0, y: 0 })
  const parentOf = new Map<number, number>()
  const queue = [rootIdx]
  const visited = new Set<number>([rootIdx])

  const degOf = (idx: number) => (adj.get(idx) ?? []).length
  const sortKids = (kids: number[]) =>
    [...kids].sort((a, b) => degOf(b) - degOf(a) || a - b)

  while (queue.length) {
    const cur = queue.shift()!
    const cp = pos.get(cur)!
    const children = sortKids(
      (adj.get(cur) ?? []).filter((nb) => !visited.has(nb)),
    )
    if (!children.length) continue

    let childAngles: number[]
    if (cur === rootIdx) {
      childAngles = ligandAngles(children.length, rootAtom?.lonePairs ?? 0)
    } else {
      const parent = parentOf.get(cur)!
      const pp = pos.get(parent)!
      const back = Math.atan2(pp.y - cp.y, pp.x - cp.x)
      const forward = back + Math.PI
      childAngles = forwardChildAngles(forward, children.length)
    }
    const reach = radiusForAngles(childAngles)

    children.forEach((child, i) => {
      visited.add(child)
      parentOf.set(child, cur)
      const ang = childAngles[i] ?? 0
      pos.set(child, {
        x: cp.x + Math.cos(ang) * reach,
        y: cp.y + Math.sin(ang) * reach,
      })
      queue.push(child)
    })
  }
}

/** Lay out one species (a whole molecule, or a single ion of a salt) into `pos`. */
function layoutSpecies(
  atoms: ResolvedMolecule['atoms'],
  bonds: ResolvedMolecule['bonds'],
  pos: Map<number, Pt>,
) {
  if (!atoms.length) return
  // Stable root: highest heavy degree, prefer non-H, then lowest index
  const heavyAtoms = atoms.filter((a) => !isHydrogen(a.element))
  const degree = new Map<number, number>()
  for (const a of atoms) degree.set(a.index, 0)
  for (const b of bonds) {
    const aEl = atoms.find((x) => x.index === b.a)?.element
    const bEl = atoms.find((x) => x.index === b.b)?.element
    // Count heavy–heavy degree for root choice so Fill H does not distort the backbone.
    if (aEl && bEl && !isHydrogen(aEl) && !isHydrogen(bEl)) {
      degree.set(b.a, (degree.get(b.a) ?? 0) + 1)
      degree.set(b.b, (degree.get(b.b) ?? 0) + 1)
    }
  }
  // Fall back to total degree when there is no heavy–heavy bond (e.g. CH4, H2O).
  if ([...degree.values()].every((d) => d === 0)) {
    for (const b of bonds) {
      degree.set(b.a, (degree.get(b.a) ?? 0) + 1)
      degree.set(b.b, (degree.get(b.b) ?? 0) + 1)
    }
  }
  const rootPool = heavyAtoms.length ? heavyAtoms : atoms
  const centerIdx = [...rootPool].sort((a, b) => {
    const degDiff = (degree.get(b.index) ?? 0) - (degree.get(a.index) ?? 0)
    if (degDiff !== 0) return degDiff
    return a.index - b.index
  })[0].index

  const maxIdx = atoms.reduce((m, a) => Math.max(m, a.index), 0)
  const denseAtoms = Array.from({ length: maxIdx + 1 }, () => ({ element: 'H' }))
  for (const a of atoms) denseAtoms[a.index] = { element: a.element }
  const heavyRings = findAllHeavyRings(denseAtoms, bonds)

  if (atoms.length === 1) {
    pos.set(atoms[0].index, { x: CX, y: CY })
  } else if (atoms.length === 2) {
    const half = BOND_STEP / 2
    pos.set(atoms[0].index, { x: CX - half, y: CY })
    pos.set(atoms[1].index, { x: CX + half, y: CY })
  } else if (heavyRings.length > 0) {
    layoutCyclic(atoms, bonds, heavyRings, pos)
    placeHydrogens(atoms, bonds, pos, ringAtomSet(heavyRings))
  } else {
    const heavySet = new Set(heavyAtoms.map((a) => a.index))
    const heavyBonds = bonds.filter((b) => heavySet.has(b.a) && heavySet.has(b.b))
    const isHeavyStar =
      heavyAtoms.length <= 1 ||
      heavyBonds.every((b) => b.a === centerIdx || b.b === centerIdx)
    if (isHeavyStar) {
      pos.set(centerIdx, { x: CX, y: CY })
      const centerAtom = atoms.find((a) => a.index === centerIdx)!
      const heavyOthers = heavyAtoms.filter((a) => a.index !== centerIdx)
      if (heavyOthers.length) {
        const angles = ligandAngles(heavyOthers.length, centerAtom.lonePairs)
        const reach = radiusForAngles(angles)
        heavyOthers.forEach((a, i) => {
          const ang = angles[i] ?? (i * Math.PI * 2) / heavyOthers.length
          pos.set(a.index, {
            x: CX + Math.cos(ang) * reach,
            y: CY + Math.sin(ang) * reach,
          })
        })
      }
      placeHydrogens(atoms, bonds, pos)
    } else {
      layoutTree(atoms, bonds, centerIdx, pos)
      placeHydrogens(atoms, bonds, pos)
    }
  }
}

/**
 * Renders a crisp, dark-HUD 2D Lewis structure SVG for any ResolvedMolecule.
 * Pass `formalChargeByIndex` (atom.index → FC) to show nonzero superscripts.
 * `interactive` makes each atom a focusable button carrying `data-lewis-atom`.
 */
export function renderLewisSvg(
  resolved: ResolvedMolecule,
  selectedAtomIndex: number | null = null,
  formalChargeByIndex: number[] | null = null,
  interactive = false,
): string {
  const { atoms, bonds, def } = resolved
  if (atoms.length === 0) {
    return `<div class="lewis-empty">Add a central atom to see its Lewis structure.</div>`
  }

  const pos = new Map<number, Pt>()
  let svgW = W
  let svgH = H

  const maxIdx = atoms.reduce((m, a) => Math.max(m, a.index), 0)
  const denseAtoms = Array.from({ length: maxIdx + 1 }, () => ({ element: 'H' }))
  for (const a of atoms) denseAtoms[a.index] = { element: a.element }

  // Ionic compounds: lay out each ion on its own, then write them side by side
  // so each sits in its own [ ]ⁿ± bracket.
  const ionicBonds = bonds.filter((b) => b.ionic)
  const fragments = ionicBonds.length ? ionFragments(denseAtoms, bonds) : []
  const fragmentOf = new Map<number, number>()
  fragments.forEach((f, fi) => f.atoms.forEach((i) => fragmentOf.set(i, fi)))
  if (fragments.length > 1) {
    for (const frag of fragments) {
      const members = new Set(frag.atoms)
      layoutSpecies(
        atoms.filter((a) => members.has(a.index)),
        bonds.filter((b) => !b.ionic && members.has(b.a) && members.has(b.b)),
        pos,
      )
    }
    layoutIonsInRow(fragments, pos)
    ;({ svgW, svgH } = fitPositions(pos, 56))
  } else {
    layoutSpecies(atoms, bonds, pos)
    ;({ svgW, svgH } = fitPositions(pos))
  }
  const bondLines: string[] = []
  for (const b of bonds) {
    if (b.ionic) continue
    const pa = pos.get(b.a)
    const pb = pos.get(b.b)
    if (!pa || !pb) continue
    const dx = pb.x - pa.x
    const dy = pb.y - pa.y
    const len = Math.hypot(dx, dy) || 1
    const ux = dx / len
    const uy = dy / len
    const px = -uy
    const py = ux
    const trim = 15
    const x1 = pa.x + ux * trim
    const y1 = pa.y + uy * trim
    const x2 = pb.x - ux * trim
    const y2 = pb.y - uy * trim

    const offsets =
      b.order === 3 ? [-4.5, 0, 4.5] : b.order === 2 ? [-2.8, 2.8] : [0]
    for (const off of offsets) {
      bondLines.push(
        `<line class="lewis-bond" x1="${(x1 + px * off).toFixed(1)}" y1="${(y1 + py * off).toFixed(1)}" x2="${(x2 + px * off).toFixed(1)}" y2="${(y2 + py * off).toFixed(1)}" />`,
      )
    }
  }

  const neighborsOf = (atomIndex: number): Pt[] => {
    const neighbors: Pt[] = []
    for (const b of bonds) {
      // Lone pairs of an ion spread as if the counter-ion were not there ([:Cl:]⁻).
      if (b.ionic) continue
      if (b.a === atomIndex) {
        const nb = pos.get(b.b)
        if (nb) neighbors.push(nb)
      } else if (b.b === atomIndex) {
        const nb = pos.get(b.a)
        if (nb) neighbors.push(nb)
      }
    }
    return neighbors
  }

  const lpDots: string[] = []
  const lpDirsByAtom = new Map<number, number[]>()
  for (const atom of atoms) {
    const p = pos.get(atom.index)
    if (!p) continue
    const neighbors = neighborsOf(atom.index)
    const dirs =
      atom.lonePairs > 0 ? lonePairAngles(p, neighbors, atom.lonePairs) : []
    lpDirsByAtom.set(atom.index, dirs)
    const valenceDots = loneMetalValenceDots(atom, bonds)
    if (valenceDots > 0) {
      // One dot per side before any pair up (·Mg·, Al with three single dots).
      const perSide = VALENCE_DOT_SIDES.map(
        (_, s) => Math.floor(valenceDots / 4) + (s < valenceDots % 4 ? 1 : 0),
      )
      const used: number[] = []
      VALENCE_DOT_SIDES.forEach((ang, s) => {
        if (!perSide[s]) return
        used.push(ang)
        const mx = p.x + Math.cos(ang) * LP_DOT_DIST
        const my = p.y + Math.sin(ang) * LP_DOT_DIST
        const sep = perSide[s] > 1 ? LP_DOT_SEP : 0
        const tx = -Math.sin(ang) * sep
        const ty = Math.cos(ang) * sep
        lpDots.push(
          `<circle class="lewis-dot" cx="${(mx + tx).toFixed(1)}" cy="${(my + ty).toFixed(1)}" r="${LP_DOT_R}" />`,
        )
        if (sep) {
          lpDots.push(
            `<circle class="lewis-dot" cx="${(mx - tx).toFixed(1)}" cy="${(my - ty).toFixed(1)}" r="${LP_DOT_R}" />`,
          )
        }
      })
      lpDirsByAtom.set(atom.index, used)
      continue
    }
    if (!dirs.length) continue
    for (const ang of dirs) {
      const mx = p.x + Math.cos(ang) * LP_DOT_DIST
      const my = p.y + Math.sin(ang) * LP_DOT_DIST
      const tx = -Math.sin(ang) * LP_DOT_SEP
      const ty = Math.cos(ang) * LP_DOT_SEP
      lpDots.push(
        `<circle class="lewis-dot" cx="${(mx + tx).toFixed(1)}" cy="${(my + ty).toFixed(1)}" r="${LP_DOT_R}" />`,
        `<circle class="lewis-dot" cx="${(mx - tx).toFixed(1)}" cy="${(my - ty).toFixed(1)}" r="${LP_DOT_R}" />`,
      )
    }
  }

  const atomLabels: string[] = []
  const fcMarks: string[] = []
  for (const atom of atoms) {
    const p = pos.get(atom.index)
    if (!p) continue
    const isSel = selectedAtomIndex !== null && atom.index === selectedAtomIndex
    const parts: string[] = []
    if (interactive) {
      parts.push(
        `<circle class="lewis-atom-hover" cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="16" />`,
      )
    }
    if (isSel) {
      parts.push(
        `<circle class="lewis-atom-ring" cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="14.5" />`,
      )
    }
    parts.push(
      `<circle class="lewis-atom-bg${isSel ? ' is-selected' : ''}" cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="12.5" />`,
      `<text class="lewis-atom${isSel ? ' is-selected' : ''}" x="${p.x.toFixed(1)}" y="${p.y.toFixed(1)}" text-anchor="middle" dominant-baseline="central">${escapeXml(atom.element)}</text>`,
    )
    if (interactive) {
      const name = ELEMENTS[atom.element]?.name ?? atom.element
      atomLabels.push(
        `<g class="lewis-atom-hit" data-lewis-atom="${atom.index}" tabindex="0" role="button" aria-pressed="${isSel}" aria-label="${escapeXml(name)} atom ${atom.index + 1}">${parts.join('')}</g>`,
      )
    } else {
      atomLabels.push(...parts)
    }
    const fc = formalChargeByIndex?.[atom.index] ?? 0
    // A bracketed monatomic anion carries its charge on the bracket instead.
    const fi = fragmentOf.get(atom.index)
    const bracketsOwnCharge =
      fi !== undefined && fragments[fi].atoms.length === 1 && fragments[fi].role === 'anion'
    if (fc !== 0 && !bracketsOwnCharge) {
      const label = formatFormalCharge(fc)
      const cls = fc > 0 ? 'fc-pos' : 'fc-neg'
      if (fi !== undefined && !ionIsBracketed(fragments[fi])) {
        // Bare ion (Na⁺, Mg²⁺): superscript just right of the symbol.
        fcMarks.push(
          `<text class="lewis-fc ${cls}" x="${(p.x + 4 + 4 * atom.element.length).toFixed(1)}" y="${(p.y - 9).toFixed(1)}" text-anchor="start" dominant-baseline="central">${escapeXml(label)}</text>`,
        )
        continue
      }
      const d = formalChargeDistance(lpDirsByAtom.get(atom.index) ?? [])
      const cx = p.x + Math.cos(FORMAL_CHARGE_ANGLE) * d
      const cy = p.y + Math.sin(FORMAL_CHARGE_ANGLE) * d
      fcMarks.push(
        `<text class="lewis-fc ${cls}" x="${cx.toFixed(1)}" y="${cy.toFixed(1)}" text-anchor="middle" dominant-baseline="central">${escapeXml(label)}</text>`,
      )
    }
  }

  const ionBrackets: string[] = []
  for (const frag of fragments) {
    if (!ionIsBracketed(frag)) continue
    const pts = frag.atoms.map((i) => pos.get(i)).filter((p): p is Pt => !!p)
    if (!pts.length) continue
    const x0 = Math.min(...pts.map((p) => p.x)) - BRACKET_PAD
    const x1 = Math.max(...pts.map((p) => p.x)) + BRACKET_PAD
    const y0 = Math.min(...pts.map((p) => p.y)) - BRACKET_PAD
    const y1 = Math.max(...pts.map((p) => p.y)) + BRACKET_PAD
    const t = 6
    ionBrackets.push(
      `<path class="lewis-bracket" d="M${(x0 + t).toFixed(1)} ${y0.toFixed(1)} H${x0.toFixed(1)} V${y1.toFixed(1)} H${(x0 + t).toFixed(1)}" />`,
      `<path class="lewis-bracket" d="M${(x1 - t).toFixed(1)} ${y0.toFixed(1)} H${x1.toFixed(1)} V${y1.toFixed(1)} H${(x1 - t).toFixed(1)}" />`,
    )
    const charge = frag.atoms.reduce((s, i) => s + (formalChargeByIndex?.[i] ?? 0), 0)
    if (charge !== 0) {
      ionBrackets.push(
        `<text class="lewis-fc ${charge > 0 ? 'fc-pos' : 'fc-neg'}" x="${(x1 + 3).toFixed(1)}" y="${(y0 + 2).toFixed(1)}" text-anchor="start" dominant-baseline="central">${escapeXml(formatFormalCharge(charge))}</text>`,
      )
    }
  }

  const isScrollable = svgW > W || svgH > H
  return `
    <svg class="lewis-svg${isScrollable ? ' is-scrollable' : ''}${interactive ? ' is-interactive' : ''}"${isScrollable ? ` width="${svgW}" height="${svgH}" style="width:${svgW}px;height:${svgH}px"` : ''} viewBox="0 0 ${svgW} ${svgH}" role="${interactive ? 'group' : 'img'}" aria-label="2D Lewis structure of ${escapeXml(def.formula)}">
      <g class="lewis-bonds">${bondLines.join('')}</g>
      <g class="lewis-dots">${lpDots.join('')}</g>
      <g class="lewis-atoms">${atomLabels.join('')}</g>
      <g class="lewis-formal-charges">${fcMarks.join('')}</g>
      <g class="lewis-ions">${ionBrackets.join('')}</g>
    </svg>
  `
}
