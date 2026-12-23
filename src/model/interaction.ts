import { ELEMENTS } from '../data/elements'
import type { Vec3 } from '../data/molecules'
import type { ResolvedMolecule } from './geometry'
import { computePolarity, partialCharges, type PolarityResult } from './polarity'

export interface WorldPlacement {
  offset: Vec3
  /** Euler angles in radians: pitch (X), yaw (Y), roll (Z) */
  rotation: Vec3
}

export interface HydrogenBond {
  /** World-space position (Å) of the donor H atom */
  hPos: Vec3
  /** World-space position (Å) of the acceptor N/O/F atom */
  acceptorPos: Vec3
  /** World-space position (Å) of the N/O/F atom bonded to the donor H */
  donorPos: Vec3
  /** Distance H···Acceptor in Å */
  distance: number
  donorElement: string
  acceptorElement: string
}

export interface InteractionResult {
  /** Induced charge shift per atom for molecule A / B */
  chargesA: number[]
  chargesB: number[]
  /**
   * Local-space polarization warp per atom (Å vector).
   * Direction = electron pile-up; magnitude = deformation strength.
   */
  cloudShiftA: Vec3[]
  cloudShiftB: Vec3[]
  polarityA: PolarityResult
  polarityB: PolarityResult
  /** Permanent (unperturbed) polarity of each partner */
  basePolarA: boolean
  basePolarB: boolean
  /** 0 far apart → 1 touching; drives the cloud warping */
  strength: number
  /** 0 → 1 estimated attraction: the forces present (size, dipoles, alignment, H-bonds) scaled by distance */
  attraction: number
  /** Plain-language attraction for the inspector */
  strengthLabel: 'None' | 'Weak' | 'Moderate' | 'Strong'
  /** Teaching label for the kind of intermolecular effect */
  interactionType: string
  /** Mean cloud lean (Å) for each molecule */
  warpA: number
  warpB: number
  closestApproach: number
  /** Detected H-bonds (H bonded to N/O/F within ~3.5 Å of a lone pair on N/O/F) */
  hydrogenBonds: HydrogenBond[]
  summary: string
  tip: string
}

/** Apply Euler XYZ rotation to a local vector (no translation). */
export function rotateLocal(local: Vec3, rotation: Vec3): Vec3 {
  let [x, y, z] = local
  const [rx, ry, rz] = rotation

  if (rx) {
    const c = Math.cos(rx)
    const s = Math.sin(rx)
    const ny = y * c - z * s
    const nz = y * s + z * c
    y = ny
    z = nz
  }
  if (ry) {
    const c = Math.cos(ry)
    const s = Math.sin(ry)
    const nx = x * c + z * s
    const nz = -x * s + z * c
    x = nx
    z = nz
  }
  if (rz) {
    const c = Math.cos(rz)
    const s = Math.sin(rz)
    const nx = x * c - y * s
    const ny = x * s + y * c
    x = nx
    y = ny
  }
  return [x, y, z]
}

/** Inverse of rotateLocal (apply −Z, −Y, −X). */
export function unrotateLocal(world: Vec3, rotation: Vec3): Vec3 {
  let [x, y, z] = world
  const [rx, ry, rz] = rotation

  if (rz) {
    const c = Math.cos(-rz)
    const s = Math.sin(-rz)
    const nx = x * c - y * s
    const ny = x * s + y * c
    x = nx
    y = ny
  }
  if (ry) {
    const c = Math.cos(-ry)
    const s = Math.sin(-ry)
    const nx = x * c + z * s
    const nz = -x * s + z * c
    x = nx
    z = nz
  }
  if (rx) {
    const c = Math.cos(-rx)
    const s = Math.sin(-rx)
    const ny = y * c - z * s
    const nz = y * s + z * c
    y = ny
    z = nz
  }
  return [x, y, z]
}

/** Rotate a local position, then translate into world space. */
export function toWorld(local: Vec3, placement: WorldPlacement): Vec3 {
  const [x, y, z] = rotateLocal(local, placement.rotation)
  return [
    x + placement.offset[0],
    y + placement.offset[1],
    z + placement.offset[2],
  ]
}

