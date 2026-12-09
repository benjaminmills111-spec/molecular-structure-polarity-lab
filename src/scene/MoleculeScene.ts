import * as THREE from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { CSS2DRenderer, CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js'
import { ELEMENTS } from '../data/elements'
import type { ResolvedMolecule } from '../model/geometry'
import { midpoint } from '../model/geometry'
import {
  atomChargeColors,
  buildElectronCloudSamples,
  cloudParticleColor,
  cloudRadii,
} from '../model/density'
import {
  rotateLocal,
  toWorld,
  type InteractionResult,
  type WorldPlacement,
} from '../model/interaction'
import { type PolarityResult } from '../model/polarity'
import type { LabState, Representation } from '../model/types'
import type { Vec3 } from '../data/molecules'

export interface SceneMolecule {
  resolved: ResolvedMolecule
  placement: WorldPlacement
  charges: number[]
  /** Local-space polarization warp (direction = e− pile-up, |v| = strength Å) */
  cloudShift: Vec3[]
  polarity: PolarityResult
  /** Show angle / bond-length labels (usually molecule A only) */
  showMeasures: boolean
  /** Allow click-to-select atoms on this molecule */
  selectable: boolean
  /** Side tag for selection in Induced Dipole mode */
  side: 'A' | 'B'
  labelPrefix?: string
}

const SCALE = 1.35

/** Soft radial sprite — gaussian fade that hits zero before the square edge. */
function createSoftParticleTexture(): THREE.CanvasTexture {
  const size = 128
  const canvas = document.createElement('canvas')
  canvas.width = size
  canvas.height = size
  const ctx = canvas.getContext('2d')!
  const cx = size / 2
  const img = ctx.createImageData(size, size)
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = (x + 0.5 - cx) / cx
      const dy = (y + 0.5 - cx) / cx
      const r = Math.hypot(dx, dy)
      const i = (y * size + x) * 4
      img.data[i] = 255
      img.data[i + 1] = 255
      img.data[i + 2] = 255
      // Hard-zero past ~0.92 so additive stacks never form a square halo
      if (r >= 0.92) {
        img.data[i + 3] = 0
        continue
      }
      const rn = r / 0.92
      const a =
        Math.exp(-rn * rn * 4.5) * 0.95 + Math.exp(-rn * rn * 1.1) * 0.28
      // Smooth window to guarantee edge = 0
      const window = (1 - rn * rn) * (1 - rn * rn)
      img.data[i + 3] = Math.min(255, Math.round(a * window * 255))
    }
  }
  ctx.putImageData(img, 0, 0)
  const texture = new THREE.CanvasTexture(canvas)
  texture.needsUpdate = true
  texture.premultiplyAlpha = false
  return texture
}

export class MoleculeScene {
  readonly renderer: THREE.WebGLRenderer
  readonly labelRenderer: CSS2DRenderer
  readonly camera: THREE.PerspectiveCamera
  readonly controls: OrbitControls
  private readonly scene = new THREE.Scene()
  private readonly root = new THREE.Group()
  private readonly atomMeshes: THREE.Mesh[] = []
  private readonly raycaster = new THREE.Raycaster()
  private readonly pointer = new THREE.Vector2()
  private readonly softParticleTexture: THREE.CanvasTexture
  private container: HTMLElement
  private animId = 0
  private disposed = false

  onAtomClick: ((side: 'A' | 'B', index: number) => void) | null = null
  onAtomDeselect: (() => void) | null = null
  onBondClick: ((index: number) => void) | null = null
  /** Empty-space click (Å, molecule frame). Used by Molecule Builder. */
  onEmptyClick: ((position: Vec3) => void) | null = null
  /** Drag atom in builder move tool (Å). */
  onAtomDrag: ((index: number, position: Vec3) => void) | null = null
  /** Fired when an atom drag ends (refresh inspector). */
  onAtomDragEnd: (() => void) | null = null
  /** When true, empty clicks place / tools run; orbit still works on drag. */
  builderActive = false

