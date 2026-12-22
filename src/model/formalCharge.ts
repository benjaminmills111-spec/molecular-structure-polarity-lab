import { ELEMENTS } from '../data/elements'
import type { ResolvedAtom, ResolvedBond, ResolvedMolecule } from './geometry'

/** The parts of a structure formal charges depend on. */
export interface ChargeInput {
  atoms: Pick<ResolvedAtom, 'index' | 'element' | 'lonePairs' | 'ionCharge'>[]
  bonds: Pick<ResolvedBond, 'a' | 'b' | 'order' | 'ionic' | 'cation'>[]
}

/**
 * Valence electrons for main-group teaching formal charge.
 * Returns null when the element is outside the supported map (no FC label).
 */
export function valenceElectrons(element: string): number | null {
  if (element === 'H') return 1
  if (element === 'He') return 2
  const info = ELEMENTS[element]
  if (!info) return null
  const g = info.group
  if (g === 1 || g === 2) return g
  if (g >= 13 && g <= 18) return g - 10
  return null
}

/** Metals outside the d/f blocks (Na, Mg, Al, Sn): their valence electrons fit the Lewis dot model. */
export function isMainGroupMetal(element: string): boolean {
  const category = ELEMENTS[element]?.category ?? ''
  return (
    /metal/.test(category) &&
    !/nonmetal|metalloid/.test(category) &&
    valenceElectrons(element) !== null
  )
}

/**
 * Single valence-electron dots on an unbonded main-group metal atom (Na·, ·Mg·),
 * or 0 when the atom is bonded or its electrons are drawn as lone pairs.
 */
export function loneMetalValenceDots(
  atom: Pick<ResolvedAtom, 'index' | 'element' | 'lonePairs'>,
  bonds: Pick<ResolvedBond, 'a' | 'b'>[],
): number {
  if (atom.lonePairs > 0 || !isMainGroupMetal(atom.element)) return 0
  if (bonds.some((b) => b.a === atom.index || b.b === atom.index)) return 0
  return valenceElectrons(atom.element) ?? 0
}

/** Format a formal charge for labels: −, +, 2−, 2+, … */
export function formatFormalCharge(fc: number): string {
  if (fc === 0) return ''
  const sign = fc > 0 ? '+' : '−'
  const mag = Math.abs(fc)
  return mag === 1 ? sign : `${mag}${sign}`
}

/** Unicode superscript form for Lewis diagrams. */
export function formatFormalChargeSuper(fc: number): string {
  if (fc === 0) return ''
  const digits = ['⁰', '¹', '²', '³', '⁴', '⁵', '⁶', '⁷', '⁸', '⁹']
  const mag = Math.abs(fc)
  const magStr =
    mag === 1 ? '' : String(mag).replace(/\d/g, (d) => digits[Number(d)] ?? d)
  return magStr + (fc > 0 ? '⁺' : '⁻')
}

/**
 * Formal charge per atom: FC = V − 2·lonePairs − Σ(covalent bond orders).
 * Ionic bonds share no electrons, so for ions this gives the ion charge
 * (Na⁺: 1 − 0 − 0; Cl⁻ with 4 lone pairs: 7 − 8 − 0).
 * An unbonded main-group metal is a neutral atom (0).
 * Metals with a chosen ion charge (Fe²⁺ / Fe³⁺) show that charge; other
 * transition metals (no fixed V) get the electrons they hand over. Other
 * unsupported elements yield 0 (no label). Indexed by `atom.index`.
 */
export function formalCharges(resolved: ChargeInput): number[] {
  const maxIdx = resolved.atoms.reduce((m, a) => Math.max(m, a.index), 0)
  const out = Array.from({ length: maxIdx + 1 }, () => 0)
  const bondSum = new Map<number, number>()
  const lost = new Map<number, number>()
  for (const b of resolved.bonds) {
    if (b.ionic) {
      if (b.cation !== null) lost.set(b.cation, (lost.get(b.cation) ?? 0) + b.order)
      continue
    }
    bondSum.set(b.a, (bondSum.get(b.a) ?? 0) + b.order)
    bondSum.set(b.b, (bondSum.get(b.b) ?? 0) + b.order)
  }
  for (const atom of resolved.atoms) {
    // A metal with a chosen charge (Fe³⁺) carries it whenever it gives electrons away.
    if (atom.ionCharge !== undefined && lost.has(atom.index)) {
      out[atom.index] = atom.ionCharge
      continue
    }
    const V = valenceElectrons(atom.element)
    if (V === null) {
      out[atom.index] = lost.get(atom.index) ?? 0
      continue
    }
    // A lone Na atom keeps its electron as a dot; it is not Na⁺ until it bonds.
    if (loneMetalValenceDots(atom, resolved.bonds) > 0) continue
    const bonding = bondSum.get(atom.index) ?? 0
    out[atom.index] = V - 2 * atom.lonePairs - bonding
  }
  return out
}

export function formalChargeForAtom(
  resolved: ResolvedMolecule,
  atomIndex: number,
): number {
  return formalCharges(resolved)[atomIndex] ?? 0
}
