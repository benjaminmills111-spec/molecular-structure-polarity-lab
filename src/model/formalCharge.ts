import { ELEMENTS } from '../data/elements'
import type { ResolvedMolecule } from './geometry'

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
 * Transition metals (no fixed V) get the electrons they hand over (Fe in
 * FeCl₃ → 3+). Other unsupported elements yield 0 (no label). Indexed by
 * `atom.index`.
 */
export function formalCharges(resolved: ResolvedMolecule): number[] {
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
    const V = valenceElectrons(atom.element)
    if (V === null) {
      out[atom.index] = lost.get(atom.index) ?? 0
      continue
    }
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
