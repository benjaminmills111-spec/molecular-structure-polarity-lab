import type { Vec3 } from '../data/molecules'
import type { ResolvedMolecule } from './geometry'

export interface BondDipole {
  bondIndex: number
  a: number
  b: number
  /** Vector pointing from δ+ toward δ− (electron-rich end), in world space */
  vector: Vec3
  /** Magnitude ≈ |ΔEN| × order weight */
  magnitude: number
  deltaEN: number
  /** Atom index that is δ− (more electronegative) */
  negativeAtom: number
  /** Atom index that is δ+ */
  positiveAtom: number
}

export interface PolarityResult {
  bondDipoles: BondDipole[]
  /** Net dipole vector (arbitrary teaching units) */
  netDipole: Vec3
  netMagnitude: number
  isPolar: boolean
  /** Contains at least one ionic bond (electron transfer, not a molecular dipole). */
  isIonic: boolean
  verdict: string
  maxDeltaEN: number
}

const POLAR_THRESHOLD = 0.25
/** Net-dipole share of one lone pair (teaching units, vs ~0.55 × ΔEN per bond). */
const LONE_PAIR_DIPOLE = 0.12
/** Smallest net dipole drawn for a polar molecule (arrow hides at ≤ 0.2). */
const MIN_POLAR_NET = 0.35

