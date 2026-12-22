import { defaultBondLength, ELEMENTS } from '../data/elements'
import type { MoleculeDef, Vec3 } from '../data/molecules'
import {
  builderToDef,
  covalentBonds,
  layoutBonds,
  placeBridgingIons,
  syncAutoLonePairs,
  type BuilderBond,
  type BuilderState,
} from './builder'
import type { ResolvedMolecule } from './geometry'
import { ionicCation, isIonicBond } from './ionic'
import {
  findAllHeavyRings,
  placeAllHeavyRings,
  ringAtomSet,
} from './rings'

export function cloneBuilder(builder: BuilderState): BuilderState {
  return {
    ...builder,
    atoms: builder.atoms.map((a) => ({
      ...a,
      position: [...a.position] as Vec3,
      lonePairDirs: a.lonePairDirs?.map((d) => [...d] as Vec3),
    })),
    bonds: builder.bonds.map((b) => ({ ...b })),
  }
}

export interface VseprSuggestion {
  central: number
  stericNumber: number
  bondedAtoms: number
  lonePairs: number
  electronGeometry: string
  molecularGeometry: string
  idealAngles: number[]
  angleLabel: string
  canSnap: boolean
}

function bondIsIonic(builder: BuilderState, b: BuilderBond): boolean {
  return isIonicBond(builder.atoms, builder.bonds, b)
}

/** Covalent neighbors of `center` (ionic attractions are not VSEPR domains). */
function ligandsOfCentral(builder: BuilderState, center: number): number[] {
  const ids: number[] = []
  for (const b of builder.bonds) {
    if (bondIsIonic(builder, b)) continue
    if (b.a === center) ids.push(b.b)
    else if (b.b === center) ids.push(b.a)
  }
  return [...new Set(ids)]
}

/** Counter-ions held to `center` by ionic bonds (one per ion). */
function ionicPartnersOf(builder: BuilderState, center: number): number[] {
  const ids: number[] = []
  for (const b of layoutBonds(builder)) {
    if (!bondIsIonic(builder, b)) continue
    if (b.a === center) ids.push(b.b)
    else if (b.b === center) ids.push(b.a)
  }
  return [...new Set(ids)]
}

/**
 * Most open direction around an atom whose bonds / lone pairs point along
 * `occupied`: the opposite of a domain, or the middle of a pair or face of
 * domains, whichever stays farthest from every domain. Ties lean away from
 * `avoid` (bonds), then toward `prefer`. Null when nothing is occupied.
 */
function bestGapDir(
  occupied: Vec3[],
  prefer: Vec3 | null,
  avoid: Vec3[] = [],
): Vec3 | null {
  if (!occupied.length) return null
  const dirs = occupied.map((d) => normalize(d))
  const avoidDirs = avoid.map((d) => normalize(d))
  const candidates: Vec3[] = dirs.map((d) => [-d[0], -d[1], -d[2]] as Vec3)
  for (let i = 0; i < dirs.length; i++) {
    for (let j = i + 1; j < dirs.length; j++) {
      const s = add(dirs[i], dirs[j])
      if (Math.hypot(s[0], s[1], s[2]) > 1e-3) candidates.push(normalize(s))
      for (let k = j + 1; k < dirs.length; k++) {
        const f = add(s, dirs[k])
        if (Math.hypot(f[0], f[1], f[2]) > 1e-3) candidates.push(normalize(f))
      }
    }
  }
  let best: Vec3 | null = null
  let bestScore = -Infinity
  for (const c of candidates) {
    const closest = Math.max(...dirs.map((d) => dot(c, d)))
    const closestBond = avoidDirs.length ? Math.max(...avoidDirs.map((d) => dot(c, d))) : 0
    const score = -closest - 0.25 * closestBond + (prefer ? 0.1 * dot(c, prefer) : 0)
    if (score > bestScore) {
      bestScore = score
      best = c
    }
  }
  return best
}

/**
 * Direction for each counter-ion: the most open gap between the atom's bonds
 * and lone-pair lobes (so no lobe sits on the ionic attraction), else where it
 * already points.
 */
function ionicPartnerDirs(
  partners: number[],
  oldDirs: Map<number, Vec3>,
  bondDirs: Vec3[],
  lonePairDirs: Vec3[],
): Map<number, Vec3> {
  const out = new Map<number, Vec3>()
  const bonds = [...bondDirs]
  for (const p of partners) {
    const old = oldDirs.get(p) ?? [1, 0, 0]
    const dir = bestGapDir([...bonds, ...lonePairDirs], old, bonds) ?? old
    out.set(p, dir)
    bonds.push(dir)
  }
  return out
}

/** Gap (Å) kept between a counter-ion's drawn ball and any other atom's ball. */
const ION_SURFACE_GAP = 0.9
/** Ionic-distance stretches tried when no direction clears at the snapped distance. */
const ION_REACH = [1, 1.15, 1.3, 1.5, 1.75, 2, 2.4]

/** Evenly spread unit vectors (Fibonacci sphere). */
function sphereDirs(count: number): Vec3[] {
  const out: Vec3[] = []
  const golden = Math.PI * (3 - Math.sqrt(5))
  for (let i = 0; i < count; i++) {
    const y = 1 - (2 * (i + 0.5)) / count
    const r = Math.sqrt(1 - y * y)
    out.push([Math.cos(golden * i) * r, y, Math.sin(golden * i) * r])
  }
  return out
}

const ION_SEARCH_DIRS = sphereDirs(240)

/**
 * Counter-ions (the smaller covalent fragment on an ionic bond) that land on
 * or against another atom swing around their partner, reaching farther out if
 * needed, until they and the ionic line clear every other atom. Lone-pair
 * lobes are avoided when possible.
 */
