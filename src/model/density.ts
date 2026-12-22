import type { Vec3 } from '../data/molecules'
import { ELEMENTS } from '../data/elements'
import type { ResolvedMolecule } from './geometry'
import { partialCharges } from './polarity'

/**
 * Qualitative electron-density / electrostatic-potential model for teaching.
 * Not a quantum-chemistry calculation — labeled as a model in the UI.
 */

export interface DensitySample {
  position: Vec3
  /** More negative / higher magnitude = denser electron-rich cloud (red) */
  potential: number
}

export function atomChargeColors(
  resolved: ResolvedMolecule,
  chargeOverride?: number[],
): { r: number; g: number; b: number }[] {
  const charges = chargeOverride ?? partialCharges(resolved)
  const maxAbs = Math.max(0.15, ...charges.map((c) => Math.abs(c)))

  return charges.map((q) => {
    const t = Math.max(-1, Math.min(1, q / maxAbs))
    // t > 0 → δ+ → blue; t < 0 → δ− → red
    if (t >= 0) {
      return {
        r: Math.round(240 - t * 160),
        g: Math.round(240 - t * 160),
        b: Math.round(240 + t * 15),
      }
    }
    const u = -t
    return {
      r: Math.round(240 + u * 15),
      g: Math.round(240 - u * 160),
      b: Math.round(240 - u * 160),
    }
  })
}

/** Soft ESP palette — smooth red↔blue without hard posterized bands. */
export function potentialToColor(t: number): { r: number; g: number; b: number } {
  const x = Math.max(-1, Math.min(1, t))
  if (x < 0) {
    const u = -x
    return {
      r: Math.round(225 + u * 25),
      g: Math.round(175 - u * 115),
      b: Math.round(170 - u * 95),
    }
  }
  if (x > 0) {
    return {
      r: Math.round(175 - x * 105),
      g: Math.round(185 - x * 75),
      b: Math.round(220 + x * 30),
    }
  }
  return { r: 210, g: 210, b: 218 }
}

/**
 * Build a soft ESP-style surface for the polarity map.
 * Samples several shells around each atom and blends potential from all nuclei.
 */
export interface NeighborFieldSource {
  /** Positions in the same coordinate frame as sample positions */
  positions: Vec3[]
  charges: number[]
}

/**
 * Induced-polarization warp of a local offset from a nucleus.
 * `polar` points toward electron pile-up (opposite E); |polar| ≈ warp amplitude (Å).
 * Density stretches on the polar side and compresses on the far side — not a rigid slide.
 */
export function warpLocalOffset(
  offset: Vec3,
  polar: Vec3,
  radius: number,
): Vec3 {
  const pLen = Math.hypot(polar[0], polar[1], polar[2])
  if (pLen < 1e-5) return offset
  const px = polar[0] / pLen
  const py = polar[1] / pLen
  const pz = polar[2] / pLen
  // 0 far / unpolarized → 1 fully shifted. ~0.9 Å is the old full look;
  // more polarizable clouds can go a little past that.
  const u = Math.min(1.35, pLen / 0.9)
  const ox = offset[0]
  const oy = offset[1]
  const oz = offset[2]
  const r = Math.hypot(ox, oy, oz) + 1e-8
  const cosT = (ox * px + oy * py + oz * pz) / r
  // Clear teaching pear: bulge toward pile-up, thin the far side
  const pear = cosT > 0 ? u * 0.52 * cosT * cosT : 0
  // Keep the far side from collapsing when a large cloud warps past the old cap.
  const radialScale = Math.max(0.28, 1 + u * 0.72 * cosT + pear)
  // Valence density slides with the field; core (small r) moves less
  const shell = 1 - Math.exp(-(r * r) / (radius * radius * 0.28 + 1e-6))
  const pull = u * radius * 0.55 * (0.18 + 0.82 * shell)
  return [
    ox * radialScale + px * pull,
    oy * radialScale + py * pull,
    oz * radialScale + pz * pull,
  ]
}

function samplePotentialAt(
  px: number,
  py: number,
  pz: number,
  resolved: ResolvedMolecule,
  charges: number[],
  maxAbs: number,
  neighbors?: NeighborFieldSource[],
): number {
  let pot = 0
  let weightSum = 0
  for (const other of resolved.atoms) {
    const dx = px - other.position[0]
    const dy = py - other.position[1]
    const dz = pz - other.position[2]
    const d = Math.hypot(dx, dy, dz) + 0.18
    const w = 1 / (d * d)
    pot += (charges[other.index] / maxAbs) * w
    weightSum += w
  }
  if (neighbors) {
    for (const nbr of neighbors) {
      for (let j = 0; j < nbr.positions.length; j++) {
        const dx = px - nbr.positions[j][0]
        const dy = py - nbr.positions[j][1]
        const dz = pz - nbr.positions[j][2]
        const d = Math.hypot(dx, dy, dz) + 0.18
        const w = 1 / (d * d)
        pot += (nbr.charges[j] / maxAbs) * w
        weightSum += w
      }
    }
  }
  return pot / (weightSum || 1)
}

/**
 * Soft volumetric ESP field — gaussian fill around each atom (no hard shells).
 * Optional `cloudWarps` anisotropically deform density toward induced polar axes.
 */