export function computePolarity(resolved: ResolvedMolecule): PolarityResult {
  const bondDipoles: BondDipole[] = []
  let net: Vec3 = [0, 0, 0]
  let maxDeltaEN = 0
  // Dipoles of the same kind (C–H, C=O, lone pairs on O, …) summed separately:
  // symmetry cancels each kind on its own (CO₂, CH₄), so a kind that doesn't
  // cancel means any overall cancellation is an accident of the teaching
  // magnitudes (CH₃COOH), not symmetry.
  const kindSums = new Map<string, Vec3>()
  const addKind = (key: string, v: Vec3) => {
    const s = kindSums.get(key) ?? [0, 0, 0]
    kindSums.set(key, [s[0] + v[0], s[1] + v[1], s[2] + v[2]])
  }

  for (const bond of resolved.bonds) {
    const atomA = resolved.atoms[bond.a]
    const atomB = resolved.atoms[bond.b]
    const deltaEN = atomB.en - atomA.en
    const abs = Math.abs(deltaEN)
    maxDeltaEN = Math.max(maxDeltaEN, abs)

    // Ionic bonds transfer electrons outright — no shared-pair dipole arrow.
    if (abs < 0.05 || bond.ionic) {
      bondDipoles.push({
        bondIndex: bond.index,
        a: bond.a,
        b: bond.b,
        vector: [0, 0, 0],
        magnitude: 0,
        deltaEN: 0,
        negativeAtom: bond.a,
        positiveAtom: bond.b,
      })
      continue
    }

    // Direction from δ+ to δ− along the bond
    const negative = deltaEN > 0 ? bond.b : bond.a
    const positive = deltaEN > 0 ? bond.a : bond.b
    const negPos = resolved.atoms[negative].position
    const posPos = resolved.atoms[positive].position
    const dx = negPos[0] - posPos[0]
    const dy = negPos[1] - posPos[1]
    const dz = negPos[2] - posPos[2]
    const len = Math.hypot(dx, dy, dz) || 1

    // Teaching scale: ΔEN × bond-order factor, arrow ~ proportional to polarity
    const orderWeight = bond.order === 1 ? 1 : bond.order === 2 ? 1.15 : 1.25
    const magnitude = abs * orderWeight
    const scale = 0.55 * magnitude
    const vector: Vec3 = [(dx / len) * scale, (dy / len) * scale, (dz / len) * scale]

    bondDipoles.push({
      bondIndex: bond.index,
      a: bond.a,
      b: bond.b,
      vector,
      magnitude,
      deltaEN: abs,
      negativeAtom: negative,
      positiveAtom: positive,
    })

    net = [net[0] + vector[0], net[1] + vector[1], net[2] + vector[2]]
    const pair = [atomA.element, atomB.element].sort().join('-')
    addKind(`${pair}:${bond.order}`, vector)
  }

  // Lone pairs pile electron density on the side away from an atom's bonds
  // (H₂O, NH₃, the O atoms of CH₃COOH); they cancel by symmetry in CO₂, BF₃, XeF₄.
  // Skipped when every bond is nonpolar so Cl₂ / O₂ / N₂ stay nonpolar.
  if (maxDeltaEN >= 0.05) {
    for (const atom of resolved.atoms) {
      if (atom.lonePairs <= 0) continue
      const side: Vec3 = [0, 0, 0]
      for (const bond of resolved.bonds) {
        if (bond.ionic || (bond.a !== atom.index && bond.b !== atom.index)) continue
        const other = resolved.atoms[bond.a === atom.index ? bond.b : bond.a]
        const d: Vec3 = [
          other.position[0] - atom.position[0],
          other.position[1] - atom.position[1],
          other.position[2] - atom.position[2],
        ]
        const len = Math.hypot(...d) || 1
        side[0] -= d[0] / len
        side[1] -= d[1] / len
        side[2] -= d[2] / len
      }
      const len = Math.hypot(...side)
      if (len < 0.1) continue
      const scale = (LONE_PAIR_DIPOLE * atom.lonePairs) / len
      const v: Vec3 = [side[0] * scale, side[1] * scale, side[2] * scale]
      net = [net[0] + v[0], net[1] + v[1], net[2] + v[2]]
      addKind(`lp:${atom.element}:${atom.lonePairs}`, v)
    }
  }

  let strongestKind: Vec3 = [0, 0, 0]
  for (const s of kindSums.values()) {
    if (Math.hypot(...s) > Math.hypot(...strongestKind)) strongestKind = s
  }
  const isIonic = resolved.bonds.some((b) => b.ionic)
  const isPolar =
    !isIonic &&
    (Math.hypot(...net) > POLAR_THRESHOLD || Math.hypot(...strongestKind) > POLAR_THRESHOLD)
  // Accidental near-cancellation: still show a readable net arrow.
  if (isPolar && Math.hypot(...net) < MIN_POLAR_NET) {
    const dir = Math.hypot(...net) > 0.05 ? net : strongestKind
    const len = Math.hypot(...dir)
    net = [(dir[0] / len) * MIN_POLAR_NET, (dir[1] / len) * MIN_POLAR_NET, (dir[2] / len) * MIN_POLAR_NET]
  }
  const netMagnitude = Math.hypot(...net)

  let verdict: string
  if (isIonic) {
    verdict =
      'Ionic: electrons are transferred, not shared, and the oppositely charged ions attract.'
  } else if (resolved.bonds.length === 0) {
    verdict =
      'Single atom, so there is no permanent bond dipole. A nearby charge can still induce a temporary dipole.'
  } else if (maxDeltaEN < 0.05) {
    verdict = 'Nonpolar: atoms share electrons equally (ΔEN ≈ 0).'
  } else if (!isPolar) {
    verdict =
      'Nonpolar overall: polar bonds cancel because of the molecule’s shape.'
  } else {
    verdict =
      'Polar overall: bond dipoles do not cancel, so the molecule has a net dipole.'
  }

  return {
    bondDipoles,
    netDipole: net,
    netMagnitude,
    isPolar,
    isIonic,
    verdict,
    maxDeltaEN,
  }
}

/** Partial charge estimate for atom i in teaching units (−1…+1-ish). */
export function partialCharges(resolved: ResolvedMolecule): number[] {
  const charges = resolved.atoms.map(() => 0)

  for (const bond of resolved.bonds) {
    const atomA = resolved.atoms[bond.a]
    const atomB = resolved.atoms[bond.b]
    const delta = atomB.en - atomA.en
    if (bond.ionic) {
      // Full transfer: `order` electrons move from the cation to the anion.
      const moved = (bond.cation === bond.a ? 1 : -1) * bond.order * 0.9
      charges[bond.a] += moved
      charges[bond.b] -= moved
      continue
    }
    const transfer = Math.max(-1, Math.min(1, delta / 2.5)) * (0.35 + 0.1 * bond.order)
    // Electron density moves toward the more electronegative atom
    charges[bond.a] += transfer
    charges[bond.b] -= transfer
  }

  // Lone pairs contribute a small local electron richness
  for (const atom of resolved.atoms) {
    charges[atom.index] -= atom.lonePairs * 0.12
  }

  return charges
}