function clearCounterIons(builder: BuilderState): BuilderState {
  const n = builder.atoms.length
  const ionic = new Set(builder.bonds.filter((b) => bondIsIonic(builder, b)))
  if (!ionic.size) return builder

  const comp = new Array<number>(n).fill(-1)
  let compCount = 0
  for (let i = 0; i < n; i++) {
    if (comp[i] >= 0) continue
    comp[i] = compCount
    const stack = [i]
    while (stack.length) {
      const u = stack.pop()!
      for (const b of builder.bonds) {
        if (ionic.has(b)) continue
        const v = b.a === u ? b.b : b.b === u ? b.a : -1
        if (v >= 0 && comp[v] < 0) {
          comp[v] = compCount
          stack.push(v)
        }
      }
    }
    compCount++
  }
  const size = new Array<number>(compCount).fill(0)
  for (const c of comp) size[c]++
  const ionicCount = new Array<number>(compCount).fill(0)
  for (const b of ionic) {
    ionicCount[comp[b.a]]++
    ionicCount[comp[b.b]]++
  }

  // Ball-and-stick ball radii as drawn (monatomic cations shrink 0.6×,
  // monatomic anions swell 1.6×).
  const ionScale = new Map<number, number>()
  for (const b of ionic) {
    const cation = ionicCation(builder.atoms, builder.bonds, b)
    if (cation === null) continue
    const anion = cation === b.a ? b.b : b.a
    if (size[comp[cation]] === 1) ionScale.set(cation, 0.6)
    if (size[comp[anion]] === 1) ionScale.set(anion, 1.6)
  }
  const ball = (i: number) =>
    Math.max(0.18, (ELEMENTS[builder.atoms[i].element]?.radius ?? 0.5) * 0.55) *
    (ionScale.get(i) ?? 1)

  const pos = builder.atoms.map((a) => [...a.position] as Vec3)
  let moved = false

  for (const b of ionic) {
    const ca = comp[b.a]
    const cb = comp[b.b]
    if (ca === cb) continue
    const moveA = size[ca] !== size[cb] ? size[ca] < size[cb] : ionicCount[ca] <= ionicCount[cb]
    const ion = moveA ? b.a : b.b
    const anchor = moveA ? b.b : b.a
    if (ionicCount[comp[ion]] !== 1) continue

    const frag: number[] = []
    const others: number[] = []
    for (let i = 0; i < n; i++) (comp[i] === comp[ion] ? frag : others).push(i)
    const offsets = frag.map((i) => sub(pos[i], pos[ion]))
    const toIon = sub(pos[ion], pos[anchor])
    const curLen = Math.hypot(toIon[0], toIon[1], toIon[2])
    const baseLen = Math.max(
      curLen,
      defaultBondLength(builder.atoms[anchor].element, builder.atoms[ion].element, b.order),
    )
    const home: Vec3 = curLen > 1e-6 ? normalize(toIon) : [1, 0, 0]
    const lps = (builder.atoms[anchor].lonePairDirs ?? []).map((d) => normalize(d))

    const clears = (dir: Vec3, len: number): boolean => {
      const at = add(pos[anchor], scale(dir, len))
      for (const o of others) {
        if (o !== anchor) {
          const t = Math.min(len, Math.max(0, dot(sub(pos[o], pos[anchor]), dir)))
          const foot = add(pos[anchor], scale(dir, t))
          const off = sub(pos[o], foot)
          if (Math.hypot(off[0], off[1], off[2]) < ball(o) + 0.2) return false
        }
        for (let k = 0; k < frag.length; k++) {
          if (o === anchor && frag[k] === ion) continue
          const d = sub(add(at, offsets[k]), pos[o])
          if (Math.hypot(d[0], d[1], d[2]) < ball(frag[k]) + ball(o) + ION_SURFACE_GAP) {
            return false
          }
        }
      }
      return true
    }
    if (curLen > 1e-6 && clears(home, curLen)) continue

    let best: { dir: Vec3; len: number } | null = null
    for (const reach of ION_REACH) {
      const len = baseLen * reach
      let bestScore = -Infinity
      for (const dir of [home, ...ION_SEARCH_DIRS]) {
        if (!clears(dir, len)) continue
        const lpHit = lps.length ? Math.max(...lps.map((l) => dot(dir, l))) : -1
        const score = dot(dir, home) - 2 * Math.max(0, lpHit - 0.85)
        if (score > bestScore) {
          bestScore = score
          best = { dir, len }
        }
      }
      if (best) break
    }
    if (!best) continue
    const at = add(pos[anchor], scale(best.dir, best.len))
    frag.forEach((i, k) => {
      pos[i] = add(at, offsets[k])
    })
    moved = true
  }

  if (!moved) return placeBridgingIons(builder)
  const origin = pos[builder.centralAtom] ?? ([0, 0, 0] as Vec3)
  return placeBridgingIons({
    ...builder,
    atoms: builder.atoms.map((a, i) => ({ ...a, position: sub(pos[i], origin) })),
  })
}

/** Atom with the most bonds (prefer non-H, then higher bond-order sum on ties). */
export function highestConnectivityAtom(builder: BuilderState): number {
  if (!builder.atoms.length) return 0
  let best = 0
  let bestScore = -1
  for (let i = 0; i < builder.atoms.length; i++) {
    let bonds = 0
    let orderSum = 0
    for (const b of builder.bonds) {
      if (b.a === i || b.b === i) {
        bonds += 1
        orderSum += b.order
      }
    }
    const nonH = builder.atoms[i].element !== 'H' ? 1 : 0
    const isCurrent = i === builder.centralAtom ? 1 : 0
    const score = bonds * 1_000 + orderSum * 100 + nonH * 10 + isCurrent
    if (score > bestScore) {
      bestScore = score
      best = i
    }
  }
  return best
}

/** Collect all atoms in the connected branch rooted at `start` without crossing `blocked`. */
function collectSubtree(
  bonds: BuilderBond[],
  start: number,
  blocked: number,
): number[] {
  const visited = new Set<number>([blocked, start])
  const queue = [start]
  const out: number[] = [start]
  while (queue.length) {
    const cur = queue.shift()!
    for (const b of bonds) {
      const nb = b.a === cur ? b.b : b.b === cur ? b.a : -1
      if (nb >= 0 && !visited.has(nb)) {
        visited.add(nb)
        queue.push(nb)
        out.push(nb)
      }
    }
  }
  return out
}