  constructor(container: HTMLElement) {
    this.softParticleTexture = createSoftParticleTexture()
    this.container = container
    this.scene.background = new THREE.Color(0xe8f0ee)

    const w = container.clientWidth || 640
    const h = container.clientHeight || 480

    this.camera = new THREE.PerspectiveCamera(42, w / h, 0.1, 100)
    this.camera.position.set(0, 1.8, 7)

    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false })
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
    this.renderer.setSize(w, h)
    this.renderer.domElement.className = 'lab-canvas'
    container.appendChild(this.renderer.domElement)

    this.labelRenderer = new CSS2DRenderer()
    this.labelRenderer.setSize(w, h)
    this.labelRenderer.domElement.className = 'lab-labels'
    this.labelRenderer.domElement.style.position = 'absolute'
    this.labelRenderer.domElement.style.inset = '0'
    this.labelRenderer.domElement.style.pointerEvents = 'none'
    container.appendChild(this.labelRenderer.domElement)

    this.controls = new OrbitControls(this.camera, this.renderer.domElement)
    this.controls.enableDamping = true
    this.controls.dampingFactor = 0.08
    this.controls.minDistance = 2.5
    this.controls.maxDistance = 18
    this.controls.target.set(0, 0, 0)

    const ambient = new THREE.AmbientLight(0xffffff, 0.72)
    const key = new THREE.DirectionalLight(0xffffff, 0.85)
    key.position.set(4, 8, 6)
    const fill = new THREE.DirectionalLight(0xb8d4ce, 0.35)
    fill.position.set(-5, -2, -4)
    this.scene.add(ambient, key, fill, this.root)

    // Soft-edged ground disc (radial alpha — no hard rim)
    const ground = new THREE.Mesh(
      new THREE.CircleGeometry(9, 64),
      new THREE.MeshBasicMaterial({
        map: this.softParticleTexture,
        color: 0xc5d8d1,
        transparent: true,
        opacity: 0.5,
        depthWrite: false,
      }),
    )
    ground.rotation.x = -Math.PI / 2
    ground.position.y = -2.2
    this.scene.add(ground)

    this.renderer.domElement.addEventListener('pointerdown', this.onPointerDown)
    this.renderer.domElement.addEventListener('pointermove', this.onPointerMove)
    this.renderer.domElement.addEventListener('pointerup', this.onPointerUp)
    window.addEventListener('resize', this.onResize)
    this.loop()
  }

  private loop = () => {
    if (this.disposed) return
    this.animId = requestAnimationFrame(this.loop)
    this.controls.update()
    this.renderer.render(this.scene, this.camera)
    this.labelRenderer.render(this.scene, this.camera)
  }

  private onResize = () => {
    const w = this.container.clientWidth || 640
    const h = this.container.clientHeight || 480
    this.camera.aspect = w / h
    this.camera.updateProjectionMatrix()
    this.renderer.setSize(w, h)
    this.labelRenderer.setSize(w, h)
  }

  private pointerDownClient = { x: 0, y: 0 }
  private pointerDownHit: { side: 'A' | 'B'; index: number } | null = null
  private draggingAtom: number | null = null
  private readonly workPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0)
  private readonly planeHit = new THREE.Vector3()

  private hitAtom(event: PointerEvent): { side: 'A' | 'B'; index: number } | null {
    const rect = this.renderer.domElement.getBoundingClientRect()
    this.pointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1
    this.pointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1
    this.raycaster.setFromCamera(this.pointer, this.camera)
    const hits = this.raycaster.intersectObjects(this.atomMeshes, false)
    if (!hits.length) return null
    const data = hits[0].object.userData
    const index = data.atomIndex as number
    const side = data.side as 'A' | 'B' | undefined
    if (index < 0 || (side !== 'A' && side !== 'B')) return null
    return { side, index }
  }

  /** Ray → build plane intersection in Å (scene units / SCALE). */
  private hitBuildPlane(event: PointerEvent): Vec3 | null {
    const rect = this.renderer.domElement.getBoundingClientRect()
    this.pointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1
    this.pointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1
    this.raycaster.setFromCamera(this.pointer, this.camera)
    const ok = this.raycaster.ray.intersectPlane(this.workPlane, this.planeHit)
    if (!ok) return null
    return [
      this.planeHit.x / SCALE,
      this.planeHit.y / SCALE,
      this.planeHit.z / SCALE,
    ]
  }

  private onPointerDown = (event: PointerEvent) => {
    this.pointerDownClient = { x: event.clientX, y: event.clientY }
    this.pointerDownHit = this.hitAtom(event)
    this.draggingAtom = null
    if (
      this.builderActive &&
      this.pointerDownHit &&
      this.pointerDownHit.side === 'A' &&
      this.onAtomDrag
    ) {
      // Start potential atom drag; orbit disabled until pointer up
      this.draggingAtom = this.pointerDownHit.index
      this.controls.enabled = false
      this.renderer.domElement.setPointerCapture(event.pointerId)
    }
  }

  private onPointerMove = (event: PointerEvent) => {
    if (this.draggingAtom === null || !this.onAtomDrag) return
    const pos = this.hitBuildPlane(event)
    if (!pos) return
    this.onAtomDrag(this.draggingAtom, pos)
  }

  private onPointerUp = (event: PointerEvent) => {
    const wasDragging = this.draggingAtom !== null
    if (wasDragging) {
      this.controls.enabled = true
      try {
        this.renderer.domElement.releasePointerCapture(event.pointerId)
      } catch {
        /* already released */
      }
      this.draggingAtom = null
    }

    const dx = event.clientX - this.pointerDownClient.x
    const dy = event.clientY - this.pointerDownClient.y
    // Ignore drag gestures used for orbit / atom move
    if (dx * dx + dy * dy > 36) {
      if (wasDragging) this.onAtomDragEnd?.()
      return
    }

    if (this.pointerDownHit) {
      this.onAtomClick?.(this.pointerDownHit.side, this.pointerDownHit.index)
      return
    }

    if (this.builderActive && this.onEmptyClick) {
      const pos = this.hitBuildPlane(event)
      if (pos) this.onEmptyClick(pos)
      else this.onAtomDeselect?.()
      return
    }

    this.onAtomDeselect?.()
  }

  dispose() {
    this.disposed = true
    cancelAnimationFrame(this.animId)
    window.removeEventListener('resize', this.onResize)
    this.renderer.domElement.removeEventListener('pointerdown', this.onPointerDown)
    this.renderer.domElement.removeEventListener('pointermove', this.onPointerMove)
    this.renderer.domElement.removeEventListener('pointerup', this.onPointerUp)
    this.controls.dispose()
    this.clearRoot()
    this.softParticleTexture.dispose()
    this.renderer.dispose()
    this.labelRenderer.domElement.remove()
    this.renderer.domElement.remove()
  }

  private clearRoot() {
    while (this.root.children.length) {
      const obj = this.root.children[0]
      this.root.remove(obj)
      obj.traverse((child) => {
        if (child instanceof CSS2DObject) {
          child.element.remove()
        }
        if (child instanceof THREE.Mesh) {
          child.geometry.dispose()
          const mat = child.material
          if (Array.isArray(mat)) mat.forEach((m) => m.dispose())
          else mat.dispose()
        }
        if (child instanceof THREE.Points || child instanceof THREE.Sprite) {
          if (child instanceof THREE.Points) child.geometry.dispose()
          const mat = child.material
          if (Array.isArray(mat)) mat.forEach((m) => m.dispose())
          else mat.dispose()
        }
      })
    }
    // Sweep any orphaned label nodes left in the CSS2D overlay
    this.labelRenderer.domElement
      .querySelectorAll('.atom-label, .measure-label')
      .forEach((el) => el.remove())
    this.atomMeshes.length = 0
  }

  update(
    state: LabState,
    molecules: SceneMolecule[],
    _interaction?: InteractionResult | null,
  ) {
    this.clearRoot()
    for (const mol of molecules) {
      this.drawMolecule(mol, state)
    }

    this.frameScene(molecules, state.representation)
  }

  private worldVec(local: Vec3, placement: WorldPlacement): THREE.Vector3 {
    const w = toWorld(local, placement)
    return new THREE.Vector3(w[0] * SCALE, w[1] * SCALE, w[2] * SCALE)
  }

  /** Rotate a local displacement into world (no translation / SCALE). */
  private worldDir(local: Vec3, placement: WorldPlacement): THREE.Vector3 {
    const w = rotateLocal(local, placement.rotation)
    return new THREE.Vector3(w[0], w[1], w[2])
  }

  private drawMolecule(mol: SceneMolecule, state: LabState) {
    const { resolved, placement, charges, cloudShift, polarity, showMeasures, selectable, side } =
      mol
    const { representation, overlays, selectedAtom, selectedSide } = state
    const chargeColors = atomChargeColors(resolved, charges)
    const clouds = cloudRadii(resolved, charges)

    for (const atom of resolved.atoms) {
      const info = ELEMENTS[atom.element]
      const isSpace = representation === 'spaceFill'
      const radius = isSpace
        ? (info?.vanDerWaals ?? 1.4) * 0.55 * SCALE
        : Math.max(0.18, (info?.radius ?? 0.5) * 0.55) * SCALE

      let color = info?.color ?? 0xcccccc
      if (overlays.enColors) {
        const c = chargeColors[atom.index]
        color = (c.r << 16) | (c.g << 8) | c.b
      }

      const selected =
        selectable &&
        selectedSide === side &&
        selectedAtom === atom.index
      const mat = new THREE.MeshStandardMaterial({
        color,
        metalness: 0.08,
        roughness: 0.45,
        emissive: selected ? 0x1a7a6d : 0x000000,
        emissiveIntensity: selected ? 0.35 : 0,
      })
      const mesh = new THREE.Mesh(new THREE.SphereGeometry(radius, 32, 24), mat)
      mesh.position.copy(this.worldVec(atom.position, placement))
      mesh.userData.atomIndex = selectable ? atom.index : -1
      mesh.userData.side = selectable ? side : undefined
      mesh.renderOrder = 10
      this.root.add(mesh)
      if (selectable) this.atomMeshes.push(mesh)

      const label = document.createElement('div')
      label.className = 'atom-label'
      label.textContent = mol.labelPrefix
        ? `${mol.labelPrefix}${atom.element}`
        : atom.element
      if (selected) label.classList.add('selected')
      const labelObj = new CSS2DObject(label)
      labelObj.position.set(0, radius + 0.12, 0)
      mesh.add(labelObj)
    }

    if (representation !== 'spaceFill') {
      for (const bond of resolved.bonds) {
        this.addBond(
          this.worldVec(resolved.atoms[bond.a].position, placement),
          this.worldVec(resolved.atoms[bond.b].position, placement),
          bond.order,
          selectable &&
            selectedSide === side &&
            state.selectedBond === bond.index,
        )

        if (showMeasures && overlays.bondLengths) {
          const mid = midpoint(
            resolved.atoms[bond.a].position,
            resolved.atoms[bond.b].position,
          )
          const el = document.createElement('div')
          el.className = 'measure-label'
          el.textContent = `${bond.length.toFixed(2)} Å`
          const obj = new CSS2DObject(el)
          obj.position.copy(this.worldVec(mid, placement))
          obj.position.y += 0.28
          this.root.add(obj)
        }
      }
    }

    if (showMeasures && overlays.bondAngles && resolved.def.atoms.length > 2) {
      const c = resolved.def.centralAtom
      const el = document.createElement('div')
      el.className = 'measure-label angle'
      el.textContent = `${resolved.def.angleLabel}: ${resolved.def.bondAngles.map((x) => `${x}°`).join(' / ')}`
      const obj = new CSS2DObject(el)
      const cp = this.worldVec(resolved.atoms[c].position, placement)
      obj.position.set(cp.x, cp.y + 1.1, cp.z)
      this.root.add(obj)
    }

    if (overlays.lonePairs) {
      for (const atom of resolved.atoms) {
        if (atom.lonePairs <= 0) continue
        this.addLonePairs(atom, resolved, representation, placement)
      }
    }

    if (state.cloudOpacity > 0.01) {
      this.addElectronCloud(
        resolved,
        clouds,
        state.cloudOpacity,
        placement,
        charges,
        cloudShift,
      )
    }

    if (overlays.netDipole && polarity.netMagnitude > 0.2) {
      const centerLocal =
        resolved.atoms[resolved.def.centralAtom]?.position ?? ([0, 0, 0] as Vec3)
      const dir = new THREE.Vector3(
        polarity.netDipole[0],
        polarity.netDipole[1],
        polarity.netDipole[2],
      ).multiplyScalar(SCALE * 1.35)
      this.addArrow(this.worldVec(centerLocal, placement), dir, 0xc0392b, true)

      const el = document.createElement('div')
      el.className = 'measure-label net-dipole'
      el.textContent = mol.labelPrefix ? `${mol.labelPrefix} net dipole` : 'Net dipole'
      const obj = new CSS2DObject(el)
      const tip = this.worldVec(centerLocal, placement).add(dir.clone().multiplyScalar(0.55))
      obj.position.copy(tip)
      this.root.add(obj)
    }

  }

  /**
   * Soft teaching cloud shell — clear silhouette, no hard rim.
   * `warpWorld` (Å) leans density toward electron pile-up for induced dipoles.
   * `lean` 0 (core) → 1 (outer) so outer haze moves more than the core.
   */
  private addSoftGlow(
    position: THREE.Vector3,
    color: { r: number; g: number; b: number },
    size: number,
    opacity: number,
    renderOrder: number,
    additive = false,
    warpWorld?: THREE.Vector3,
    lean = 1,
  ) {
    if (opacity < 0.015 || size < 0.05) return
    const angstroms = warpWorld?.length() ?? 0
    const polarU = Math.min(1, angstroms / 0.9) * Math.max(0, Math.min(1, lean))
    const mat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      depthTest: true,
      blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
      uniforms: {
        uColor: {
          value: new THREE.Color(color.r / 255, color.g / 255, color.b / 255),
        },
        uOpacity: { value: opacity },
        uPolar: { value: polarU },
      },
      vertexShader: `
        varying vec3 vNormal;
        varying vec3 vViewDir;
        varying float vHemi;
        void main() {
          vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
          vNormal = normalize(normalMatrix * normal);
          vViewDir = normalize(-mvPosition.xyz);
          float r = max(length(position), 0.001);
          vHemi = position.z / r;
          gl_Position = projectionMatrix * mvPosition;
        }
      `,
      fragmentShader: `
        uniform vec3 uColor;
        uniform float uOpacity;
        uniform float uPolar;
        varying vec3 vNormal;
        varying vec3 vViewDir;
        varying float vHemi;
        void main() {
          float ndv = abs(dot(normalize(vNormal), normalize(vViewDir)));
          // Soft limb darkening — readable blob, not a hard ball
          float falloff = smoothstep(0.02, 0.78, ndv);
          float rim = smoothstep(0.0, 0.35, ndv);
          float hemi = clamp(vHemi, -1.0, 1.0) * 0.5 + 0.5;
          // Stronger opacity on the induced pile-up lobe
          float lobe = mix(0.62, 1.35, mix(0.5, hemi, uPolar));
          float alpha = uOpacity * falloff * rim * lobe;
          if (alpha < 0.012) discard;
          // Warm teaching coral; brighter toward pile-up
          vec3 base = uColor;
          vec3 hot = vec3(1.0, 0.38, 0.34);
          vec3 col = mix(base, hot, 0.28 + 0.48 * hemi * uPolar);
          gl_FragColor = vec4(col, min(0.94, alpha));
        }
      `,
    })
    const mesh = new THREE.Mesh(new THREE.SphereGeometry(size * 0.5, 36, 24), mat)
    mesh.position.copy(position)
    if (warpWorld && angstroms > 1e-4 && polarU > 0.02) {
      const dir = warpWorld.clone().normalize()
      // Clear oval lean — easy to teach, not a cartoon teardrop
      const stretch = 1 + polarU * 0.85
      const squash = Math.max(0.62, 1 - polarU * 0.3)
      mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), dir)
      mesh.scale.set(squash, squash, stretch)
      mesh.position.addScaledVector(dir, polarU * size * 0.34)
    }
    mesh.renderOrder = renderOrder
    this.root.add(mesh)
  }

  private addSoftPointCloud(
    positions: number[],
    colors: number[],
    layers: ReadonlyArray<{
      size: number
      opacity: number
      blending: THREE.Blending
      renderOrder: number
    }>,
  ) {
    if (!positions.length) return
    const geo = new THREE.BufferGeometry()
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
    geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3))

    for (let i = 0; i < layers.length; i++) {
      const layer = layers[i]
      if (layer.opacity < 0.02) continue
      const points = new THREE.Points(
        i === 0 ? geo : geo.clone(),
        new THREE.PointsMaterial({
          map: this.softParticleTexture,
          size: layer.size,
          vertexColors: true,
          transparent: true,
          opacity: layer.opacity,
          depthWrite: false,
          sizeAttenuation: true,
          blending: layer.blending,
        }),
      )
      points.renderOrder = layer.renderOrder
      this.root.add(points)
    }
  }

  private addElectronCloud(
    resolved: ResolvedMolecule,
    clouds: number[],
    visibility: number,
    placement: WorldPlacement,
    charges: number[],
    cloudShift: Vec3[],
  ) {
    const v = Math.max(0, Math.min(1, visibility))
    if (v < 0.02) return
    const maxAbs = Math.max(0.2, ...charges.map((c) => Math.abs(c)))

    // Clear layered shells — easy to read, still softly orbital
    for (const atom of resolved.atoms) {
      const t = Math.max(-1, Math.min(1, charges[atom.index] / maxAbs))
      // Electron-rich atoms get a fuller, warmer cloud
      const richness = Math.max(0.35, 0.55 - t * 0.45)
      const tint = cloudParticleColor(-richness)
      const warp = cloudShift[atom.index] ?? ([0, 0, 0] as Vec3)
      const pos = this.worldVec(atom.position, placement)
      const warpWorld = this.worldDir(warp, placement)
      const cloudR = clouds[atom.index] * SCALE * 1.05
      const glowLayers = [
        { scale: 2.05, opacity: 0.2 * richness, additive: false, lean: 1 },
        { scale: 1.45, opacity: 0.28 * richness, additive: false, lean: 0.7 },
        { scale: 0.95, opacity: 0.22 * richness, additive: false, lean: 0.35 },
      ] as const
      glowLayers.forEach((layer, i) => {
        this.addSoftGlow(
          pos,
          tint,
          cloudR * layer.scale,
          layer.opacity * v,
          i,
          layer.additive,
          warpWorld,
          layer.lean,
        )
      })
    }

    // Sparse soft sparkles — texture without hiding the shell shape
    const samples = buildElectronCloudSamples(resolved, 90, charges, cloudShift)
    const positions: number[] = []
    const colors: number[] = []
    for (const s of samples) {
      const p = this.worldVec(s.position, placement)
      positions.push(p.x, p.y, p.z)
      const col = cloudParticleColor(s.potential)
      colors.push(col.r / 255, col.g / 255, col.b / 255)
    }

    this.addSoftPointCloud(positions, colors, [
      {
        size: 1.15,
        opacity: 0.1 * v,
        blending: THREE.NormalBlending,
        renderOrder: 2,
      },
    ])
  }

  private frameScene(molecules: SceneMolecule[], representation: Representation) {
    let maxR = 1
    for (const mol of molecules) {
      for (const atom of mol.resolved.atoms) {
        const info = ELEMENTS[atom.element]
        const r =
          representation === 'spaceFill'
            ? (info?.vanDerWaals ?? 1.4) * 0.55
            : info?.radius ?? 0.5
        const w = toWorld(atom.position, mol.placement)
        const d = Math.hypot(...w) + r
        maxR = Math.max(maxR, d)
      }
    }
    const dist = Math.max(5, maxR * SCALE * 2.6)
    const current = this.camera.position.length()
    // Only pull back if the camera is too close for the current scene.
    // Never zoom in when molecules move closer (e.g. Induced Dipole distance).
    if (current < dist * 0.45) {
      this.camera.position.set(dist * 0.2, dist * 0.32, dist * 0.95)
      this.controls.target.set(0, 0, 0)
      this.controls.update()
    }
  }

  private addBond(
    a: THREE.Vector3,
    b: THREE.Vector3,
    order: number,
    selected: boolean,
  ) {
    const dir = new THREE.Vector3().subVectors(b, a)
    const len = dir.length()
    const mid = new THREE.Vector3().addVectors(a, b).multiplyScalar(0.5)
    dir.normalize()

    const radius = order === 1 ? 0.07 : order === 2 ? 0.055 : 0.048
    const offsets =
      order === 1
        ? [0]
        : order === 2
          ? [-0.12, 0.12]
          : [-0.16, 0, 0.16]

    // Build a basis perpendicular to the bond for multi-bond offset
    const up = Math.abs(dir.y) < 0.9 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0)
    const side = new THREE.Vector3().crossVectors(dir, up).normalize()

    for (const off of offsets) {
      const geo = new THREE.CylinderGeometry(radius, radius, len * 0.92, 12)
      const mat = new THREE.MeshStandardMaterial({
        color: selected ? 0x1a7a6d : 0x4a5560,
        metalness: 0.15,
        roughness: 0.55,
      })
      const mesh = new THREE.Mesh(geo, mat)
      mesh.position.copy(mid).addScaledVector(side, off)
      mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir)
      mesh.renderOrder = 10
      this.root.add(mesh)
    }
  }

  private addLonePairs(
    atom: ResolvedMolecule['atoms'][number],
    resolved: ResolvedMolecule,
    representation: Representation,
    placement: WorldPlacement,
  ) {
    const info = ELEMENTS[atom.element]
    const baseR =
      (representation === 'spaceFill'
        ? (info?.vanDerWaals ?? 1.4) * 0.55
        : Math.max(0.22, (info?.radius ?? 0.5) * 0.85)) * SCALE

    const center = this.worldVec(atom.position, placement)
    const dirs: THREE.Vector3[] = []

    if (atom.lonePairDirs && atom.lonePairDirs.length === atom.lonePairs) {
      for (const localDir of atom.lonePairDirs) {
        dirs.push(this.worldDir(localDir, placement).normalize())
      }
    } else {
      // Fallback heuristic: direction away from bonded neighbors
      const away = new THREE.Vector3()
      let bonded = 0
      for (const bond of resolved.bonds) {
        if (bond.a !== atom.index && bond.b !== atom.index) continue
        const other = bond.a === atom.index ? bond.b : bond.a
        away.add(center.clone().sub(this.worldVec(resolved.atoms[other].position, placement)))
        bonded++
      }
      if (bonded === 0 || away.lengthSq() < 1e-6) away.set(0, 1, 0)
      else away.normalize()

      const perp =
        Math.abs(away.y) < 0.9
          ? new THREE.Vector3().crossVectors(away, new THREE.Vector3(0, 1, 0)).normalize()
          : new THREE.Vector3().crossVectors(away, new THREE.Vector3(1, 0, 0)).normalize()
      const binormal = new THREE.Vector3().crossVectors(away, perp).normalize()

      for (let i = 0; i < atom.lonePairs; i++) {
        const angle = atom.lonePairs === 1 ? 0 : ((i - (atom.lonePairs - 1) / 2) * Math.PI) / 3
        dirs.push(
          away
            .clone()
            .addScaledVector(perp, Math.sin(angle) * 0.55)
            .addScaledVector(binormal, Math.cos(angle) * 0.15)
            .normalize(),
        )
      }
    }

    for (const dir of dirs) {
      const dotAxis =
        Math.abs(dir.y) < 0.9
          ? new THREE.Vector3().crossVectors(dir, new THREE.Vector3(0, 1, 0)).normalize()
          : new THREE.Vector3().crossVectors(dir, new THREE.Vector3(1, 0, 0)).normalize()

      const pairGroup = new THREE.Group()
      const lobeMat = new THREE.MeshStandardMaterial({
        color: 0xf4d03f,
        transparent: true,
        opacity: 0.85,
        roughness: 0.4,
      })
      for (const sign of [-1, 1] as const) {
        const lobe = new THREE.Mesh(new THREE.SphereGeometry(0.11, 14, 12), lobeMat)
        lobe.position.copy(center).addScaledVector(dir, baseR + 0.28)
        lobe.position.addScaledVector(dotAxis, sign * 0.1)
        pairGroup.add(lobe)
      }
      this.root.add(pairGroup)
    }
  }

  private addArrow(
    origin: THREE.Vector3,
    vector: THREE.Vector3,
    color: number,
    bold: boolean,
  ) {
    const length = Math.max(0.35, vector.length())
    const dir = vector.clone().normalize()
    const mid = origin.clone().addScaledVector(dir, length * 0.42)

    const shaftRadius = bold ? 0.055 : 0.04
    const shaft = new THREE.Mesh(
      new THREE.CylinderGeometry(shaftRadius, shaftRadius, length * 0.75, 10),
      new THREE.MeshStandardMaterial({ color, metalness: 0.2, roughness: 0.4 }),
    )
    shaft.position.copy(mid)
    shaft.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir)
    shaft.renderOrder = 12
    this.root.add(shaft)

    const head = new THREE.Mesh(
      new THREE.ConeGeometry(bold ? 0.14 : 0.11, bold ? 0.28 : 0.22, 12),
      new THREE.MeshStandardMaterial({ color, metalness: 0.2, roughness: 0.4 }),
    )
    head.position.copy(origin).addScaledVector(dir, length * 0.85)
    head.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir)
    head.renderOrder = 12
    this.root.add(head)
  }
}
