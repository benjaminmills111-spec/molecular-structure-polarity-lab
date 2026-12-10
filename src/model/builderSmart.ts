import { defaultBondLength } from '../data/elements'
import type { MoleculeDef, Vec3 } from '../data/molecules'
import {
  builderToDef,
  type BuilderBond,
  type BuilderState,
} from './builder'

export function cloneBuilder(builder: BuilderState): BuilderState {
  return {
    ...builder,
    atoms: builder.atoms.map((a) => ({
      ...a,
      position: [...a.position] as Vec3,
      lonePairDirs: a.lonePairDirs?.map((d) => [...d] as Vec3),
    })),
    bonds: builder.bonds.map((b) => ({ ...b })),
  }
}

export interface VseprSuggestion {
  central: number
  stericNumber: number
  bondedAtoms: number
  lonePairs: number
  electronGeometry: string
  molecularGeometry: string
  idealAngles: number[]
  angleLabel: string
  canSnap: boolean
}

function ligandsOfCentral(bonds: BuilderBond[], center: number): number[] {
  const ids: number[] = []
  for (const b of bonds) {
    if (b.a === center) ids.push(b.b)
    else if (b.b === center) ids.push(b.a)
  }
  return [...new Set(ids)]
}

/** Collect all atoms in the connected branch rooted at `start` without crossing `blocked`. */
function collectSubtree(
  bonds: BuilderBond[],
  start: number,
  blocked: number,
): number[] {
  const visited = new Set<number>([blocked, start])
  const queue = [start]
  const out: number[] = [start]
  while (queue.length) {
    const cur = queue.shift()!
    for (const b of bonds) {
      const nb = b.a === cur ? b.b : b.b === cur ? b.a : -1
      if (nb >= 0 && !visited.has(nb)) {
        visited.add(nb)
        queue.push(nb)
        out.push(nb)
      }
    }
  }
  return out
}

export function suggestVsepr(builder: BuilderState): VseprSuggestion | null {
  if (!builder.atoms.length) return null
  const c = builder.centralAtom
  const centerAtom = builder.atoms[c]
  if (!centerAtom) return null
  const ligands = ligandsOfCentral(builder.bonds, c)
  const lonePairs = centerAtom.lonePairs
  const bondedAtoms = ligands.length
  const stericNumber = bondedAtoms + lonePairs
  if (stericNumber === 0) return null

  let electronGeometry = '—'
  let molecularGeometry = 'Custom'
  let idealAngles: number[] = []
  let angleLabel = '—'
  let canSnap = false

  if (stericNumber === 1) {
    electronGeometry = 'Linear'
    molecularGeometry = bondedAtoms === 1 ? 'Linear (diatomic)' : 'Single atom'
    angleLabel = '—'
    canSnap = bondedAtoms === 1
  } else if (stericNumber === 2) {
    electronGeometry = 'Linear'
    molecularGeometry = bondedAtoms === 2 ? 'Linear' : 'Linear (diatomic)'
    idealAngles = bondedAtoms === 2 ? [180] : []
    angleLabel = bondedAtoms === 2 ? 'X–A–X' : '—'
    canSnap = bondedAtoms >= 1
  } else if (stericNumber === 3) {
    electronGeometry = 'Trigonal planar'
    if (lonePairs === 0) {
      molecularGeometry = 'Trigonal planar'
      idealAngles = [120]
      canSnap = bondedAtoms === 3
    } else if (lonePairs === 1) {
      molecularGeometry = 'Bent'
      idealAngles = [120]
      canSnap = bondedAtoms === 2
    } else if (lonePairs === 2) {
      molecularGeometry = 'Linear (diatomic)'
      canSnap = bondedAtoms === 1
    }
    angleLabel = bondedAtoms >= 2 ? 'X–A–X' : '—'
  } else if (stericNumber === 4) {
    electronGeometry = 'Tetrahedral'
    if (lonePairs === 0) {
      molecularGeometry = 'Tetrahedral'
      idealAngles = [109.5]
      canSnap = bondedAtoms === 4
    } else if (lonePairs === 1) {
      molecularGeometry = 'Trigonal pyramidal'
      idealAngles = [107]
      canSnap = bondedAtoms === 3
    } else if (lonePairs === 2) {
      molecularGeometry = 'Bent'
      idealAngles = [104.5]
      canSnap = bondedAtoms === 2
    } else if (lonePairs === 3) {
      molecularGeometry = 'Linear (diatomic)'
      canSnap = bondedAtoms === 1
    }
    angleLabel = bondedAtoms >= 2 ? 'X–A–X' : '—'
  } else if (stericNumber === 5) {
    electronGeometry = 'Trigonal bipyramidal'
    if (lonePairs === 0) {
      molecularGeometry = 'Trigonal bipyramidal'
      idealAngles = [90, 120]
      canSnap = bondedAtoms === 5
    } else if (lonePairs === 1) {
      molecularGeometry = 'Seesaw'
      idealAngles = [90, 120]
      canSnap = bondedAtoms === 4
    } else if (lonePairs === 2) {
      molecularGeometry = 'T-shaped'
      idealAngles = [90]
      canSnap = bondedAtoms === 3
    } else if (lonePairs === 3) {
      molecularGeometry = 'Linear'
      idealAngles = [180]
      canSnap = bondedAtoms === 2
    }
    angleLabel = 'X–A–X'
  } else if (stericNumber === 6) {
    electronGeometry = 'Octahedral'
    if (lonePairs === 0) {
      molecularGeometry = 'Octahedral'
      idealAngles = [90]
      canSnap = bondedAtoms === 6
    } else if (lonePairs === 1) {
      molecularGeometry = 'Square pyramidal'
      idealAngles = [90]
      canSnap = bondedAtoms === 5
    } else if (lonePairs === 2) {
      molecularGeometry = 'Square planar'
      idealAngles = [90]
      canSnap = bondedAtoms === 4
    } else if (lonePairs === 3) {
      molecularGeometry = 'T-shaped'
      idealAngles = [90]
      canSnap = bondedAtoms === 3
    }
    angleLabel = 'X–A–X'
  }

  return {
    central: 0,
    stericNumber,
    bondedAtoms,
    lonePairs,
    electronGeometry,
    molecularGeometry,
    idealAngles,
    angleLabel,
    canSnap,
  }
}