/** Inverse of toWorld: world → local. */
export function toLocal(world: Vec3, placement: WorldPlacement): Vec3 {
  const shifted: Vec3 = [
    world[0] - placement.offset[0],
    world[1] - placement.offset[1],
    world[2] - placement.offset[2],
  ]
  return unrotateLocal(shifted, placement.rotation)
}

export function moleculeExtent(resolved: ResolvedMolecule): number {
  let maxR = 0.8
  for (const atom of resolved.atoms) {
    const d = Math.hypot(...atom.position)
    maxR = Math.max(maxR, d + 0.6)
  }
  return maxR
}

/**
 * Qualitative induction / dipole–dipole teaching model.
 * Neighbor charges redistribute electron density, shift cloud centers, and tilt dipoles.
 * Response grows sharply as molecules approach.
 */
export function computeInteraction(
  molA: ResolvedMolecule,
  molB: ResolvedMolecule,
  placeA: WorldPlacement,
  placeB: WorldPlacement,
): InteractionResult {
  const baseA = partialCharges(molA)
  const baseB = partialCharges(molB)

  const worldA = molA.atoms.map((a) => toWorld(a.position, placeA))
  const worldB = molB.atoms.map((a) => toWorld(a.position, placeB))

  let closest = Infinity
  for (const pa of worldA) {
    for (const pb of worldB) {
      closest = Math.min(closest, Math.hypot(pa[0] - pb[0], pa[1] - pb[1], pa[2] - pb[2]))
    }
  }

  // Distance response across the 2.5–10 Å slider range
  // ~0 near 9–10 Å, rising smoothly toward ~1 near 2.5–3 Å
  const strength = Math.max(
    0,
    Math.min(1, (10.5 - closest) / 7.5),
  )
  // Mid-range separations should already show a clear lean
  const strengthCurve = strength * (0.55 + 0.45 * strength)

  const fieldAt = (
    pos: Vec3,
    neighborWorld: Vec3[],
    neighborCharges: number[],
  ): Vec3 => {
    let fx = 0
    let fy = 0
    let fz = 0
    for (let j = 0; j < neighborWorld.length; j++) {
      const q = neighborCharges[j]
      const dx = pos[0] - neighborWorld[j][0]
      const dy = pos[1] - neighborWorld[j][1]
      const dz = pos[2] - neighborWorld[j][2]
      const r2 = dx * dx + dy * dy + dz * dz + 0.4
      const w = q / r2
      fx += w * dx
      fy += w * dy
      fz += w * dz
    }
    return [fx, fy, fz]
  }

  const induceCharges = (
    targetWorld: Vec3[],
    neighborWorld: Vec3[],
    neighborCharges: number[],
  ): number[] => {
    return targetWorld.map((pos) => {
      let scalar = 0
      for (let j = 0; j < neighborWorld.length; j++) {
        const q = neighborCharges[j]
        const dx = pos[0] - neighborWorld[j][0]
        const dy = pos[1] - neighborWorld[j][1]
        const dz = pos[2] - neighborWorld[j][2]
        const r2 = dx * dx + dy * dy + dz * dz + 0.35
        // Positive neighbor attracts electrons → more δ− here
        scalar += q / r2
      }
      return Math.max(-1.1, Math.min(1.1, scalar * 1.85 * strengthCurve))
    })
  }

  /**
   * Polarization axis for density warping (not a rigid translation).
   * Electrons pile up opposite E (toward neighboring δ+).
   */
  const cloudWarpsLocal = (
    targetWorld: Vec3[],
    neighborWorld: Vec3[],
    neighborCharges: number[],
    placement: WorldPlacement,
    polarizability = 1,
  ): Vec3[] => {
    // Teaching amplitude: obvious pear lean, still short of cartoon stretch.
    // `polarizability` is this molecule's own, so a big cloud (Cl₂, SF₆) leans
    // more than a small one (H₂) under the same neighbor.
    const maxWarp = 1.05 * strengthCurve * polarizability
    return targetWorld.map((pos) => {
      let [fx, fy, fz] = fieldAt(pos, neighborWorld, neighborCharges)
      let flen = Math.hypot(fx, fy, fz)

      // Neutral neighbors: London dispersion — density leans toward closest atom
      if (flen < 1e-5 && strengthCurve > 0.03) {
        let bx = 0
        let by = 0
        let bz = 0
        let best = Infinity
        for (const pb of neighborWorld) {
          const dx = pb[0] - pos[0]
          const dy = pb[1] - pos[1]
          const dz = pb[2] - pos[2]
          const d = Math.hypot(dx, dy, dz)
          if (d < best) {
            best = d
            bx = dx
            by = dy
            bz = dz
          }
        }
        const blen = Math.hypot(bx, by, bz) || 1
        // Fake E pointing away from neighbor so −E (electron pile-up) faces it
        fx = -bx / blen
        fy = -by / blen
        fz = -bz / blen
        flen = 1
      }

      if (flen < 1e-8 || maxWarp < 0.004) return [0, 0, 0] as Vec3
      // Saturate so a strong field polarizes fully without a runaway stretch
      const response = flen / (flen + 0.28)
      const amp = maxWarp * (0.42 + 0.58 * response)
      const worldPolar: Vec3 = [
        (-fx / flen) * amp,
        (-fy / flen) * amp,
        (-fz / flen) * amp,
      ]
      return unrotateLocal(worldPolar, placement.rotation)
    })
  }

  const polarA = cloudPolarizability(molA)
  const polarB = cloudPolarizability(molB)

  const indA = induceCharges(worldA, worldB, baseB).map((q) => q * polarA)
  const indB = induceCharges(worldB, worldA, baseA).map((q) => q * polarB)

  const chargesA = baseA.map((q, i) => q + indA[i])
  const chargesB = baseB.map((q, i) => q + indB[i])

  // Warp from post-induction charges so neutrals can polarize back
  const cloudShiftA = cloudWarpsLocal(
    worldA,
    worldB,
    chargesB,
    placeA,
    polarA,
  )
  const cloudShiftB = cloudWarpsLocal(
    worldB,
    worldA,
    chargesA,
    placeB,
    polarB,
  )

  const basePolA = computePolarity(molA)
  const basePolB = computePolarity(molB)
  const polarityA = inducePolarity(
    molA,
    placeA,
    basePolA,
    worldA,
    worldB,
    baseB,
    strengthCurve * polarA,
  )
  const polarityB = inducePolarity(
    molB,
    placeB,
    basePolB,
    worldB,
    worldA,
    baseA,
    strengthCurve * polarB,
  )

  const meanWarp = (shifts: Vec3[]) => {
    if (!shifts.length) return 0
    const sum = shifts.reduce((acc, v) => acc + Math.hypot(v[0], v[1], v[2]), 0)
    return Math.round((sum / shifts.length) * 100) / 100
  }
  const warpA = meanWarp(cloudShiftA)
  const warpB = meanWarp(cloudShiftB)

  const hydrogenBonds = detectHydrogenBonds(molA, worldA, molB, worldB)
  const axis = intermolecularAxis(placeA, placeB)

  const attractionK =
    contactAttraction(
      molA,
      molB,
      basePolA,
      basePolB,
      placeA,
      placeB,
      axis,
      hydrogenBonds,
    ) * strengthCurve
  const strengthLabel: InteractionResult['strengthLabel'] =
    attractionK < ATTRACTION_NONE
      ? 'None'
      : attractionK < ATTRACTION_MODERATE
        ? 'Weak'
        : attractionK < ATTRACTION_STRONG
          ? 'Moderate'
          : 'Strong'

  let interactionType: string
  if (hydrogenBonds.length > 0) {
    interactionType = 'Hydrogen bonding'
  } else if (basePolA.isPolar && basePolB.isPolar) {
    interactionType = 'Dipole–dipole'
  } else if (basePolA.isPolar || basePolB.isPolar) {
    interactionType = 'Induced dipole'
  } else {
    interactionType = 'London dispersion'
  }

  let summary: string
  const tip = ''
  if (strengthCurve < 0.08) {
    summary = 'Far apart — little cloud warping yet.'
  } else if (strengthCurve < 0.28) {
    summary = 'Weak induction — clouds begin to lean.'
  } else if (strengthCurve < 0.55) {
    summary = 'Clear induction — density piles up toward δ+.'
  } else {
    summary = 'Strong induction — clouds squash and stretch.'
  }

  return {
    chargesA,
    chargesB,
    cloudShiftA,
    cloudShiftB,
    polarityA,
    polarityB,
    basePolarA: basePolA.isPolar,
    basePolarB: basePolB.isPolar,
    strength: strengthCurve,
    attraction: Math.min(1, attractionK / ATTRACTION_FULL),
    strengthLabel,
    interactionType,
    warpA,
    warpB,
    closestApproach: Math.round(closest * 100) / 100,
    hydrogenBonds,
    summary,
    tip,
  }
}

