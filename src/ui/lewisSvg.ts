import type { ResolvedMolecule } from '../model/geometry'

interface Pt {
  x: number
  y: number
}

const W = 240
const H = 180
const CX = W / 2
const CY = H / 2

function deg(d: number): number {
  return (d * Math.PI) / 180
}

function normAngle(a: number): number {
  const twoPi = Math.PI * 2
  return ((a % twoPi) + twoPi) % twoPi
}

/** Standard 2D angles (radians, SVG y-down) for N substituents around a central atom. */
function ligandAngles(count: number, centralLonePairs: number): number[] {
  if (count === 1) return [0]
  if (count === 2) {
    // Bent molecules (e.g. H2O) angle substituents downward so lone pairs sit cleanly on top
    return centralLonePairs > 0 ? [deg(32), deg(148)] : [deg(180), 0]
  }
  if (count === 3) return [deg(-90), deg(30), deg(150)]
  if (count === 4) return [deg(-90), 0, deg(90), deg(180)]
  const out: number[] = []
  for (let i = 0; i < count; i++) {
    out.push(deg(-90) + (i * Math.PI * 2) / count)
  }
  return out
}

/** Pick open angular directions around an atom for `lpCount` lone-pair dot pairs. */
function lonePairAngles(
  atomPos: Pt,
  neighborPositions: Pt[],
  lpCount: number,
): number[] {
  if (lpCount <= 0) return []
  if (neighborPositions.length === 0) {
    const base = [deg(-90), 0, deg(90), deg(180)]
    return base.slice(0, lpCount)
  }
  if (neighborPositions.length === 1) {
    const bondAngle = Math.atan2(
      neighborPositions[0].y - atomPos.y,
      neighborPositions[0].x - atomPos.x,
    )
    const away = bondAngle + Math.PI
    if (lpCount === 1) return [away]
    if (lpCount === 2) return [away - deg(55), away + deg(55)]
    // 3 lone pairs (halogens): outer face + both perpendicular sides
    return [away, away - deg(90), away + deg(90)]
  }

  // Multiple bonds: sort bond angles and place lone pairs in the widest open gaps
  const sorted = neighborPositions
    .map((p) => normAngle(Math.atan2(p.y - atomPos.y, p.x - atomPos.x)))
    .sort((a, b) => a - b)

  const gaps: { start: number; span: number }[] = []
  for (let i = 0; i < sorted.length; i++) {
    const a = sorted[i]
    const b = i + 1 < sorted.length ? sorted[i + 1] : sorted[0] + Math.PI * 2
    gaps.push({ start: a, span: b - a })
  }
  gaps.sort((a, b) => b.span - a.span)

  const result: number[] = []
  // If the widest gap is much larger (e.g. bent H2O with 2 lone pairs on top), distribute inside it
  if (gaps[0].span >= deg(140) && lpCount >= 2) {
    for (let i = 0; i < lpCount; i++) {
      const frac = (i + 1) / (lpCount + 1)
      result.push(gaps[0].start + gaps[0].span * frac)
    }
    return result
  }

  for (let i = 0; i < lpCount; i++) {
    const g = gaps[i % gaps.length]
    result.push(g.start + g.span * 0.5)
  }
  return result
}

function escapeXml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

/**
 * Renders a crisp, dark-HUD 2D Lewis structure SVG for any ResolvedMolecule.
 */
