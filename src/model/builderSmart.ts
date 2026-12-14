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

/** Shortest cycle through non-hydrogen atoms, or null if the graph is acyclic. */
function findShortestHeavyCycle(builder: BuilderState): number[] | null {
  const heavy = new Set<number>()
  for (let i = 0; i < builder.atoms.length; i++) {
    if (builder.atoms[i].element !== 'H') heavy.add(i)
  }
  if (heavy.size < 3) return null

  const adj = new Map<number, number[]>()
  for (const idx of heavy) adj.set(idx, [])
  const heavyBonds: { a: number; b: number }[] = []
  for (const b of builder.bonds) {
    if (!heavy.has(b.a) || !heavy.has(b.b)) continue
    adj.get(b.a)?.push(b.b)
    adj.get(b.b)?.push(b.a)
    heavyBonds.push({ a: b.a, b: b.b })
  }
  if (heavyBonds.length < 3) return null

  let best: number[] | null = null
  for (const edge of heavyBonds) {
    const prev = new Map<number, number>()
    const queue = [edge.a]
    prev.set(edge.a, -1)
    while (queue.length) {
      const u = queue.shift()!
      if (u === edge.b) break
      for (const v of adj.get(u) ?? []) {
        if (u === edge.a && v === edge.b) continue
        if (prev.has(v)) continue
        prev.set(v, u)
        queue.push(v)
      }
    }
    if (!prev.has(edge.b)) continue
    const path: number[] = []
    for (let cur: number | undefined = edge.b; cur !== undefined && cur >= 0; ) {
      path.push(cur)
      const p = prev.get(cur)
      if (p === undefined || p < 0) break
      cur = p
    }
    path.reverse()
    if (path[0] !== edge.a || path[path.length - 1] !== edge.b) continue
    if (path.length < 3) continue
    if (!best || path.length < best.length) best = path
  }
  return best
}

/**
 * Chair-pucker only saturated 6-rings like cyclohexane (most ring atoms have
 * two exo substituents, e.g. CH₂). Phenyl/benzene (one H per carbon, or any
 * multiple bond in the ring) stay planar.
 */
function sixRingShouldChairPucker(
  ring: number[],
  adj: Map<number, number[]>,
  bondOrderMap: Map<string, 1 | 2 | 3>,
): boolean {
  if (ring.length !== 6) return false
  const ringSet = new Set(ring)
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i]
    const b = ring[(i + 1) % ring.length]
    if ((bondOrderMap.get(`${a}:${b}`) ?? 1) >= 2) return false
  }
  let methyleneLike = 0
  for (const idx of ring) {
    const exo = (adj.get(idx) ?? []).filter((v) => !ringSet.has(v)).length
    if (exo >= 2) methyleneLike++
  }
  return methyleneLike * 2 >= ring.length
}

/**
 * Place ring atoms as a regular n-gon (chair puckering only for saturated
 * 6-rings), then VSEPR-place non-ring substituents outward from each ring atom.
 */
