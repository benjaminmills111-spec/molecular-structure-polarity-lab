import { defaultBondLength } from '../data/elements'
import type { MoleculeDef, Vec3 } from '../data/molecules'
import { ionicCation } from './ionic'
import type { LabState } from './types'

export interface ResolvedAtom {
  index: number
  element: string
  position: Vec3
  lonePairs: number
  lonePairDirs?: Vec3[]
  en: number
  /** Chosen cation charge for multivalent metals (Fe²⁺ vs Fe³⁺) */
  ionCharge?: number
}

export interface ResolvedBond {
  index: number
  a: number
  b: number
  order: 1 | 2 | 3
  /** Electron transfer (metal–nonmetal or -onium salt); `order` is electrons moved. */
  ionic: boolean
  /** Atom index that gives electrons away when `ionic`, else null. */
  cation: number | null
  length: number
  /** Midpoint in world space */
  midpoint: Vec3
}

export interface ResolvedMolecule {
  def: MoleculeDef
  atoms: ResolvedAtom[]
  bonds: ResolvedBond[]
  /** Current positions after bond-length scaling */
  positions: Vec3[]
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t
}

function scaleFromCentral(
  positions: Vec3[],
  central: number,
  bondIndexByPair: Map<string, number>,
  bonds: { a: number; b: number; order: number; targetLength: number }[],
  originalLengths: number[],
): Vec3[] {
  const result = positions.map((p) => [...p] as Vec3)
  const c = positions[central]

  for (const bond of bonds) {
    const other = bond.a === central ? bond.b : bond.b === central ? bond.a : -1
    if (other < 0) continue
    const key = `${Math.min(bond.a, bond.b)}-${Math.max(bond.a, bond.b)}`
    const bi = bondIndexByPair.get(key)
    if (bi === undefined) continue
    const orig = originalLengths[bi]
    if (orig < 1e-6) continue
    const scale = bond.targetLength / orig
    const p = positions[other]
    result[other] = [
      c[0] + (p[0] - c[0]) * scale,
      c[1] + (p[1] - c[1]) * scale,
      c[2] + (p[2] - c[2]) * scale,
    ]
  }

  // Diatomics / non-central bonds: scale both ends from midpoint
  for (const bond of bonds) {
    if (bond.a === central || bond.b === central) continue
    const key = `${Math.min(bond.a, bond.b)}-${Math.max(bond.a, bond.b)}`
    const bi = bondIndexByPair.get(key)
    if (bi === undefined) continue
    const orig = originalLengths[bi]
    if (orig < 1e-6) continue
    const scale = bond.targetLength / orig
    const pa = positions[bond.a]
    const pb = positions[bond.b]
    const mid: Vec3 = [
      (pa[0] + pb[0]) / 2,
      (pa[1] + pb[1]) / 2,
      (pa[2] + pb[2]) / 2,
    ]
    result[bond.a] = [
      mid[0] + (pa[0] - mid[0]) * scale,
      mid[1] + (pa[1] - mid[1]) * scale,
      mid[2] + (pa[2] - mid[2]) * scale,
    ]
    result[bond.b] = [
      mid[0] + (pb[0] - mid[0]) * scale,
      mid[1] + (pb[1] - mid[1]) * scale,
      mid[2] + (pb[2] - mid[2]) * scale,
    ]
  }

  return result
}

export function distance(a: Vec3, b: Vec3): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
}

export function midpoint(a: Vec3, b: Vec3): Vec3 {
  return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2]
}

export function angleDeg(a: Vec3, center: Vec3, b: Vec3): number {
  const ua: Vec3 = [a[0] - center[0], a[1] - center[1], a[2] - center[2]]
  const ub: Vec3 = [b[0] - center[0], b[1] - center[1], b[2] - center[2]]
  const du = Math.hypot(...ua)
  const dv = Math.hypot(...ub)
  if (du < 1e-8 || dv < 1e-8) return 0
  const cos = (ua[0] * ub[0] + ua[1] * ub[1] + ua[2] * ub[2]) / (du * dv)
  return (Math.acos(Math.min(1, Math.max(-1, cos))) * 180) / Math.PI
}

