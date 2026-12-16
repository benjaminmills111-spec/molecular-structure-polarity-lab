import type { Vec3 } from '../data/molecules'

export interface RingBond {
  a: number
  b: number
}

export interface RingAtomRef {
  element: string
}

/** Canonical key for a cycle (order/rotation/direction independent). */
export function cycleKey(path: number[]): string {
  if (path.length === 0) return ''
  const n = path.length
  let best = ''
  for (let start = 0; start < n; start++) {
    const fwd = Array.from({ length: n }, (_, i) => path[(start + i) % n])
    const rev = Array.from({ length: n }, (_, i) => path[(start - i + n) % n])
    const fs = fwd.join(',')
    const rs = rev.join(',')
    if (!best || fs < best) best = fs
    if (rs < best) best = rs
  }
  return best
}

function shortestPathAvoidingEdge(
  adj: Map<number, number[]>,
  start: number,
  end: number,
): number[] | null {
  const prev = new Map<number, number>()
  const queue = [start]
  prev.set(start, -1)
  while (queue.length) {
    const u = queue.shift()!
    if (u === end) break
    for (const v of adj.get(u) ?? []) {
      if (u === start && v === end) continue
      if (prev.has(v)) continue
      prev.set(v, u)
      queue.push(v)
    }
  }
  if (!prev.has(end)) return null
  const path: number[] = []
  for (let cur: number | undefined = end; cur !== undefined && cur >= 0; ) {
    path.push(cur)
    const p = prev.get(cur)
    if (p === undefined || p < 0) break
    cur = p
  }
  path.reverse()
  if (path[0] !== start || path[path.length - 1] !== end) return null
  return path
}

/**
 * Unique elementary heavy-atom rings (one shortest cycle per heavy edge, deduped).
 * Covers fused, spiro, bridged, and separate rings in typical teaching molecules.
 */
export function findAllHeavyRings(
  atoms: RingAtomRef[],
  bonds: RingBond[],
): number[][] {
  const heavy = new Set<number>()
  for (let i = 0; i < atoms.length; i++) {
    if (atoms[i].element !== 'H') heavy.add(i)
  }
  if (heavy.size < 3) return []

  const adj = new Map<number, number[]>()
  for (const idx of heavy) adj.set(idx, [])
  const heavyBonds: RingBond[] = []
  for (const b of bonds) {
    if (!heavy.has(b.a) || !heavy.has(b.b)) continue
    adj.get(b.a)?.push(b.b)
    adj.get(b.b)?.push(b.a)
    heavyBonds.push({ a: b.a, b: b.b })
  }
  if (heavyBonds.length < 3) return []

  const seen = new Set<string>()
  const rings: number[][] = []
  for (const edge of heavyBonds) {
    const path = shortestPathAvoidingEdge(adj, edge.a, edge.b)
    if (!path || path.length < 3) continue
    const key = cycleKey(path)
    if (seen.has(key)) continue
    seen.add(key)
    rings.push(path)
  }

  // Prefer smaller rings first (faces before envelopes when both appear)
  rings.sort((a, b) => a.length - b.length || cycleKey(a).localeCompare(cycleKey(b)))
  return rings
}

export function findShortestHeavyCycle(
  atoms: RingAtomRef[],
  bonds: RingBond[],
): number[] | null {
  const rings = findAllHeavyRings(atoms, bonds)
  return rings[0] ?? null
}

function edgeKey(a: number, b: number): string {
  return a < b ? `${a}:${b}` : `${b}:${a}`
}

function ringEdges(ring: number[]): string[] {
  const n = ring.length
  const out: string[] = []
  for (let i = 0; i < n; i++) {
    out.push(edgeKey(ring[i], ring[(i + 1) % n]))
  }
  return out
}

function sharedEdge(
  ringA: number[],
  ringB: number[],
): { a: number; b: number } | null {
  const edgesB = new Set(ringEdges(ringB))
  const n = ringA.length
  for (let i = 0; i < n; i++) {
    const a = ringA[i]
    const b = ringA[(i + 1) % n]
    if (edgesB.has(edgeKey(a, b))) return { a, b }
  }
  return null
}

function sharedAtom(ringA: number[], ringB: number[]): number | null {
  const setB = new Set(ringB)
  for (const a of ringA) {
    if (setB.has(a)) return a
  }
  return null
}