export function buildPolaritySurface(
  resolved: ResolvedMolecule,
  samplesPerAtom = 220,
  chargeOverride?: number[],
  cloudWarps?: Vec3[],
  neighbors?: NeighborFieldSource[],
): DensitySample[] {
  const charges = chargeOverride ?? partialCharges(resolved)
  const maxAbs = Math.max(
    0.2,
    ...charges.map((c) => Math.abs(c)),
    ...(neighbors?.flatMap((n) => n.charges.map((c) => Math.abs(c))) ?? []),
  )
  const samples: DensitySample[] = []

  for (const atom of resolved.atoms) {
    const info = ELEMENTS[atom.element]
    const baseRadius = (info?.vanDerWaals ?? 1.5) * 1.05
    const warp = cloudWarps?.[atom.index] ?? ([0, 0, 0] as Vec3)
    const cx = atom.position[0]
    const cy = atom.position[1]
    const cz = atom.position[2]
    const seed = atom.index * 7919 + atom.element.charCodeAt(0) * 131

    for (let i = 0; i < samplesPerAtom; i++) {
      const u1 = Math.max(1e-6, hash01(seed + i * 3))
      const u2 = hash01(seed + i * 3 + 1)
      const u3 = hash01(seed + i * 3 + 2)
      const gauss = Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2)
      const radial = Math.min(baseRadius * 1.15, Math.abs(gauss) * baseRadius * 0.55)

      const z = u3 * 2 - 1
      const rAtY = Math.sqrt(Math.max(0, 1 - z * z))
      const theta = 2 * Math.PI * hash01(seed + i * 5 + 11)

      const offset = warpLocalOffset(
        [Math.cos(theta) * rAtY * radial, z * radial, Math.sin(theta) * rAtY * radial],
        warp,
        baseRadius,
      )
      const px = cx + offset[0]
      const py = cy + offset[1]
      const pz = cz + offset[2]

      samples.push({
        position: [px, py, pz],
        potential: samplePotentialAt(
          px,
          py,
          pz,
          resolved,
          charges,
          maxAbs,
          neighbors,
        ),
      })
    }
  }

  return samples
}

/** Approximate electron-cloud radii per atom for translucent shells. */
export function cloudRadii(
  resolved: ResolvedMolecule,
  chargeOverride?: number[],
): number[] {
  const charges = chargeOverride ?? partialCharges(resolved)
  return resolved.atoms.map((atom, i) => {
    const base = (ELEMENTS[atom.element]?.vanDerWaals ?? 1.4) * 0.92
    // Inflate electron-rich atoms; shrink electron-poor ones slightly
    const q = charges[i]
    return base * (1 - Math.max(-0.28, Math.min(0.2, q * 0.3)))
  })
}

/** Deterministic 0–1 hash for stable particle placement. */
function hash01(n: number): number {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453
  return x - Math.floor(x)
}

/**
 * Soft volumetric samples with gaussian-like radial density
 * (denser near the nucleus, fading at the edge — orbital-style).
 */
export function buildElectronCloudSamples(
  resolved: ResolvedMolecule,
  samplesPerAtom = 520,
  chargeOverride?: number[],
  cloudWarps?: Vec3[],
): DensitySample[] {
  const charges = chargeOverride ?? partialCharges(resolved)
  const maxAbs = Math.max(0.2, ...charges.map((c) => Math.abs(c)))
  const radii = cloudRadii(resolved, charges)
  const samples: DensitySample[] = []

  for (const atom of resolved.atoms) {
    const radius = radii[atom.index] * 1.08
    const charge = charges[atom.index] / maxAbs
    const seed = atom.index * 10007 + atom.element.charCodeAt(0) * 97
    const warp = cloudWarps?.[atom.index] ?? ([0, 0, 0] as Vec3)
    const cx = atom.position[0]
    const cy = atom.position[1]
    const cz = atom.position[2]

    for (let i = 0; i < samplesPerAtom; i++) {
      const u1 = Math.max(1e-6, hash01(seed + i * 3))
      const u2 = hash01(seed + i * 3 + 1)
      const u3 = hash01(seed + i * 3 + 2)
      const gauss = Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2)
      const radial = Math.min(radius * 1.2, Math.abs(gauss) * radius * 0.48)

      const z = u3 * 2 - 1
      const rAtY = Math.sqrt(Math.max(0, 1 - z * z))
      const theta = 2 * Math.PI * hash01(seed + i * 5 + 9)

      const offset = warpLocalOffset(
        [Math.cos(theta) * rAtY * radial, z * radial, Math.sin(theta) * rAtY * radial],
        warp,
        radius,
      )
      const px = cx + offset[0]
      const py = cy + offset[1]
      const pz = cz + offset[2]

      const depth = Math.exp(-(radial * radial) / (radius * radius * 0.45))
      // Pile-up side is denser electron-rich haze (all clouds stay red-family)
      const wLen = Math.hypot(warp[0], warp[1], warp[2])
      const polarU = Math.min(1, wLen / 0.9)
      let richness = Math.max(0.15, depth * 0.85 - Math.min(0, charge) * 0.35)
      if (polarU > 0.02 && wLen > 1e-5) {
        const along =
          (offset[0] * warp[0] + offset[1] * warp[1] + offset[2] * warp[2]) /
          (wLen * radius)
        richness += polarU * 0.75 * Math.max(0, along)
      }
      samples.push({
        position: [px, py, pz],
        potential: -Math.min(1, richness),
      })
    }
  }

  return samples
}

/**
 * Teaching-friendly electron-cloud tint (warm rose → coral).
 * Higher richness (more negative potential) → clearer, warmer red.
 */
export function cloudParticleColor(potential: number): {
  r: number
  g: number
  b: number
} {
  const u = Math.max(0, Math.min(1, -potential))
  return {
    r: Math.round(232 + u * 18),
    g: Math.round(118 - u * 48),
    b: Math.round(108 - u * 42),
  }
}
