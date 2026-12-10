import type { Vec3 } from '../data/molecules'

/**
 * Orientation math for direct 3D molecule dragging.
 *
 * Conventions match `rotateLocal` in `interaction.ts`: a local vector is rotated
 * by X first, then Y, then Z, so the combined matrix is R = Rz · Ry · Rx.
 * Orientations are stored as Euler angles in degrees.
 */

type Mat3 = number[][]

function matMul(a: Mat3, b: Mat3): Mat3 {
  const out: Mat3 = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ]
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) {
      for (let k = 0; k < 3; k++) out[i][j] += a[i][k] * b[k][j]
    }
  }
  return out
}

function eulerToMatrix(rx: number, ry: number, rz: number): Mat3 {
  const cx = Math.cos(rx)
  const sx = Math.sin(rx)
  const cy = Math.cos(ry)
  const sy = Math.sin(ry)
  const cz = Math.cos(rz)
  const sz = Math.sin(rz)
  const Rx: Mat3 = [
    [1, 0, 0],
    [0, cx, -sx],
    [0, sx, cx],
  ]
  const Ry: Mat3 = [
    [cy, 0, sy],
    [0, 1, 0],
    [-sy, 0, cy],
  ]
  const Rz: Mat3 = [
    [cz, -sz, 0],
    [sz, cz, 0],
    [0, 0, 1],
  ]
  return matMul(Rz, matMul(Ry, Rx))
}

/** Rodrigues rotation matrix around a unit-normalized axis. */
function axisAngleMatrix(axis: Vec3, angle: number): Mat3 {
  const len = Math.hypot(axis[0], axis[1], axis[2]) || 1
  const x = axis[0] / len
  const y = axis[1] / len
  const z = axis[2] / len
  const c = Math.cos(angle)
  const s = Math.sin(angle)
  const t = 1 - c
  return [
    [t * x * x + c, t * x * y - s * z, t * x * z + s * y],
    [t * x * y + s * z, t * y * y + c, t * y * z - s * x],
    [t * x * z - s * y, t * y * z + s * x, t * z * z + c],
  ]
}

/** Inverse of eulerToMatrix (returns radians in the same X, Y, Z order). */
function matrixToEuler(m: Mat3): Vec3 {
  const sy = Math.hypot(m[0][0], m[1][0])
  const b = Math.atan2(-m[2][0], sy)
  let a: number
  let c: number
  if (sy > 1e-6) {
    a = Math.atan2(m[2][1], m[2][2])
    c = Math.atan2(m[1][0], m[0][0])
  } else {
    // Gimbal lock: fold everything into X
    a = Math.atan2(-m[1][2], m[1][1])
    c = 0
  }
  return [a, b, c]
}

const toRad = (deg: number) => (deg * Math.PI) / 180
const toDeg = (rad: number) => (rad * 180) / Math.PI
const normDeg = (deg: number) => ((deg % 360) + 360) % 360

/**
 * Apply a world-space rotation (axis + angle in radians) on top of an existing
 * orientation. Returns the new Euler orientation in degrees, each in [0, 360).
 */
export function composeOrientation(
  currentDeg: Vec3,
  axis: Vec3,
  angleRad: number,
): Vec3 {
  const current = eulerToMatrix(toRad(currentDeg[0]), toRad(currentDeg[1]), toRad(currentDeg[2]))
  const next = matMul(axisAngleMatrix(axis, angleRad), current)
  const [a, b, c] = matrixToEuler(next)
  return [normDeg(toDeg(a)), normDeg(toDeg(b)), normDeg(toDeg(c))]
}
