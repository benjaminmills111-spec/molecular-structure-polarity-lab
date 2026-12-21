import { ELEMENTS, defaultBondLength } from '../data/elements'
import type { MoleculeDef, Vec3 } from '../data/molecules'
import { valenceElectrons } from './formalCharge'
import { bondRole, ionicCation, ionicCompoundFormula, ionicViolation } from './ionic'
import {
  distance,
  midpoint,
  type ResolvedAtom,
  type ResolvedBond,
  type ResolvedMolecule,
} from './geometry'
import {
  cycleKey,
  findAllHeavyRings,
  placeAllHeavyRings,
  ringAtomSet,
} from './rings'

export type BuilderTool = 'substituent' | 'bond' | 'view' | 'move' | 'delete'
export type BuilderPaletteTarget = 'central' | 'substituent'

export const MAX_STERIC_NUMBER = 6
export const MAX_CENTRAL_LONE_PAIRS = 4

export interface BuilderAtom {
  element: string
  position: Vec3
  lonePairs: number
  /** True when the user explicitly edited lone pairs with the stepper */
  manualLonePairs?: boolean
  /** Optional unit vectors from VSEPR snap for exact lone-pair lobe placement */
  lonePairDirs?: Vec3[]
}

export interface BuilderBond {
  a: number
  b: number
  order: 1 | 2 | 3
}

export interface BuilderState {
  /** Atoms in the builder workspace; atoms[centralAtom] is anchored at [0, 0, 0]. */
  atoms: BuilderAtom[]
  /** Bonds between atoms. */
  bonds: BuilderBond[]
  /** Index of the active central atom (centered at the origin). */
  centralAtom: number
  tool: BuilderTool
  /** Whether clicking the periodic table picks the central atom or a substituent */
  paletteTarget: BuilderPaletteTarget
  /** Element selected on the periodic palette */
  paletteElement: string
  bondOrder: 1 | 2 | 3
  /**
   * When true, Add selects and recenters on the newly placed atom if it is not
   * hydrogen. When false, the current selection/center is kept.
   */
  autoSelectAdded: boolean
}

export function createEmptyBuilder(): BuilderState {
  return {
    atoms: [],
    bonds: [],
    centralAtom: 0,
    tool: 'substituent',
    paletteTarget: 'central',
    paletteElement: 'C',
    bondOrder: 1,
    autoSelectAdded: false,
  }
}

/** Covalent bonds on the active center (ionic attractions are not VSEPR domains). */
export function centralBondCount(builder: BuilderState): number {
  if (!builder.atoms.length) return 0
  return covalentBondCount(builder, builder.centralAtom)
}

export function builderStericCount(builder: BuilderState): number {
  if (!builder.atoms.length) return 0
  const center = builder.atoms[builder.centralAtom]
  if (!center) return 0
  return centralBondCount(builder) + center.lonePairs
}

/**
 * Conventional molecular formula:
 * - carbon compounds in Hill order (CH₄, CH₂Cl₂, CO₂, CCl₄);
 * - otherwise by increasing electronegativity (SiF₄, SF₆, PCl₅, NCl₃, Cl₂O);
 * - H first when it is acidic, i.e. bonded to group 16/17 (H₂O, HCl, H₂SO₄),
 *   else right after the least electronegative element (NH₃, SiH₄, NH₂Cl).
 */
export function formulaFromAtoms(atoms: BuilderAtom[], bonds: BuilderBond[] = []): string {
  if (!atoms.length) return '—'
  const counts = new Map<string, number>()
  for (const a of atoms) {
    counts.set(a.element, (counts.get(a.element) ?? 0) + 1)
  }
  const en = (el: string) => ELEMENTS[el]?.en ?? 0
  let keys: string[]
  if (counts.has('C')) {
    const rank = (el: string) => (el === 'C' ? 0 : el === 'H' ? 1 : 2)
    keys = [...counts.keys()].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b))
  } else {
    keys = [...counts.keys()]
      .filter((el) => el !== 'H')
      .sort((a, b) => en(a) - en(b) || a.localeCompare(b))
    if (counts.has('H')) {
      const acidic = bonds.some((b) => {
        const ea = atoms[b.a]?.element
        const eb = atoms[b.b]?.element
        const partner = ea === 'H' ? eb : eb === 'H' ? ea : undefined
        const group = partner ? ELEMENTS[partner]?.group : undefined
        return group === 16 || group === 17
      })
      keys.splice(acidic ? 0 : Math.min(1, keys.length), 0, 'H')
    }
  }
  const formula = keys
    .map((el) => {
      const n = counts.get(el)!
      return n === 1 ? el : `${el}${sub(n)}`
    })
    .join('')
  return CONVENTIONAL_FORMULAS[formula] ?? formula
}

/** Inorganic carbon compounds students know by a non-Hill formula. */
const CONVENTIONAL_FORMULAS: Record<string, string> = {
  CHN: 'HCN',
  'CH₂O₃': 'H₂CO₃',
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
    formula:
      ionicCompoundFormula(builder.atoms, builder.bonds) ??
      formulaFromAtoms(builder.atoms, builder.bonds),
    category: 'Builder',
    electronGeometry: '—',
    molecularGeometry: builder.atoms.length ? 'Custom' : 'Empty',
    bondAngles: [],
    angleLabel: '—',
    centralAtom: builder.centralAtom,
    atoms: builder.atoms.map((a) => ({
      element: a.element,
      position: [...a.position] as Vec3,
      lonePairs: a.lonePairs,
      lonePairDirs: a.lonePairDirs?.map((d) => [...d] as Vec3),
    })),
    bonds: builder.bonds.map((b) => ({ ...b })),
    notes: '',
  }
}