function snapCyclicMoleculeToVsepr(
  builder: BuilderState,
  ring: number[],
  adj: Map<number, number[]>,
  bondOrderMap: Map<string, 1 | 2 | 3>,
): BuilderState {
  const n = ring.length
  const ringSet = new Set(ring)
  const positions: Vec3[] = builder.atoms.map((a) => [...a.position] as Vec3)
  const lonePairDirsByAtom: (Vec3[] | undefined)[] = builder.atoms.map(
    () => undefined,
  )

  // Typical edge length along the ring
  let edgeLen = 0
  let edgeCount = 0
  for (let i = 0; i < n; i++) {
    const a = ring[i]
    const b = ring[(i + 1) % n]
    const order = bondOrderMap.get(`${a}:${b}`) ?? 1
    edgeLen += defaultBondLength(
      builder.atoms[a].element,
      builder.atoms[b].element,
      order,
    )
    edgeCount++
  }
  edgeLen = edgeCount ? edgeLen / edgeCount : 1.54
  const radius = edgeLen / (2 * Math.sin(Math.PI / n))
  const chair = sixRingShouldChairPucker(ring, adj, bondOrderMap)

  for (let i = 0; i < n; i++) {
    const ang = -Math.PI / 2 + (2 * Math.PI * i) / n
    const z = chair ? (i % 2 === 0 ? 1 : -1) * edgeLen * 0.22 : 0
    positions[ring[i]] = [
      radius * Math.cos(ang),
      radius * Math.sin(ang),
      z,
    ]
  }

  const placed = new Set<number>(ring)
  const parentOf = new Map<number, number>()
  const queue: number[] = [...ring]

  // Seed: place non-ring neighbors of each ring atom with local VSEPR
  while (queue.length > 0) {
    const u = queue.shift()!
    const neighbors = adj.get(u) ?? []
    const children = neighbors.filter((v) => !placed.has(v))
    if (!children.length) {
      // Still assign lone-pair dirs for ring atoms
      if (ringSet.has(u)) {
        const lp = builder.atoms[u].lonePairs
        const sn = neighbors.length + lp
        const slots = electronDomainSlots(sn, neighbors.length, lp)
        if (slots?.lonePairDirs.length) {
          // Orient LPs away from ring centroid in the local frame roughly
          const centroid: Vec3 = [0, 0, 0]
          for (const idx of ring) {
            centroid[0] += positions[idx][0]
            centroid[1] += positions[idx][1]
            centroid[2] += positions[idx][2]
          }
          centroid[0] /= n
          centroid[1] /= n
          centroid[2] /= n
          const outward = normalize(sub(positions[u], centroid))
          const ringDirs = neighbors
            .filter((v) => ringSet.has(v))
            .map((v) => normalize(sub(positions[v], positions[u])))
          if (ringDirs.length >= 1) {
            const rot = rotationFromUnitVectors(
              slots.ligandDirs[0],
              ringDirs[0],
            )
            lonePairDirsByAtom[u] = slots.lonePairDirs.map((d) =>
              normalize(rotateVector(d, rot.axis, rot.angle)),
            )
            void outward
          }
        }
      }
      continue
    }

    const lp = builder.atoms[u].lonePairs
    const sn = neighbors.length + lp
    const slots = electronDomainSlots(sn, neighbors.length, lp)
    if (!slots || slots.ligandDirs.length < neighbors.length) continue

    if (ringSet.has(u)) {
      // Fix the two (or more) ring neighbor directions, map remaining slots to children
      const ringNeighbors = neighbors.filter((v) => ringSet.has(v))
      const fixedDirs = ringNeighbors.map((v) =>
        normalize(sub(positions[v], positions[u])),
      )
      // Rotate canonical slots so the first fixedDirs.length ligand dirs match ring bonds
      let bestOriented = slots.ligandDirs.map((d) => normalize(d))
      let bestLps = slots.lonePairDirs.map((d) => normalize(d))
      let bestCost = Number.POSITIVE_INFINITY
      for (let start = 0; start < slots.ligandDirs.length; start++) {
        for (let sign of [1, -1] as const) {
          const src0 = slots.ligandDirs[start]
          const tgt0 = fixedDirs[0]
          if (!tgt0) break
          const rot = rotationFromUnitVectors(src0, tgt0)
          let oriented = slots.ligandDirs.map((d) =>
            normalize(rotateVector(d, rot.axis, rot.angle)),
          )
          let orientedLps = slots.lonePairDirs.map((d) =>
            normalize(rotateVector(d, rot.axis, rot.angle)),
          )
          // Optional 180° flip around tgt0 to try matching a second ring neighbor
          if (fixedDirs.length >= 2 && sign < 0) {
            oriented = oriented.map((d) =>
              normalize(rotateVector(d, tgt0, Math.PI)),
            )
            orientedLps = orientedLps.map((d) =>
              normalize(rotateVector(d, tgt0, Math.PI)),
            )
          } else if (sign < 0) {
            continue
          }
          let cost = 0
          for (const fd of fixedDirs) {
            let bestDot = -1
            for (const od of oriented) bestDot = Math.max(bestDot, dot(fd, od))
            cost += 1 - bestDot
          }
          if (cost < bestCost) {
            bestCost = cost
            bestOriented = oriented
            bestLps = orientedLps
          }
        }
      }

      // Ligand dirs used by ring neighbors (closest match), remaining go to children
      const used = new Set<number>()
      for (const fd of fixedDirs) {
        let bestI = -1
        let bestDot = -Infinity
        for (let i = 0; i < bestOriented.length; i++) {
          if (used.has(i)) continue
          const d = dot(fd, bestOriented[i])
          if (d > bestDot) {
            bestDot = d
            bestI = i
          }
        }
        if (bestI >= 0) used.add(bestI)
      }
      const freeDirs = bestOriented.filter((_, i) => !used.has(i))
      children.forEach((child, k) => {
        const dir = freeDirs[k]
        if (!dir) return
        const order = bondOrderMap.get(`${u}:${child}`) ?? 1
        const len = defaultBondLength(
          builder.atoms[u].element,
          builder.atoms[child].element,
          order,
        )
        positions[child] = [
          positions[u][0] + dir[0] * len,
          positions[u][1] + dir[1] * len,
          positions[u][2] + dir[2] * len,
        ]
        placed.add(child)
        parentOf.set(child, u)
        queue.push(child)
      })
      if (bestLps.length) lonePairDirsByAtom[u] = bestLps
      continue
    }

    // Non-ring atom: standard parent-aligned VSEPR (same as acyclic snap)
    const parent = parentOf.get(u)
    if (parent === undefined) continue
    const dirToParent = normalize(sub(positions[parent], positions[u]))
    const rot = rotationFromUnitVectors(slots.ligandDirs[0], dirToParent)
    let orientedLigands = slots.ligandDirs.map((d) =>
      normalize(rotateVector(d, rot.axis, rot.angle)),
    )
    let orientedLps = slots.lonePairDirs.map((d) =>
      normalize(rotateVector(d, rot.axis, rot.angle)),
    )

    const parentNeighbors = (adj.get(parent) ?? []).filter((v) => v !== u)
    if (parentNeighbors.length > 0 && orientedLigands.length > 1) {
      const refDelta = sub(positions[parentNeighbors[0]], positions[parent])
      const proj = (v: Vec3): Vec3 => {
        const d = dot(v, dirToParent)
        return [
          v[0] - dirToParent[0] * d,
          v[1] - dirToParent[1] * d,
          v[2] - dirToParent[2] * d,
        ]
      }
      const pRef = proj(refDelta)
      const pChild = proj(orientedLigands[1])
      const lenRef = Math.hypot(pRef[0], pRef[1], pRef[2])
      const lenChild = Math.hypot(pChild[0], pChild[1], pChild[2])
      if (lenRef > 1e-4 && lenChild > 1e-4) {
        const uRef: Vec3 = [pRef[0] / lenRef, pRef[1] / lenRef, pRef[2] / lenRef]
        const uChild: Vec3 = [
          pChild[0] / lenChild,
          pChild[1] / lenChild,
          pChild[2] / lenChild,
        ]
        const target: Vec3 = [-uRef[0], -uRef[1], -uRef[2]]
        const cosA = Math.max(-1, Math.min(1, dot(uChild, target)))
        const crossVec: Vec3 = [
          uChild[1] * target[2] - uChild[2] * target[1],
          uChild[2] * target[0] - uChild[0] * target[2],
          uChild[0] * target[1] - uChild[1] * target[0],
        ]
        const sinA = dot(crossVec, dirToParent)
        const twist = Math.atan2(sinA, cosA)
        orientedLigands = orientedLigands.map((d) =>
          normalize(rotateVector(d, dirToParent, twist)),
        )
        orientedLps = orientedLps.map((d) =>
          normalize(rotateVector(d, dirToParent, twist)),
        )
      }
    }

    children.forEach((child, k) => {
      const dir = orientedLigands[k + 1]
      if (!dir) return
      const order = bondOrderMap.get(`${u}:${child}`) ?? 1
      const len = defaultBondLength(
        builder.atoms[u].element,
        builder.atoms[child].element,
        order,
      )
      positions[child] = [
        positions[u][0] + dir[0] * len,
        positions[u][1] + dir[1] * len,
        positions[u][2] + dir[2] * len,
      ]
      placed.add(child)
      parentOf.set(child, u)
      queue.push(child)
    })
    if (orientedLps.length) lonePairDirsByAtom[u] = orientedLps
  }

  // Keep the active center at the origin
  const [ox, oy, oz] = positions[builder.centralAtom] ?? [0, 0, 0]
  for (let i = 0; i < positions.length; i++) {
    positions[i] = [
      positions[i][0] - ox,
      positions[i][1] - oy,
      positions[i][2] - oz,
    ]
  }

  return {
    ...builder,
    atoms: builder.atoms.map((a, i) => ({
      ...a,
      position: positions[i],
      lonePairDirs: lonePairDirsByAtom[i],
    })),
  }
}

