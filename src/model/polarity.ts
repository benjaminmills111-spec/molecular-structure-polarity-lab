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

export function computePolarity(resolved: ResolvedMolecule): PolarityResult {
  const bondDipoles: BondDipole[] = []
  let net: Vec3 = [0, 0, 0]
  let maxDeltaEN = 0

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
  }

  const netMagnitude = Math.hypot(...net)
  const isIonic = resolved.bonds.some((b) => b.ionic)
  const isPolar = !isIonic && netMagnitude > POLAR_THRESHOLD

  let verdict: string
  if (isIonic) {
    verdict =
      'Ionic — electrons are transferred, not shared; the oppositely charged ions attract.'
  } else if (resolved.bonds.length === 0) {
    verdict =
      'Single atom — no permanent bond dipole; a nearby charge can still induce a temporary dipole.'
  } else if (maxDeltaEN < 0.05) {
    verdict = 'Nonpolar — atoms share electrons equally (ΔEN ≈ 0).'
  } else if (!isPolar) {
    verdict =
      'Nonpolar overall — polar bonds cancel because of the molecule’s shape.'
  } else {
    verdict =
      'Polar overall — bond dipoles do not cancel, so the molecule has a net dipole.'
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