export function renderLewisSvg(resolved: ResolvedMolecule): string {
  const { atoms, bonds, def } = resolved
  if (atoms.length === 0) {
    return `<div class="lewis-empty">Add a central atom to see its Lewis structure.</div>`
  }

  const pos = new Map<number, Pt>()
  const centerIdx =
    atoms.some((a) => a.index === def.centralAtom) ? def.centralAtom : atoms[0].index

  if (atoms.length === 1) {
    pos.set(atoms[0].index, { x: CX, y: CY })
  } else if (atoms.length === 2) {
    pos.set(atoms[0].index, { x: CX - 42, y: CY })
    pos.set(atoms[1].index, { x: CX + 42, y: CY })
  } else {
    const isMultiCenter = bonds.some((b) => b.a !== centerIdx && b.b !== centerIdx)
    if (!isMultiCenter) {
      pos.set(centerIdx, { x: CX, y: CY })
      const centerAtom = atoms.find((a) => a.index === centerIdx)!
      const others = atoms.filter((a) => a.index !== centerIdx)
      const angles = ligandAngles(others.length, centerAtom.lonePairs)
      const radius = others.length >= 5 ? 58 : 54
      others.forEach((a, i) => {
        const ang = angles[i] ?? (i * Math.PI * 2) / others.length
        pos.set(a.index, {
          x: CX + Math.cos(ang) * radius,
          y: CY + Math.sin(ang) * radius,
        })
      })
    } else {
      // Multi-center BFS tree layout from centerIdx, then auto-fit into viewBox
      const adj = new Map<number, number[]>()
      for (const a of atoms) adj.set(a.index, [])
      for (const b of bonds) {
        adj.get(b.a)?.push(b.b)
        adj.get(b.b)?.push(b.a)
      }
      pos.set(centerIdx, { x: 0, y: 0 })
      const parentAngle = new Map<number, number>()
      const queue = [centerIdx]
      const visited = new Set<number>([centerIdx])
      const step = 46

      while (queue.length) {
        const cur = queue.shift()!
        const cp = pos.get(cur)!
        const children = (adj.get(cur) ?? []).filter((nb) => !visited.has(nb))
        if (!children.length) continue

        let childAngles: number[]
        if (cur === centerIdx) {
          const ca = atoms.find((a) => a.index === cur)
          childAngles = ligandAngles(children.length, ca?.lonePairs ?? 0)
        } else {
          const back = parentAngle.get(cur) ?? Math.PI
          const forward = back + Math.PI
          if (children.length === 1) {
            childAngles = [forward]
          } else {
            const spread = Math.min(deg(210), deg(75) * (children.length - 1))
            childAngles = children.map(
              (_, i) =>
                forward - spread / 2 + (spread * i) / (children.length - 1),
            )
          }
        }

        children.forEach((child, i) => {
          visited.add(child)
          const ang = childAngles[i] ?? 0
          pos.set(child, {
            x: cp.x + Math.cos(ang) * step,
            y: cp.y + Math.sin(ang) * step,
          })
          parentAngle.set(child, ang + Math.PI)
          queue.push(child)
        })
      }

      // Fit bounding box cleanly into viewBox with padding
      let minX = Infinity
      let maxX = -Infinity
      let minY = Infinity
      let maxY = -Infinity
      for (const p of pos.values()) {
        minX = Math.min(minX, p.x)
        maxX = Math.max(maxX, p.x)
        minY = Math.min(minY, p.y)
        maxY = Math.max(maxY, p.y)
      }
      const spanX = Math.max(1, maxX - minX)
      const spanY = Math.max(1, maxY - minY)
      const scale = Math.min(1, (W - 56) / spanX, (H - 56) / spanY)
      const midX = (minX + maxX) / 2
      const midY = (minY + maxY) / 2
      for (const [idx, p] of pos.entries()) {
        pos.set(idx, {
          x: CX + (p.x - midX) * scale,
          y: CY + (p.y - midY) * scale,
        })
      }
    }
  }

  // Draw bonds
  const bondLines: string[] = []
  for (const b of bonds) {
    const pa = pos.get(b.a)
    const pb = pos.get(b.b)
    if (!pa || !pb) continue
    const dx = pb.x - pa.x
    const dy = pb.y - pa.y
    const len = Math.hypot(dx, dy) || 1
    const ux = dx / len
    const uy = dy / len
    const px = -uy
    const py = ux
    const trim = 16
    const x1 = pa.x + ux * trim
    const y1 = pa.y + uy * trim
    const x2 = pb.x - ux * trim
    const y2 = pb.y - uy * trim

    const offsets =
      b.order === 3 ? [-4.5, 0, 4.5] : b.order === 2 ? [-2.8, 2.8] : [0]
    for (const off of offsets) {
      bondLines.push(
        `<line class="lewis-bond" x1="${(x1 + px * off).toFixed(1)}" y1="${(y1 + py * off).toFixed(1)}" x2="${(x2 + px * off).toFixed(1)}" y2="${(y2 + py * off).toFixed(1)}" />`,
      )
    }
  }

  // Draw lone-pair electron dot pairs
  const lpDots: string[] = []
  for (const atom of atoms) {
    if (atom.lonePairs <= 0) continue
    const p = pos.get(atom.index)
    if (!p) continue
    const neighbors: Pt[] = []
    for (const b of bonds) {
      if (b.a === atom.index) {
        const nb = pos.get(b.b)
        if (nb) neighbors.push(nb)
      } else if (b.b === atom.index) {
        const nb = pos.get(b.a)
        if (nb) neighbors.push(nb)
      }
    }
    const dirs = lonePairAngles(p, neighbors, atom.lonePairs)
    const dotDist = 17
    const dotSep = 3.2
    for (const ang of dirs) {
      const mx = p.x + Math.cos(ang) * dotDist
      const my = p.y + Math.sin(ang) * dotDist
      const tx = -Math.sin(ang) * dotSep
      const ty = Math.cos(ang) * dotSep
      lpDots.push(
        `<circle class="lewis-dot" cx="${(mx + tx).toFixed(1)}" cy="${(my + ty).toFixed(1)}" r="2.2" />`,
        `<circle class="lewis-dot" cx="${(mx - tx).toFixed(1)}" cy="${(my - ty).toFixed(1)}" r="2.2" />`,
      )
    }
  }

  // Draw atom symbols
  const atomLabels: string[] = []
  for (const atom of atoms) {
    const p = pos.get(atom.index)
    if (!p) continue
    atomLabels.push(
      `<circle class="lewis-atom-bg" cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="12.5" />`,
      `<text class="lewis-atom" x="${p.x.toFixed(1)}" y="${p.y.toFixed(1)}" text-anchor="middle" dominant-baseline="central">${escapeXml(atom.element)}</text>`,
    )
  }

  return `
    <svg class="lewis-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="2D Lewis structure of ${escapeXml(def.formula)}">
      <g class="lewis-bonds">${bondLines.join('')}</g>
      <g class="lewis-dots">${lpDots.join('')}</g>
      <g class="lewis-atoms">${atomLabels.join('')}</g>
    </svg>
  `
}
