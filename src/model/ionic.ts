import { ELEMENTS } from '../data/elements'
import { defaultIonCharge, ionChargeOptions, isDimerCharge } from '../data/ionCharges'
import { formatFormalChargeSuper, valenceElectrons } from './formalCharge'

export interface IonBondLike {
  a: number
  b: number
  order: number
}

export interface IonAtomLike {
  element: string
  /** Chosen cation charge for multivalent metals (Fe²⁺ vs Fe³⁺) */
  ionCharge?: number
}

export function isMetal(element: string): boolean {
  const category = ELEMENTS[element]?.category ?? ''
  if (/nonmetal|metalloid/.test(category)) return false
  return /metal|lanthanide|actinide/.test(category)
}

/** Nonmetals that form anions (halogens, O, N, S, C, H, …); not noble gases or metalloids. */
export function isNonmetal(element: string): boolean {
  return /nonmetal/.test(ELEMENTS[element]?.category ?? '')
}

function chosenCharge(atom: IonAtomLike): number | undefined {
  return atom.ionCharge ?? defaultIonCharge(atom.element)
}

/**
 * Molecular metal bonds. Beryllium, aluminum, and gallium share electrons
 * with hydrogen and the halogens (BeCl₂, AlCl₃, GaCl₃, BeH₂). Tin(IV) and
 * titanium(IV) share electrons with hydrogen, chlorine, bromine, and iodine
 * (SnCl₄, TiCl₄). Mercury(II) shares electrons with chlorine, bromine, and
 * iodine (HgCl₂). Oxides, fluorides of Sn/Ti/Hg, SnCl₂, and mercury(I)
 * chloride stay ionic.
 */
function keepsCovalentMetalBond(metal: IonAtomLike, other: string): boolean {
  const el = metal.element
  const halogen = ELEMENTS[other]?.group === 17
  if (el === 'Be' || el === 'Al' || el === 'Ga') return other === 'H' || halogen
  const charge = chosenCharge(metal)
  if ((el === 'Sn' || el === 'Ti') && charge === 4) {
    return other === 'H' || other === 'Cl' || other === 'Br' || other === 'I'
  }
  if (el === 'Hg' && charge === 2) return other === 'Cl' || other === 'Br' || other === 'I'
  return false
}

function atomsFormIonicPair(a: IonAtomLike, b: IonAtomLike): boolean {
  if (keepsCovalentMetalBond(a, b.element) || keepsCovalentMetalBond(b, a.element)) return false
  const enA = ELEMENTS[a.element]?.en ?? 0
  const enB = ELEMENTS[b.element]?.en ?? 0
  if (enA <= 0 || enB <= 0) return false
  if (isMetal(a.element) && isNonmetal(b.element)) return enA < enB
  if (isMetal(b.element) && isNonmetal(a.element)) return enB < enA
  return false
}

/**
 * Ionic when a metal bonds to a nonmetal and the metal is the less
 * electronegative partner (NaCl, NaI, MgS, FeCl₃, NaH, BeO, Al₂O₃).
 * Metalloids stay covalent (BF₃, SiF₄). Beryllium, aluminum, and gallium
 * stay covalent with hydrogen and the halogens (BeCl₂, AlCl₃, GaCl₃).
 * Uses each element's intrinsic EN (ignores per-atom EN overrides).
 * Charge-dependent cases use the metal's default charge when none is set.
 */
export function isIonicPair(elA: string, elB: string): boolean {
  return atomsFormIonicPair({ element: elA }, { element: elB })
}

/** Single bonds to H or C that make N/P an -onium (NH₄⁺, CH₃NH₃⁺) or O/S an -onium (H₃O⁺). */
function oniumBondCount(element: string): number | null {
  const group = ELEMENTS[element]?.group
  if (group === 15 && isNonmetal(element)) return 4
  if (group === 16 && isNonmetal(element)) return 3
  return null
}

/**
 * Whether `center` is a polyatomic cation once `bond` is ignored: every other
 * bond is a single bond to H or C, and there are exactly enough of them
 * (4 for N/P, 3 for O/S).
 */