/** Resolve builder geometry from student positions (no catalog rescaling). */
export function resolveBuilder(
  builder: BuilderState,
  getEn: (element: string, index: number) => number,
): ResolvedMolecule {
  // Keep Lewis / FC / 3D lobes aligned with the auto LP rule (incl. hypervalent).
  builder = syncAutoLonePairs(builder)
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
    const cation = ionicCation(builder.atoms, builder.bonds, bond)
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

function clearSnappedLonePairs(
  atoms: BuilderAtom[],
  centerIdx: number,
): BuilderAtom[] {
  return atoms.map((a, i) =>
    i === centerIdx && a.lonePairDirs ? { ...a, lonePairDirs: undefined } : a,
  )
}

/** Sum of bond orders touching atom `index`. */
function atomBondOrderSum(builder: BuilderState, index: number): number {
  let sum = 0
  for (const b of builder.bonds) {
    if (b.a === index || b.b === index) sum += b.order
  }
  return sum
}

/**
 * Bond orders that use up atom `index`'s valence: covalent orders plus
 * electrons it gives away as a cation. Electrons an anion gains do not count
 * (they sit in its lone pairs instead).
 */
function octetLoad(builder: BuilderState, index: number): number {
  let sum = 0
  for (const b of builder.bonds) {
    if (b.a !== index && b.b !== index) continue
    if (bondRole(builder.atoms, builder.bonds, b, index) === 'anion') continue
    sum += b.order
  }
  return sum
}

/**
 * Electron pairs atom `index` uses in `bonds`: every bond order except the
 * electrons it hands over as a cation (NH₄⁺'s lost electron is not a pair).
 */
function pairLoad(atoms: { element: string }[], bonds: BuilderBond[], index: number): number {
  let sum = 0
  for (const b of bonds) {
    if (b.a !== index && b.b !== index) continue
    if (bondRole(atoms, bonds, b, index) === 'cation') continue
    sum += b.order
  }
  return sum
}

/** Whether atom `index` would hold more electron pairs than its element allows. */
function exceedsPairs(atoms: { element: string }[], bonds: BuilderBond[], index: number): boolean {
  return pairLoad(atoms, bonds, index) > maxElectronPairs(atoms[index].element)
}

/** Bonded neighbors of atom `index`, ignoring ionic attractions. */
function covalentBondCount(builder: BuilderState, index: number): number {
  let count = 0
  for (const b of builder.bonds) {
    if (b.a !== index && b.b !== index) continue
    if (bondRole(builder.atoms, builder.bonds, b, index) !== 'covalent') continue
    count++
  }
  return count
}

/** Number of bonded neighbors touching atom `index`. */
function atomBondCount(builder: BuilderState, index: number): number {
  let count = 0
  for (const b of builder.bonds) {
    if (b.a === index || b.b === index) count++
  }
  return count
}

/** Maximum valence electron pairs (bondOrderSum + lonePairs) allowed for an element. */
export function maxElectronPairs(element: string): number {
  const info = ELEMENTS[element]
  if (!info) return MAX_STERIC_NUMBER
  if (info.period === 1) return 1
  if (info.period === 2) return 4
  return MAX_STERIC_NUMBER
}

/** Maximum lone pairs allowed on atom `index` given its element and current bonds. */
export function maxLonePairsForAtom(
  builder: BuilderState,
  index: number,
): number {
  const atom = builder.atoms[index]
  if (!atom) return 0
  let covalentOrders = 0
  for (const b of builder.bonds) {
    if (b.a !== index && b.b !== index) continue
    if (bondRole(builder.atoms, builder.bonds, b, index) === 'covalent') covalentOrders += b.order
  }
  // Ionic bonds hold no shared pairs: a cation's lost electrons are gone and an
  // anion's gained ones sit in its lone pairs.
  const byOctet = Math.max(0, maxElectronPairs(atom.element) - covalentOrders)
  const bySteric =
    index === builder.centralAtom
      ? Math.max(0, MAX_STERIC_NUMBER - atomBondCount(builder, index))
      : MAX_CENTRAL_LONE_PAIRS
  // A cation has handed its valence electrons over, so it keeps only what is left.
  const isCation = builder.bonds.some(
    (b) =>
      (b.a === index || b.b === index) &&
      bondRole(builder.atoms, builder.bonds, b, index) === 'cation',
  )
  const V = valenceElectrons(atom.element)
  const byCation =
    isCation && V !== null
      ? Math.max(0, Math.floor((V - octetLoad(builder, index)) / 2))
      : MAX_CENTRAL_LONE_PAIRS
  return Math.min(MAX_CENTRAL_LONE_PAIRS, byOctet, bySteric, byCation)
}

/** Whether a bond of `order` to a new `element` substituent is allowed on the active center. */
export function canAddBondToCenter(
  builder: BuilderState,
  element: string,
  order: 1 | 2 | 3,
): boolean {
  if (!builder.atoms.length) return true
  return canAddBondToAtom(builder, builder.centralAtom, element, order)
}

/** Whether atom `parent` can accept a new substituent bond of `order`. */
export function canAddBondToAtom(
  builder: BuilderState,
  parent: number,
  element: string,
  order: 1 | 2 | 3,
): boolean {
  if (parent < 0 || parent >= builder.atoms.length) return false
  const atom = builder.atoms[parent]
  if (!atom) return false
  if (order > maxElectronPairs(element)) return false
  if (atomBondCount(builder, parent) >= MAX_STERIC_NUMBER) return false
  const atoms = [...builder.atoms, { element, position: [0, 0, 0] as Vec3, lonePairs: 0 }]
  const bonds = [...builder.bonds, { a: parent, b: builder.atoms.length, order }]
  if (exceedsPairs(atoms, bonds, parent)) return false
  return addBondIonicViolation(builder, parent, element, order) === null
}

/** Ion-rule reason a new `element` substituent of `order` on `parent` is refused, or null. */
export function addBondIonicViolation(
  builder: BuilderState,
  parent: number,
  element: string,
  order: 1 | 2 | 3,
): string | null {
  const n = builder.atoms.length
  return ionicViolation(
    [...builder.atoms, { element }],
    [...builder.bonds, { a: parent, b: n, order }],
    [parent, n],
  )
}

/** Strict valence check without stripping hydrogens. */
function canBondAtomsRaw(
  builder: BuilderState,
  a: number,
  b: number,
  order: 1 | 2 | 3,
): boolean {
  if (a === b) return false
  if (a < 0 || b < 0 || a >= builder.atoms.length || b >= builder.atoms.length) {
    return false
  }
  if (builder.bonds.some((bond) => (bond.a === a && bond.b === b) || (bond.a === b && bond.b === a))) {
    return false
  }
  const atomA = builder.atoms[a]
  const atomB = builder.atoms[b]
  if (!atomA || !atomB) return false
  if (order > maxElectronPairs(atomA.element) || order > maxElectronPairs(atomB.element)) {
    return false
  }
  if (atomBondCount(builder, a) >= MAX_STERIC_NUMBER) return false
  if (atomBondCount(builder, b) >= MAX_STERIC_NUMBER) return false
  const bonds = [...builder.bonds, { a, b, order }]
  if (exceedsPairs(builder.atoms, bonds, a) || exceedsPairs(builder.atoms, bonds, b)) return false
  return ionicViolation(builder.atoms, bonds, [a, b]) === null
}

/**
 * Remove terminal hydrogens from both endpoints (tracking index remaps) until each
 * can accept a new bond of `order`. Used so rings can still close after Fill H.
 */
function prepareBondEndpoints(
  builder: BuilderState,
  a: number,
  b: number,
  order: 1 | 2 | 3,
): { state: BuilderState; a: number; b: number } | null {
  if (a === b) return null
  if (a < 0 || b < 0 || a >= builder.atoms.length || b >= builder.atoms.length) {
    return null
  }
  if (builder.bonds.some((bond) => (bond.a === a && bond.b === b) || (bond.a === b && bond.b === a))) {
    return null
  }

  let state = builder
  let ia = a
  let ib = b

  const stripOne = (which: 'a' | 'b') => {
    let i = which === 'a' ? ia : ib
    while (
      i < state.atoms.length &&
      (exceedsPairs(state.atoms, [...state.bonds, { a: ia, b: ib, order }], i) ||
        atomBondCount(state, i) >= MAX_STERIC_NUMBER ||
        ionicViolation(state.atoms, [...state.bonds, { a: ia, b: ib, order }], [i]) !== null)
    ) {
      const hBond = state.bonds.find((bond) => {
        if (bond.a !== i && bond.b !== i) return false
        const other = bond.a === i ? bond.b : bond.a
        return state.atoms[other]?.element === 'H' && atomBondCount(state, other) === 1
      })
      if (!hBond) break
      const hIdx = hBond.a === i ? hBond.b : hBond.a
      const after = removeAtom(state, hIdx)
      if (after === state) break
      if (hIdx < ia) ia -= 1
      if (hIdx < ib) ib -= 1
      if (hIdx < i) i -= 1
      state = after
      if (which === 'a') ia = i
      else ib = i
    }
    if (which === 'a') ia = i
    else ib = i
  }

  if (ia >= ib) {
    stripOne('a')
    stripOne('b')
  } else {
    stripOne('b')
    stripOne('a')
  }

  if (!canBondAtomsRaw(state, ia, ib, order)) return null
  return { state, a: ia, b: ib }
}

/** Whether a new bond of `order` can connect two existing atoms (after stripping spare H). */
export function canBondAtoms(
  builder: BuilderState,
  a: number,
  b: number,
  order: 1 | 2 | 3 = builder.bondOrder,
): boolean {
  return prepareBondEndpoints(builder, a, b, order) !== null
}

const BOND_ORDER_WORD: Record<1 | 2 | 3, string> = {
  1: 'single',
  2: 'double',
  3: 'triple',
}

/**
 * Student-facing reason a Bond-tool link is refused, or `null` if the bond is allowed.
 * Mirrors `prepareBondEndpoints` / `canBondAtomsRaw` checks.
 */
export function bondRejectReason(
  builder: BuilderState,
  a: number,
  b: number,
  order: 1 | 2 | 3 = builder.bondOrder,
): string | null {
  if (prepareBondEndpoints(builder, a, b, order)) return null

  const orderWord = BOND_ORDER_WORD[order]
  if (a === b) return 'Choose a different atom to complete the bond.'
  if (a < 0 || b < 0 || a >= builder.atoms.length || b >= builder.atoms.length) {
    return 'That atom is not available.'
  }
  const elA = builder.atoms[a]?.element
  const elB = builder.atoms[b]?.element
  if (!elA || !elB) return 'That atom is not available.'

  if (
    builder.bonds.some(
      (bond) =>
        (bond.a === a && bond.b === b) || (bond.a === b && bond.b === a),
    )
  ) {
    return `${elA} and ${elB} are already bonded.`
  }

  if (order > maxElectronPairs(elA)) {
    return `${elA} can’t form a ${orderWord} bond.`
  }
  if (order > maxElectronPairs(elB)) {
    return `${elB} can’t form a ${orderWord} bond.`
  }

  const ionReason = ionicViolation(
    builder.atoms,
    [...builder.bonds, { a, b, order }],
    [a, b],
  )
  if (ionReason) return ionReason

  const blocked = (index: number, el: string): string | null => {
    if (atomBondCount(builder, index) >= MAX_STERIC_NUMBER) {
      return `${el} already has the maximum number of attachments.`
    }
    if (exceedsPairs(builder.atoms, [...builder.bonds, { a, b, order }], index)) {
      return `${el} has no open valence for a ${orderWord} bond.`
    }
    return null
  }

  return (
    blocked(a, elA) ??
    blocked(b, elB) ??
    `Can’t form a ${orderWord} bond between ${elA} and ${elB}.`
  )
}

/** Shortest path from `start` to `end` that does not use the direct edge start–end. */
function findCyclePath(
  builder: BuilderState,
  start: number,
  end: number,
): number[] | null {
  const adj = new Map<number, number[]>()
  for (let i = 0; i < builder.atoms.length; i++) adj.set(i, [])
  for (const bond of builder.bonds) {
    if (
      (bond.a === start && bond.b === end) ||
      (bond.a === end && bond.b === start)
    ) {
      continue
    }
    adj.get(bond.a)?.push(bond.b)
    adj.get(bond.b)?.push(bond.a)
  }
  const prev = new Map<number, number>()
  const queue = [start]
  prev.set(start, -1)
  while (queue.length) {
    const u = queue.shift()!
    if (u === end) break
    for (const v of adj.get(u) ?? []) {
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
  return path[0] === start && path[path.length - 1] === end ? path : null
}

function bondOrderBetween(
  builder: BuilderState,
  a: number,
  b: number,
): 1 | 2 | 3 {
  const bond = builder.bonds.find(
    (x) => (x.a === a && x.b === b) || (x.a === b && x.b === a),
  )
  return bond?.order ?? 1
}

/**
 * True when a newly closed cycle is badly distorted (stretched closing bond,
 * uneven edges, collapsed/flat angles, or near-overlapping non-neighbors).
 */
function cycleLooksWeird(builder: BuilderState, path: number[]): boolean {
  const n = path.length
  if (n < 3) return false

  const edge = (i: number, j: number) => {
    const a = path[i]
    const b = path[j]
    return {
      a,
      b,
      len: distance(builder.atoms[a].position, builder.atoms[b].position),
      expected: defaultBondLength(
        builder.atoms[a].element,
        builder.atoms[b].element,
        bondOrderBetween(builder, a, b),
      ),
    }
  }

  const edges = []
  for (let i = 0; i < n - 1; i++) edges.push(edge(i, i + 1))
  edges.push(edge(n - 1, 0))

  let minLen = Infinity
  let maxLen = 0
  for (const e of edges) {
    if (e.len < minLen) minLen = e.len
    if (e.len > maxLen) maxLen = e.len
    // Closing or chain edge far from a typical bond length
    if (e.len > e.expected * 1.55 || e.len < e.expected * 0.55) return true
  }
  // Highly uneven ring edges (folded chain / stretched close)
  if (minLen > 1e-6 && maxLen / minLen > 1.75) return true

  // Interior angles far from the regular n-gon ideal
  const ideal = ((n - 2) * Math.PI) / n
  for (let i = 0; i < n; i++) {
    const prev = path[(i - 1 + n) % n]
    const cur = path[i]
    const next = path[(i + 1) % n]
    const p0 = builder.atoms[prev].position
    const p1 = builder.atoms[cur].position
    const p2 = builder.atoms[next].position
    const u: Vec3 = [p0[0] - p1[0], p0[1] - p1[1], p0[2] - p1[2]]
    const v: Vec3 = [p2[0] - p1[0], p2[1] - p1[1], p2[2] - p1[2]]
    const nu = Math.hypot(u[0], u[1], u[2]) || 1
    const nv = Math.hypot(v[0], v[1], v[2]) || 1
    const cos = Math.max(
      -1,
      Math.min(1, (u[0] * v[0] + u[1] * v[1] + u[2] * v[2]) / (nu * nv)),
    )
    const ang = Math.acos(cos)
    if (Math.abs(ang - ideal) > 0.55) return true // ~31.5°
  }

  // Non-adjacent ring atoms nearly on top of each other (crossed / collapsed)
  const avgEdge =
    edges.reduce((s, e) => s + e.len, 0) / Math.max(1, edges.length)
  const collapse = avgEdge * 0.55
  for (let i = 0; i < n; i++) {
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue // adjacent via closing edge
      const d = distance(
        builder.atoms[path[i]].position,
        builder.atoms[path[j]].position,
      )
      if (d < collapse) return true
    }
  }

  return false
}

/**
 * Lay closed cycle(s) out as regular polygons (fused / multi-ring aware) and
 * drag side-chains with their attachments so rings stay readable.
 */
function reshapeClosedCycle(
  builder: BuilderState,
  a: number,
  b: number,
  order: 1 | 2 | 3,
): BuilderState {
  const path = findCyclePath(builder, a, b)
  if (!path || path.length < 3) return builder

  const rings = findAllHeavyRings(builder.atoms, builder.bonds)
  const prefer =
    rings.find((r) => cycleKey(r) === cycleKey(path)) ?? path
  const layoutRings =
    rings.length > 0
      ? rings
      : [path.filter((i) => builder.atoms[i]?.element !== 'H')]
  if (layoutRings.length === 0 || (layoutRings[0]?.length ?? 0) < 3) {
    return builder
  }

  const adj = new Map<number, number[]>()
  for (let i = 0; i < builder.atoms.length; i++) adj.set(i, [])
  for (const bond of builder.bonds) {
    adj.get(bond.a)?.push(bond.b)
    adj.get(bond.b)?.push(bond.a)
  }

  const ringPos = placeAllHeavyRings(
    layoutRings,
    (ia, ib) => {
      if (
        (ia === a && ib === b) ||
        (ia === b && ib === a)
      ) {
        return defaultBondLength(
          builder.atoms[a].element,
          builder.atoms[b].element,
          order,
        )
      }
      return defaultBondLength(
        builder.atoms[ia].element,
        builder.atoms[ib].element,
        bondOrderBetween(builder, ia, ib),
      )
    },
    { preferRing: prefer, adj },
  )

  const oldPos = builder.atoms.map((atom) => [...atom.position] as Vec3)
  const newPos = oldPos.map((p) => [...p] as Vec3)
  for (const [idx, p] of ringPos) {
    newPos[idx] = [...p] as Vec3
  }

  const framework = ringAtomSet(layoutRings)
  // If detection missed H-only path atoms, still include the closed path heavies
  for (const idx of path) {
    if (builder.atoms[idx]?.element !== 'H') framework.add(idx)
  }

  const parent = new Map<number, number>()
  const queue = [...framework]
  const visited = new Set(framework)
  while (queue.length) {
    const u = queue.shift()!
    for (const v of adj.get(u) ?? []) {
      if (visited.has(v)) continue
      visited.add(v)
      parent.set(v, u)
      queue.push(v)
    }
  }
  for (const [child, par] of parent) {
    const ox = oldPos[child][0] - oldPos[par][0]
    const oy = oldPos[child][1] - oldPos[par][1]
    const oz = oldPos[child][2] - oldPos[par][2]
    newPos[child] = [
      newPos[par][0] + ox,
      newPos[par][1] + oy,
      newPos[par][2] + oz,
    ]
  }

  // Keep the active center at the origin if it lies on a ring.
  if (framework.has(builder.centralAtom)) {
    const [ox, oy, oz] = newPos[builder.centralAtom]
    for (let i = 0; i < newPos.length; i++) {
      newPos[i] = [
        newPos[i][0] - ox,
        newPos[i][1] - oy,
        newPos[i][2] - oz,
      ]
    }
  }

  return {
    ...builder,
    atoms: builder.atoms.map((atom, i) => ({
      ...atom,
      position: newPos[i],
      lonePairDirs: undefined,
    })),
  }
}

/** Add a bond between two existing atoms (ring closure / cross-link). */
export function bondAtoms(
  builder: BuilderState,
  a: number,
  b: number,
  order: 1 | 2 | 3 = builder.bondOrder,
): BuilderState {
  const prepared = prepareBondEndpoints(builder, a, b, order)
  if (!prepared) return builder

  let next: BuilderState = {
    ...prepared.state,
    bonds: [
      ...prepared.state.bonds,
      { a: prepared.a, b: prepared.b, order },
    ],
    atoms: prepared.state.atoms.map((atom, i) =>
      i === prepared.a || i === prepared.b
        ? { ...atom, lonePairDirs: undefined }
        : atom,
    ),
  }
  // Only tidy when closing a cycle leaves a clearly distorted shape.
  const path = findCyclePath(next, prepared.a, prepared.b)
  if (path && path.length >= 3 && cycleLooksWeird(next, path)) {
    next = reshapeClosedCycle(next, prepared.a, prepared.b, order)
  }
  return syncAutoLonePairs(next)
}

/**
 * Default lone pairs for Lewis / VSEPR teaching counts.
 *
 * Prefer a filled octet (LP = 4 − Σ bond orders) while the atom still fits in
 * an octet, so freshly placed C/N/O/F/S/Cl/… show a full shell. Once the
 * structure needs an expanded count (SF₄, ClF₃, BrF₅, …), fall back to the
 * neutral valence rule LP = ⌊(V − Σ bond orders) / 2⌋.
 */
export function defaultLonePairsForAtom(
  builder: BuilderState,
  index: number,
): number {
  const atom = builder.atoms[index]
  if (!atom) return 0
  if (atom.element === 'H') {
    // Hydride (NaH, CaH₂): the transferred electron pairs with H's own.
    const isHydride = builder.bonds.some(
      (b) =>
        (b.a === index || b.b === index) &&
        bondRole(builder.atoms, builder.bonds, b, index) === 'anion',
    )
    return isHydride ? Math.min(1, maxLonePairsForAtom(builder, index)) : 0
  }
  if (atom.element === 'He') return 0
  const info = ELEMENTS[atom.element]
  const V = valenceElectrons(atom.element)
  if (V === null || !info) return 0

  const bondSum = octetLoad(builder, index)
  const valenceLp = Math.max(0, Math.floor((V - bondSum) / 2))
  let raw = valenceLp
  // Freshly placed B/Al: show a full octet until bonds are added (BF₃ stays 0 LP).
  if (info.group === 13 && bondSum === 0) {
    raw = 4
  } else if (info.group >= 14 && info.group <= 18 && bondSum + valenceLp <= 4) {
    // Groups 14–18: keep the full-octet look until expansion is required.
    raw = Math.max(0, 4 - bondSum)
  }
  const maxLp = maxLonePairsForAtom(builder, index)
  return Math.max(0, Math.min(maxLp, raw))
}

/** Recompute lone pairs for auto atoms and clamp manual atoms so bonds replace lone pairs. */
export function syncAutoLonePairs(builder: BuilderState): BuilderState {
  if (!builder.atoms.length) return builder
  let changed = false
  const atoms = builder.atoms.map((a, i) => {
    const nextLp = a.manualLonePairs
      ? Math.min(a.lonePairs, maxLonePairsForAtom(builder, i))
      : defaultLonePairsForAtom(builder, i)
    if (nextLp === a.lonePairs) return a
    changed = true
    return { ...a, lonePairs: nextLp, lonePairDirs: undefined }
  })
  return changed ? { ...builder, atoms } : builder
}

/** Standard neutral covalent bonding capacity for Fill-H saturation. */
export function neededHydrogens(builder: BuilderState, atomIndex: number): number {
  const atom = builder.atoms[atomIndex]
  if (!atom) return 0
  const info = ELEMENTS[atom.element]
  if (!info) return 0
  let targetBonds = 0
  if (atom.element === 'B' || atom.element === 'Al') {
    targetBonds = 3
  } else if (info.group >= 14 && info.group <= 17) {
    targetBonds = 18 - info.group
  } else {
    return 0
  }
  const needed = Math.max(0, targetBonds - atomBondOrderSum(builder, atomIndex))
  const currentBonds = atomBondCount(builder, atomIndex)
  const remainingSlots = Math.max(0, MAX_STERIC_NUMBER - currentBonds)
  return Math.min(needed, remainingSlots)
}

/** Total hydrogens that Fill H would attach across all current atoms. */
export function totalNeededHydrogens(builder: BuilderState): number {
  let total = 0
  for (let i = 0; i < builder.atoms.length; i++) {
    total += neededHydrogens(builder, i)
  }
  return total
}

/** Set or replace the active central atom's element (at the origin). */
export function setCentralAtom(
  builder: BuilderState,
  element: string,
): BuilderState {
  if (!builder.atoms.length) {
    return syncAutoLonePairs({
      ...builder,
      atoms: [{ element, position: [0, 0, 0], lonePairs: 0 }],
      bonds: [],
      centralAtom: 0,
      paletteTarget: 'substituent',
      tool: 'substituent',
    })
  }
  return replaceAtom(builder, builder.centralAtom, element)
}

/** Whether atom `index` can be changed to `element` with its current bonds. */
export function canReplaceAtom(
  builder: BuilderState,
  index: number,
  element: string,
): boolean {
  if (index < 0 || index >= builder.atoms.length) return false
  if (!ELEMENTS[element]) return false
  const atom = builder.atoms[index]
  if (!atom || atom.element === element) return false
  const bonds = atomBondCount(builder, index)
  const orderSum = atomBondOrderSum(builder, index)
  if (bonds > MAX_STERIC_NUMBER) return false
  const replaced = builder.atoms.map((a, i) => (i === index ? { ...a, element } : a))
  if (exceedsPairs(replaced, builder.bonds, index)) return false
  // Period-1 atoms (H/He) can have at most one single bond
  if (ELEMENTS[element]?.period === 1 && (bonds > 1 || orderSum > 1)) return false
  return replaceIonicViolation(builder, index, element) === null
}

/** Ion-rule reason replacing atom `index` with `element` is refused, or null. */
export function replaceIonicViolation(
  builder: BuilderState,
  index: number,
  element: string,
): string | null {
  // Swapping elements can turn bonds ionic (or back), so recheck this atom and its neighbors.
  const atoms = builder.atoms.map((a, i) => (i === index ? { ...a, element } : a))
  const neighbors = builder.bonds
    .filter((b) => b.a === index || b.b === index)
    .map((b) => (b.a === index ? b.b : b.a))
  return ionicViolation(atoms, builder.bonds, [index, ...neighbors])
}

/** Change an existing atom's element; keeps position and bonds. */
export function replaceAtom(
  builder: BuilderState,
  index: number,
  element: string,
): BuilderState {
  if (!canReplaceAtom(builder, index, element)) return builder
  const atoms = builder.atoms.map((a, i) =>
    i === index
      ? { ...a, element, manualLonePairs: false, lonePairDirs: undefined }
      : a,
  )
  return syncAutoLonePairs({
    ...builder,
    atoms,
    paletteTarget: 'substituent',
  })
}

/**
 * Promote an existing atom to be the active central atom: translate the entire
 * molecule rigidly so that `atoms[atomIndex]` sits at `[0, 0, 0]`.
 */
export function setActiveCenter(
  builder: BuilderState,
  atomIndex: number,
): BuilderState {
  if (atomIndex < 0 || atomIndex >= builder.atoms.length) return builder
  if (atomIndex === builder.centralAtom) return builder
  const [ox, oy, oz] = builder.atoms[atomIndex].position
  const atoms = builder.atoms.map((a) => ({
    ...a,
    position: [
      a.position[0] - ox,
      a.position[1] - oy,
      a.position[2] - oz,
    ] as Vec3,
  }))
  return {
    ...builder,
    atoms,
    centralAtom: atomIndex,
    paletteTarget: 'substituent',
  }
}

/** Pick an uncrowded initial position around `parentIndex` for a new substituent. */
function defaultSubstituentPos(
  builder: BuilderState,
  element: string,
  order: 1 | 2 | 3,
  parentIndex = builder.centralAtom,
): Vec3 {
  const c = parentIndex
  const central = builder.atoms[c]
  const len = defaultBondLength(central.element, element, order)
  const existing = builder.bonds
    .filter((b) => b.a === c || b.b === c)
    .map((b) => builder.atoms[b.a === c ? b.b : b.a])
    .filter(Boolean)
    .map((a) => {
      const dx = a.position[0] - central.position[0]
      const dy = a.position[1] - central.position[1]
      const dz = a.position[2] - central.position[2]
      const n = Math.hypot(dx, dy, dz) || 1
      return [dx / n, dy / n, dz / n] as Vec3
    })

  // Candidate directions spread around the parent atom so each added substituent is clearly visible.
  const candidates: Vec3[] = [
    [1, 0, 0],
    [-0.6, 0.8, 0],
    [-0.6, -0.8, 0],
    [0, 0.5, 0.866],
    [0, -0.5, -0.866],
    [0.5, 0.5, -0.707],
    [-0.5, 0.5, 0.707],
    [0.5, -0.5, 0.707],
    [-0.5, -0.5, -0.707],
    [0, 1, 0],
    [0, -1, 0],
    [-1, 0, 0],
  ]

  let best = candidates[0]
  let bestMinDist = -1
  for (const cand of candidates) {
    const n = Math.hypot(cand[0], cand[1], cand[2]) || 1
    const u: Vec3 = [cand[0] / n, cand[1] / n, cand[2] / n]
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

/** Add a substituent bonded to `parentIndex` (defaults to the active central atom). */
export function addSubstituent(
  builder: BuilderState,
  element: string,
  position?: Vec3,
  parentIndex = builder.centralAtom,
): BuilderState {
  if (!builder.atoms.length) return builder
  const c = parentIndex
  if (c < 0 || c >= builder.atoms.length) return builder
  const central = builder.atoms[c]
  const order = builder.bondOrder
  if (!canAddBondToAtom(builder, c, element, order)) return builder
  let pos: Vec3
  if (position) {
    const dx = position[0] - central.position[0]
    const dy = position[1] - central.position[1]
    const dz = position[2] - central.position[2]
    if (Math.hypot(dx, dy, dz) < 0.25) {
      pos = defaultSubstituentPos(builder, element, order, c)
    } else {
      pos = [...position] as Vec3
    }
  } else {
    pos = defaultSubstituentPos(builder, element, order, c)
  }

  const newIndex = builder.atoms.length
  const atoms = clearSnappedLonePairs(
    [...builder.atoms, { element, position: pos, lonePairs: 0 }],
    c,
  )
  return syncAutoLonePairs({
    ...builder,
    atoms,
    bonds: [...builder.bonds, { a: c, b: newIndex, order }],
  })
}

/** Saturate all open neutral valences across existing atoms with single-bonded hydrogens. */
export function fillHydrogens(builder: BuilderState): BuilderState {
  if (!builder.atoms.length) return builder
  const initialCount = builder.atoms.length
  let cur: BuilderState = {
    ...builder,
    atoms: builder.atoms.map((a) => ({
      ...a,
      position: [...a.position] as Vec3,
      lonePairDirs: a.lonePairDirs?.map((d) => [...d] as Vec3),
    })),
    bonds: builder.bonds.map((b) => ({ ...b })),
  }
  let addedAny = false
  for (let i = 0; i < initialCount; i++) {
    const count = neededHydrogens(cur, i)
    for (let k = 0; k < count; k++) {
      const pos = defaultSubstituentPos(cur, 'H', 1, i)
      const newIndex = cur.atoms.length
      cur = {
        ...cur,
        atoms: clearSnappedLonePairs(
          [...cur.atoms, { element: 'H', position: pos, lonePairs: 0 }],
          i,
        ),
        bonds: [...cur.bonds, { a: i, b: newIndex, order: 1 }],
      }
      addedAny = true
    }
  }
  return addedAny ? syncAutoLonePairs(cur) : builder
}

/** Set lone pairs on an atom (active central atom clamped to VSEPR steric limit; others 0–3). */
export function setAtomLonePairs(
  builder: BuilderState,
  atomIndex: number,
  count: number,
): BuilderState {
  if (atomIndex < 0 || atomIndex >= builder.atoms.length) return builder
  const maxLp = maxLonePairsForAtom(builder, atomIndex)
  const next = Math.max(0, Math.min(maxLp, Math.round(count)))
  if (
    builder.atoms[atomIndex].lonePairs === next &&
    builder.atoms[atomIndex].manualLonePairs
  ) {
    return builder
  }
  const atoms = builder.atoms.map((a, i) =>
    i === atomIndex
      ? { ...a, lonePairs: next, manualLonePairs: true, lonePairDirs: undefined }
      : a,
  )
  return { ...builder, atoms }
}

/** Move a non-central atom (active central atom stays anchored at the origin). */
export function moveAtom(
  builder: BuilderState,
  index: number,
  position: Vec3,
): BuilderState {
  if (index < 0 || index >= builder.atoms.length || index === builder.centralAtom) {
    return builder
  }
  const atoms = clearSnappedLonePairs(
    builder.atoms.map((a, i) =>
      i === index ? { ...a, position: [...position] as Vec3 } : a,
    ),
    builder.centralAtom,
  )
  return { ...builder, atoms }
}

/**
 * Remove an atom and any substituents that would become a separate disconnected
 * fragment — the builder always stays one connected species.
 */
export function removeAtom(builder: BuilderState, index: number): BuilderState {
  if (index < 0 || index >= builder.atoms.length) return builder
  if (builder.atoms.length <= 1) {
    return createEmptyBuilder()
  }

  // Fragment to keep: walk from the surviving center without crossing `index`.
  let keepRoot = builder.centralAtom
  if (index === keepRoot) {
    const neighborBond = builder.bonds.find((b) => b.a === index || b.b === index)
    if (!neighborBond) {
      // Isolated center with other atoms somehow present — clear to empty-ish
      keepRoot = index === 0 ? 1 : 0
    } else {
      keepRoot = neighborBond.a === index ? neighborBond.b : neighborBond.a
    }
  }

  const adj = new Map<number, number[]>()
  for (let i = 0; i < builder.atoms.length; i++) adj.set(i, [])
  for (const b of builder.bonds) {
    adj.get(b.a)?.push(b.b)
    adj.get(b.b)?.push(b.a)
  }

  const keep = new Set<number>()
  const queue = [keepRoot]
  keep.add(keepRoot)
  while (queue.length) {
    const u = queue.shift()!
    for (const v of adj.get(u) ?? []) {
      if (v === index || keep.has(v)) continue
      keep.add(v)
      queue.push(v)
    }
  }

  if (keep.size === 0) return createEmptyBuilder()

  const keptOld = [...keep].sort((a, b) => a - b)
  const remap = new Map<number, number>()
  keptOld.forEach((oldIdx, newIdx) => remap.set(oldIdx, newIdx))

  let atoms: BuilderAtom[] = keptOld.map((oldIdx) => {
    const src = builder.atoms[oldIdx]
    return {
      ...src,
      position: [...src.position] as Vec3,
      lonePairDirs: src.lonePairDirs?.map((d) => [...d] as Vec3),
    }
  })
  const bonds = builder.bonds
    .filter((b) => keep.has(b.a) && keep.has(b.b))
    .map((b) => ({
      ...b,
      a: remap.get(b.a)!,
      b: remap.get(b.b)!,
    }))

  const nextCenter = remap.get(keepRoot) ?? 0
  const deletedWasCenter = index === builder.centralAtom
  if (deletedWasCenter && atoms[nextCenter]) {
    const [ox, oy, oz] = atoms[nextCenter].position
    atoms = atoms.map((a) => ({
      ...a,
      position: [
        a.position[0] - ox,
        a.position[1] - oy,
        a.position[2] - oz,
      ] as Vec3,
    }))
  }

  atoms = clearSnappedLonePairs(atoms, nextCenter)
  return syncAutoLonePairs({
    ...builder,
    atoms,
    bonds,
    centralAtom: nextCenter,
  })
}

export function snapBondToTypical(
  builder: BuilderState,
  bondIndex: number,
): BuilderState {
  const bond = builder.bonds[bondIndex]
  if (!bond) return builder
  const c = builder.centralAtom
  const centerIdx = bond.a === c ? bond.a : bond.b === c ? bond.b : bond.a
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
  const target = builder.bonds[bondIndex]
  if (!target || target.order === order) return builder
  const bonds = builder.bonds.map((b, i) =>
    i === bondIndex ? { ...b, order } : b,
  )
  if (order > target.order) {
    for (const idx of [target.a, target.b]) {
      if (builder.atoms[idx] && exceedsPairs(builder.atoms, bonds, idx)) return builder
    }
  }
  if (ionicViolation(builder.atoms, bonds, [target.a, target.b]) !== null) {
    return builder
  }
  return syncAutoLonePairs({ ...builder, bonds })
}