/** Map bonded ligands + lone pairs → textbook VSEPR labels (shared by builder + visualizer). */
export function classifyVsepr(
  bondedAtoms: number,
  lonePairs: number,
): Omit<VseprSuggestion, 'central'> | null {
  const stericNumber = bondedAtoms + lonePairs
  if (stericNumber === 0) return null

  let electronGeometry = '—'
  let molecularGeometry = 'Custom'
  let idealAngles: number[] = []
  let angleLabel = '—'
  let canSnap = false

  if (stericNumber === 1) {
    electronGeometry = 'Linear'
    molecularGeometry = bondedAtoms === 1 ? 'Linear (diatomic)' : 'Single atom'
    angleLabel = '—'
    canSnap = bondedAtoms === 1
  } else if (stericNumber === 2) {
    electronGeometry = 'Linear'
    molecularGeometry = bondedAtoms === 2 ? 'Linear' : 'Linear (diatomic)'
    idealAngles = bondedAtoms === 2 ? [180] : []
    angleLabel = bondedAtoms === 2 ? 'X–A–X' : '—'
    canSnap = bondedAtoms >= 1
  } else if (stericNumber === 3) {
    electronGeometry = 'Trigonal planar'
    if (lonePairs === 0) {
      molecularGeometry = 'Trigonal planar'
      idealAngles = [120]
      canSnap = bondedAtoms === 3
    } else if (lonePairs === 1) {
      molecularGeometry = 'Bent'
      idealAngles = [120]
      canSnap = bondedAtoms === 2
    } else if (lonePairs === 2) {
      molecularGeometry = 'Linear (diatomic)'
      canSnap = bondedAtoms === 1
    }
    angleLabel = bondedAtoms >= 2 ? 'X–A–X' : '—'
  } else if (stericNumber === 4) {
    electronGeometry = 'Tetrahedral'
    if (lonePairs === 0) {
      molecularGeometry = 'Tetrahedral'
      idealAngles = [109.5]
      canSnap = bondedAtoms === 4
    } else if (lonePairs === 1) {
      molecularGeometry = 'Trigonal pyramidal'
      idealAngles = [107]
      canSnap = bondedAtoms === 3
    } else if (lonePairs === 2) {
      molecularGeometry = 'Bent'
      idealAngles = [104.5]
      canSnap = bondedAtoms === 2
    } else if (lonePairs === 3) {
      molecularGeometry = 'Linear (diatomic)'
      canSnap = bondedAtoms === 1
    }
    angleLabel = bondedAtoms >= 2 ? 'X–A–X' : '—'
  } else if (stericNumber === 5) {
    electronGeometry = 'Trigonal bipyramidal'
    if (lonePairs === 0) {
      molecularGeometry = 'Trigonal bipyramidal'
      idealAngles = [90, 120]
      canSnap = bondedAtoms === 5
    } else if (lonePairs === 1) {
      molecularGeometry = 'Seesaw'
      idealAngles = [90, 120]
      canSnap = bondedAtoms === 4
    } else if (lonePairs === 2) {
      molecularGeometry = 'T-shaped'
      idealAngles = [90]
      canSnap = bondedAtoms === 3
    } else if (lonePairs === 3) {
      molecularGeometry = 'Linear'
      idealAngles = [180]
      canSnap = bondedAtoms === 2
    }
    angleLabel = 'X–A–X'
  } else if (stericNumber === 6) {
    electronGeometry = 'Octahedral'
    if (lonePairs === 0) {
      molecularGeometry = 'Octahedral'
      idealAngles = [90]
      canSnap = bondedAtoms === 6
    } else if (lonePairs === 1) {
      molecularGeometry = 'Square pyramidal'
      idealAngles = [90]
      canSnap = bondedAtoms === 5
    } else if (lonePairs === 2) {
      molecularGeometry = 'Square planar'
      idealAngles = [90]
      canSnap = bondedAtoms === 4
    } else if (lonePairs === 3) {
      molecularGeometry = 'T-shaped'
      idealAngles = [90]
      canSnap = bondedAtoms === 3
    }
    angleLabel = 'X–A–X'
  } else {
    return null
  }

  return {
    stericNumber,
    bondedAtoms,
    lonePairs,
    electronGeometry,
    molecularGeometry,
    idealAngles,
    angleLabel,
    canSnap,
  }
}

export function suggestVsepr(
  builder: BuilderState,
  centerIndex = builder.centralAtom,
): VseprSuggestion | null {
  if (!builder.atoms.length) return null
  builder = syncAutoLonePairs(builder)
  const c = centerIndex
  const centerAtom = builder.atoms[c]
  if (!centerAtom) return null
  const ligands = ligandsOfCentral(builder, c)
  const classified = classifyVsepr(ligands.length, centerAtom.lonePairs)
  if (!classified) return null
  return { central: c, ...classified }
}