function isOniumCenter(
  atoms: IonAtomLike[],
  bonds: IonBondLike[],
  center: number,
  bond: IonBondLike,
): boolean {
  const need = oniumBondCount(atoms[center]?.element ?? '')
  if (need === null) return false
  let count = 0
  const partner = bond.a === center ? bond.b : bond.a
  for (const b of bonds) {
    if (b.a !== center && b.b !== center) continue
    const otherIdx = b.a === center ? b.b : b.a
    if (otherIdx === partner) continue
    const other = atoms[otherIdx]?.element
    if (b.order !== 1 || (other !== 'H' && other !== 'C')) return false
    count++
  }
  return count === need
}

/** Nonmetal that can sit on the anion side of an -onium salt (Cl⁻, NO₃⁻ O, SO₄²⁻ O, …). */
function isOniumAnionAtom(element: string): boolean {
  return isNonmetal(element) && element !== 'H' && element !== 'C'
}

/**
 * Index of the atom that gives electrons away across `bond`, or null when the
 * bond is covalent. Metal–nonmetal pairs (see `isIonicPair`) plus -onium
 * cations bonded to an anion atom: NH₄⁺Cl⁻, NH₄⁺NO₃⁻, H₃O⁺Cl⁻, (CH₃)₄N⁺Br⁻.
 */
export function ionicCation(
  atoms: IonAtomLike[],
  bonds: IonBondLike[],
  bond: IonBondLike,
): number | null {
  const ea = atoms[bond.a]?.element
  const eb = atoms[bond.b]?.element
  if (!ea || !eb) return null
  if (atomsFormIonicPair(atoms[bond.a], atoms[bond.b])) {
    return (ELEMENTS[ea]?.en ?? 0) < (ELEMENTS[eb]?.en ?? 0) ? bond.a : bond.b
  }
  if (bond.order !== 1) return null
  const aOnium = isOniumCenter(atoms, bonds, bond.a, bond) && isOniumAnionAtom(eb)
  const bOnium = isOniumCenter(atoms, bonds, bond.b, bond) && isOniumAnionAtom(ea)
  if (aOnium === bOnium) return null
  return aOnium ? bond.a : bond.b
}

export function isIonicBond(
  atoms: IonAtomLike[],
  bonds: IonBondLike[],
  bond: IonBondLike,
): boolean {
  return ionicCation(atoms, bonds, bond) !== null
}

/** Largest common cation charge used to cap electrons a metal can give away. */
export function maxCationCharge(element: string): number {
  const options = ionChargeOptions(element)
  if (options.length) return options[options.length - 1]
  const info = ELEMENTS[element]
  if (!info) return 0
  if (info.group === 1) return 1
  if (info.group === 2) return 2
  if (info.group === 14) return 4
  return 3
}

/** Cation charge for this atom: the chosen charge, else the element's largest common one. */
export function cationCharge(atom: IonAtomLike): number {
  return atom.ionCharge ?? maxCationCharge(atom.element)
}

/** Largest anion charge (electrons gained to reach an octet, or H⁻), or null for non-main-group. */
export function maxAnionCharge(element: string): number | null {
  if (element === 'H') return 1
  const v = valenceElectrons(element)
  if (v === null || v < 4) return null
  return 8 - v
}

/** Role of atom `index` in `bond` within the structure `atoms` / `bonds`. */
export function bondRole(
  atoms: IonAtomLike[],
  bonds: IonBondLike[],
  bond: IonBondLike,
  index: number,
): 'cation' | 'anion' | 'covalent' {
  const cation = ionicCation(atoms, bonds, bond)
  if (cation === null) return 'covalent'
  return cation === index ? 'cation' : 'anion'
}

/**
 * Bond order atom `index` spends on its metal–metal partner as a dimer cation
 * (the Hg–Hg bond of Hg₂²⁺), which does not count against its charge; else 0.
 */
export function dimerBondOrder(
  atoms: IonAtomLike[],
  bonds: IonBondLike[],
  index: number,
  charge: number | undefined = atoms[index]?.ionCharge,
): number {
  const el = atoms[index]?.element
  if (!el || !isDimerCharge(el, charge)) return 0
  const pair = bonds.find(
    (b) =>
      b.order === 1 &&
      (b.a === index || b.b === index) &&
      atoms[b.a === index ? b.b : b.a]?.element === el,
  )
  return pair ? 1 : 0
}

