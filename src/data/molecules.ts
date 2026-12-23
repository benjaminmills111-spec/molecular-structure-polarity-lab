export type Vec3 = [number, number, number]

export interface AtomSpec {
  element: string
  /** Position in Å relative to molecule center */
  position: Vec3
  /** Lone pairs on this atom */
  lonePairs: number
  /** Optional explicit unit directions for lone pairs (e.g. from VSEPR snap) */
  lonePairDirs?: Vec3[]
  /** Chosen cation charge for multivalent metals (Fe²⁺ vs Fe³⁺) */
  ionCharge?: number
}

export interface BondSpec {
  a: number
  b: number
  order: 1 | 2 | 3
}

export interface MoleculeDef {
  id: string
  name: string
  formula: string
  category: string
  electronGeometry: string
  molecularGeometry: string
  /** Ideal / observed bond angle(s) in degrees for teaching readout */
  bondAngles: number[]
  angleLabel: string
  centralAtom: number
  atoms: AtomSpec[]
  bonds: BondSpec[]
  notes: string
}

function tet(len: number): Vec3[] {
  // Regular tetrahedron vertices around origin, scaled so center→vertex = len
  const raw: Vec3[] = [
    [1, 1, 1],
    [1, -1, -1],
    [-1, 1, -1],
    [-1, -1, 1],
  ]
  return raw.map(([x, y, z]) => {
    const n = Math.hypot(x, y, z)
    return [(x / n) * len, (y / n) * len, (z / n) * len] as Vec3
  })
}

/** Trigonal planar ligands in the XY plane (e.g. BF₃). */
function trigonal(len: number): Vec3[] {
  return [
    [len, 0, 0],
    [-len * 0.5, (len * Math.sqrt(3)) / 2, 0],
    [-len * 0.5, (-len * Math.sqrt(3)) / 2, 0],
  ]
}

/** Equatorial ligands for trigonal bipyramidal — XZ plane, axial = ±Y. */
function trigonalBipyEquatorial(len: number): Vec3[] {
  return [
    [len, 0, 0],
    [-len * 0.5, 0, (len * Math.sqrt(3)) / 2],
    [-len * 0.5, 0, (-len * Math.sqrt(3)) / 2],
  ]
}

/** Build a bent molecule with given bond length and angle (degrees). */
function bent(len: number, angleDeg: number): Vec3[] {
  const half = ((angleDeg / 2) * Math.PI) / 180
  return [
    [len * Math.sin(half), -len * Math.cos(half), 0],
    [-len * Math.sin(half), -len * Math.cos(half), 0],
  ]
}

/** Trigonal pyramidal: three ligands + lone-pair direction along +y. */
function pyramidal(len: number, angleDeg: number): Vec3[] {
  const a = (angleDeg * Math.PI) / 180
  // Place N at origin; H's below with H–N–H = angle
  // Height of pyramid and radius of base circle
  const cosA = Math.cos(a)
  // Using law of cosines on H–N–H: for unit bond, chord² = 2-2cos(a)
  // Angle from -y axis (bond tilt):
  const tilt = Math.acos(Math.sqrt((1 + 2 * cosA) / 3))
  const r = len * Math.sin(tilt)
  const y = -len * Math.cos(tilt)
  return [0, 1, 2].map((i) => {
    const t = (i * 2 * Math.PI) / 3
    return [r * Math.cos(t), y, r * Math.sin(t)] as Vec3
  })
}

const ch4Ligands = tet(1.09)
const ch3clLigands = tet(1.09)

