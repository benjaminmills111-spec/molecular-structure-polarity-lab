import { ELEMENTS } from '../data/elements'
import { isDimerCharge, isMultivalent, romanNumeral } from '../data/ionCharges'
import { formalCharges } from './formalCharge'
import { ionFragments, ionicCation, type IonBondLike } from './ionic'

/** Monatomic anions: element → name (the charge is checked against the octet rule). */
const IDE_NAMES: Record<string, string> = {
  F: 'fluoride',
  Cl: 'chloride',
  Br: 'bromide',
  I: 'iodide',
  O: 'oxide',
  S: 'sulfide',
  Se: 'selenide',
  Te: 'telluride',
  N: 'nitride',
  P: 'phosphide',
  As: 'arsenide',
  H: 'hydride',
}

/** Polyatomic ions keyed by `ionFragments` formula and charge. */
const POLYATOMIC_NAMES: Record<string, string> = {
  'NH₄|1': 'ammonium',
  'H₃O|1': 'hydronium',
  'OH|-1': 'hydroxide',
  'CO₃|-2': 'carbonate',
  'HCO₃|-1': 'hydrogen carbonate',
  'NO₃|-1': 'nitrate',
  'NO₂|-1': 'nitrite',
  'SO₄|-2': 'sulfate',
  'SO₃|-2': 'sulfite',
  'HSO₄|-1': 'hydrogen sulfate',
  'PO₄|-3': 'phosphate',
  'HPO₄|-2': 'hydrogen phosphate',
  'H₂PO₄|-1': 'dihydrogen phosphate',
  'CN|-1': 'cyanide',
  'C₂H₃O₂|-1': 'acetate',
  'ClO|-1': 'hypochlorite',
  'ClO₂|-1': 'chlorite',
  'ClO₃|-1': 'chlorate',
  'ClO₄|-1': 'perchlorate',
  'MnO₄|-1': 'permanganate',
  'CrO₄|-2': 'chromate',
  'Cr₂O₇|-2': 'dichromate',
  'O₂|-2': 'peroxide',
  'Hg₂|2': 'mercury(I)',
}

interface NameAtom {
  element: string
  lonePairs: number
  ionCharge?: number
}

function monatomicName(element: string, charge: number): string | null {
  if (charge > 0) {
    const name = ELEMENTS[element]?.name.toLowerCase()
    if (!name || isDimerCharge(element, charge)) return null
    return isMultivalent(element) ? `${name}(${romanNumeral(charge)})` : name
  }
  if (charge < 0) {
    const ide = IDE_NAMES[element]
    if (!ide) return null
    const group = ELEMENTS[element]?.group ?? 0
    const expected = element === 'H' ? -1 : group - 18
    return charge === expected ? ide : null
  }
  return null
}

/**
 * Stock name for a neutral ionic compound ("iron(III) chloride",
 * "copper(I) oxide", "ammonium nitrate"), or null when it is not ionic, not
 * neutral, or contains an ion without a known name.
 */
export function ionicCompoundName(atoms: NameAtom[], bonds: IonBondLike[]): string | null {
  const resolvedBonds = bonds.map((b) => {
    const cation = ionicCation(atoms, bonds, b)
    return { a: b.a, b: b.b, order: b.order as 1 | 2 | 3, ionic: cation !== null, cation }
  })
  if (!resolvedBonds.some((b) => b.ionic)) return null
  const charges = formalCharges({
    atoms: atoms.map((a, index) => ({ ...a, index })),
    bonds: resolvedBonds,
  })
  if (charges.reduce((s, c) => s + c, 0) !== 0) return null

  const cations: string[] = []
  const anions: string[] = []
  for (const frag of ionFragments(atoms, bonds)) {
    const charge = frag.atoms.reduce((s, i) => s + (charges[i] ?? 0), 0)
    if (charge === 0) return null
    const name =
      frag.atoms.length === 1
        ? monatomicName(atoms[frag.atoms[0]].element, charge)
        : POLYATOMIC_NAMES[`${frag.formula}|${charge}`] ?? null
    if (!name) return null
    const list = charge > 0 ? cations : anions
    if (!list.includes(name)) list.push(name)
  }
  if (!cations.length || !anions.length) return null
  return [...cations, ...anions].join(' ')
}