/** -onium cations give up exactly one electron (NH₄⁺, H₃O⁺). */
function isOniumElement(element: string): boolean {
  return oniumBondCount(element) !== null
}

/**
 * Student-facing reason the given atoms break ion rules in a (hypothetical)
 * structure, or null when every listed atom is fine.
 */
export function ionicViolation(
  atoms: IonAtomLike[],
  bonds: IonBondLike[],
  indices: number[],
): string | null {
  for (const i of indices) {
    const el = atoms[i]?.element
    if (!el) continue
    let lost = 0
    let gained = 0
    let covalent = 0
    for (const b of bonds) {
      if (b.a !== i && b.b !== i) continue
      const role = bondRole(atoms, bonds, b, i)
      if (role === 'cation') lost += b.order
      else if (role === 'anion') gained += b.order
      else covalent += b.order
    }
    if (lost > 0 && isOniumElement(el)) {
      if (lost > 1) return `This ${el}-centered ion can only lose 1 electron (like NH₄⁺ or H₃O⁺).`
    } else if (lost > 0) {
      const max = cationCharge(atoms[i])
      if (lost + covalent - dimerBondOrder(atoms, bonds, i) > max) {
        const higher = ionChargeOptions(el).find((c) => c > max)
        return higher !== undefined
          ? `${el}${formatFormalChargeSuper(max)} can only lose ${max} electron${max === 1 ? '' : 's'}. Switch it to ${el}${formatFormalChargeSuper(higher)} to add another.`
          : `${el} can only lose ${max} electron${max === 1 ? '' : 's'} (${el}${formatFormalChargeSuper(max)}).`
      }
    }
    if (gained > 0) {
      const max = maxAnionCharge(el)
      if (max !== null && gained + covalent > max) {
        return covalent > 0
          ? `${el} has no room to gain another electron here.`
          : `${el} can only gain ${max} electron${max === 1 ? '' : 's'} (${el}${formatFormalChargeSuper(-max)}).`
      }
    }
  }
  return null
}

export function hasIonicBond(atoms: IonAtomLike[], bonds: IonBondLike[]): boolean {
  return bonds.some((b) => isIonicBond(atoms, bonds, b))
}

export interface IonFragment {
  atoms: number[]
  /** Fragment gives electrons away (cation), takes them (anion), or neither. */
  role: 'cation' | 'anion' | 'neutral'
  formula: string
}

const SUBSCRIPTS = ['₀', '₁', '₂', '₃', '₄', '₅', '₆', '₇', '₈', '₉']

function subscript(n: number): string {
  return String(n).replace(/\d/g, (d) => SUBSCRIPTS[Number(d)])
}

/**
 * Ion formula: non-H elements by increasing EN (SO₄, NO₃, CN). H goes last
 * (OH, NH₄) except in oxygen ions beyond hydroxide (H₃O, HSO₄, HCO₃).
 * Hill order for organic ions (CH₆N, C₄H₁₂N, C₂H₃O₂).
 */
function fragmentFormula(elements: string[]): string {
  const counts = new Map<string, number>()
  for (const el of elements) counts.set(el, (counts.get(el) ?? 0) + 1)
  const hCount = counts.get('H') ?? 0
  const hill = counts.has('C') && hCount > 1
  const hydroxide = counts.size === 2 && counts.get('O') === 1 && hCount === 1
  const hFirst = counts.has('O') && !hydroxide
  const keys = [...counts.keys()].sort((a, b) => {
    if (hill) {
      const rank = (el: string) => (el === 'C' ? 0 : el === 'H' ? 1 : 2)
      return rank(a) - rank(b) || a.localeCompare(b)
    }
    if (a === 'H') return hFirst ? -1 : 1
    if (b === 'H') return hFirst ? 1 : -1
    const d = (ELEMENTS[a]?.en ?? 0) - (ELEMENTS[b]?.en ?? 0)
    return d !== 0 ? d : a.localeCompare(b)
  })
  return keys
    .map((el) => {
      const n = counts.get(el)!
      return n === 1 ? el : `${el}${subscript(n)}`
    })
    .join('')
}