/*
 * Pair attraction at contact, in rough boiling-point kelvin so like pairs rank
 * as the real substances do: H₂ ≈ 27, CH₄ ≈ 72, Cl₂ ≈ 150, HCl ≈ 200,
 * NH₃ ≈ 260, H₂O ≈ 350.
 */
const DISPERSION_K = 18
const DIPOLE_K = 42
const INDUCTION_K = 3.5
const HBOND_K = 140
const ATTRACTION_NONE = 20
const ATTRACTION_MODERATE = 120
const ATTRACTION_STRONG = 250
const ATTRACTION_FULL = 450

/**
 * Gas-phase dipole moments (debye) for the built-in molecules. The app's own
 * net-dipole number is a teaching scale, and it ranks NH₃ below HCl, so the
 * attraction estimate uses the measured values instead.
 */
const DIPOLE_DEBYE: Record<string, number> = {
  h2: 0,
  cl2: 0,
  o2: 0,
  co2: 0,
  becl2: 0,
  bf3: 0,
  ch4: 0,
  pcl5: 0,
  sf6: 0,
  hcl: 1.08,
  hf: 1.82,
  nh3: 1.47,
  h2o: 1.85,
  ch3cl: 1.87,
}

/** Dipole used for attraction, in debye. Custom builds scale the teaching dipole onto that range. */
function dipoleDebye(mol: ResolvedMolecule, pol: PolarityResult): number {
  if (!pol.isPolar) return 0
  const known = DIPOLE_DEBYE[mol.def.id]
  if (known !== undefined) return known
  return pol.netMagnitude * 1.7
}

