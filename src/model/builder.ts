import { defaultBondLength } from '../data/elements'
import type { MoleculeDef, Vec3 } from '../data/molecules'
import {
  distance,
  midpoint,
  type ResolvedAtom,
  type ResolvedBond,
  type ResolvedMolecule,
} from './geometry'

export type BuilderTool = 'substituent' | 'move' | 'delete'
export type BuilderPaletteTarget = 'central' | 'substituent'

export const MAX_STERIC_NUMBER = 6
export const MAX_CENTRAL_LONE_PAIRS = 3

export interface BuilderAtom {
  element: string
  position: Vec3
  lonePairs: number
  /** Optional unit vectors from VSEPR snap for exact lone-pair lobe placement */
  lonePairDirs?: Vec3[]
}

export interface BuilderBond {
  a: number
  b: number
  order: 1 | 2 | 3
}

export interface BuilderState {
  /** Atom 0 is always the single central atom; atoms 1..n are its substituents. */
  atoms: BuilderAtom[]
  /** Every bond connects atom 0 to a substituent (single-center star topology). */
  bonds: BuilderBond[]
  tool: BuilderTool
  /** Whether clicking the periodic table picks the central atom or a substituent */
  paletteTarget: BuilderPaletteTarget
  /** Element selected on the periodic palette */
  paletteElement: string
  bondOrder: 1 | 2 | 3
}

export function createEmptyBuilder(): BuilderState {
  return {
    atoms: [],
    bonds: [],
    tool: 'substituent',
    paletteTarget: 'central',
    paletteElement: 'C',
    bondOrder: 1,
  }
}

export function builderStericCount(builder: BuilderState): number {
  if (!builder.atoms.length) return 0
  return builder.bonds.length + builder.atoms[0].lonePairs
}

export function formulaFromAtoms(atoms: BuilderAtom[]): string {
  if (!atoms.length) return '—'
  const counts = new Map<string, number>()
  for (const a of atoms) {
    counts.set(a.element, (counts.get(a.element) ?? 0) + 1)
  }
  const keys = [...counts.keys()].sort((a, b) => {
    if (a === 'C') return -1
    if (b === 'C') return 1
    if (a === 'H') return -1
    if (b === 'H') return 1
    return a.localeCompare(b)
  })
  return keys
    .map((el) => {
      const n = counts.get(el)!
      return n === 1 ? el : `${el}${sub(n)}`
    })
    .join('')
}

function sub(n: number): string {
  const map: Record<string, string> = {
    '0': '₀',
    '1': '₁',
    '2': '₂',
    '3': '₃',
    '4': '₄',
    '5': '₅',
    '6': '₆',
    '7': '₇',
    '8': '₈',
    '9': '₉',
  }
  return String(n)
    .split('')
    .map((c) => map[c] ?? c)
    .join('')
}

export function builderToDef(builder: BuilderState): MoleculeDef {
  return {
    id: 'custom',
    name: 'Custom molecule',
    formula: formulaFromAtoms(builder.atoms),
    category: 'Builder',
    electronGeometry: '—',
    molecularGeometry: builder.atoms.length ? 'Custom' : 'Empty',
    bondAngles: [],
    angleLabel: '—',
    centralAtom: 0,
    atoms: builder.atoms.map((a) => ({
      element: a.element,
      position: [...a.position] as Vec3,
      lonePairs: a.lonePairs,
      lonePairDirs: a.lonePairDirs?.map((d) => [...d] as Vec3),
    })),
    bonds: builder.bonds.map((b) => ({ ...b })),
    notes:
      'Pick a central atom, attach substituents and lone pairs, then snap to VSEPR.',
  }
}

/** Resolve builder geometry from student positions (no catalog rescaling). */
export function resolveBuilder(
  builder: BuilderState,
  getEn: (element: string, index: number) => number,
): ResolvedMolecule {
  const def = builderToDef(builder)
  const positions = builder.atoms.map((a) => [...a.position] as Vec3)

  const atoms: ResolvedAtom[] = builder.atoms.map((atom, index) => ({
    index,
    element: atom.element,
    position: positions[index],
    lonePairs: atom.lonePairs,
    lonePairDirs: atom.lonePairDirs?.map((d) => [...d] as Vec3),
    en: getEn(atom.element, index),
  }))

  const bonds: ResolvedBond[] = builder.bonds.map((bond, index) => {
    const length = distance(positions[bond.a], positions[bond.b])
    return {
      index,
      a: bond.a,
      b: bond.b,
      order: bond.order,
      length,
      midpoint: midpoint(positions[bond.a], positions[bond.b]),
    }
  })

  return { def, atoms, bonds, positions }
}