/**
 * Snap every center in the molecule to its VSEPR geometry.
 * Cyclic frameworks are kept as rings (not opened into a linear BFS tree).
 */
export function snapWholeMoleculeToVsepr(builder: BuilderState): BuilderState {
  if (builder.atoms.length < 2) return builder

  const adj = new Map<number, number[]>()
  const bondOrderMap = new Map<string, 1 | 2 | 3>()
  for (let i = 0; i < builder.atoms.length; i++) adj.set(i, [])
  for (const b of builder.bonds) {
    adj.get(b.a)?.push(b.b)
    adj.get(b.b)?.push(b.a)
    bondOrderMap.set(`${b.a}:${b.b}`, b.order)
    bondOrderMap.set(`${b.b}:${b.a}`, b.order)
  }

  const ring = findShortestHeavyCycle(builder)
  if (ring && ring.length >= 3) {
    return snapCyclicMoleculeToVsepr(builder, ring, adj, bondOrderMap)
  }

  const root = builder.centralAtom
  const positions: Vec3[] = builder.atoms.map((a) => [...a.position] as Vec3)
  positions[root] = [0, 0, 0]
  const lonePairDirsByAtom: (Vec3[] | undefined)[] = builder.atoms.map(
    () => undefined,
  )

  const placed = new Set<number>([root])
  const parentOf = new Map<number, number>()
  const queue: number[] = [root]

  while (queue.length > 0) {
    const u = queue.shift()!
    const parent = parentOf.get(u) ?? null
    const neighbors = adj.get(u) ?? []
    const children = neighbors.filter((v) => !placed.has(v))
    const lp = builder.atoms[u].lonePairs
    const sn = neighbors.length + lp
    const slots = electronDomainSlots(sn, neighbors.length, lp)
    if (!slots || slots.ligandDirs.length < neighbors.length) continue

    if (parent === null) {
      children.forEach((child, k) => {
        const dir = normalize(slots.ligandDirs[k])
        const order = bondOrderMap.get(`${u}:${child}`) ?? 1
        const len = defaultBondLength(
          builder.atoms[u].element,
          builder.atoms[child].element,
          order,
        )
        positions[child] = [
          positions[u][0] + dir[0] * len,
          positions[u][1] + dir[1] * len,
          positions[u][2] + dir[2] * len,
        ]
        placed.add(child)
        parentOf.set(child, u)
        queue.push(child)
      })
      if (slots.lonePairDirs.length > 0) {
        lonePairDirsByAtom[u] = slots.lonePairDirs.map((d) => normalize(d))
      }
      continue
    }

    const dirToParent = normalize(sub(positions[parent], positions[u]))
    const rot = rotationFromUnitVectors(slots.ligandDirs[0], dirToParent)
    let orientedLigands = slots.ligandDirs.map((d) =>
      normalize(rotateVector(d, rot.axis, rot.angle)),
    )
    let orientedLps = slots.lonePairDirs.map((d) =>
      normalize(rotateVector(d, rot.axis, rot.angle)),
    )

    const parentNeighbors = (adj.get(parent) ?? []).filter((v) => v !== u)
    if (parentNeighbors.length > 0 && orientedLigands.length > 1) {
      const refDelta = sub(positions[parentNeighbors[0]], positions[parent])
      const proj = (v: Vec3): Vec3 => {
        const d = dot(v, dirToParent)
        return [
          v[0] - dirToParent[0] * d,
          v[1] - dirToParent[1] * d,
          v[2] - dirToParent[2] * d,
        ]
      }
      const pRef = proj(refDelta)
      const pChild = proj(orientedLigands[1])
      const lenRef = Math.hypot(pRef[0], pRef[1], pRef[2])
      const lenChild = Math.hypot(pChild[0], pChild[1], pChild[2])
      if (lenRef > 1e-4 && lenChild > 1e-4) {
        const uRef: Vec3 = [pRef[0] / lenRef, pRef[1] / lenRef, pRef[2] / lenRef]
        const uChild: Vec3 = [
          pChild[0] / lenChild,
          pChild[1] / lenChild,
          pChild[2] / lenChild,
        ]
        const target: Vec3 = [-uRef[0], -uRef[1], -uRef[2]]
        const cosA = Math.max(-1, Math.min(1, dot(uChild, target)))
        const crossVec: Vec3 = [
          uChild[1] * target[2] - uChild[2] * target[1],
          uChild[2] * target[0] - uChild[0] * target[2],
          uChild[0] * target[1] - uChild[1] * target[0],
        ]
        const sinA = dot(crossVec, dirToParent)
        const twist = Math.atan2(sinA, cosA)
        orientedLigands = orientedLigands.map((d) =>
          normalize(rotateVector(d, dirToParent, twist)),
        )
        orientedLps = orientedLps.map((d) =>
          normalize(rotateVector(d, dirToParent, twist)),
        )
      }
    }

    children.forEach((child, k) => {
      const dir = orientedLigands[k + 1]
      if (!dir) return
      const order = bondOrderMap.get(`${u}:${child}`) ?? 1
      const len = defaultBondLength(
        builder.atoms[u].element,
        builder.atoms[child].element,
        order,
      )
      positions[child] = [
        positions[u][0] + dir[0] * len,
        positions[u][1] + dir[1] * len,
        positions[u][2] + dir[2] * len,
      ]
      placed.add(child)
      parentOf.set(child, u)
      queue.push(child)
    })
    if (orientedLps.length > 0) {
      lonePairDirsByAtom[u] = orientedLps
    }
  }

  return {
    ...builder,
    atoms: builder.atoms.map((a, i) => ({
      ...a,
      position: positions[i],
      lonePairDirs: lonePairDirsByAtom[i],
    })),
  }
}

/** Build a catalog-ready MoleculeDef enriched with VSEPR labels, centered at its geometric center. */
export function builderToStudyDef(builder: BuilderState): MoleculeDef {
  const raw = builderToDef(builder)
  const n = raw.atoms.length
  let cx = 0
  let cy = 0
  let cz = 0
  if (n > 0) {
    for (const a of raw.atoms) {
      cx += a.position[0]
      cy += a.position[1]
      cz += a.position[2]
    }
    cx /= n
    cy /= n
    cz /= n
  }
  const base: MoleculeDef =
    n > 0
      ? {
          ...raw,
          atoms: raw.atoms.map((a) => ({
            ...a,
            position: [
              a.position[0] - cx,
              a.position[1] - cy,
              a.position[2] - cz,
            ] as [number, number, number],
          })),
        }
      : raw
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