export const MOLECULES: MoleculeDef[] = [
  {
    id: 'h2',
    name: 'Hydrogen',
    formula: 'H₂',
    category: 'Nonpolar covalent',
    electronGeometry: 'Linear',
    molecularGeometry: 'Linear',
    bondAngles: [180],
    angleLabel: 'H–H axis',
    centralAtom: 0,
    atoms: [
      { element: 'H', position: [-0.37, 0, 0], lonePairs: 0 },
      { element: 'H', position: [0.37, 0, 0], lonePairs: 0 },
    ],
    bonds: [{ a: 0, b: 1, order: 1 }],
    notes: 'Equal sharing of electrons makes this a classic nonpolar covalent bond.',
  },
  {
    id: 'cl2',
    name: 'Chlorine',
    formula: 'Cl₂',
    category: 'Nonpolar covalent',
    electronGeometry: 'Linear',
    molecularGeometry: 'Linear',
    bondAngles: [180],
    angleLabel: 'Cl–Cl axis',
    centralAtom: 0,
    atoms: [
      { element: 'Cl', position: [-0.995, 0, 0], lonePairs: 3 },
      { element: 'Cl', position: [0.995, 0, 0], lonePairs: 3 },
    ],
    bonds: [{ a: 0, b: 1, order: 1 }],
    notes: 'Both atoms are the same, so they share electrons equally (nonpolar).',
  },
  {
    id: 'o2',
    name: 'Oxygen',
    formula: 'O₂',
    category: 'Nonpolar covalent',
    electronGeometry: 'Linear',
    molecularGeometry: 'Linear',
    bondAngles: [180],
    angleLabel: 'O–O axis',
    centralAtom: 0,
    atoms: [
      { element: 'O', position: [-0.605, 0, 0], lonePairs: 2 },
      { element: 'O', position: [0.605, 0, 0], lonePairs: 2 },
    ],
    bonds: [{ a: 0, b: 1, order: 2 }],
    notes: 'Both oxygen atoms are the same, so they share electrons equally and O₂ is nonpolar.',
  },
  {
    id: 'hcl',
    name: 'Hydrogen chloride',
    formula: 'HCl',
    category: 'Polar diatomic',
    electronGeometry: 'Linear',
    molecularGeometry: 'Linear',
    bondAngles: [180],
    angleLabel: 'H–Cl axis',
    centralAtom: 1,
    atoms: [
      { element: 'H', position: [-0.85, 0, 0], lonePairs: 0 },
      { element: 'Cl', position: [0.42, 0, 0], lonePairs: 3 },
    ],
    bonds: [{ a: 0, b: 1, order: 1 }],
    notes: 'Chlorine pulls electrons more strongly, creating a polar bond.',
  },
  {
    id: 'hf',
    name: 'Hydrogen fluoride',
    formula: 'HF',
    category: 'Polar diatomic',
    electronGeometry: 'Linear',
    molecularGeometry: 'Linear',
    bondAngles: [180],
    angleLabel: 'H–F axis',
    centralAtom: 1,
    atoms: [
      { element: 'H', position: [-0.64, 0, 0], lonePairs: 0 },
      { element: 'F', position: [0.28, 0, 0], lonePairs: 3 },
    ],
    bonds: [{ a: 0, b: 1, order: 1 }],
    notes: 'Fluorine is the most electronegative element, so the bond is strongly polar.',
  },
  {
    id: 'co2',
    name: 'Carbon dioxide',
    formula: 'CO₂',
    category: 'Linear',
    electronGeometry: 'Linear',
    molecularGeometry: 'Linear',
    bondAngles: [180],
    angleLabel: 'O–C–O',
    centralAtom: 1,
    atoms: [
      { element: 'O', position: [-1.16, 0, 0], lonePairs: 2 },
      { element: 'C', position: [0, 0, 0], lonePairs: 0 },
      { element: 'O', position: [1.16, 0, 0], lonePairs: 2 },
    ],
    bonds: [
      { a: 1, b: 0, order: 2 },
      { a: 1, b: 2, order: 2 },
    ],
    notes: 'Polar C=O bonds cancel in a straight line, so CO₂ is nonpolar overall.',
  },
  {
    id: 'becl2',
    name: 'Beryllium chloride',
    formula: 'BeCl₂',
    category: 'Linear',
    electronGeometry: 'Linear',
    molecularGeometry: 'Linear',
    bondAngles: [180],
    angleLabel: 'Cl–Be–Cl',
    centralAtom: 1,
    atoms: [
      { element: 'Cl', position: [-1.77, 0, 0], lonePairs: 3 },
      { element: 'Be', position: [0, 0, 0], lonePairs: 0 },
      { element: 'Cl', position: [1.77, 0, 0], lonePairs: 3 },
    ],
    bonds: [
      { a: 1, b: 0, order: 1 },
      { a: 1, b: 2, order: 1 },
    ],
    notes: 'Polar Be–Cl bonds cancel in a straight line, so BeCl₂ is nonpolar overall.',
  },
  {
    id: 'bf3',
    name: 'Boron trifluoride',
    formula: 'BF₃',
    category: 'Trigonal planar',
    electronGeometry: 'Trigonal planar',
    molecularGeometry: 'Trigonal planar',
    bondAngles: [120],
    angleLabel: 'F–B–F',
    centralAtom: 0,
    atoms: [
      { element: 'B', position: [0, 0, 0], lonePairs: 0 },
      ...trigonal(1.31).map(
        (p): AtomSpec => ({ element: 'F', position: p, lonePairs: 3 }),
      ),
    ],
    bonds: [
      { a: 0, b: 1, order: 1 },
      { a: 0, b: 2, order: 1 },
      { a: 0, b: 3, order: 1 },
    ],
    notes: 'Three identical polar bonds cancel in a flat triangle, so the molecule is nonpolar.',
  },
  {
    id: 'ch4',
    name: 'Methane',
    formula: 'CH₄',
    category: 'Tetrahedral',
    electronGeometry: 'Tetrahedral',
    molecularGeometry: 'Tetrahedral',
    bondAngles: [109.5],
    angleLabel: 'H–C–H',
    centralAtom: 0,
    atoms: [
      { element: 'C', position: [0, 0, 0], lonePairs: 0 },
      ...ch4Ligands.map(
        (p): AtomSpec => ({ element: 'H', position: p, lonePairs: 0 }),
      ),
    ],
    bonds: [
      { a: 0, b: 1, order: 1 },
      { a: 0, b: 2, order: 1 },
      { a: 0, b: 3, order: 1 },
      { a: 0, b: 4, order: 1 },
    ],
    notes: 'Four identical C–H bonds cancel in a tetrahedron, so methane is nonpolar.',
  },
  {
    id: 'nh3',
    name: 'Ammonia',
    formula: 'NH₃',
    category: 'Trigonal pyramidal',
    electronGeometry: 'Tetrahedral',
    molecularGeometry: 'Trigonal pyramidal',
    bondAngles: [107],
    angleLabel: 'H–N–H',
    centralAtom: 0,
    atoms: [
      { element: 'N', position: [0, 0, 0], lonePairs: 1 },
      ...pyramidal(1.01, 107).map(
        (p): AtomSpec => ({ element: 'H', position: p, lonePairs: 0 }),
      ),
    ],
    bonds: [
      { a: 0, b: 1, order: 1 },
      { a: 0, b: 2, order: 1 },
      { a: 0, b: 3, order: 1 },
    ],
    notes: 'A lone pair compresses the H–N–H angle below 109.5° and makes NH₃ polar.',
  },
  {
    id: 'h2o',
    name: 'Water',
    formula: 'H₂O',
    category: 'Bent',
    electronGeometry: 'Tetrahedral',
    molecularGeometry: 'Bent',
    bondAngles: [104.5],
    angleLabel: 'H–O–H',
    centralAtom: 0,
    atoms: [
      { element: 'O', position: [0, 0, 0], lonePairs: 2 },
      ...bent(0.96, 104.5).map(
        (p): AtomSpec => ({ element: 'H', position: p, lonePairs: 0 }),
      ),
    ],
    bonds: [
      { a: 0, b: 1, order: 1 },
      { a: 0, b: 2, order: 1 },
    ],
    notes: 'Two lone pairs bend the molecule and leave a clear net dipole.',
  },
  {
    id: 'ch3cl',
    name: 'Chloromethane',
    formula: 'CH₃Cl',
    category: 'Substituted polarity',
    electronGeometry: 'Tetrahedral',
    molecularGeometry: 'Tetrahedral',
    bondAngles: [109.5],
    angleLabel: 'H–C–H / H–C–Cl',
    centralAtom: 0,
    atoms: [
      { element: 'C', position: [0, 0, 0], lonePairs: 0 },
      {
        element: 'Cl',
        position: [
          (ch3clLigands[0][0] / 1.09) * 1.78,
          (ch3clLigands[0][1] / 1.09) * 1.78,
          (ch3clLigands[0][2] / 1.09) * 1.78,
        ],
        lonePairs: 3,
      },
      { element: 'H', position: ch3clLigands[1], lonePairs: 0 },
      { element: 'H', position: ch3clLigands[2], lonePairs: 0 },
      { element: 'H', position: ch3clLigands[3], lonePairs: 0 },
    ],
    bonds: [
      { a: 0, b: 1, order: 1 },
      { a: 0, b: 2, order: 1 },
      { a: 0, b: 3, order: 1 },
      { a: 0, b: 4, order: 1 },
    ],
    notes: 'Unlike CH₄, the C–Cl bond is more polar, so CH₃Cl has a net dipole.',
  },
  {
    id: 'pcl5',
    name: 'Phosphorus pentachloride',
    formula: 'PCl₅',
    category: 'Expanded octet',
    electronGeometry: 'Trigonal bipyramidal',
    molecularGeometry: 'Trigonal bipyramidal',
    bondAngles: [90, 120],
    angleLabel: 'Cl–P–Cl (ax / eq)',
    centralAtom: 0,
    atoms: [
      { element: 'P', position: [0, 0, 0], lonePairs: 0 },
      // Axial Cl along ±Y
      { element: 'Cl', position: [0, 2.04, 0], lonePairs: 3 },
      { element: 'Cl', position: [0, -2.04, 0], lonePairs: 3 },
      // Equatorial Cl in the XZ plane (120° apart, ⊥ to axial)
      ...trigonalBipyEquatorial(2.04).map(
        (p): AtomSpec => ({ element: 'Cl', position: p, lonePairs: 3 }),
      ),
    ],
    bonds: [
      { a: 0, b: 1, order: 1 },
      { a: 0, b: 2, order: 1 },
      { a: 0, b: 3, order: 1 },
      { a: 0, b: 4, order: 1 },
      { a: 0, b: 5, order: 1 },
    ],
    notes: 'Five identical P–Cl bonds cancel in a trigonal bipyramid, so PCl₅ is nonpolar.',
  },
  {
    id: 'sf6',
    name: 'Sulfur hexafluoride',
    formula: 'SF₆',
    category: 'Expanded octet',
    electronGeometry: 'Octahedral',
    molecularGeometry: 'Octahedral',
    bondAngles: [90],
    angleLabel: 'F–S–F',
    centralAtom: 0,
    atoms: [
      { element: 'S', position: [0, 0, 0], lonePairs: 0 },
      { element: 'F', position: [1.56, 0, 0], lonePairs: 3 },
      { element: 'F', position: [-1.56, 0, 0], lonePairs: 3 },
      { element: 'F', position: [0, 1.56, 0], lonePairs: 3 },
      { element: 'F', position: [0, -1.56, 0], lonePairs: 3 },
      { element: 'F', position: [0, 0, 1.56], lonePairs: 3 },
      { element: 'F', position: [0, 0, -1.56], lonePairs: 3 },
    ],
    bonds: [
      { a: 0, b: 1, order: 1 },
      { a: 0, b: 2, order: 1 },
      { a: 0, b: 3, order: 1 },
      { a: 0, b: 4, order: 1 },
      { a: 0, b: 5, order: 1 },
      { a: 0, b: 6, order: 1 },
    ],
    notes: 'Six identical bonds cancel in an octahedron, so SF₆ is nonpolar.',
  },
]

export function getMolecule(
  id: string,
  custom?: MoleculeDef | null,
): MoleculeDef {
  if (id === 'custom' && custom) return custom
  return MOLECULES.find((m) => m.id === id) ?? MOLECULES.find((m) => m.id === 'h2o')!
}

export const MOLECULE_GROUPS: { label: string; ids: string[] }[] = [
  { label: 'Nonpolar covalent', ids: ['h2', 'cl2', 'o2'] },
  { label: 'Polar diatomic', ids: ['hcl', 'hf'] },
  { label: 'Linear', ids: ['co2', 'becl2'] },
  { label: 'Trigonal planar', ids: ['bf3'] },
  { label: 'Tetrahedral', ids: ['ch4'] },
  { label: 'Trigonal pyramidal', ids: ['nh3'] },
  { label: 'Bent', ids: ['h2o'] },
  { label: 'Substituted polarity', ids: ['ch3cl'] },
  { label: 'Expanded octet', ids: ['pcl5', 'sf6'] },
]