/** VSEPR at an atom on a resolved (catalog / custom) molecule. */
export function suggestVseprForResolved(
  resolved: ResolvedMolecule,
  centerIndex: number,
): VseprSuggestion | null {
  const center = resolved.atoms.find((a) => a.index === centerIndex)
  if (!center) return null
  const bondedAtoms = resolved.bonds.filter(
    (b) => !b.ionic && (b.a === centerIndex || b.b === centerIndex),
  ).length
  const classified = classifyVsepr(bondedAtoms, center.lonePairs)
  if (!classified) return null
  return { central: centerIndex, ...classified }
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

function rotationFromUnitVectors(
  from: Vec3,
  to: Vec3,
): { axis: Vec3; angle: number } {
  const fromN = normalize(from)
  const toN = normalize(to)
  const cr = cross(fromN, toN)
  const crLen = Math.hypot(cr[0], cr[1], cr[2])
  const d = dot(fromN, toN)
  const eps = 1e-6
  if (crLen < eps) {
    if (d > 0) return { axis: [1, 0, 0], angle: 0 }
    const candidate: Vec3 = Math.abs(fromN[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]
    return { axis: normalize(cross(fromN, candidate)), angle: Math.PI }
  }
  return {
    axis: [cr[0] / crLen, cr[1] / crLen, cr[2] / crLen],
    angle: Math.atan2(crLen, d),
  }
}

function rotateVector(v: Vec3, axis: Vec3, angle: number): Vec3 {
  if (angle === 0) return v
  const cos = Math.cos(angle)
  const sin = Math.sin(angle)
  const kxv = cross(axis, v)
  const kdotv = dot(axis, v)
  return add(
    add(scale(v, cos), scale(kxv, sin)),
    scale(axis, kdotv * (1 - cos)),
  )
}

/**
 * Return ideal VSEPR unit directions split into bonded ligand slots and lone-pair slots.
 * Follows standard VSEPR placement rules (equatorial LP for SN=5, trans-axial LP for SN=6).
 */
function electronDomainSlots(
  stericNumber: number,
  bondedAtoms: number,
  lonePairs: number,
): { ligandDirs: Vec3[]; lonePairDirs: Vec3[] } | null {
  if (bondedAtoms + lonePairs !== stericNumber) return null

  if (stericNumber === 1) {
    return {
      ligandDirs: bondedAtoms === 1 ? [[1, 0, 0]] : [],
      lonePairDirs: lonePairs === 1 ? [[0, 1, 0]] : [],
    }
  }

  if (stericNumber === 2) {
    const domains: Vec3[] = [
      [1, 0, 0],
      [-1, 0, 0],
    ]
    return {
      ligandDirs: domains.slice(0, bondedAtoms),
      lonePairDirs: domains.slice(bondedAtoms),
    }
  }

  if (stericNumber === 3) {
    const domains: Vec3[] = [0, 1, 2].map((i) => {
      const a = (i * 2 * Math.PI) / 3
      return [Math.cos(a), Math.sin(a), 0] as Vec3
    })
    return {
      ligandDirs: domains.slice(0, bondedAtoms),
      lonePairDirs: domains.slice(bondedAtoms),
    }
  }

  if (stericNumber === 4) {
    // Orient one vertex up (+Y) so trigonal pyramidal (3+1) and bent (2+2) look natural.
    const s = Math.sqrt(8 / 9)
    const c = -1 / 3
    const domains: Vec3[] = [
      [s, c, 0],
      [-s / 2, c, (s * Math.sqrt(3)) / 2],
      [-s / 2, c, (-s * Math.sqrt(3)) / 2],
      [0, 1, 0],
    ].map((v) => normalize(v as Vec3))
    return {
      ligandDirs: domains.slice(0, bondedAtoms),
      lonePairDirs: domains.slice(bondedAtoms),
    }
  }

  if (stericNumber === 5) {
    const axial: Vec3[] = [
      [0, 1, 0],
      [0, -1, 0],
    ]
    const equatorial: Vec3[] = [
      [1, 0, 0],
      [-0.5, 0, Math.sqrt(3) / 2],
      [-0.5, 0, -Math.sqrt(3) / 2],
    ]
    // VSEPR: lone pairs occupy equatorial positions first to minimize 90° repulsions.
    const lonePairDirs = equatorial.slice(0, lonePairs)
    const ligandDirs = [...axial, ...equatorial.slice(lonePairs)]
    if (ligandDirs.length !== bondedAtoms) return null
    return { ligandDirs, lonePairDirs }
  }

  if (stericNumber === 6) {
    const equatorial: Vec3[] = [
      [1, 0, 0],
      [-1, 0, 0],
      [0, 0, 1],
      [0, 0, -1],
    ]
    const axialTop: Vec3 = [0, 1, 0]
    const axialBottom: Vec3 = [0, -1, 0]
    if (lonePairs === 0) {
      return {
        ligandDirs: [...equatorial, axialTop, axialBottom],
        lonePairDirs: [],
      }
    }
    if (lonePairs === 1) {
      return {
        ligandDirs: [...equatorial, axialTop],
        lonePairDirs: [axialBottom],
      }
    }
    if (lonePairs === 2) {
      // Opposite (trans) axial lone pairs → square planar ligands
      return {
        ligandDirs: equatorial,
        lonePairDirs: [axialTop, axialBottom],
      }
    }
    if (lonePairs === 3) {
      return {
        ligandDirs: [equatorial[0], equatorial[2], equatorial[3]],
        lonePairDirs: [axialTop, axialBottom, equatorial[1]],
      }
    }
  }

  return null
}

function bondOrderBetween(bonds: BuilderBond[], a: number, b: number): 1 | 2 | 3 {
  const bond = bonds.find(
    (x) => (x.a === a && x.b === b) || (x.b === a && x.a === b),
  )
  return bond?.order ?? 1
}

/**
 * Snap all substituents and central-atom lone pairs into their ideal VSEPR geometry
 * with typical bond lengths.
 */
export function snapToVsepr(builder: BuilderState): BuilderState {
  builder = syncAutoLonePairs(builder)
  const suggestion = suggestVsepr(builder)
  if (!suggestion?.canSnap) return builder

  const c = builder.centralAtom
  const ligands = ligandsOfCentral(builder, c)
  const slots = electronDomainSlots(
    suggestion.stericNumber,
    suggestion.bondedAtoms,
    suggestion.lonePairs,
  )
  if (!slots || slots.ligandDirs.length < ligands.length) return builder

  const centerPos: Vec3 = [0, 0, 0]
  const centralEl = builder.atoms[c].element
  const oldPos = builder.atoms.map((a) => [...a.position] as Vec3)
  const { ligandDirs, lonePairDirs } = slots

  // Align the ideal VSEPR polyhedron to best match the first ligand's current orientation
  // while rotating both ligand and lone-pair directions together.
  let bestRot = { axis: [1, 0, 0] as Vec3, angle: 0 }
  if (ligands.length >= 1) {
    let bestCost = Number.POSITIVE_INFINITY
    const firstDelta = sub(oldPos[ligands[0]], oldPos[c])
    if (Math.hypot(firstDelta[0], firstDelta[1], firstDelta[2]) > 1e-6) {
      const u0 = normalize(firstDelta)
      for (let slot = 0; slot < ligandDirs.length; slot++) {
        const rot = rotationFromUnitVectors(ligandDirs[slot], u0)
        const rotated = ligandDirs.map((d) => rotateVector(d, rot.axis, rot.angle))
        let cost = 0
        for (const ligand of ligands) {
          const delta = sub(oldPos[ligand], oldPos[c])
          if (Math.hypot(delta[0], delta[1], delta[2]) < 1e-6) {
            cost += 1
            continue
          }
          const uL = normalize(delta)
          let bestDot = -1
          for (const rd of rotated) bestDot = Math.max(bestDot, dot(uL, rd))
          cost += 1 - bestDot
        }
        if (cost < bestCost) {
          bestCost = cost
          bestRot = rot
        }
      }
    }
  }

  const orientedLigandDirs = ligandDirs.map((d) =>
    normalize(rotateVector(d, bestRot.axis, bestRot.angle)),
  )
  const orientedLonePairDirs = lonePairDirs.map((d) =>
    normalize(rotateVector(d, bestRot.axis, bestRot.angle)),
  )

  // Match each ligand to its closest unique VSEPR slot.
  const slotForLigand = new Map<number, number>()
  const usedSlots = new Set<number>()
  for (const ligand of ligands) {
    const delta = sub(oldPos[ligand], oldPos[c])
    const uL =
      Math.hypot(delta[0], delta[1], delta[2]) < 1e-6
        ? orientedLigandDirs.find((_, s) => !usedSlots.has(s)) ?? [1, 0, 0]
        : normalize(delta)
    let bestCandidate = -1
    let bestDot = -2
    for (let slot = 0; slot < orientedLigandDirs.length; slot++) {
      if (usedSlots.has(slot)) continue
      const d = dot(uL, orientedLigandDirs[slot])
      if (d > bestDot) {
        bestDot = d
        bestCandidate = slot
      }
    }
    if (bestCandidate >= 0) {
      slotForLigand.set(ligand, bestCandidate)
      usedSlots.add(bestCandidate)
    }
  }

  const nextPositions = builder.atoms.map((a) => [...a.position] as Vec3)
  nextPositions[c] = centerPos
  const treeBonds = layoutBonds(builder)

  // Move each ligand to its ideal VSEPR slot and rigidly translate its attached subtree
  for (const ligand of ligands) {
    const slot = slotForLigand.get(ligand)
    if (slot === undefined) continue
    const len = defaultBondLength(
      centralEl,
      builder.atoms[ligand].element,
      bondOrderBetween(builder.bonds, c, ligand),
    )
    const targetPos = add(centerPos, scale(orientedLigandDirs[slot], len))
    const shift = sub(targetPos, oldPos[ligand])
    for (const member of collectSubtree(treeBonds, ligand, c)) {
      nextPositions[member] = add(oldPos[member], shift)
    }
  }

  // Counter-ions on the center sit off a free lone pair at the typical distance.
  const partners = ionicPartnersOf(builder, c)
  const oldDirs = new Map<number, Vec3>()
  for (const p of partners) {
    const d = sub(oldPos[p], oldPos[c])
    oldDirs.set(p, Math.hypot(d[0], d[1], d[2]) > 1e-6 ? normalize(d) : [1, 0, 0])
  }
  const partnerDirs = ionicPartnerDirs(
    partners,
    oldDirs,
    orientedLigandDirs,
    orientedLonePairDirs,
  )
  for (const p of partners) {
    const dir = partnerDirs.get(p)!
    const len = defaultBondLength(
      centralEl,
      builder.atoms[p].element,
      bondOrderBetween(builder.bonds, c, p),
    )
    const shift = sub(add(centerPos, scale(dir, len)), oldPos[p])
    for (const member of collectSubtree(treeBonds, p, c)) {
      nextPositions[member] = add(oldPos[member], shift)
    }
  }

  const atoms = builder.atoms.map((atom, i) => {
    if (i === c) {
      return {
        ...atom,
        position: centerPos,
        lonePairDirs: orientedLonePairDirs.length
          ? orientedLonePairDirs
          : undefined,
      }
    }
    return {
      ...atom,
      position: nextPositions[i],
    }
  })

  return clearCounterIons({ ...builder, atoms })
}

/**
 * Chair-pucker only saturated 6-rings like cyclohexane (most ring atoms have
 * two exo substituents, e.g. CH₂). Phenyl/benzene (one H per carbon, or any
 * multiple bond in the ring) stay planar. Fused ring atoms (shared with another
 * ring) also stay planar so polycycles remain readable.
 */
function sixRingShouldChairPucker(
  ring: number[],
  rings: number[][],
  adj: Map<number, number[]>,
  bondOrderMap: Map<string, 1 | 2 | 3>,
): boolean {
  if (ring.length !== 6) return false
  const ringSet = new Set(ring)
  // Skip chair when this ring shares atoms with another ring (fused/spiro)
  for (const other of rings) {
    if (other === ring) continue
    if (other.some((idx) => ringSet.has(idx))) return false
  }
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i]
    const b = ring[(i + 1) % ring.length]
    if ((bondOrderMap.get(`${a}:${b}`) ?? 1) >= 2) return false
  }
  let methyleneLike = 0
  for (const idx of ring) {
    const exo = (adj.get(idx) ?? []).filter((v) => !ringSet.has(v)).length
    if (exo >= 2) methyleneLike++
  }
  return methyleneLike * 2 >= ring.length
}

