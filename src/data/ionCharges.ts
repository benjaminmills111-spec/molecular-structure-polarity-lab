/**
 * Cation charges taught for metals whose ion charge is not fixed by the group
 * (plus fixed-charge transition / post-transition metals so they get the right
 * charge and cap). The first entry is the default when the metal is placed.
 */
export const METAL_ION_CHARGES: Record<string, number[]> = {
  Fe: [2, 3],
  Cu: [2, 1],
  Co: [2, 3],
  Mn: [2, 3, 4],
  Cr: [3, 2],
  Sn: [2, 4],
  Pb: [2, 4],
  Au: [3, 1],
  Ti: [4, 3, 2],
  V: [3, 2, 4, 5],
  Tl: [1, 3],
  Ag: [1],
  Zn: [2],
  Cd: [2],
  Ni: [2],
  Hg: [2, 1],
  Al: [3],
  Ga: [3],
  Sc: [3],
}

/** Charges a metal can take, sorted low → high (empty when not in the table). */
export function ionChargeOptions(element: string): number[] {
  return [...(METAL_ION_CHARGES[element] ?? [])].sort((a, b) => a - b)
}

/**
 * Charges that only exist as a metal–metal bonded pair: mercury(I) is Hg₂²⁺
 * (Hg⁺–Hg⁺), never a lone Hg⁺.
 */
const DIMER_ION_CHARGES: Record<string, number> = {
  Hg: 1,
}

export function isDimerCharge(element: string, charge: number | undefined): boolean {
  return charge !== undefined && DIMER_ION_CHARGES[element] === charge
}

export function isMultivalent(element: string): boolean {
  return (METAL_ION_CHARGES[element]?.length ?? 0) > 1
}

export function defaultIonCharge(element: string): number | undefined {
  return METAL_ION_CHARGES[element]?.[0]
}

const ROMAN = ['', 'I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII']

export function romanNumeral(n: number): string {
  return ROMAN[n] ?? String(n)
}