function ringOverlapScore(a: number[], b: number[]): number {
  if (sharedEdge(a, b)) return 2
  if (sharedAtom(a, b) !== null) return 1
  return 0
}

function normalize(v: Vec3): Vec3 {
  const n = Math.hypot(v[0], v[1], v[2]) || 1
  return [v[0] / n, v[1] / n, v[2] / n]
}

function scale(v: Vec3, s: number): Vec3 {
  return [v[0] * s, v[1] * s, v[2] * s]
}

function add(a: Vec3, b: Vec3): Vec3 {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
}

function sub(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

function dot(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

function cross(a: Vec3, b: Vec3): Vec3 {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ]
}

function rotateAround(v: Vec3, axis: Vec3, angle: number): Vec3 {
  if (Math.abs(angle) < 1e-12) return [...v] as Vec3
  const cos = Math.cos(angle)
  const sin = Math.sin(angle)
  const kxv = cross(axis, v)
  const kdotv = dot(axis, v)
  return add(add(scale(v, cos), scale(kxv, sin)), scale(axis, kdotv * (1 - cos)))
}

function centroidOf(indices: number[], pos: Map<number, Vec3>): Vec3 {
  const c: Vec3 = [0, 0, 0]
  let n = 0
  for (const i of indices) {
    const p = pos.get(i)
    if (!p) continue
    c[0] += p[0]
    c[1] += p[1]
    c[2] += p[2]
    n++
  }
  if (!n) return [0, 0, 0]
  return [c[0] / n, c[1] / n, c[2] / n]
}

function meanEdgeLength(
  ring: number[],
  edgeLength: (a: number, b: number) => number,
): number {
  const n = ring.length
  let sum = 0
  for (let i = 0; i < n; i++) {
    sum += edgeLength(ring[i], ring[(i + 1) % n])
  }
  return n ? sum / n : 1.54
}

/** Place a free regular n-gon in the XY plane (optional chair z-pucker). */
function placeSeedRing(
  ring: number[],
  pos: Map<number, Vec3>,
  edgeLen: number,
  chair: boolean,
): void {
  const n = ring.length
  const radius = edgeLen / (2 * Math.sin(Math.PI / n))
  for (let i = 0; i < n; i++) {
    const ang = -Math.PI / 2 + (2 * Math.PI * i) / n
    const z = chair ? (i % 2 === 0 ? 1 : -1) * edgeLen * 0.22 : 0
    pos.set(ring[i], [radius * Math.cos(ang), radius * Math.sin(ang), z])
  }
}

/**
 * Complete an n-ring given one already-placed edge, putting new atoms on the
 * `interiorHint` side of that edge (away from a fused partner when possible).
 */
function placeRingFromPlacedEdge(
  ring: number[],
  edgeA: number,
  edgeB: number,
  pos: Map<number, Vec3>,
  interiorHint: Vec3,
): void {
  const n = ring.length
  const iA = ring.indexOf(edgeA)
  const iB = ring.indexOf(edgeB)
  if (iA < 0 || iB < 0) return

  const pa = pos.get(edgeA)
  const pb = pos.get(edgeB)
  if (!pa || !pb) return

  const forward = (iA + 1) % n === iB
  const backward = (iB + 1) % n === iA
  if (!forward && !backward) return

  // Walk from A along the long arc (n-2 intermediates) to B
  const stepIdx = forward ? -1 : 1
  const intermediates: number[] = []
  for (let k = 1; k <= n - 2; k++) {
    intermediates.push(ring[(iA + stepIdx * k + n * 4) % n])
  }

  const edge = sub(pb, pa)
  const L = Math.hypot(edge[0], edge[1], edge[2]) || 1
  const edgeDir = normalize(edge)
  const R = L / (2 * Math.sin(Math.PI / n))

  let side = sub(interiorHint, scale(edgeDir, dot(interiorHint, edgeDir)))
  let sideLen = Math.hypot(side[0], side[1], side[2])
  if (sideLen < 1e-6) {
    const fallback =
      Math.abs(edgeDir[2]) < 0.9 ? ([0, 0, 1] as Vec3) : ([0, 1, 0] as Vec3)
    side = cross(edgeDir, fallback)
    sideLen = Math.hypot(side[0], side[1], side[2])
  }
  side = normalize(side)

  const mid = scale(add(pa, pb), 0.5)
  const center = add(mid, scale(side, R * Math.cos(Math.PI / n)))
  const toA = sub(pa, center)
  const toB = sub(pb, center)
  let normal = cross(toA, toB)
  const nLen = Math.hypot(normal[0], normal[1], normal[2])
  if (nLen < 1e-8) {
    normal = cross(edgeDir, side)
  }
  normal = normalize(normal)

  // Short arc A→B should match the edge; intermediates go the other way
  const shortStep = (2 * Math.PI) / n
  const angAB = Math.atan2(dot(cross(toA, toB), normal), dot(toA, toB))
  const longSign = angAB >= 0 ? -1 : 1

  for (let k = 0; k < intermediates.length; k++) {
    const idx = intermediates[k]
    if (pos.has(idx)) continue
    const rotated = rotateAround(toA, normal, longSign * shortStep * (k + 1))
    pos.set(idx, add(center, rotated))
  }
}

/** Place a ring that shares a single atom with already-placed structure (spiro / linked). */
function placeRingFromVertex(
  ring: number[],
  vertex: number,
  pos: Map<number, Vec3>,
  edgeLen: number,
  awayFrom: Vec3,
): void {
  const n = ring.length
  const iV = ring.indexOf(vertex)
  if (iV < 0) return
  const pv = pos.get(vertex)
  if (!pv) return

  const radius = edgeLen / (2 * Math.sin(Math.PI / n))
  let outward = sub(pv, awayFrom)
  if (Math.hypot(outward[0], outward[1], outward[2]) < 1e-6) {
    outward = [1, 0, 0]
  }
  outward = normalize(outward)
  // Vertex sits at angle -π/2 in seed layout; center is inward from vertex
  const center = add(pv, scale(outward, radius))
  const toV = sub(pv, center)
  let ref =
    Math.abs(outward[2]) < 0.9 ? ([0, 0, 1] as Vec3) : ([0, 1, 0] as Vec3)
  let normal = normalize(cross(toV, ref))
  if (Math.hypot(...cross(toV, ref)) < 1e-6) {
    ref = [1, 0, 0]
    normal = normalize(cross(toV, ref))
  }

  const step = (2 * Math.PI) / n
  for (let k = 1; k < n; k++) {
    const idx = ring[(iV + k) % n]
    if (pos.has(idx)) continue
    pos.set(idx, add(center, rotateAround(toV, normal, step * k)))
  }
}

function applyChairPucker(
  ring: number[],
  pos: Map<number, Vec3>,
  edgeLen: number,
): void {
  if (ring.length !== 6) return
  const c = centroidOf(ring, pos)
  // Local normal from first triangle
  const p0 = pos.get(ring[0])
  const p1 = pos.get(ring[1])
  const p2 = pos.get(ring[2])
  if (!p0 || !p1 || !p2) return
  let normal = cross(sub(p1, p0), sub(p2, p0))
  if (Math.hypot(normal[0], normal[1], normal[2]) < 1e-8) normal = [0, 0, 1]
  normal = normalize(normal)
  const amp = edgeLen * 0.22
  for (let i = 0; i < 6; i++) {
    const p = pos.get(ring[i])
    if (!p) continue
    const s = i % 2 === 0 ? 1 : -1
    // Keep roughly centered on original centroid
    const next = add(p, scale(normal, s * amp))
    pos.set(ring[i], next)
  }
  const c2 = centroidOf(ring, pos)
  const shift = sub(c, c2)
  for (const idx of ring) {
    const p = pos.get(idx)
    if (p) pos.set(idx, add(p, shift))
  }
}

export interface PlaceRingsOptions {
  /** Preferred seed ring index in `rings` (e.g. newly closed cycle). */
  preferRing?: number[]
  /** When true for a ring, apply cyclohexane-like chair pucker after planar place. */
  chairFor?: (ring: number[]) => boolean
  /**
   * Optional molecular adjacency for placing rings that only connect through
   * a bridge / single bond (e.g. biphenyl). Maps atom → neighbors.
   */
  adj?: Map<number, number[]>
}

/**
 * Place all heavy-ring atoms into consistent fused / spiro / separate geometries.
 * Returns positions only for atoms that belong to at least one ring.
 */
export function placeAllHeavyRings(
  rings: number[][],
  edgeLength: (a: number, b: number) => number,
  options: PlaceRingsOptions = {},
): Map<number, Vec3> {
  const pos = new Map<number, Vec3>()
  if (!rings.length) return pos

  // Order: seed, then rings that share an edge, then spiro, then the rest
  const remaining = rings.map((_, i) => i)
  let seedIdx = 0
  if (options.preferRing) {
    const preferKey = cycleKey(options.preferRing)
    const found = rings.findIndex((r) => cycleKey(r) === preferKey)
    if (found >= 0) seedIdx = found
  }
  const order: number[] = [seedIdx]
  remaining.splice(remaining.indexOf(seedIdx), 1)

  while (remaining.length) {
    let bestI = 0
    let bestScore = -1
    for (let i = 0; i < remaining.length; i++) {
      const cand = rings[remaining[i]]
      let score = 0
      for (const oi of order) {
        score = Math.max(score, ringOverlapScore(cand, rings[oi]))
      }
      if (score > bestScore) {
        bestScore = score
        bestI = i
      }
    }
    order.push(remaining[bestI])
    remaining.splice(bestI, 1)
  }

  for (const oi of order) {
    const ring = rings[oi]
    const edgeLen = meanEdgeLength(ring, edgeLength)
    const placedOnRing = ring.filter((idx) => pos.has(idx))

    if (placedOnRing.length === 0) {
      // Try attach via a bond from an already-placed atom into this ring
      let attached = false
      if (options.adj && pos.size > 0) {
        for (const rAtom of ring) {
          for (const nb of options.adj.get(rAtom) ?? []) {
            if (!pos.has(nb)) continue
            // Place this ring atom outward from neighbor, then complete ring
            const pNb = pos.get(nb)!
            const away = centroidOf([...pos.keys()], pos)
            let dir = sub(pNb, away)
            if (Math.hypot(dir[0], dir[1], dir[2]) < 1e-6) dir = [1, 0, 0]
            dir = normalize(dir)
            const len = edgeLength(nb, rAtom)
            pos.set(rAtom, add(pNb, scale(dir, len)))
            placeRingFromVertex(ring, rAtom, pos, edgeLen, away)
            attached = true
            break
          }
          if (attached) break
        }
      }
      if (!attached) {
        placeSeedRing(ring, pos, edgeLen, false)
      }
    } else if (placedOnRing.length === 1) {
      const v = placedOnRing[0]
      const away = centroidOf(
        [...pos.keys()].filter((i) => i !== v),
        pos,
      )
      placeRingFromVertex(ring, v, pos, edgeLen, away)
    } else {
      // Prefer a shared edge already present in `pos`
      let usedEdge: { a: number; b: number } | null = null
      const n = ring.length
      for (let i = 0; i < n; i++) {
        const a = ring[i]
        const b = ring[(i + 1) % n]
        if (pos.has(a) && pos.has(b)) {
          usedEdge = { a, b }
          break
        }
      }
      if (usedEdge) {
        const mid = scale(
          add(pos.get(usedEdge.a)!, pos.get(usedEdge.b)!),
          0.5,
        )
        // Interior of the new ring should face away from already-placed material
        const existing = centroidOf(
          [...pos.keys()].filter((i) => !ring.includes(i) || pos.has(i)),
          pos,
        )
        const awayFromExisting = sub(mid, existing)
        const hint = add(mid, awayFromExisting)
        placeRingFromPlacedEdge(ring, usedEdge.a, usedEdge.b, pos, hint)
      } else {
        // Non-adjacent placed atoms (bridged): keep placed, fill from first vertex
        const v = placedOnRing[0]
        const away = centroidOf(
          [...pos.keys()].filter((i) => i !== v),
          pos,
        )
        placeRingFromVertex(ring, v, pos, edgeLen, away)
      }
    }

    if (options.chairFor?.(ring)) {
      applyChairPucker(ring, pos, edgeLen)
    }
  }

  return pos
}

/** All atom indices that lie on at least one heavy ring. */
export function ringAtomSet(rings: number[][]): Set<number> {
  const s = new Set<number>()
  for (const r of rings) for (const i of r) s.add(i)
  return s
}