function electronCount(mol: ResolvedMolecule): number {
  return mol.atoms.reduce((n, a) => n + (ELEMENTS[a.element]?.atomicNumber ?? 0), 0)
}

/**
 * How readily this molecule's cloud distorts, relative to H₂O (10 electrons = 1).
 * Grows slowly with electron count: H₂ ≈ 0.6, Cl₂ ≈ 1.4, SF₆ ≈ 1.8.
 */
function cloudPolarizability(mol: ResolvedMolecule): number {
  const n = Math.max(1, electronCount(mol))
  return Math.min(1.9, Math.max(0.55, (n / 10) ** 0.35))
}

/**
 * London dispersion grows with electron count (polarizability); dipole–dipole
 * with both net dipoles and how those dipoles line up; induction when only one
 * partner is polar and its dipole points toward the neighbor; plus a
 * hydrogen-bond bonus when H points at a nearby lone pair.
 */
function contactAttraction(
  molA: ResolvedMolecule,
  molB: ResolvedMolecule,
  polA: PolarityResult,
  polB: PolarityResult,
  placeA: WorldPlacement,
  placeB: WorldPlacement,
  axis: Vec3,
  hydrogenBonds: HydrogenBond[],
): number {
  const nA = electronCount(molA)
  const nB = electronCount(molB)
  const muA = dipoleDebye(molA, polA)
  const muB = dipoleDebye(molB, polB)
  let k = DISPERSION_K * (nA * nB) ** 0.3
  const hbondQuality = hydrogenBonds.length ? bestHydrogenBondQuality(hydrogenBonds) : 0
  if (muA > 0 && muB > 0) {
    // A well-aimed H···lone-pair contact is already a favorable polar alignment,
    // even when the net dipoles are not head-to-tail.
    const align = Math.max(
      dipoleAlignment(polA, placeA, polB, placeB, axis),
      hbondQuality,
    )
    k += DIPOLE_K * muA * muB * align
  } else {
    const induction = INDUCTION_K * (muA ** 2 * nB ** 0.6 + muB ** 2 * nA ** 0.6)
    const polar = muA > 0 ? { pol: polA, place: placeA } : { pol: polB, place: placeB }
    k += induction * inducedAlignment(polar.pol, polar.place, axis, muA > 0)
  }
  if (hydrogenBonds.length) k += HBOND_K * hbondQuality
  return k
}