/**
 * Place all heavy rings (fused / spiro / separate), then VSEPR-place non-ring
 * substituents outward from the polycyclic framework.
 */
function snapCyclicMoleculeToVsepr(
  builder: BuilderState,
  rings: number[][],
  adj: Map<number, number[]>,
  bondOrderMap: Map<string, 1 | 2 | 3>,
): BuilderState {
  const ringSet = ringAtomSet(rings)
  const positions: Vec3[] = builder.atoms.map((a) => [...a.position] as Vec3)
  const lonePairDirsByAtom: (Vec3[] | undefined)[] = builder.atoms.map(
    () => undefined,
  )

  const ringPos = placeAllHeavyRings(
    rings,
    (a, b) =>
      defaultBondLength(
        builder.atoms[a].element,
        builder.atoms[b].element,
        bondOrderMap.get(`${a}:${b}`) ?? 1,
      ),
    {
      adj,
      chairFor: (ring) =>
        sixRingShouldChairPucker(ring, rings, adj, bondOrderMap),
    },
  )
  for (const [idx, p] of ringPos) {
    positions[idx] = [...p] as Vec3
  }

  const placed = new Set<number>(ringSet)
  const parentOf = new Map<number, number>()
  const queue: number[] = [...ringSet]

  // Seed: place non-ring neighbors of each ring atom with local VSEPR
  while (queue.length > 0) {
    const u = queue.shift()!
    const neighbors = adj.get(u) ?? []
    const children = neighbors.filter((v) => !placed.has(v))
    if (!children.length) {
      // Still assign lone-pair dirs for ring atoms
      if (ringSet.has(u)) {
        const lp = builder.atoms[u].lonePairs
        const sn = neighbors.length + lp
        const slots = electronDomainSlots(sn, neighbors.length, lp)
        if (slots?.lonePairDirs.length) {
          const ringDirs = neighbors
            .filter((v) => ringSet.has(v))
            .map((v) => normalize(sub(positions[v], positions[u])))
          if (ringDirs.length >= 1) {
            const rot = rotationFromUnitVectors(
              slots.ligandDirs[0],
              ringDirs[0],
            )
            lonePairDirsByAtom[u] = slots.lonePairDirs.map((d) =>
              normalize(rotateVector(d, rot.axis, rot.angle)),
            )
          }
        }
      }
      continue
    }

    const lp = builder.atoms[u].lonePairs
    const sn = neighbors.length + lp
    const slots = electronDomainSlots(sn, neighbors.length, lp)
    if (!slots || slots.ligandDirs.length < neighbors.length) continue

    if (ringSet.has(u)) {
      // Fix ring neighbor directions (2 for simple rings, 3 at fusion/bridgeheads)
      const ringNeighbors = neighbors.filter((v) => ringSet.has(v))
      const fixedDirs = ringNeighbors.map((v) =>
        normalize(sub(positions[v], positions[u])),
      )
      let bestOriented = slots.ligandDirs.map((d) => normalize(d))
      let bestLps = slots.lonePairDirs.map((d) => normalize(d))
      let bestCost = Number.POSITIVE_INFINITY
      for (let start = 0; start < slots.ligandDirs.length; start++) {
        for (let sign of [1, -1] as const) {
          const src0 = slots.ligandDirs[start]
          const tgt0 = fixedDirs[0]
          if (!tgt0) break
          const rot = rotationFromUnitVectors(src0, tgt0)
          let oriented = slots.ligandDirs.map((d) =>
            normalize(rotateVector(d, rot.axis, rot.angle)),
          )
          let orientedLps = slots.lonePairDirs.map((d) =>
            normalize(rotateVector(d, rot.axis, rot.angle)),
          )
          if (fixedDirs.length >= 2 && sign < 0) {
            oriented = oriented.map((d) =>
              normalize(rotateVector(d, tgt0, Math.PI)),
            )
            orientedLps = orientedLps.map((d) =>
              normalize(rotateVector(d, tgt0, Math.PI)),
            )
          } else if (sign < 0) {
            continue
          }
          let cost = 0
          for (const fd of fixedDirs) {
            let bestDot = -1
            for (const od of oriented) bestDot = Math.max(bestDot, dot(fd, od))
            cost += 1 - bestDot
          }
          if (cost < bestCost) {
            bestCost = cost
            bestOriented = oriented
            bestLps = orientedLps
          }
        }
      }

      const used = new Set<number>()
      for (const fd of fixedDirs) {
        let bestI = -1
        let bestDot = -Infinity
        for (let i = 0; i < bestOriented.length; i++) {
          if (used.has(i)) continue
          const d = dot(fd, bestOriented[i])
          if (d > bestDot) {
            bestDot = d
            bestI = i
          }
        }
        if (bestI >= 0) used.add(bestI)
      }
      const freeDirs = bestOriented.filter((_, i) => !used.has(i))
      children.forEach((child, k) => {
        const dir = freeDirs[k]
        if (!dir) return
        const order = bondOrderMap.get(`${u}:${child}`) ?? 1
        const len = defaultBondLength(
          builder.atoms[u].element,
          builder.atoms[child].element,
          order,
        )
        positions[child] = [
          positions[u][0] + dir[0] * len,
          positions[u][1] + dir[1] * len,
          positions[u][2] + dir[2] * len,
        ]
        placed.add(child)
        parentOf.set(child, u)
        queue.push(child)
      })
      if (bestLps.length) lonePairDirsByAtom[u] = bestLps
      continue
    }

    // Non-ring atom: standard parent-aligned VSEPR (same as acyclic snap)
    const parent = parentOf.get(u)
    if (parent === undefined) continue
    const dirToParent = normalize(sub(positions[parent], positions[u]))
    const rot = rotationFromUnitVectors(slots.ligandDirs[0], dirToParent)
    let orientedLigands = slots.ligandDirs.map((d) =>
      normalize(rotateVector(d, rot.axis, rot.angle)),
    )
    let orientedLps = slots.lonePairDirs.map((d) =>
      normalize(rotateVector(d, rot.axis, rot.angle)),
    )

    const parentNeighbors = (adj.get(parent) ?? []).filter((v) => v !== u)
    if (parentNeighbors.length > 0 && orientedLigands.length > 1) {
      const refDelta = sub(positions[parentNeighbors[0]], positions[parent])
      const proj = (v: Vec3): Vec3 => {
        const d = dot(v, dirToParent)
        return [
          v[0] - dirToParent[0] * d,
          v[1] - dirToParent[1] * d,
          v[2] - dirToParent[2] * d,
        ]
      }
      const pRef = proj(refDelta)
      const pChild = proj(orientedLigands[1])
      const lenRef = Math.hypot(pRef[0], pRef[1], pRef[2])
      const lenChild = Math.hypot(pChild[0], pChild[1], pChild[2])
      if (lenRef > 1e-4 && lenChild > 1e-4) {
        const uRef: Vec3 = [pRef[0] / lenRef, pRef[1] / lenRef, pRef[2] / lenRef]
        const uChild: Vec3 = [
          pChild[0] / lenChild,
          pChild[1] / lenChild,
          pChild[2] / lenChild,
        ]
        const target: Vec3 = [-uRef[0], -uRef[1], -uRef[2]]
        const cosA = Math.max(-1, Math.min(1, dot(uChild, target)))
        const crossVec: Vec3 = [
          uChild[1] * target[2] - uChild[2] * target[1],
          uChild[2] * target[0] - uChild[0] * target[2],
          uChild[0] * target[1] - uChild[1] * target[0],
        ]
        const sinA = dot(crossVec, dirToParent)
        const twist = Math.atan2(sinA, cosA)
        orientedLigands = orientedLigands.map((d) =>
          normalize(rotateVector(d, dirToParent, twist)),
        )
        orientedLps = orientedLps.map((d) =>
          normalize(rotateVector(d, dirToParent, twist)),
        )
      }
    }

    children.forEach((child, k) => {
      const dir = orientedLigands[k + 1]
      if (!dir) return
      const order = bondOrderMap.get(`${u}:${child}`) ?? 1
      const len = defaultBondLength(
        builder.atoms[u].element,
        builder.atoms[child].element,
        order,
      )
      positions[child] = [
        positions[u][0] + dir[0] * len,
        positions[u][1] + dir[1] * len,
        positions[u][2] + dir[2] * len,
      ]
      placed.add(child)
      parentOf.set(child, u)
      queue.push(child)
    })
    if (orientedLps.length) lonePairDirsByAtom[u] = orientedLps
  }

  // Keep the active center at the origin
  const [ox, oy, oz] = positions[builder.centralAtom] ?? [0, 0, 0]
  for (let i = 0; i < positions.length; i++) {
    positions[i] = [
      positions[i][0] - ox,
      positions[i][1] - oy,
      positions[i][2] - oz,
    ]
  }

  return {
    ...builder,
    atoms: builder.atoms.map((a, i) => ({
      ...a,
      position: positions[i],
      lonePairDirs: lonePairDirsByAtom[i],
    })),
  }
}