export function resolveMolecule(
  def: MoleculeDef,
  state: Pick<LabState, 'enOverrides' | 'bondOrderOverrides'>,
  getEn: (element: string, index: number) => number,
): ResolvedMolecule {
  const originalPositions = def.atoms.map((a) => [...a.position] as Vec3)
  const bondIndexByPair = new Map<string, number>()

  const bondMeta = def.bonds.map((bond, index) => {
    const order = (state.bondOrderOverrides[index] ?? bond.order) as 1 | 2 | 3
    const ea = def.atoms[bond.a].element
    const eb = def.atoms[bond.b].element
    const targetLength = defaultBondLength(ea, eb, order)
    const key = `${Math.min(bond.a, bond.b)}-${Math.max(bond.a, bond.b)}`
    bondIndexByPair.set(key, index)
    return { a: bond.a, b: bond.b, order, targetLength }
  })

  const originalLengths = def.bonds.map((bond) =>
    distance(originalPositions[bond.a], originalPositions[bond.b]),
  )

  // For diatomics, treat atom 0 as central for scaling
  const central =
    def.atoms.length === 2 ? 0 : def.centralAtom

  let positions = scaleFromCentral(
    originalPositions,
    central,
    bondIndexByPair,
    bondMeta,
    originalLengths,
  )

  // If bond orders match defaults, keep catalog positions (already accurate)
  const ordersChanged = def.bonds.some(
    (b, i) => state.bondOrderOverrides[i] !== undefined && state.bondOrderOverrides[i] !== b.order,
  )
  if (!ordersChanged) {
    positions = originalPositions
  }

  const atoms: ResolvedAtom[] = def.atoms.map((atom, index) => ({
    index,
    element: atom.element,
    position: positions[index],
    lonePairs: atom.lonePairs,
    lonePairDirs: atom.lonePairDirs?.map((d) => [...d] as Vec3),
    en: getEn(atom.element, index),
    ionCharge: atom.ionCharge,
  }))

  const bonds: ResolvedBond[] = bondMeta.map((bond, index) => {
    const length = distance(positions[bond.a], positions[bond.b])
    const cation = ionicCation(def.atoms, bondMeta, bond)
    return {
      index,
      a: bond.a,
      b: bond.b,
      order: bond.order,
      ionic: cation !== null,
      cation,
      length,
      midpoint: midpoint(positions[bond.a], positions[bond.b]),
    }
  })

  return { def, atoms, bonds, positions }
}

/** Atom with the most bonds (prefer non-H, then higher bond-order sum, then catalog center). */
export function highestConnectivityAtom(
  resolved: ResolvedMolecule,
): number {
  const { atoms, bonds, def } = resolved
  if (!atoms.length) return 0
  let best = def.centralAtom
  let bestScore = -1
  for (const atom of atoms) {
    let nBonds = 0
    let orderSum = 0
    for (const b of bonds) {
      if (b.a === atom.index || b.b === atom.index) {
        nBonds += 1
        orderSum += b.order
      }
    }
    const nonH = atom.element !== 'H' ? 1 : 0
    const isCenter = atom.index === def.centralAtom ? 1 : 0
    const score = nBonds * 1_000 + orderSum * 100 + nonH * 10 + isCenter
    if (score > bestScore) {
      bestScore = score
      best = atom.index
    }
  }
  return best
}

/**
 * Focus atom for geometry reporting: the selection when valid, otherwise the
 * highest-connectivity (central) atom.
 */
export function geometryFocusAtom(
  resolved: ResolvedMolecule,
  selectedAtom: number | null,
): number {
  if (
    selectedAtom !== null &&
    resolved.atoms.some((a) => a.index === selectedAtom)
  ) {
    return selectedAtom
  }
  return highestConnectivityAtom(resolved)
}

/** Measured angles at `center` (defaults to catalog central atom) between ligand pairs. */
export function measuredAngles(
  resolved: ResolvedMolecule,
  center: number = resolved.def.centralAtom,
): number[] {
  const { def, positions, bonds } = resolved
  const c = center
  const ligands = bonds
    .filter((b) => b.a === c || b.b === c)
    .map((b) => (b.a === c ? b.b : b.a))

  if (ligands.length < 2) {
    return c === def.centralAtom ? def.bondAngles : []
  }

  const angles: number[] = []
  for (let i = 0; i < ligands.length; i++) {
    for (let j = i + 1; j < ligands.length; j++) {
      angles.push(
        Math.round(
          angleDeg(positions[ligands[i]], positions[c], positions[ligands[j]]) * 10,
        ) / 10,
      )
    }
  }
  return angles.length
    ? angles
    : c === def.centralAtom
      ? def.bondAngles
      : []
}

export function formatAngleList(angles: number[]): string {
  const unique = [...new Set(angles.map((a) => Math.round(a * 10) / 10))]
  unique.sort((a, b) => a - b)
  if (unique.length <= 3) return unique.map((a) => `${a}°`).join(', ')
  // Summarize many angles
  return `${unique[0]}° – ${unique[unique.length - 1]}°`
}

/** Blend helper for visual bond-length animation when order changes. */
export function blendedLength(
  from: number,
  to: number,
  t: number,
): number {
  return lerp(from, to, t)
}