function normalize(v: Vec3): Vec3 {
  const n = Math.hypot(v[0], v[1], v[2]) || 1
  return [v[0] / n, v[1] / n, v[2] / n]
}

function scale(v: Vec3, s: number): Vec3 {
  return [v[0] * s, v[1] * s, v[2] * s]
}

function add(a: Vec3, b: Vec3): Vec3 {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
}

function sub(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

function dot(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

function cross(a: Vec3, b: Vec3): Vec3 {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ]
}

function rotationFromUnitVectors(
  from: Vec3,
  to: Vec3,
): { axis: Vec3; angle: number } {
  const fromN = normalize(from)
  const toN = normalize(to)
  const cr = cross(fromN, toN)
  const crLen = Math.hypot(cr[0], cr[1], cr[2])
  const d = dot(fromN, toN)
  const eps = 1e-6
  if (crLen < eps) {
    if (d > 0) return { axis: [1, 0, 0], angle: 0 }
    const candidate: Vec3 = Math.abs(fromN[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]
    return { axis: normalize(cross(fromN, candidate)), angle: Math.PI }
  }
  return {
    axis: [cr[0] / crLen, cr[1] / crLen, cr[2] / crLen],
    angle: Math.atan2(crLen, d),
  }
}

function rotateVector(v: Vec3, axis: Vec3, angle: number): Vec3 {
  if (angle === 0) return v
  const cos = Math.cos(angle)
  const sin = Math.sin(angle)
  const kxv = cross(axis, v)
  const kdotv = dot(axis, v)
  return add(
    add(scale(v, cos), scale(kxv, sin)),
    scale(axis, kdotv * (1 - cos)),
  )
}

/**
 * Return ideal VSEPR unit directions split into bonded ligand slots and lone-pair slots.
 * Follows standard VSEPR placement rules (equatorial LP for SN=5, trans-axial LP for SN=6).
 */
function electronDomainSlots(
  stericNumber: number,
  bondedAtoms: number,
  lonePairs: number,
): { ligandDirs: Vec3[]; lonePairDirs: Vec3[] } | null {
  if (bondedAtoms + lonePairs !== stericNumber) return null

  if (stericNumber === 1) {
    return {
      ligandDirs: bondedAtoms === 1 ? [[1, 0, 0]] : [],
      lonePairDirs: lonePairs === 1 ? [[0, 1, 0]] : [],
    }
  }

  if (stericNumber === 2) {
    const domains: Vec3[] = [
      [1, 0, 0],
      [-1, 0, 0],
    ]
    return {
      ligandDirs: domains.slice(0, bondedAtoms),
      lonePairDirs: domains.slice(bondedAtoms),
    }
  }

  if (stericNumber === 3) {
    const domains: Vec3[] = [0, 1, 2].map((i) => {
      const a = (i * 2 * Math.PI) / 3
      return [Math.cos(a), Math.sin(a), 0] as Vec3
    })
    return {
      ligandDirs: domains.slice(0, bondedAtoms),
      lonePairDirs: domains.slice(bondedAtoms),
    }
  }

  if (stericNumber === 4) {
    // Orient one vertex up (+Y) so trigonal pyramidal (3+1) and bent (2+2) look natural.
    const s = Math.sqrt(8 / 9)
    const c = -1 / 3
    const domains: Vec3[] = [
      [s, c, 0],
      [-s / 2, c, (s * Math.sqrt(3)) / 2],
      [-s / 2, c, (-s * Math.sqrt(3)) / 2],
      [0, 1, 0],
    ].map((v) => normalize(v as Vec3))
    return {
      ligandDirs: domains.slice(0, bondedAtoms),
      lonePairDirs: domains.slice(bondedAtoms),
    }
  }

  if (stericNumber === 5) {
    const axial: Vec3[] = [
      [0, 1, 0],
      [0, -1, 0],
    ]
    const equatorial: Vec3[] = [
      [1, 0, 0],
      [-0.5, 0, Math.sqrt(3) / 2],
      [-0.5, 0, -Math.sqrt(3) / 2],
    ]
    // VSEPR: lone pairs occupy equatorial positions first to minimize 90° repulsions.
    const lonePairDirs = equatorial.slice(0, lonePairs)
    const ligandDirs = [...axial, ...equatorial.slice(lonePairs)]
    if (ligandDirs.length !== bondedAtoms) return null
    return { ligandDirs, lonePairDirs }
  }

  if (stericNumber === 6) {
    const equatorial: Vec3[] = [
      [1, 0, 0],
      [-1, 0, 0],
      [0, 0, 1],
      [0, 0, -1],
    ]
    const axialTop: Vec3 = [0, 1, 0]
    const axialBottom: Vec3 = [0, -1, 0]
    if (lonePairs === 0) {
      return {
        ligandDirs: [...equatorial, axialTop, axialBottom],
        lonePairDirs: [],
      }
    }
    if (lonePairs === 1) {
      return {
        ligandDirs: [...equatorial, axialTop],
        lonePairDirs: [axialBottom],
      }
    }
    if (lonePairs === 2) {
      // Opposite (trans) axial lone pairs → square planar ligands
      return {
        ligandDirs: equatorial,
        lonePairDirs: [axialTop, axialBottom],
      }
    }
    if (lonePairs === 3) {
      return {
        ligandDirs: [equatorial[0], equatorial[2], equatorial[3]],
        lonePairDirs: [axialTop, axialBottom, equatorial[1]],
      }
    }
  }

  return null
}

function bondOrderBetween(bonds: BuilderBond[], a: number, b: number): 1 | 2 | 3 {
  const bond = bonds.find(
    (x) => (x.a === a && x.b === b) || (x.b === a && x.a === b),
  )
  return bond?.order ?? 1
}

/**
 * Snap all substituents and central-atom lone pairs into their ideal VSEPR geometry
 * with typical bond lengths.
 */
export function snapToVsepr(builder: BuilderState): BuilderState {
  const suggestion = suggestVsepr(builder)
  if (!suggestion?.canSnap) return builder

  const c = builder.centralAtom
  const ligands = ligandsOfCentral(builder.bonds, c)
  const slots = electronDomainSlots(
    suggestion.stericNumber,
    suggestion.bondedAtoms,
    suggestion.lonePairs,
  )
  if (!slots || slots.ligandDirs.length < ligands.length) return builder

  const centerPos: Vec3 = [0, 0, 0]
  const centralEl = builder.atoms[c].element
  const oldPos = builder.atoms.map((a) => [...a.position] as Vec3)
  const { ligandDirs, lonePairDirs } = slots

  // Align the ideal VSEPR polyhedron to best match the first ligand's current orientation
  // while rotating both ligand and lone-pair directions together.
  let bestRot = { axis: [1, 0, 0] as Vec3, angle: 0 }
  if (ligands.length >= 1) {
    let bestCost = Number.POSITIVE_INFINITY
    const firstDelta = sub(oldPos[ligands[0]], oldPos[c])
    if (Math.hypot(firstDelta[0], firstDelta[1], firstDelta[2]) > 1e-6) {
      const u0 = normalize(firstDelta)
      for (let slot = 0; slot < ligandDirs.length; slot++) {
        const rot = rotationFromUnitVectors(ligandDirs[slot], u0)
        const rotated = ligandDirs.map((d) => rotateVector(d, rot.axis, rot.angle))
        let cost = 0
        for (const ligand of ligands) {
          const delta = sub(oldPos[ligand], oldPos[c])
          if (Math.hypot(delta[0], delta[1], delta[2]) < 1e-6) {
            cost += 1
            continue
          }
          const uL = normalize(delta)
          let bestDot = -1
          for (const rd of rotated) bestDot = Math.max(bestDot, dot(uL, rd))
          cost += 1 - bestDot
        }
        if (cost < bestCost) {
          bestCost = cost
          bestRot = rot
        }
      }
    }
  }

  const orientedLigandDirs = ligandDirs.map((d) =>
    normalize(rotateVector(d, bestRot.axis, bestRot.angle)),
  )
  const orientedLonePairDirs = lonePairDirs.map((d) =>
    normalize(rotateVector(d, bestRot.axis, bestRot.angle)),
  )

  // Match each ligand to its closest unique VSEPR slot.
  const slotForLigand = new Map<number, number>()
  const usedSlots = new Set<number>()
  for (const ligand of ligands) {
    const delta = sub(oldPos[ligand], oldPos[c])
    const uL =
      Math.hypot(delta[0], delta[1], delta[2]) < 1e-6
        ? orientedLigandDirs.find((_, s) => !usedSlots.has(s)) ?? [1, 0, 0]
        : normalize(delta)
    let bestCandidate = -1
    let bestDot = -2
    for (let slot = 0; slot < orientedLigandDirs.length; slot++) {
      if (usedSlots.has(slot)) continue
      const d = dot(uL, orientedLigandDirs[slot])
      if (d > bestDot) {
        bestDot = d
        bestCandidate = slot
      }
    }
    if (bestCandidate >= 0) {
      slotForLigand.set(ligand, bestCandidate)
      usedSlots.add(bestCandidate)
    }
  }

  const nextPositions = builder.atoms.map((a) => [...a.position] as Vec3)
  nextPositions[c] = centerPos

  // Move each ligand to its ideal VSEPR slot and rigidly translate its attached subtree
  for (const ligand of ligands) {
    const slot = slotForLigand.get(ligand)
    if (slot === undefined) continue
    const len = defaultBondLength(
      centralEl,
      builder.atoms[ligand].element,
      bondOrderBetween(builder.bonds, c, ligand),
    )
    const targetPos = add(centerPos, scale(orientedLigandDirs[slot], len))
    const shift = sub(targetPos, oldPos[ligand])
    for (const member of collectSubtree(builder.bonds, ligand, c)) {
      nextPositions[member] = add(oldPos[member], shift)
    }
  }

  const atoms = builder.atoms.map((atom, i) => {
    if (i === c) {
      return {
        ...atom,
        position: centerPos,
        lonePairDirs: orientedLonePairDirs.length
          ? orientedLonePairDirs
          : undefined,
      }
    }
    return {
      ...atom,
      position: nextPositions[i],
    }
  })

  return { ...builder, atoms }
}

/** Build a catalog-ready MoleculeDef enriched with VSEPR labels. */
export function builderToStudyDef(builder: BuilderState): MoleculeDef {
  const base = builderToDef(builder)
  const suggestion = suggestVsepr(builder)
  if (!suggestion) return base
  return {
    ...base,
    name: `Custom ${base.formula}`,
    electronGeometry: suggestion.electronGeometry,
    molecularGeometry: suggestion.molecularGeometry,
    bondAngles: suggestion.idealAngles,
    angleLabel: suggestion.angleLabel,
    notes: `Built in Molecule Builder. VSEPR: ${suggestion.electronGeometry} electron geometry → ${suggestion.molecularGeometry}.`,
  }
}

export function stericSummary(suggestion: VseprSuggestion | null): string {
  if (!suggestion) {
    return 'Add a central atom and substituents to snap to VSEPR.'
  }
  return `${suggestion.electronGeometry} → ${suggestion.molecularGeometry} (SN ${suggestion.stericNumber}: ${suggestion.bondedAtoms} bonds + ${suggestion.lonePairs} LP)`
}
