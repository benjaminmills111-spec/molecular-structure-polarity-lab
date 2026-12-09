import fs from 'fs'

const src = process.argv[2]
const j = JSON.parse(fs.readFileSync(src, 'utf8'))

function first(arr, fallback) {
  if (Array.isArray(arr) && arr.length && typeof arr[0] === 'number') return arr[0]
  return fallback
}

function round(n, d = 3) {
  if (n == null || Number.isNaN(n)) return null
  const p = 10 ** d
  return Math.round(n * p) / p
}

const lines = []
lines.push(`export interface ElementInfo {
  symbol: string
  name: string
  /** Atomic number */
  atomicNumber: number
  /** Standard atomic weight */
  atomicMass: number
  /** Covalent radius in Å */
  radius: number
  /** van der Waals radius in Å */
  vanDerWaals: number
  /** Pauling electronegativity (0 if undefined / noble gas) */
  en: number
  /** CPK color */
  color: number
  /** Period (1–7) */
  period: number
  /** Group (1–18); lanthanides/actinides use 3 in IUPAC main table */
  group: number
  /** 1-based column in standard table layout */
  xpos: number
  /** 1-based row in standard table layout (1–7 main, 8–9 f-block) */
  ypos: number
  category: string
}

export const ELEMENTS: Record<string, ElementInfo> = {`)

for (const e of j.elements) {
  if (e.number > 118) continue
  const covPm = first(e.atomic_radii?.covalent_single, first(e.atomic_radii?.empirical, 70))
  const vdwPm = first(e.atomic_radii?.van_der_waals, covPm ? covPm * 1.6 : 150)
  const radius = round((covPm || 70) / 100, 3)
  const vdw = round((vdwPm || 150) / 100, 3)
  const en = typeof e.electronegativity_pauling === 'number' ? e.electronegativity_pauling : 0
  const hex = (e['cpk-hex'] || 'cccccc').replace(/^#/, '')
  const mass = round(e.atomic_mass, 4)
  lines.push(`  ${JSON.stringify(e.symbol)}: {
    symbol: ${JSON.stringify(e.symbol)},
    name: ${JSON.stringify(e.name)},
    atomicNumber: ${e.number},
    atomicMass: ${mass},
    radius: ${radius},
    vanDerWaals: ${vdw},
    en: ${en},
    color: 0x${hex.toLowerCase()},
    period: ${e.period},
    group: ${e.group ?? 3},
    xpos: ${e.xpos},
    ypos: ${e.ypos},
    category: ${JSON.stringify(e.category || 'unknown')},
  },`)
}

lines.push(`}

/** Common teaching elements — quick picks in Molecule Builder. */
export const COMMON_ELEMENTS = [
  'H', 'C', 'N', 'O', 'F', 'P', 'S', 'Cl', 'Br', 'I', 'Na', 'K', 'Mg', 'Ca', 'Fe', 'Cu', 'Zn', 'B', 'Si', 'Al',
] as const

export const ELEMENT_LIST = Object.values(ELEMENTS).sort(
  (a, b) => a.atomicNumber - b.atomicNumber,
)

/** Approximate single / double / triple bond lengths (Å) for common pairs. */
export const BOND_LENGTHS: Record<string, Record<number, number>> = {
  'H-H': { 1: 0.74 },
  'Cl-Cl': { 1: 1.99 },
  'Br-Br': { 1: 2.28 },
  'I-I': { 1: 2.67 },
  'O-O': { 1: 1.48, 2: 1.21 },
  'H-Cl': { 1: 1.27 },
  'H-F': { 1: 0.92 },
  'H-Br': { 1: 1.41 },
  'H-I': { 1: 1.61 },
  'C-O': { 1: 1.43, 2: 1.16, 3: 1.13 },
  'Be-Cl': { 1: 1.77 },
  'B-F': { 1: 1.31 },
  'C-H': { 1: 1.09 },
  'N-H': { 1: 1.01 },
  'O-H': { 1: 0.96 },
  'C-Cl': { 1: 1.78 },
  'C-Br': { 1: 1.94 },
  'C-I': { 1: 2.14 },
  'P-Cl': { 1: 2.04 },
  'S-F': { 1: 1.56 },
  'C-C': { 1: 1.54, 2: 1.34, 3: 1.2 },
  'C-N': { 1: 1.47, 2: 1.29, 3: 1.16 },
  'N-N': { 1: 1.45, 2: 1.25, 3: 1.1 },
  'Si-O': { 1: 1.63 },
  'Si-H': { 1: 1.48 },
}

export function bondKey(a: string, b: string): string {
  return a < b ? \`\${a}-\${b}\` : \`\${b}-\${a}\`
}

export function defaultBondLength(
  elementA: string,
  elementB: string,
  order: number,
): number {
  const key = bondKey(elementA, elementB)
  const table = BOND_LENGTHS[key]
  if (table) {
    if (table[order] !== undefined) return table[order]
    if (table[1] !== undefined) {
      const scale = order === 2 ? 0.87 : order === 3 ? 0.78 : 1
      return table[1] * scale
    }
  }
  const ra = ELEMENTS[elementA]?.radius ?? 0.7
  const rb = ELEMENTS[elementB]?.radius ?? 0.7
  const scale = order === 2 ? 0.87 : order === 3 ? 0.78 : 1
  return (ra + rb) * scale
}
`)

fs.writeFileSync(new URL('../src/data/elements.ts', import.meta.url), lines.join('\n'))
console.log('Wrote elements through Z=118')