export interface BondLengthInfo {
  index: number
  label: string
  measured: number
  typical: number
  order: 1 | 2 | 3
}

export function bondLengthReport(builder: BuilderState): BondLengthInfo[] {
  return builder.bonds.map((bond, index) => {
    const ea = builder.atoms[bond.a].element
    const eb = builder.atoms[bond.b].element
    const measured = distance(
      builder.atoms[bond.a].position,
      builder.atoms[bond.b].position,
    )
    return {
      index,
      label: `${ea}–${eb}`,
      measured,
      typical: defaultBondLength(ea, eb, bond.order),
      order: bond.order,
    }
  })
}

function clearSnappedLonePairs(atoms: BuilderAtom[]): BuilderAtom[] {
  return atoms.map((a, i) =>
    i === 0 && a.lonePairDirs ? { ...a, lonePairDirs: undefined } : a,
  )
}

/** Set or replace the single central atom (atom 0 at the origin). */
export function setCentralAtom(
  builder: BuilderState,
  element: string,
): BuilderState {
  if (!builder.atoms.length) {
    return {
      ...builder,
      atoms: [{ element, position: [0, 0, 0], lonePairs: 0 }],
      bonds: [],
      paletteElement: element === 'H' ? 'H' : 'H',
      paletteTarget: 'substituent',
      tool: 'substituent',
    }
  }
  const atoms = builder.atoms.map((a, i) =>
    i === 0 ? { ...a, element, lonePairDirs: undefined } : a,
  )
  return {
    ...builder,
    atoms,
    paletteTarget: 'substituent',
  }
}

/** Pick an uncrowded initial position around the central atom for a new substituent. */
function defaultSubstituentPos(
  builder: BuilderState,
  element: string,
  order: 1 | 2 | 3,
): Vec3 {
  const central = builder.atoms[0]
  const len = defaultBondLength(central.element, element, order)
  const existing = builder.atoms.slice(1).map((a) => {
    const dx = a.position[0] - central.position[0]
    const dy = a.position[1] - central.position[1]
    const dz = a.position[2] - central.position[2]
    const n = Math.hypot(dx, dy, dz) || 1
    return [dx / n, dy / n, dz / n] as Vec3
  })

  // Candidate directions spread around the central atom so each added substituent is clearly visible.
  const candidates: Vec3[] = [
    [1, 0, 0],
    [-0.6, 0.8, 0],
    [-0.6, -0.8, 0],
    [0, 0.5, 0.866],
    [0, -0.5, -0.866],
    [0.5, 0.5, -0.707],
    [-0.5, 0.5, 0.707],
    [0.5, -0.5, 0.707],
  ]

  let best = candidates[0]
  let bestMinDist = -1
  for (const c of candidates) {
    const n = Math.hypot(c[0], c[1], c[2]) || 1
    const u: Vec3 = [c[0] / n, c[1] / n, c[2] / n]
    let minDist = Infinity
    for (const e of existing) {
      const d = Math.hypot(u[0] - e[0], u[1] - e[1], u[2] - e[2])
      if (d < minDist) minDist = d
    }
    if (minDist > bestMinDist) {
      bestMinDist = minDist
      best = u
    }
  }

  return [
    central.position[0] + best[0] * len,
    central.position[1] + best[1] * len,
    central.position[2] + best[2] * len,
  ]
}

