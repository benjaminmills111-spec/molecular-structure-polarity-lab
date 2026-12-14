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

/** Shortest cycle through non-hydrogen atoms (C₃–C₈ rings, etc.). */
function findShortestHeavyCycle(
  atoms: ResolvedMolecule['atoms'],
  bonds: ResolvedMolecule['bonds'],
): number[] | null {
  const heavy = new Set(
    atoms.filter((a) => a.element !== 'H').map((a) => a.index),
  )
  if (heavy.size < 3) return null

  const adj = new Map<number, number[]>()
  for (const idx of heavy) adj.set(idx, [])
  const heavyBonds: { a: number; b: number }[] = []
  for (const b of bonds) {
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

/** Fit current positions into an expandable scrollable viewBox centered on the content. */
function fitPositions(pos: Map<number, Pt>): { svgW: number; svgH: number } {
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
  const pad = 34
  const spanX = Math.max(1, maxX - minX)
  const spanY = Math.max(1, maxY - minY)
  const svgW = Math.max(W, Math.ceil(spanX + pad * 2))
  const svgH = Math.max(H, Math.ceil(spanY + pad * 2))
  const midX = (minX + maxX) / 2
  const midY = (minY + maxY) / 2
  for (const [idx, p] of pos.entries()) {
    pos.set(idx, {
      x: svgW / 2 + (p.x - midX),
      y: svgH / 2 + (p.y - midY),
    })
  }
  return { svgW, svgH }
}

/**
 * Place a detected heavy-atom ring as a regular polygon, then attach remaining
 * atoms (H, side chains) radially outside the ring.
 */
function layoutCyclic(
  atoms: ResolvedMolecule['atoms'],
  bonds: ResolvedMolecule['bonds'],
  ring: number[],
  pos: Map<number, Pt>,
): void {
  const n = ring.length
  const ringR = n <= 3 ? 46 : n <= 5 ? 54 : n <= 6 ? 60 : 66
  const step = 40
  const ringSet = new Set(ring)

  for (let i = 0; i < n; i++) {
    const ang = -Math.PI / 2 + (2 * Math.PI * i) / n
    pos.set(ring[i], {
      x: Math.cos(ang) * ringR,
      y: Math.sin(ang) * ringR,
    })
  }

  const adj = new Map<number, number[]>()
  for (const a of atoms) adj.set(a.index, [])
  for (const b of bonds) {
    adj.get(b.a)?.push(b.b)
    adj.get(b.b)?.push(b.a)
  }

  const parentAngle = new Map<number, number>()
  const queue = [...ring]
  const visited = new Set(ring)
  // Seed outward angle for each ring atom (radial from origin)
  for (const idx of ring) {
    const p = pos.get(idx)!
    parentAngle.set(idx, Math.atan2(p.y, p.x))
  }

  while (queue.length) {
    const cur = queue.shift()!
    const cp = pos.get(cur)!
    const children = (adj.get(cur) ?? []).filter((nb) => !visited.has(nb))
    if (!children.length) continue

    const radial = parentAngle.get(cur) ?? Math.atan2(cp.y, cp.x)
    let childAngles: number[]
    if (ringSet.has(cur)) {
      // Substituents on the ring point outward, fanned around the radial direction
      if (children.length === 1) {
        childAngles = [radial]
      } else if (children.length === 2) {
        childAngles = [radial - deg(32), radial + deg(32)]
      } else {
        const spread = deg(Math.min(140, 40 * (children.length - 1)))
        childAngles = children.map(
          (_, i) =>
            radial - spread / 2 + (spread * i) / (children.length - 1),
        )
      }
    } else {
      const forward = radial
      if (children.length === 1) {
        childAngles = [forward]
      } else if (children.length === 2) {
        childAngles = [forward - deg(55), forward + deg(55)]
      } else {
        const spread = deg(160)
        childAngles = children.map(
          (_, i) =>
            forward - spread / 2 + (spread * i) / (children.length - 1),
        )
      }
    }

    children.forEach((child, i) => {
      visited.add(child)
      const ang = childAngles[i] ?? radial
      pos.set(child, {
        x: cp.x + Math.cos(ang) * step,
        y: cp.y + Math.sin(ang) * step,
      })
      parentAngle.set(child, ang)
      queue.push(child)
    })
  }
}

/**
 * Renders a crisp, dark-HUD 2D Lewis structure SVG for any ResolvedMolecule.
 */
export function renderLewisSvg(
  resolved: ResolvedMolecule,
  selectedAtomIndex: number | null = null,
): string {
  const { atoms, bonds, def } = resolved
  if (atoms.length === 0) {
    return `<div class="lewis-empty">Add a central atom to see its Lewis structure.</div>`
  }

  const pos = new Map<number, Pt>()
  let svgW = W
  let svgH = H
  // Pick a canonical, graph-intrinsic root (highest degree, non-H, lowest index)
  // so selecting a different active central atom never flips the 2D Lewis layout.
  const degree = new Map<number, number>()
  for (const a of atoms) degree.set(a.index, 0)
  for (const b of bonds) {
    degree.set(b.a, (degree.get(b.a) ?? 0) + 1)
    degree.set(b.b, (degree.get(b.b) ?? 0) + 1)
  }
  const centerIdx = [...atoms].sort((a, b) => {
    const degDiff = (degree.get(b.index) ?? 0) - (degree.get(a.index) ?? 0)
    if (degDiff !== 0) return degDiff
    const aH = a.element === 'H' ? 1 : 0
    const bH = b.element === 'H' ? 1 : 0
    if (aH !== bH) return aH - bH
    return a.index - b.index
  })[0].index

  const heavyCycle = findShortestHeavyCycle(atoms, bonds)

  if (atoms.length === 1) {
    pos.set(atoms[0].index, { x: CX, y: CY })
  } else if (atoms.length === 2) {
    pos.set(atoms[0].index, { x: CX - 42, y: CY })
    pos.set(atoms[1].index, { x: CX + 42, y: CY })
  } else if (heavyCycle) {
    layoutCyclic(atoms, bonds, heavyCycle, pos)
    ;({ svgW, svgH } = fitPositions(pos))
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
      const step = 54

      while (queue.length) {
        const cur = queue.shift()!
        const cp = pos.get(cur)!
        const children = (adj.get(cur) ?? []).filter((nb) => !visited.has(nb))
        if (!children.length) continue

        let childAngles: number[]
        const degOf = (idx: number) => (adj.get(idx) ?? []).length
        if (cur === centerIdx) {
          const ca = atoms.find((a) => a.index === cur)
          // Place branching/heavy neighbors along the horizontal axis first so chains extend cleanly left/right
          if (children.length <= 4) {
            const ordered = [...children].sort((a, b) => degOf(b) - degOf(a))
            children.splice(0, children.length, ...ordered)
            const axes =
              children.length === 2 && (ca?.lonePairs ?? 0) > 0
                ? [deg(0), deg(180)]
                : [deg(0), deg(180), deg(-90), deg(90)]
            childAngles = children.map((_, i) => axes[i])
          } else {
            childAngles = ligandAngles(children.length, ca?.lonePairs ?? 0)
          }
        } else {
          const back = parentAngle.get(cur) ?? Math.PI
          const forward = back + Math.PI
          if (children.length === 1) {
            childAngles = [forward]
          } else if (children.length === 2) {
            // Put a branching neighbor straight forward and a terminal neighbor perpendicular
            const hasBranch = children.some((c) => degOf(c) > 1)
            if (hasBranch) {
              const ordered = [...children].sort((a, b) => degOf(b) - degOf(a))
              children.splice(0, children.length, ...ordered)
              childAngles = [forward, forward - deg(90)]
            } else {
              childAngles = [forward - deg(60), forward + deg(60)]
            }
          } else if (children.length === 3) {
            // Classic orthogonal Lewis T-cross: put branching neighbor straight forward, terminals at ±90°
            const sorted = [...children].sort((a, b) => degOf(b) - degOf(a))
            // [terminal, branch (middle -> forward), terminal]
            const arranged = [sorted[1], sorted[0], sorted[2]]
            children.splice(0, children.length, ...arranged)
            childAngles = [forward - deg(90), forward, forward + deg(90)]
          } else {
            const spread = deg(200)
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

      ;({ svgW, svgH } = fitPositions(pos))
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
    const isSel = selectedAtomIndex !== null && atom.index === selectedAtomIndex
    if (isSel) {
      atomLabels.push(
        `<circle class="lewis-atom-ring" cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="14.5" />`,
      )
    }
    atomLabels.push(
      `<circle class="lewis-atom-bg${isSel ? ' is-selected' : ''}" cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="12.5" />`,
      `<text class="lewis-atom${isSel ? ' is-selected' : ''}" x="${p.x.toFixed(1)}" y="${p.y.toFixed(1)}" text-anchor="middle" dominant-baseline="central">${escapeXml(atom.element)}</text>`,
    )
  }

  const isScrollable = svgW > W || svgH > H
  return `
    <svg class="lewis-svg${isScrollable ? ' is-scrollable' : ''}"${isScrollable ? ` width="${svgW}" height="${svgH}" style="width:${svgW}px;height:${svgH}px"` : ''} viewBox="0 0 ${svgW} ${svgH}" role="img" aria-label="2D Lewis structure of ${escapeXml(def.formula)}">
      <g class="lewis-bonds">${bondLines.join('')}</g>
      <g class="lewis-dots">${lpDots.join('')}</g>
      <g class="lewis-atoms">${atomLabels.join('')}</g>
    </svg>
  `
}