/**
 * Snap every center in the molecule to its VSEPR geometry.
 * Cyclic frameworks (including fused / multiple rings) stay as rings instead
 * of being opened into a linear BFS tree.
 */
export function snapWholeMoleculeToVsepr(builder: BuilderState): BuilderState {
  if (builder.atoms.length < 2) return builder
  builder = syncAutoLonePairs(builder)

  // VSEPR domains come from covalent bonds only; ionic partners are placed separately.
  const fullAdj = new Map<number, number[]>()
  const adj = new Map<number, number[]>()
  const ionicAdj = new Map<number, number[]>()
  const bondOrderMap = new Map<string, 1 | 2 | 3>()
  for (let i = 0; i < builder.atoms.length; i++) {
    fullAdj.set(i, [])
    adj.set(i, [])
    ionicAdj.set(i, [])
  }
  for (const b of layoutBonds(builder)) {
    fullAdj.get(b.a)?.push(b.b)
    fullAdj.get(b.b)?.push(b.a)
    const target = bondIsIonic(builder, b) ? ionicAdj : adj
    target.get(b.a)?.push(b.b)
    target.get(b.b)?.push(b.a)
    bondOrderMap.set(`${b.a}:${b.b}`, b.order)
    bondOrderMap.set(`${b.b}:${b.a}`, b.order)
  }

  const rings = findAllHeavyRings(builder.atoms, covalentBonds(builder))
  if (rings.length > 0) {
    return clearCounterIons(snapCyclicMoleculeToVsepr(builder, rings, fullAdj, bondOrderMap))
  }

  const root = builder.centralAtom
  const positions: Vec3[] = builder.atoms.map((a) => [...a.position] as Vec3)
  positions[root] = [0, 0, 0]
  const lonePairDirsByAtom: (Vec3[] | undefined)[] = builder.atoms.map(
    () => undefined,
  )

  const placed = new Set<number>([root])
  const parentOf = new Map<number, number>()
  const ionicChild = new Set<number>()
  const queue: number[] = [root]

  const placeIonicPartners = (u: number, bondDirs: Vec3[], lonePairDirs: Vec3[]) => {
    const kids = (ionicAdj.get(u) ?? []).filter((v) => !placed.has(v))
    if (!kids.length) return
    const oldDirs = new Map<number, Vec3>()
    for (const v of kids) {
      const d = sub(builder.atoms[v].position, builder.atoms[u].position)
      oldDirs.set(v, Math.hypot(d[0], d[1], d[2]) > 1e-6 ? normalize(d) : [1, 0, 0])
    }
    const parent = parentOf.get(u)
    const taken =
      parent !== undefined && ionicChild.has(u)
        ? [...bondDirs, normalize(sub(positions[parent], positions[u]))]
        : bondDirs
    const dirs = ionicPartnerDirs(kids, oldDirs, taken, lonePairDirs)
    for (const v of kids) {
      const len = defaultBondLength(
        builder.atoms[u].element,
        builder.atoms[v].element,
        bondOrderMap.get(`${u}:${v}`) ?? 1,
      )
      positions[v] = add(positions[u], scale(dirs.get(v)!, len))
      placed.add(v)
      parentOf.set(v, u)
      ionicChild.add(v)
      queue.push(v)
    }
  }

  while (queue.length > 0) {
    const u = queue.shift()!
    const parent = parentOf.get(u) ?? null
    const viaIonic = ionicChild.has(u)
    const neighbors = adj.get(u) ?? []
    const children = neighbors.filter((v) => !placed.has(v))
    const lp = builder.atoms[u].lonePairs
    const sn = neighbors.length + lp
    const slots = sn > 0 ? electronDomainSlots(sn, neighbors.length, lp) : null
    if (!slots || slots.ligandDirs.length < neighbors.length) {
      placeIonicPartners(u, [], [])
      continue
    }

    if (parent === null || viaIonic) {
      let ligandDirs = slots.ligandDirs.map((d) => normalize(d))
      let lpDirs = slots.lonePairDirs.map((d) => normalize(d))
      if (parent !== null) {
        // Reached through an ionic bond: turn the most open gap toward the counter-ion.
        const toParent = normalize(sub(positions[parent], positions[u]))
        const bondSlots = ligandDirs.slice(0, neighbors.length)
        const gap = bestGapDir([...bondSlots, ...lpDirs], null, bondSlots)
        const rot = gap ? rotationFromUnitVectors(gap, toParent) : null
        if (rot) {
          ligandDirs = ligandDirs.map((d) => normalize(rotateVector(d, rot.axis, rot.angle)))
          lpDirs = lpDirs.map((d) => normalize(rotateVector(d, rot.axis, rot.angle)))
        }
      }
      children.forEach((child, k) => {
        const dir = ligandDirs[k]
        if (!dir) return
        const order = bondOrderMap.get(`${u}:${child}`) ?? 1
        const len = defaultBondLength(
          builder.atoms[u].element,
          builder.atoms[child].element,
          order,
        )
        positions[child] = [
          positions[u][0] + dir[0] * len,
          positions[u][1] + dir[1] * len,
          positions[u][2] + dir[2] * len,
        ]
        placed.add(child)
        parentOf.set(child, u)
        queue.push(child)
      })
      if (lpDirs.length > 0) lonePairDirsByAtom[u] = lpDirs
      placeIonicPartners(u, ligandDirs.slice(0, neighbors.length), lpDirs)
      continue
    }

    const dirToParent = normalize(sub(positions[parent], positions[u]))
    const rot = rotationFromUnitVectors(slots.ligandDirs[0], dirToParent)
    let orientedLigands = slots.ligandDirs.map((d) =>
      normalize(rotateVector(d, rot.axis, rot.angle)),
    )
    let orientedLps = slots.lonePairDirs.map((d) =>
      normalize(rotateVector(d, rot.axis, rot.angle)),
    )

    const parentNeighbors = (adj.get(parent) ?? []).filter((v) => v !== u)
    if (parentNeighbors.length > 0 && orientedLigands.length > 1) {
      const refDelta = sub(positions[parentNeighbors[0]], positions[parent])
      const proj = (v: Vec3): Vec3 => {
        const d = dot(v, dirToParent)
        return [
          v[0] - dirToParent[0] * d,
          v[1] - dirToParent[1] * d,
          v[2] - dirToParent[2] * d,
        ]
      }
      const pRef = proj(refDelta)
      const pChild = proj(orientedLigands[1])
      const lenRef = Math.hypot(pRef[0], pRef[1], pRef[2])
      const lenChild = Math.hypot(pChild[0], pChild[1], pChild[2])
      if (lenRef > 1e-4 && lenChild > 1e-4) {
        const uRef: Vec3 = [pRef[0] / lenRef, pRef[1] / lenRef, pRef[2] / lenRef]
        const uChild: Vec3 = [
          pChild[0] / lenChild,
          pChild[1] / lenChild,
          pChild[2] / lenChild,
        ]
        const target: Vec3 = [-uRef[0], -uRef[1], -uRef[2]]
        const cosA = Math.max(-1, Math.min(1, dot(uChild, target)))
        const crossVec: Vec3 = [
          uChild[1] * target[2] - uChild[2] * target[1],
          uChild[2] * target[0] - uChild[0] * target[2],
          uChild[0] * target[1] - uChild[1] * target[0],
        ]
        const sinA = dot(crossVec, dirToParent)
        const twist = Math.atan2(sinA, cosA)
        orientedLigands = orientedLigands.map((d) =>
          normalize(rotateVector(d, dirToParent, twist)),
        )
        orientedLps = orientedLps.map((d) =>
          normalize(rotateVector(d, dirToParent, twist)),
        )
      }
    }

    children.forEach((child, k) => {
      const dir = orientedLigands[k + 1]
      if (!dir) return
      const order = bondOrderMap.get(`${u}:${child}`) ?? 1
      const len = defaultBondLength(
        builder.atoms[u].element,
        builder.atoms[child].element,
        order,
      )
      positions[child] = [
        positions[u][0] + dir[0] * len,
        positions[u][1] + dir[1] * len,
        positions[u][2] + dir[2] * len,
      ]
      placed.add(child)
      parentOf.set(child, u)
      queue.push(child)
    })
    if (orientedLps.length > 0) {
      lonePairDirsByAtom[u] = orientedLps
    }
    placeIonicPartners(u, orientedLigands.slice(0, neighbors.length), orientedLps)
  }

  return clearCounterIons({
    ...builder,
    atoms: builder.atoms.map((a, i) => ({
      ...a,
      position: positions[i],
      lonePairDirs: lonePairDirsByAtom[i],
    })),
  })
}