/** Add a substituent bonded directly to the central atom (atom 0). */
export function addSubstituent(
  builder: BuilderState,
  element: string,
  position?: Vec3,
): BuilderState {
  if (!builder.atoms.length) return builder
  if (builderStericCount(builder) >= MAX_STERIC_NUMBER) return builder

  const central = builder.atoms[0]
  const order = builder.bondOrder
  let pos: Vec3
  if (position) {
    const dx = position[0] - central.position[0]
    const dy = position[1] - central.position[1]
    const dz = position[2] - central.position[2]
    if (Math.hypot(dx, dy, dz) < 0.25) {
      pos = defaultSubstituentPos(builder, element, order)
    } else {
      pos = [...position] as Vec3
    }
  } else {
    pos = defaultSubstituentPos(builder, element, order)
  }

  const newIndex = builder.atoms.length
  const atoms = clearSnappedLonePairs([
    ...builder.atoms,
    { element, position: pos, lonePairs: 0 },
  ])
  return {
    ...builder,
    atoms,
    bonds: [...builder.bonds, { a: 0, b: newIndex, order }],
  }
}

/** Set lone pairs on an atom (central atom clamped to VSEPR steric limit; substituents 0–3). */
export function setAtomLonePairs(
  builder: BuilderState,
  atomIndex: number,
  count: number,
): BuilderState {
  if (atomIndex < 0 || atomIndex >= builder.atoms.length) return builder
  const maxLp =
    atomIndex === 0
      ? Math.min(
          MAX_CENTRAL_LONE_PAIRS,
          Math.max(0, MAX_STERIC_NUMBER - builder.bonds.length),
        )
      : MAX_CENTRAL_LONE_PAIRS
  const next = Math.max(0, Math.min(maxLp, Math.round(count)))
  if (builder.atoms[atomIndex].lonePairs === next) return builder
  const atoms = builder.atoms.map((a, i) =>
    i === atomIndex ? { ...a, lonePairs: next, lonePairDirs: undefined } : a,
  )
  return { ...builder, atoms }
}

/** Move a substituent atom (central atom 0 stays anchored at the origin). */
export function moveAtom(
  builder: BuilderState,
  index: number,
  position: Vec3,
): BuilderState {
  if (index <= 0 || index >= builder.atoms.length) return builder
  const atoms = clearSnappedLonePairs(
    builder.atoms.map((a, i) =>
      i === index ? { ...a, position: [...position] as Vec3 } : a,
    ),
  )
  return { ...builder, atoms }
}

/** Remove a substituent; removing atom 0 clears the workspace. */
export function removeAtom(builder: BuilderState, index: number): BuilderState {
  if (index < 0 || index >= builder.atoms.length) return builder
  if (index === 0) {
    return createEmptyBuilder()
  }
  const atoms = clearSnappedLonePairs(
    builder.atoms.filter((_, i) => i !== index),
  )
  const bonds = builder.bonds
    .filter((b) => b.a !== index && b.b !== index)
    .map((b) => ({
      ...b,
      a: b.a > index ? b.a - 1 : b.a,
      b: b.b > index ? b.b - 1 : b.b,
    }))
  return {
    ...builder,
    atoms,
    bonds,
  }
}

export function snapBondToTypical(
  builder: BuilderState,
  bondIndex: number,
): BuilderState {
  const bond = builder.bonds[bondIndex]
  if (!bond) return builder
  const centerIdx = bond.a === 0 ? bond.a : bond.b
  const subIdx = centerIdx === bond.a ? bond.b : bond.a
  const pa = builder.atoms[centerIdx].position
  const pb = builder.atoms[subIdx].position
  const typical = defaultBondLength(
    builder.atoms[centerIdx].element,
    builder.atoms[subIdx].element,
    bond.order,
  )
  const dx = pb[0] - pa[0]
  const dy = pb[1] - pa[1]
  const dz = pb[2] - pa[2]
  const len = Math.hypot(dx, dy, dz) || 1
  const atoms = builder.atoms.map((atom, i) =>
    i === subIdx
      ? {
          ...atom,
          position: [
            pa[0] + (dx / len) * typical,
            pa[1] + (dy / len) * typical,
            pa[2] + (dz / len) * typical,
          ] as Vec3,
        }
      : atom,
  )
  return { ...builder, atoms }
}

export function setBondOrder(
  builder: BuilderState,
  bondIndex: number,
  order: 1 | 2 | 3,
): BuilderState {
  const bonds = builder.bonds.map((b, i) =>
    i === bondIndex ? { ...b, order } : b,
  )
  return { ...builder, bonds }
}