/** Split into pieces joined only by covalent bonds (ions of an ionic compound). */
export function ionFragments(atoms: IonAtomLike[], bonds: IonBondLike[]): IonFragment[] {
  const adj = new Map<number, number[]>()
  const roles = atoms.map(() => ({ cation: false, anion: false }))
  for (let i = 0; i < atoms.length; i++) adj.set(i, [])
  for (const b of bonds) {
    if (!atoms[b.a] || !atoms[b.b]) continue
    const cat = ionicCation(atoms, bonds, b)
    if (cat !== null) {
      const an = cat === b.a ? b.b : b.a
      roles[cat].cation = true
      roles[an].anion = true
      continue
    }
    adj.get(b.a)?.push(b.b)
    adj.get(b.b)?.push(b.a)
  }

  const seen = new Set<number>()
  const out: IonFragment[] = []
  for (let start = 0; start < atoms.length; start++) {
    if (seen.has(start)) continue
    const members: number[] = []
    const queue = [start]
    seen.add(start)
    while (queue.length) {
      const u = queue.shift()!
      members.push(u)
      for (const v of adj.get(u) ?? []) {
        if (seen.has(v)) continue
        seen.add(v)
        queue.push(v)
      }
    }
    members.sort((x, y) => x - y)
    const isCation = members.some((i) => roles[i].cation)
    const isAnion = members.some((i) => roles[i].anion)
    out.push({
      atoms: members,
      role: isCation && !isAnion ? 'cation' : isAnion && !isCation ? 'anion' : 'neutral',
      formula: fragmentFormula(members.map((i) => atoms[i].element)),
    })
  }
  return out
}

function groupFragments(fragments: IonFragment[]) {
  const order = { cation: 0, neutral: 1, anion: 2 } as const
  const groups = new Map<string, { frag: IonFragment; count: number }>()
  for (const f of fragments) {
    const key = `${f.role}|${f.formula}`
    const g = groups.get(key)
    if (g) g.count += 1
    else groups.set(key, { frag: f, count: 1 })
  }
  return [...groups.values()].sort((x, y) => order[x.frag.role] - order[y.frag.role])
}

/**
 * Conventional formula for an ionic compound (cations first, parentheses for
 * repeated polyatomic ions): NaCl, MgCl₂, NaOH, Ca(OH)₂, Na₂SO₄. Null when
 * there are no ionic bonds.
 */
export function ionicCompoundFormula(atoms: IonAtomLike[], bonds: IonBondLike[]): string | null {
  if (!hasIonicBond(atoms, bonds)) return null
  return groupFragments(ionFragments(atoms, bonds))
    .map(({ frag, count }) => {
      if (count === 1) return frag.formula
      return frag.atoms.length > 1
        ? `(${frag.formula})${subscript(count)}`
        : `${frag.formula}${subscript(count)}`
    })
    .join('')
}

/** "Na⁺ + OH⁻" / "2 Na⁺ + SO₄²⁻" using per-atom charges (formal charges). */
export function ionListLabel(
  atoms: IonAtomLike[],
  bonds: IonBondLike[],
  chargeByIndex: number[],
): string | null {
  if (!hasIonicBond(atoms, bonds)) return null
  const fragments = ionFragments(atoms, bonds)
  const withCharge = fragments.map((f) => ({
    ...f,
    charge: f.atoms.reduce((s, i) => s + (chargeByIndex[i] ?? 0), 0),
  }))
  const groups = new Map<string, { formula: string; charge: number; role: IonFragment['role']; count: number }>()
  for (const f of withCharge) {
    const key = `${f.formula}|${f.charge}`
    const g = groups.get(key)
    if (g) g.count += 1
    else groups.set(key, { formula: f.formula, charge: f.charge, role: f.role, count: 1 })
  }
  const order = { cation: 0, neutral: 1, anion: 2 } as const
  return [...groups.values()]
    .sort((x, y) => order[x.role] - order[y.role] || y.charge - x.charge)
    .map((g) => `${g.count > 1 ? `${g.count} ` : ''}${g.formula}${formatFormalChargeSuper(g.charge)}`)
    .join(' + ')
}