/**
 * Build a catalog-ready MoleculeDef enriched with VSEPR labels.
 * Positions are centered on the geometric centroid (so the molecule sits in
 * the middle of the viewport). Highest-connectivity atom remains `centralAtom`
 * for geometry / hybridization / bond-angle reporting only.
 */
export function builderToStudyDef(builder: BuilderState): MoleculeDef {
  builder = syncAutoLonePairs(builder)
  const hub = highestConnectivityAtom(builder)
  const raw = builderToDef({ ...builder, centralAtom: hub })
  const n = raw.atoms.length
  let cx = 0
  let cy = 0
  let cz = 0
  if (n > 0) {
    for (const a of raw.atoms) {
      cx += a.position[0]
      cy += a.position[1]
      cz += a.position[2]
    }
    cx /= n
    cy /= n
    cz /= n
  }
  const base: MoleculeDef =
    n > 0
      ? {
          ...raw,
          centralAtom: hub,
          atoms: raw.atoms.map((a) => ({
            ...a,
            position: [
              a.position[0] - cx,
              a.position[1] - cy,
              a.position[2] - cz,
            ] as [number, number, number],
          })),
        }
      : raw
  const suggestion = suggestVsepr(builder, hub)
  if (!suggestion) return base
  return {
    ...base,
    name: base.name !== 'Custom molecule' ? base.name : `Custom ${base.formula}`,
    electronGeometry: suggestion.electronGeometry,
    molecularGeometry: suggestion.molecularGeometry,
    bondAngles: suggestion.idealAngles,
    angleLabel: suggestion.angleLabel,
    notes: `Built in Molecule Builder. VSEPR at highest-connectivity atom: ${suggestion.electronGeometry} → ${suggestion.molecularGeometry}.`,
  }
}

export function stericSummary(suggestion: VseprSuggestion | null): string {
  if (!suggestion) {
    return 'Add a central atom and substituents to snap to VSEPR.'
  }
  return `${suggestion.electronGeometry} → ${suggestion.molecularGeometry} (SN ${suggestion.stericNumber}: ${suggestion.bondedAtoms} bonds + ${suggestion.lonePairs} LP)`
}