/** Unit vector from molecule A toward molecule B. Falls back to +X if they overlap. */
function intermolecularAxis(placeA: WorldPlacement, placeB: WorldPlacement): Vec3 {
  const dx = placeB.offset[0] - placeA.offset[0]
  const dy = placeB.offset[1] - placeA.offset[1]
  const dz = placeB.offset[2] - placeA.offset[2]
  const len = Math.hypot(dx, dy, dz)
  if (len < 1e-6) return [1, 0, 0]
  return [dx / len, dy / len, dz / len]
}

function worldDipole(pol: PolarityResult, place: WorldPlacement): Vec3 | null {
  const world = rotateLocal(pol.netDipole, place.rotation)
  const len = Math.hypot(world[0], world[1], world[2])
  if (len < 1e-6) return null
  return [world[0] / len, world[1] / len, world[2] / len]
}

function dot3(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

/**
 * Modest orientation factor for dipole–dipole attraction. Head-to-tail
 * alignment keeps the full dipole term; a poor alignment keeps most of it.
 * Uses the teaching dipole direction (δ+ toward δ−); flipping both ends
 * leaves the angle factor unchanged.
 */
function dipoleAlignment(
  polA: PolarityResult,
  placeA: WorldPlacement,
  polB: PolarityResult,
  placeB: WorldPlacement,
  axis: Vec3,
): number {
  const uA = worldDipole(polA, placeA)
  const uB = worldDipole(polB, placeB)
  if (!uA || !uB) return 1
  const keesom = dot3(uA, uB) - 3 * dot3(uA, axis) * dot3(uB, axis)
  const favor = Math.max(0, Math.min(1, (2 - keesom) / 4))
  return 0.72 + 0.28 * favor
}

/**
 * A permanent dipole induces a stronger attraction when its axis points at the
 * neighbor than when it lies sideways. (1 + 3 cos²θ) ranges from 1 to 4.
 */
function inducedAlignment(
  pol: PolarityResult,
  place: WorldPlacement,
  axisFromAToB: Vec3,
  polarIsA: boolean,
): number {
  const dipole = worldDipole(pol, place)
  if (!dipole) return 1
  const axis: Vec3 = polarIsA
    ? axisFromAToB
    : [-axisFromAToB[0], -axisFromAToB[1], -axisFromAToB[2]]
  const cos = dot3(dipole, axis)
  const axial = (1 + 3 * cos * cos) / 4
  return 0.84 + 0.16 * axial
}

/** Closer, straighter H···acceptor contacts count for more of the hydrogen-bond bonus. */
function bestHydrogenBondQuality(bonds: HydrogenBond[]): number {
  let best = 0
  for (const bond of bonds) {
    const dist =
      bond.distance <= 2.6
        ? 1
        : Math.max(0, Math.min(1, (HBOND_MAX_DIST - bond.distance) / (HBOND_MAX_DIST - 2.6)))
    const hx = bond.donorPos[0] - bond.hPos[0]
    const hy = bond.donorPos[1] - bond.hPos[1]
    const hz = bond.donorPos[2] - bond.hPos[2]
    const ax = bond.acceptorPos[0] - bond.hPos[0]
    const ay = bond.acceptorPos[1] - bond.hPos[1]
    const az = bond.acceptorPos[2] - bond.hPos[2]
    const hLen = Math.hypot(hx, hy, hz) || 1
    const aLen = Math.hypot(ax, ay, az) || 1
    const cos = (hx * ax + hy * ay + hz * az) / (hLen * aLen)
    // 180° is linear (cos = −1). Fade out below about 110°.
    const angle = Math.max(0, Math.min(1, (-cos - 0.35) / 0.65))
    best = Math.max(best, dist * angle)
  }
  // A detected hydrogen bond keeps most of its bonus; a closer, straighter
  // contact adds the rest.
  return 0.72 + 0.28 * best
}

const HBOND_ELEMENTS = new Set(['N', 'O', 'F'])
const HBOND_MAX_DIST = 3.5

/**
 * Detects hydrogen bonds between two molecules: an H atom covalently bonded to
 * N, O, or F approaching a lone-pair-bearing N, O, or F on the partner within ~3.5 Å.
 */
function detectHydrogenBonds(
  molA: ResolvedMolecule,
  worldA: Vec3[],
  molB: ResolvedMolecule,
  worldB: Vec3[],
): HydrogenBond[] {
  const found: HydrogenBond[] = []

  const scan = (
    donorMol: ResolvedMolecule,
    donorWorld: Vec3[],
    accMol: ResolvedMolecule,
    accWorld: Vec3[],
  ) => {
    for (let i = 0; i < donorMol.atoms.length; i++) {
      const hAtom = donorMol.atoms[i]
      if (hAtom.element !== 'H') continue
      // Find the heavy atom covalently bonded to this H
      let donorEl: string | null = null
      let donorIndex = -1
      for (const b of donorMol.bonds) {
        const other = b.a === hAtom.index ? b.b : b.b === hAtom.index ? b.a : -1
        if (other >= 0) {
          const el = donorMol.atoms[other]?.element
          if (el && HBOND_ELEMENTS.has(el)) {
            donorEl = el
            donorIndex = other
            break
          }
        }
      }
      if (!donorEl || donorIndex < 0) continue

      const hp = donorWorld[i]
      for (let j = 0; j < accMol.atoms.length; j++) {
        const acc = accMol.atoms[j]
        if (!HBOND_ELEMENTS.has(acc.element) || acc.lonePairs <= 0) continue
        const ap = accWorld[j]
        const d = Math.hypot(hp[0] - ap[0], hp[1] - ap[1], hp[2] - ap[2])
        if (d <= HBOND_MAX_DIST) {
          found.push({
            hPos: hp,
            acceptorPos: ap,
            donorPos: donorWorld[donorIndex],
            distance: Math.round(d * 100) / 100,
            donorElement: donorEl,
            acceptorElement: acc.element,
          })
        }
      }
    }
  }

  scan(molA, worldA, molB, worldB)
  scan(molB, worldB, molA, worldA)
  found.sort((a, b) => a.distance - b.distance)
  return found
}

function inducePolarity(
  mol: ResolvedMolecule,
  placement: WorldPlacement,
  base: PolarityResult,
  myWorld: Vec3[],
  neighborWorld: Vec3[],
  neighborCharges: number[],
  strength: number,
): PolarityResult {
  const center = myWorld[mol.def.centralAtom] ?? average(myWorld)
  let fx = 0
  let fy = 0
  let fz = 0
  for (let j = 0; j < neighborWorld.length; j++) {
    const q = neighborCharges[j]
    const dx = center[0] - neighborWorld[j][0]
    const dy = center[1] - neighborWorld[j][1]
    const dz = center[2] - neighborWorld[j][2]
    const r2 = dx * dx + dy * dy + dz * dz + 0.5
    const w = q / r2
    fx += w * dx
    fy += w * dy
    fz += w * dz
  }

  const flen = Math.hypot(fx, fy, fz) || 1
  const inducedScale = 0.9 * strength
  const induced: Vec3 = [
    (-fx / flen) * inducedScale,
    (-fy / flen) * inducedScale,
    (-fz / flen) * inducedScale,
  ]

  // Permanent dipole follows the molecule; induced part is already world-space.
  const permanentWorld = rotateLocal(base.netDipole, placement.rotation)
  const worldNet: Vec3 = [
    permanentWorld[0] + induced[0],
    permanentWorld[1] + induced[1],
    permanentWorld[2] + induced[2],
  ]

  const bondDipoles = base.bondDipoles.map((d) => {
    const bondWorld = rotateLocal(d.vector, placement.rotation)
    return {
      ...d,
      vector: [
        bondWorld[0] + induced[0] * 0.4,
        bondWorld[1] + induced[1] * 0.4,
        bondWorld[2] + induced[2] * 0.4,
      ] as Vec3,
    }
  })

  const netMagnitude = Math.hypot(...worldNet)
  return {
    ...base,
    bondDipoles,
    netDipole: worldNet,
    netMagnitude,
    isPolar: netMagnitude > 0.25 || base.isPolar,
    verdict:
      strength > 0.15
        ? `${base.verdict} Nearby charges are also inducing a temporary dipole shift.`
        : base.verdict,
  }
}

function average(points: Vec3[]): Vec3 {
  if (!points.length) return [0, 0, 0]
  let x = 0
  let y = 0
  let z = 0
  for (const p of points) {
    x += p[0]
    y += p[1]
    z += p[2]
  }
  const n = points.length
  return [x / n, y / n, z / n]
}
