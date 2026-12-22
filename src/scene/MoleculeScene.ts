import * as THREE from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { CSS2DRenderer, CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js'
import { ELEMENTS } from '../data/elements'
import {
  formatAngleList,
  geometryFocusAtom,
  measuredAngles,
  type ResolvedMolecule,
} from '../model/geometry'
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
import {
  formalCharges,
  formatFormalCharge,
} from '../model/formalCharge'
import { type PolarityResult } from '../model/polarity'
import {
  cloudOpacityForState,
  type LabState,
  type Representation,
} from '../model/types'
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
  private resizeObserver: ResizeObserver | null = null
  private scaleRulerEl: HTMLElement | null = null
  private lastScaleKey = ''

  onAtomClick: ((side: 'A' | 'B', index: number) => void) | null = null
  onAtomDeselect: (() => void) | null = null
  onBondClick: ((index: number) => void) | null = null
  /** Empty-space click (Å, molecule frame). Used by Molecule Builder. */
  onEmptyClick: ((position: Vec3) => void) | null = null
  /** Drag atom in builder move tool (Å). */
  onAtomDrag: ((index: number, position: Vec3) => void) | null = null
  /** Fired when an atom drag ends (refresh inspector). */
  onAtomDragEnd: (() => void) | null = null
  /**
   * Fired on pointer-up after dragging Molecule A or B.
   * Each rotation is a world-space (camera-aligned) axis and angle in radians.
   */
  onInducedRotate:
    | ((side: 'A' | 'B', rotations: { axis: Vec3; angle: number }[]) => void)
    | null = null
  /**
   * Fired during an IMF drag (throttled) so induction / faded clouds can update
   * without a full scene rebuild. Does not bake orientation into app state.
   */
  onInducedLiveClouds:
    | ((side: 'A' | 'B', rotations: { axis: Vec3; angle: number }[]) => void)
    | null = null
  /**
   * Fired on pointer-up after a builder View spin. Same rotation encoding as IMF.
   */
  onBuilderViewRotate:
    | ((rotations: { axis: Vec3; angle: number }[]) => void)
    | null = null
  /** When true, empty clicks place / tools run; orbit still works on drag. */
  builderActive = false
  /**
   * Builder View tool: drag molecule to spin (IMF-style), empty space to pan.
   * Molecule is drawn in a group; atom coordinates are not edited.
   */
  builderViewActive = false
  /** Previous-frame View flag — used to preserve zoom when leaving View. */
  private wasBuilderViewActive = false
  /**
   * Atom count from the last builder update. Auto-zoom only when this grows
   * (new atoms), not when selecting / re-centering.
   */
  private lastBuilderAtomCount = 0
  /** When true, dragging Molecule A or B rotates that molecule directly in 3D. */
  inducedActive = false

  /** Default OrbitControls mouse mapping (restored when leaving View). */
  private readonly defaultMouseButtons = {
    LEFT: THREE.MOUSE.ROTATE as THREE.MOUSE,
    MIDDLE: THREE.MOUSE.DOLLY as THREE.MOUSE,
    RIGHT: THREE.MOUSE.PAN as THREE.MOUSE,
  }
  /**
   * Live View pan radius (scene units from origin). Grows with molecule size
   * so larger builds can be panned farther without getting lost.
   */
  private viewPanMaxRadius = 8

  constructor(container: HTMLElement) {
    this.softParticleTexture = createSoftParticleTexture()
    this.container = container
    this.scene.background = new THREE.Color(0x0d1820)
    this.scene.fog = new THREE.FogExp2(0x0d1820, 0.022)

    const w = container.clientWidth || 640
    const h = container.clientHeight || 480

    this.camera = new THREE.PerspectiveCamera(42, w / h, 0.1, 100)
    this.camera.position.set(0, 1.8, 7)

    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false })
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
    this.renderer.setSize(w, h)
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping
    this.renderer.toneMappingExposure = 1.0
    this.renderer.outputColorSpace = THREE.SRGBColorSpace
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
    this.controls.maxDistance = 60
    this.controls.target.set(0, 0, 0)
    this.controls.mouseButtons = { ...this.defaultMouseButtons }

    // Soft, even lighting — matte form without specular hotspots
    const hemi = new THREE.HemisphereLight(0xdceff0, 0x1a2c34, 1.05)
    const key = new THREE.DirectionalLight(0xe8f2f0, 0.55)
    key.position.set(4, 9, 6)
    const rim = new THREE.DirectionalLight(0x6bc4b8, 0.4)
    rim.position.set(-6, 3, -5)
    const fill = new THREE.DirectionalLight(0xa8c4cc, 0.5)
    fill.position.set(-3, -1, 5)
    this.scene.add(hemi, key, rim, fill, this.root)

    // Soft stage disc beneath the molecule
    const ground = new THREE.Mesh(
      new THREE.CircleGeometry(8, 72),
      new THREE.MeshBasicMaterial({
        map: this.softParticleTexture,
        color: 0x1a5c56,
        transparent: true,
        opacity: 0.26,
        depthWrite: false,
      }),
    )
    ground.rotation.x = -Math.PI / 2
    ground.position.y = -2.15
    this.scene.add(ground)

    this.scaleRulerEl = container.parentElement?.querySelector('#scale-ruler') ?? null

    this.renderer.domElement.addEventListener('pointerdown', this.onPointerDown)
    this.renderer.domElement.addEventListener('pointermove', this.onPointerMove)
    this.renderer.domElement.addEventListener('pointerup', this.onPointerUp)
    window.addEventListener('resize', this.onResize)
    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => this.onResize())
      this.resizeObserver.observe(this.container)
    }
    this.loop()
  }

  private updateScaleBar() {
    if (!this.scaleRulerEl) return
    const h = this.container.clientHeight || 480
    const dist = this.camera.position.distanceTo(this.controls.target)
    if (dist <= 0) return
    const fovRad = (this.camera.fov * Math.PI) / 180
    const worldHeight = 2 * dist * Math.tan(fovRad / 2)
    const pxPerAngstrom = (h / worldHeight) * SCALE

    const steps = [0.25, 0.5, 1, 2, 5, 10]
    let step = steps[steps.length - 1]
    for (const s of steps) {
      if (s * pxPerAngstrom >= 48) {
        step = s
        break
      }
    }

    const key = `${step}:${Math.round(pxPerAngstrom * 2)}:${h}`
    if (key === this.lastScaleKey) return
    this.lastScaleKey = key

    const halfH = h / 2
    const minorStep = step / 2
    const maxN = Math.ceil(halfH / (minorStep * pxPerAngstrom))
    let html = ''
    for (let n = -maxN; n <= maxN; n++) {
      const val = n * minorStep
      const y = halfH - val * pxPerAngstrom
      if (y < 14 || y > h - 14) continue
      const isMajor = n % 2 === 0
      if (isMajor) {
        const absVal = Math.abs(val)
        const text =
          absVal < 1e-6 ? '0 Å' : `${Number(absVal.toFixed(2))} Å`
        html += `<div class="scale-tick major" style="top:${y.toFixed(1)}px"><span class="scale-tick-label">${text}</span><span class="scale-tick-line"></span></div>`
      } else {
        html += `<div class="scale-tick minor" style="top:${y.toFixed(1)}px"><span class="scale-tick-line"></span></div>`
      }
    }
    this.scaleRulerEl.innerHTML = html
  }

  private loop = () => {
    if (this.disposed) return
    this.animId = requestAnimationFrame(this.loop)
    this.controls.update()
    this.clampBuilderViewPan()
    this.updateScaleBar()
    this.renderer.render(this.scene, this.camera)
    this.labelRenderer.render(this.scene, this.camera)
  }

  /**
   * Keep View pan near the molecule: clamp the orbit target to a sphere around
   * the origin and shift the camera by the same delta so framing stays stable.
   */
  private clampBuilderViewPan() {
    if (!this.builderViewActive) return
    const target = this.controls.target
    const len = target.length()
    if (len <= this.viewPanMaxRadius || len < 1e-8) return
    const next = target.clone().setLength(this.viewPanMaxRadius)
    const delta = next.clone().sub(target)
    target.copy(next)
    this.camera.position.add(delta)
  }

  /**
   * After `setActiveCenter` translates atoms by −localBefore, shift camera and
   * orbit target by the same world delta so the molecule does not appear to jump.
   */
  compensateBuilderCenterShift(localBefore: Vec3, rotationRad: Vec3) {
    const w = rotateLocal(localBefore, rotationRad)
    const delta = new THREE.Vector3(-w[0] * SCALE, -w[1] * SCALE, -w[2] * SCALE)
    this.camera.position.add(delta)
    this.controls.target.add(delta)
    this.controls.update()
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
  private draggingInduced: 'A' | 'B' | null = null
  /** True once a molecule grab moves past the click threshold (a real rotate). */
  private inducedDragMoved = false
  private lastDragClient = { x: 0, y: 0 }
  /** Trailing timer for throttled IMF live-cloud updates while dragging. */
  private inducedLiveTimer: ReturnType<typeof setTimeout> | null = null
  private lastInducedLiveAt = 0
  /** Minimum ms between live cloud/induction refreshes during a drag. */
  private readonly inducedLiveMinMs = 55
  /** rAF handle for fading electron clouds out at the start of an IMF drag. */
  private cloudFadeRaf: number | null = null
  /** Live molecule roots in IMF mode; rotated in-place between frame rebuilds. */
  private readonly molGroups: Partial<Record<'A' | 'B', THREE.Group>> = {}
  /**
   * Placement rotation baked into each IMF molecule group's local meshes at the
   * last full rebuild. Live cloud refreshes must use this so shells stay aligned
   * with atoms while `group.quaternion` carries the in-progress drag spin.
   */
  private readonly molLocalRotation: Partial<Record<'A' | 'B', Vec3>> = {}
  /** Parent for newly created molecule meshes (root, or a mol group in IMF mode). */
  private attachTarget: THREE.Object3D = this.root
  /** Atom and bond meshes of Molecule A / B that start a 3D drag (Dipole Visualizer only). */
  private readonly inducedHitMeshes: THREE.Mesh[] = []
  /** Bond cylinder meshes clickable in Molecule Builder to cycle bond order. */
  private readonly bondMeshes: THREE.Mesh[] = []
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
    this.draggingInduced = null
    this.inducedDragMoved = false
    if (
      this.builderActive &&
      !this.builderViewActive &&
      this.pointerDownHit &&
      this.pointerDownHit.side === 'A' &&
      this.onAtomDrag
    ) {
      // Start potential atom drag; orbit disabled until pointer up
      this.draggingAtom = this.pointerDownHit.index
      this.controls.enabled = false
      this.renderer.domElement.setPointerCapture(event.pointerId)
    } else if (this.builderViewActive && this.onBuilderViewRotate) {
      // View tool: drag on molecule spins it; empty space pans via OrbitControls.
      if (this.hitBuilderViewMolecule(event)) {
        this.draggingInduced = 'A'
        this.lastDragClient = { x: event.clientX, y: event.clientY }
        this.controls.enabled = false
        this.renderer.domElement.setPointerCapture(event.pointerId)
        this.renderer.domElement.style.cursor = 'grabbing'
      }
    } else if (this.inducedActive && this.onInducedRotate) {
      const side = this.hitInducedMolecule(event)
      if (side) {
        // Grab Molecule A or B; clouds only fade once the pointer actually moves,
        // so a click to select an atom leaves them alone.
        this.draggingInduced = side
        this.lastDragClient = { x: event.clientX, y: event.clientY }
        this.controls.enabled = false
        this.renderer.domElement.setPointerCapture(event.pointerId)
        this.renderer.domElement.style.cursor = 'grabbing'
      }
    }
  }

  /** Atom or bond under the pointer in builder View (whole-molecule grab). */
  private hitBuilderViewMolecule(event: PointerEvent): boolean {
    if (this.hitAtom(event)?.side === 'A') return true
    return this.hitBond(event) !== null
  }

  /** Which induced molecule (A or B) is under the pointer, using its grab volume. */
  private hitInducedMolecule(event: PointerEvent): 'A' | 'B' | null {
    const rect = this.renderer.domElement.getBoundingClientRect()
    this.pointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1
    this.pointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1
    this.raycaster.setFromCamera(this.pointer, this.camera)
    const hits = this.raycaster.intersectObjects(this.inducedHitMeshes, false)
    if (!hits.length) return null
    const side = hits[0].object.userData.inducedSide
    return side === 'A' || side === 'B' ? side : null
  }

  /** Which bond index is under the pointer in Molecule Builder. */
  private hitBond(event: PointerEvent): number | null {
    if (!this.bondMeshes.length) return null
    const rect = this.renderer.domElement.getBoundingClientRect()
    this.pointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1
    this.pointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1
    this.raycaster.setFromCamera(this.pointer, this.camera)
    const hits = this.raycaster.intersectObjects(this.bondMeshes, false)
    if (!hits.length) return null
    const idx = hits[0].object.userData.bondIndex
    return typeof idx === 'number' ? idx : null
  }

  private cancelInducedLiveTimer() {
    if (this.inducedLiveTimer !== null) {
      clearTimeout(this.inducedLiveTimer)
      this.inducedLiveTimer = null
    }
  }

  /** Throttled live cloud/induction refresh — keeps the group spin uninterrupted. */
  private scheduleInducedLiveClouds() {
    if (!this.draggingInduced || !this.onInducedLiveClouds) return
    const now = performance.now()
    const elapsed = now - this.lastInducedLiveAt
    if (elapsed >= this.inducedLiveMinMs) {
      this.cancelInducedLiveTimer()
      this.lastInducedLiveAt = now
      this.commitInducedLiveClouds(this.draggingInduced)
      return
    }
    if (this.inducedLiveTimer !== null) return
    this.inducedLiveTimer = setTimeout(() => {
      this.inducedLiveTimer = null
      this.lastInducedLiveAt = performance.now()
      if (this.draggingInduced) this.commitInducedLiveClouds(this.draggingInduced)
    }, this.inducedLiveMinMs - elapsed)
  }

  private cancelCloudFade() {
    if (this.cloudFadeRaf !== null) {
      cancelAnimationFrame(this.cloudFadeRaf)
      this.cloudFadeRaf = null
    }
  }

  /** Dim electron clouds during IMF drag so the skeleton stays readable. */
  private fadeOutElectronClouds() {
    this.cancelCloudFade()
    /** Keep a soft ghost of the cloud — faded, not gone. */
    const dragOpacity = 0.4
    type FadeTarget = {
      setOpacity: (v: number) => void
      base: number
      obj: THREE.Object3D
    }
    const targets: FadeTarget[] = []
    this.root.traverse((obj) => {
      if (!obj.userData.electronCloud) return
      if (obj instanceof THREE.Mesh) {
        const mat = obj.material
        if (mat instanceof THREE.ShaderMaterial && mat.uniforms.uOpacity) {
          const base =
            (obj.userData.cloudBaseOpacity as number | undefined) ??
            (mat.uniforms.uOpacity.value as number)
          targets.push({
            obj,
            base,
            setOpacity: (v) => {
              mat.uniforms.uOpacity.value = v
            },
          })
          return
        }
      }
      if (obj instanceof THREE.Points) {
        const mat = obj.material
        if (mat instanceof THREE.PointsMaterial) {
          const base =
            (obj.userData.cloudBaseOpacity as number | undefined) ?? mat.opacity
          targets.push({
            obj,
            base,
            setOpacity: (v) => {
              mat.opacity = v
            },
          })
        }
      }
    })
    if (!targets.length) return

    const start = performance.now()
    const dur = 140
    const tick = (now: number) => {
      const t = Math.min(1, (now - start) / dur)
      // Ease toward the dim drag level without popping out of view.
      const k = 1 - (1 - dragOpacity) * t * t
      for (const target of targets) {
        target.setOpacity(target.base * k)
        target.obj.visible = true
      }
      if (t < 1) {
        this.cloudFadeRaf = requestAnimationFrame(tick)
      } else {
        this.cloudFadeRaf = null
        for (const target of targets) {
          target.setOpacity(target.base * dragOpacity)
          target.obj.visible = true
        }
      }
    }
    this.cloudFadeRaf = requestAnimationFrame(tick)
  }

  private onPointerMove = (event: PointerEvent) => {
    if (this.draggingInduced) {
      if (!this.inducedDragMoved) {
        const tx = event.clientX - this.pointerDownClient.x
        const ty = event.clientY - this.pointerDownClient.y
        if (tx * tx + ty * ty <= 36) return
        this.inducedDragMoved = true
        if (!this.builderViewActive) {
          this.fadeOutElectronClouds()
          // First live refresh soon so the dim cloud picks up induction quickly.
          this.lastInducedLiveAt = 0
        }
      }
      const dx = event.clientX - this.lastDragClient.x
      const dy = event.clientY - this.lastDragClient.y
      this.lastDragClient = { x: event.clientX, y: event.clientY }
      if (dx === 0 && dy === 0) return

      const group = this.molGroups[this.draggingInduced]
      if (!group) return

      // Trackball-style rotation about the camera's own axes. Applied immediately
      // to the molecule group for smooth motion; a once-per-frame commit rebuilds
      // electron clouds / induction to match the new orientation.
      const k = (0.38 * Math.PI) / 180
      this.camera.updateMatrixWorld()
      const m = this.camera.matrixWorld
      const right = new THREE.Vector3().setFromMatrixColumn(m, 0).normalize()
      const up = new THREE.Vector3().setFromMatrixColumn(m, 1).normalize()
      const toViewer = new THREE.Vector3().setFromMatrixColumn(m, 2).normalize()
      const q = new THREE.Quaternion()
      if (event.shiftKey) {
        q.setFromAxisAngle(toViewer, -dx * k)
        group.quaternion.premultiply(q)
      } else {
        q.setFromAxisAngle(up, dx * k)
        group.quaternion.premultiply(q)
        q.setFromAxisAngle(right, dy * k)
        group.quaternion.premultiply(q)
      }
      // Throttled cloud refresh — molecule keeps spinning on the group quaternion.
      this.scheduleInducedLiveClouds()
      return
    }
    if (this.draggingAtom !== null && this.onAtomDrag) {
      const pos = this.hitBuildPlane(event)
      if (!pos) return
      this.onAtomDrag(this.draggingAtom, pos)
      return
    }
    this.renderer.domElement.style.cursor = this.grabCursorForEvent(event)
  }

  private grabCursorForEvent(event: PointerEvent): string {
    if (this.builderViewActive) {
      return this.hitBuilderViewMolecule(event) ? 'grab' : ''
    }
    if (this.inducedActive) {
      return this.hitInducedMolecule(event) ? 'grab' : ''
    }
    if (this.builderActive) {
      return this.hitAtom(event) || this.hitBond(event) !== null ? 'pointer' : ''
    }
    return ''
  }

  private quatToRotations(
    qIn: THREE.Quaternion,
  ): { axis: Vec3; angle: number }[] {
    const q = qIn.clone().normalize()
    const angle = 2 * Math.acos(Math.min(1, Math.max(-1, q.w)))
    if (angle < 1e-4) return []
    const s = Math.sqrt(Math.max(0, 1 - q.w * q.w))
    const axis: Vec3 =
      s < 1e-6 ? [0, 1, 0] : [q.x / s, q.y / s, q.z / s]
    return [{ axis, angle }]
  }

  /** Preview induction + faded clouds without baking orientation or rebuilding atoms. */
  private commitInducedLiveClouds(side: 'A' | 'B') {
    const group = this.molGroups[side]
    if (!group || !this.onInducedLiveClouds) return
    this.onInducedLiveClouds(side, this.quatToRotations(group.quaternion))
  }

  /** Bake the in-place IMF drag quaternion into orientation state and rebuild. */
  private commitInducedDrag(side: 'A' | 'B') {
    const group = this.molGroups[side]
    if (!group || !this.onInducedRotate) return
    this.onInducedRotate(side, this.quatToRotations(group.quaternion))
  }

  /** Bake builder View spin into visual orientation (atom coords unchanged). */
  private commitBuilderViewDrag() {
    const group = this.molGroups.A
    if (!group || !this.onBuilderViewRotate) return
    this.onBuilderViewRotate(this.quatToRotations(group.quaternion))
  }

  private onPointerUp = (event: PointerEvent) => {
    const wasDraggingAtom = this.draggingAtom !== null
    const wasDraggingInduced = this.draggingInduced
    const wasBuilderViewSpin = !!wasDraggingInduced && this.builderViewActive
    const inducedMoved = this.inducedDragMoved
    this.inducedDragMoved = false
    this.cancelInducedLiveTimer()
    this.cancelCloudFade()
    if (wasDraggingAtom || wasDraggingInduced) {
      this.controls.enabled = true
      try {
        this.renderer.domElement.releasePointerCapture(event.pointerId)
      } catch {
        /* already released */
      }
      this.draggingAtom = null
      this.draggingInduced = null
      this.renderer.domElement.style.cursor = this.grabCursorForEvent(event)
    }

    if (wasDraggingInduced) {
      if (wasBuilderViewSpin) {
        this.commitBuilderViewDrag()
      } else if (inducedMoved) {
        // Final bake with full-opacity clouds (draggingInduced already cleared).
        this.commitInducedDrag(wasDraggingInduced)
      }
    }

    const dx = event.clientX - this.pointerDownClient.x
    const dy = event.clientY - this.pointerDownClient.y
    // Ignore drag gestures used for orbit / atom move / 3D molecule rotate
    if (dx * dx + dy * dy > 36) {
      if (wasDraggingAtom) this.onAtomDragEnd?.()
      return
    }

    if (this.pointerDownHit) {
      this.onAtomClick?.(this.pointerDownHit.side, this.pointerDownHit.index)
      return
    }

    if (this.builderActive && this.onBondClick) {
      const bondIdx = this.hitBond(event)
      if (bondIdx !== null) {
        this.onBondClick(bondIdx)
        return
      }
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
    this.resizeObserver?.disconnect()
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
    this.cancelCloudFade()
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
    this.inducedHitMeshes.length = 0
    this.bondMeshes.length = 0
    delete this.molGroups.A
    delete this.molGroups.B
    delete this.molLocalRotation.A
    delete this.molLocalRotation.B
    this.attachTarget = this.root
  }

  private disposeSceneObject(obj: THREE.Object3D) {
    obj.traverse((child) => {
      if (child instanceof CSS2DObject) {
        child.element.remove()
      }
      if (child instanceof THREE.Mesh || child instanceof THREE.Line) {
        child.geometry.dispose()
        const mat = child.material
        if (Array.isArray(mat)) mat.forEach((m) => m.dispose())
        else mat.dispose()
      }
      if (child instanceof THREE.Points) {
        child.geometry.dispose()
        const mat = child.material
        if (Array.isArray(mat)) mat.forEach((m) => m.dispose())
        else mat.dispose()
      }
    })
  }

  /** Drop electron clouds and IMF overlay bits without rebuilding atom meshes. */
  private removeInducedDragFx() {
    const victims: THREE.Object3D[] = []
    this.root.traverse((obj) => {
      if (obj.userData.electronCloud || obj.userData.inducedDragFx) {
        victims.push(obj)
      }
    })
    const marked = new Set(victims)
    for (const obj of victims) {
      if (obj.parent && marked.has(obj.parent)) continue
      obj.parent?.remove(obj)
      this.disposeSceneObject(obj)
    }
  }

  private addHydrogenBondOverlays(interaction: InteractionResult) {
    for (const hb of interaction.hydrogenBonds) {
      const p1 = new THREE.Vector3(
        hb.hPos[0] * SCALE,
        hb.hPos[1] * SCALE,
        hb.hPos[2] * SCALE,
      )
      const p2 = new THREE.Vector3(
        hb.acceptorPos[0] * SCALE,
        hb.acceptorPos[1] * SCALE,
        hb.acceptorPos[2] * SCALE,
      )
      const geo = new THREE.BufferGeometry().setFromPoints([p1, p2])
      const mat = new THREE.LineDashedMaterial({
        color: 0x38f2d6,
        dashSize: 0.14,
        gapSize: 0.1,
        transparent: true,
        opacity: 0.85,
        depthTest: false,
      })
      const line = new THREE.Line(geo, mat)
      line.computeLineDistances()
      line.renderOrder = 30
      line.userData.inducedDragFx = true
      this.root.add(line)

      const el = document.createElement('div')
      el.className = 'measure-label hbond'
      el.textContent = 'H-bond'
      const obj = new CSS2DObject(el)
      obj.position.copy(p1).lerp(p2, 0.5)
      obj.position.y += 0.18
      obj.userData.inducedDragFx = true
      this.root.add(obj)
    }
  }

  /**
   * Lightweight IMF drag refresh: swap faded clouds, H-bonds, and net dipoles
   * using the live pose, without disposing atom/bond meshes or resetting the
   * drag quaternion.
   */
  refreshInducedDragFx(
    molecules: SceneMolecule[],
    interaction: InteractionResult | null | undefined,
    cloudOpacity: number,
    showNetDipole = false,
    representation: Representation = 'ballStick',
  ) {
    this.cancelCloudFade()
    this.removeInducedDragFx()
    const cloudVis = Math.max(0, cloudOpacity) * 0.4
    for (const mol of molecules) {
      const side = mol.side
      const group = side ? this.molGroups[side] : null
      const baseRot = side ? this.molLocalRotation[side] : null
      if (!group || !baseRot) continue

      if (cloudVis >= 0.02) {
        this.attachTarget = group
        const drawPlacement: WorldPlacement = {
          offset: [0, 0, 0],
          rotation: baseRot,
        }
        const clouds = cloudRadii(mol.resolved, mol.charges)
        this.addElectronCloud(
          mol.resolved,
          clouds,
          cloudVis,
          drawPlacement,
          mol.charges,
          mol.cloudShift,
          true,
        )
      }

      if (showNetDipole && mol.polarity.netMagnitude > 0.2) {
        // World dipole → group-local so the arrow tracks the live drag quaternion.
        const invQ = group.quaternion.clone().invert()
        const dirLocal = new THREE.Vector3(...mol.polarity.netDipole).applyQuaternion(
          invQ,
        )
        const geomPlacement: WorldPlacement = {
          offset: [0, 0, 0],
          rotation: baseRot,
        }
        this.attachTarget = group
        this.addNetDipoleOverlay(mol, geomPlacement, dirLocal, representation, true)
      }
    }
    this.attachTarget = this.root
    if (interaction?.hydrogenBonds.length) {
      this.addHydrogenBondOverlays(interaction)
    }
  }

  update(
    state: LabState,
    molecules: SceneMolecule[],
    interaction?: InteractionResult | null,
  ) {
    this.clearRoot()
    for (const mol of molecules) {
      this.drawMolecule(mol, state)
    }

    if (interaction?.hydrogenBonds.length) {
      this.addHydrogenBondOverlays(interaction)
    }

    const leavingView = this.wasBuilderViewActive && !this.builderViewActive

    if (this.builderViewActive) {
      // View: empty-space drag pans; molecule drag spins the group (orbit off).
      // Zoom min/max match other modes — only pan is capped (by molecule size).
      this.controls.enablePan = true
      this.controls.enableRotate = false
      this.controls.mouseButtons = {
        LEFT: THREE.MOUSE.PAN,
        MIDDLE: THREE.MOUSE.DOLLY,
        RIGHT: THREE.MOUSE.PAN,
      }
    } else if (this.builderActive) {
      this.controls.enablePan = false
      this.controls.enableRotate = true
      this.controls.mouseButtons = { ...this.defaultMouseButtons }
      if (leavingView) {
        // Snap look-at back to the origin but keep the same orbit distance (zoom).
        this.snapTargetToOriginPreserveZoom()
      } else if (this.controls.target.lengthSq() > 1e-6) {
        this.controls.target.set(0, 0, 0)
        this.controls.update()
      }
    } else {
      this.controls.enablePan = true
      this.controls.enableRotate = true
      this.controls.mouseButtons = { ...this.defaultMouseButtons }
    }

    const representation =
      state.mode === 'builder' ? 'ballStick' : state.representation
    this.viewPanMaxRadius = this.panRadiusForMolecules(molecules, representation)
    const atomCount = molecules.reduce((n, m) => n + m.resolved.atoms.length, 0)
    if (leavingView) {
      // Keep the zoom preserved when leaving View.
    } else if (this.builderActive) {
      // Pull camera back only when atoms were added — not on select / re-center.
      if (atomCount > this.lastBuilderAtomCount) {
        this.frameScene(molecules, representation)
      }
    } else {
      this.frameScene(molecules, representation)
    }
    this.lastBuilderAtomCount = this.builderActive ? atomCount : 0
    this.wasBuilderViewActive = this.builderViewActive
  }

  /** Move orbit target to origin while keeping camera–target distance. */
  private snapTargetToOriginPreserveZoom() {
    const zoomDist = this.camera.position.distanceTo(this.controls.target)
    const dir = this.camera.position.clone().sub(this.controls.target)
    if (dir.lengthSq() < 1e-10) {
      dir.set(0.2, 0.32, 0.95)
    }
    dir.normalize()
    this.controls.target.set(0, 0, 0)
    this.camera.position
      .copy(this.controls.target)
      .addScaledVector(dir, Math.max(this.controls.minDistance, zoomDist))
    this.controls.update()
  }

  /** Pan leash grows with structure size (scene units from origin). */
  private panRadiusForMolecules(
    molecules: SceneMolecule[],
    representation: Representation,
  ): number {
    let maxR = 1.2
    for (const mol of molecules) {
      for (const atom of mol.resolved.atoms) {
        const info = ELEMENTS[atom.element]
        const r =
          representation === 'spaceFill'
            ? (info?.vanDerWaals ?? 1.4) * 0.55
            : info?.radius ?? 0.5
        const w = toWorld(atom.position, mol.placement)
        maxR = Math.max(maxR, Math.hypot(...w) + r)
      }
    }
    // Base room for small molecules; scale up so large builds stay reachable.
    return Math.max(6, maxR * SCALE * 1.55 + 3)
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

  /**
   * Molecule-local position (rotation applied, offset omitted) so IMF molecule
   * groups can sit at `placement.offset` and rotate smoothly while dragging.
   */
  private localVec(local: Vec3, placement: WorldPlacement): THREE.Vector3 {
    const w = rotateLocal(local, placement.rotation)
    return new THREE.Vector3(w[0] * SCALE, w[1] * SCALE, w[2] * SCALE)
  }

  private drawMolecule(mol: SceneMolecule, state: LabState) {
    const { resolved, placement, charges, cloudShift, polarity, showMeasures, selectable, side } =
      mol
    const { overlays, selectedAtom, selectedSide } = state
    const representation = state.mode === 'builder' ? 'ballStick' : state.representation
    const chargeColors = atomChargeColors(resolved, charges)
    const clouds = cloudRadii(resolved, charges)

    const useGroup = (this.inducedActive || this.builderViewActive) && !!side
    const group = useGroup ? new THREE.Group() : null
    if (group && side) {
      group.position.set(
        placement.offset[0] * SCALE,
        placement.offset[1] * SCALE,
        placement.offset[2] * SCALE,
      )
      this.molGroups[side] = group
      this.molLocalRotation[side] = [...placement.rotation] as Vec3
      this.root.add(group)
    }
    const parent: THREE.Object3D = group ?? this.root
    this.attachTarget = parent
    const drawPlacement: WorldPlacement = useGroup
      ? { offset: [0, 0, 0], rotation: placement.rotation }
      : placement
    const posOf = (local: Vec3) =>
      useGroup ? this.localVec(local, placement) : this.worldVec(local, placement)

    const fcByIndex = formalCharges(resolved)

    // Monatomic ions in ball-and-stick: cations shrink, anions swell (≈ ionic vs
    // covalent radii, e.g. Na⁺ ends up smaller than Cl⁻ / O²⁻). Atoms inside a
    // polyatomic ion keep their size; the charge belongs to the whole ion.
    const covalentAtoms = new Set<number>()
    for (const bond of resolved.bonds) {
      if (bond.ionic) continue
      covalentAtoms.add(bond.a)
      covalentAtoms.add(bond.b)
    }
    const ionScale = new Map<number, number>()
    for (const bond of resolved.bonds) {
      if (!bond.ionic || bond.cation === null) continue
      const anion = bond.cation === bond.a ? bond.b : bond.a
      if (!covalentAtoms.has(bond.cation)) ionScale.set(bond.cation, 0.6)
      if (!covalentAtoms.has(anion)) ionScale.set(anion, 1.6)
    }

    const atomColorByIndex: number[] = []
    const atomRadiusByIndex: number[] = []
    for (const atom of resolved.atoms) {
      const info = ELEMENTS[atom.element]
      const isSpace = representation === 'spaceFill'
      const radius = isSpace
        ? (info?.vanDerWaals ?? 1.4) * 0.55 * SCALE
        : Math.max(0.18, (info?.radius ?? 0.5) * 0.55) *
          SCALE *
          (ionScale.get(atom.index) ?? 1)
      atomRadiusByIndex[atom.index] = radius

      let color = info?.color ?? 0xcccccc
      if (overlays.enColors) {
        const c = chargeColors[atom.index]
        color = (c.r << 16) | (c.g << 8) | c.b
      }
      atomColorByIndex[atom.index] = color

      const selected =
        selectable &&
        selectedSide === side &&
        selectedAtom === atom.index
      // Builder: quiet ring on the Add attachment point when it isn’t selected
      const isAddCenter =
        state.mode === 'builder' &&
        atom.index === resolved.def.centralAtom &&
        !selected
      const mat = new THREE.MeshStandardMaterial({
        color,
        metalness: 0,
        roughness: 0.88,
        flatShading: false,
        emissive: selected ? 0x1a7a6d : isAddCenter ? 0x0e5c52 : color,
        emissiveIntensity: selected ? 0.22 : isAddCenter ? 0.12 : 0.04,
      })
      const mesh = new THREE.Mesh(new THREE.SphereGeometry(radius, 48, 36), mat)
      mesh.position.copy(posOf(atom.position))
      mesh.userData.atomIndex = selectable ? atom.index : -1
      mesh.userData.side = selectable ? side : undefined
      mesh.renderOrder = 10
      parent.add(mesh)
      if (selectable) this.atomMeshes.push(mesh)
      if (this.inducedActive && side) {
        mesh.userData.inducedSide = side
        this.inducedHitMeshes.push(mesh)
      }

      if (selected) {
        const halo = new THREE.Mesh(
          new THREE.SphereGeometry(radius * 1.18, 36, 28),
          new THREE.MeshBasicMaterial({
            color: 0x2de2c5,
            transparent: true,
            opacity: 0.18,
            side: THREE.BackSide,
            depthWrite: false,
          }),
        )
        mesh.add(halo)
      } else if (isAddCenter) {
        const halo = new THREE.Mesh(
          new THREE.SphereGeometry(radius * 1.14, 36, 28),
          new THREE.MeshBasicMaterial({
            color: 0xffd166,
            transparent: true,
            opacity: 0.14,
            side: THREE.BackSide,
            depthWrite: false,
          }),
        )
        mesh.add(halo)
      }

      const label = document.createElement('div')
      label.className = 'atom-label'
      const symbol = mol.labelPrefix
        ? `${mol.labelPrefix}${atom.element}`
        : atom.element
      const fc = fcByIndex[atom.index] ?? 0
      if (fc !== 0) {
        const chip = document.createElement('span')
        chip.className = `fc-badge ${fc > 0 ? 'fc-pos' : 'fc-neg'}`
        chip.textContent = formatFormalCharge(fc)
        label.append(document.createTextNode(symbol), chip)
      } else {
        label.textContent = symbol
      }
      if (selected) label.classList.add('selected')
      else if (isAddCenter) label.classList.add('add-center')
      const labelObj = new CSS2DObject(label)
      labelObj.position.set(0, radius + 0.12, 0)
      mesh.add(labelObj)
    }

    if (representation !== 'spaceFill') {
      for (const bond of resolved.bonds) {
        const bondSelected =
          selectable &&
          selectedSide === side &&
          state.selectedBond === bond.index
        const bondMeshes = bond.ionic
          ? this.addIonicBond(
              posOf(resolved.atoms[bond.a].position),
              posOf(resolved.atoms[bond.b].position),
              atomRadiusByIndex[bond.a] ?? 0.3,
              atomRadiusByIndex[bond.b] ?? 0.3,
              bondSelected,
            )
          : this.addBond(
              posOf(resolved.atoms[bond.a].position),
              posOf(resolved.atoms[bond.b].position),
              bond.order,
              bondSelected,
              atomColorByIndex[bond.a] ?? 0x7c8a96,
              atomColorByIndex[bond.b] ?? 0x7c8a96,
            )
        if (this.inducedActive && side) {
          for (const m of bondMeshes) {
            m.userData.inducedSide = side
            this.inducedHitMeshes.push(m)
          }
        }
        if (this.builderActive && selectable) {
          for (const m of bondMeshes) {
            m.userData.bondIndex = bond.index
            this.bondMeshes.push(m)
          }
        }
      }
    }

    if (showMeasures && overlays.bondLengths) {
      const space = representation === 'spaceFill'
      // When dipoles are also on, park length labels on the opposite side of the bond.
      const dodgeDipoles = !space && overlays.bondDipoles
      let centroid: THREE.Vector3 | null = null
      if (dodgeDipoles) {
        let cx = 0
        let cy = 0
        let cz = 0
        for (const atom of resolved.atoms) {
          const p = posOf(atom.position)
          cx += p.x
          cy += p.y
          cz += p.z
        }
        const n = Math.max(1, resolved.atoms.length)
        centroid = new THREE.Vector3(cx / n, cy / n, cz / n)
      }
      for (const bond of resolved.bonds) {
        const aPos = posOf(resolved.atoms[bond.a].position)
        const bPos = posOf(resolved.atoms[bond.b].position)
        const midWorld = aPos.clone().lerp(bPos, 0.5)
        const el = document.createElement('div')
        el.className = 'measure-label'
        el.textContent = `${bond.length.toFixed(2)} Å`
        const obj = new CSS2DObject(el)
        if (space) {
          // Float above the VdW overlap at the bond mid so labels stay readable.
          const r = Math.max(
            this.atomDisplayRadius(resolved.atoms[bond.a].element, representation),
            this.atomDisplayRadius(resolved.atoms[bond.b].element, representation),
          )
          obj.position.set(midWorld.x, midWorld.y + r * 0.4 + 0.22, midWorld.z)
        } else if (dodgeDipoles && centroid) {
          const bondDir = bPos.clone().sub(aPos)
          if (bondDir.lengthSq() < 1e-8) {
            obj.position.set(midWorld.x, midWorld.y + 0.28, midWorld.z)
          } else {
            bondDir.normalize()
            const liftDir = this.bondLateralLiftDir(midWorld, bondDir, centroid)
            // Opposite side from bond dipoles (which lift +liftDir).
            obj.position.copy(midWorld).addScaledVector(liftDir, -0.48)
          }
        } else {
          obj.position.set(midWorld.x, midWorld.y + 0.28, midWorld.z)
        }
        parent.add(obj)
      }
    }

    if (showMeasures && overlays.bondAngles && resolved.def.atoms.length > 2) {
      const focusSelected =
        selectable &&
        selectedSide === side &&
        selectedAtom !== null
          ? selectedAtom
          : null
      const c = geometryFocusAtom(resolved, focusSelected)
      const angleList = measuredAngles(resolved, c)
      const focusEl = resolved.atoms.find((a) => a.index === c)?.element
      if (angleList.length && resolved.atoms[c]) {
        const el = document.createElement('div')
        el.className = 'measure-label angle'
        const prefix = focusEl ? `Angles at ${focusEl}` : 'Angles'
        el.textContent = `${prefix}: ${formatAngleList(angleList)}`
        const obj = new CSS2DObject(el)
        const cp = posOf(resolved.atoms[c].position)
        obj.position.set(cp.x, cp.y + 1.1, cp.z)
        parent.add(obj)
      }
    }

    if (overlays.lonePairs) {
      for (const atom of resolved.atoms) {
        if (atom.lonePairs <= 0) continue
        this.addLonePairs(
          atom,
          resolved,
          representation,
          drawPlacement,
          atomRadiusByIndex[atom.index],
        )
      }
    }

    const cloudOpacity = cloudOpacityForState(state)
    if (cloudOpacity > 0.01) {
      this.addElectronCloud(
        resolved,
        clouds,
        cloudOpacity,
        drawPlacement,
        charges,
        cloudShift,
        false,
      )
    }

    if (overlays.bondDipoles) {
      this.attachTarget = parent
      this.addBondDipoleOverlays(mol, posOf, representation)
    }

    if (overlays.netDipole && polarity.netMagnitude > 0.2) {
      // IMF: parent to the molecule group so the arrow spins with drag between refreshes.
      // Single-molecule mode: draw in the scene root (placement already world-space).
      this.attachTarget = parent
      const geomPlacement: WorldPlacement = useGroup
        ? { offset: [0, 0, 0], rotation: placement.rotation }
        : placement
      const dir = new THREE.Vector3(...polarity.netDipole)
      this.addNetDipoleOverlay(
        mol,
        geomPlacement,
        dir,
        representation,
        !!useGroup,
      )
    }

    this.attachTarget = this.root
  }

  /** Unit direction off a bond, preferring away from the molecule centroid. */
  private bondLateralLiftDir(
    mid: THREE.Vector3,
    bondDir: THREE.Vector3,
    centroid: THREE.Vector3,
  ): THREE.Vector3 {
    const away = mid.clone().sub(centroid)
    let liftDir = away.clone().addScaledVector(bondDir, -away.dot(bondDir))
    if (liftDir.lengthSq() < 1e-8) {
      liftDir = new THREE.Vector3(0, 1, 0).cross(bondDir)
      if (liftDir.lengthSq() < 1e-8) liftDir = new THREE.Vector3(1, 0, 0).cross(bondDir)
    }
    return liftDir.normalize()
  }

  /**
   * Bond dipoles float just outside each polar bond (δ+ → δ−). Ball-and-stick
   * keeps them between atom surfaces along the bond; space-fill floats them
   * beside the bond mid (VdW spheres overlap, so an along-bond span is empty).
   */
  private addBondDipoleOverlays(
    mol: SceneMolecule,
    posOf: (local: Vec3) => THREE.Vector3,
    representation: Representation,
  ) {
    const space = representation === 'spaceFill'
    const clear = 0.08
    let cx = 0
    let cy = 0
    let cz = 0
    for (const atom of mol.resolved.atoms) {
      const p = posOf(atom.position)
      cx += p.x
      cy += p.y
      cz += p.z
    }
    const n = Math.max(1, mol.resolved.atoms.length)
    const centroid = new THREE.Vector3(cx / n, cy / n, cz / n)

    for (const bd of mol.polarity.bondDipoles) {
      if (bd.magnitude < 0.08) continue
      const posAtom = mol.resolved.atoms[bd.positiveAtom]
      const negAtom = mol.resolved.atoms[bd.negativeAtom]
      const pos = posOf(posAtom.position)
      const neg = posOf(negAtom.position)
      const mid = pos.clone().lerp(neg, 0.5)
      const bond = neg.clone().sub(pos)
      const bondLen = bond.length()
      if (bondLen < 1e-4) continue
      const dir = bond.normalize()
      const liftDir = this.bondLateralLiftDir(mid, dir, centroid)

      const rPos = this.atomDisplayRadius(posAtom.element, representation)
      const rNeg = this.atomDisplayRadius(negAtom.element, representation)

      if (space) {
        // VdW spheres overlap along covalent bonds — place beside the mid.
        const desired = Math.min(
          bondLen * 0.65,
          Math.max(0.55, 0.55 + bd.magnitude * SCALE * 0.35),
        )
        const shaftHalf = desired * 0.5
        // Clear the nearer sphere surface at the arrow tip farthest from mid.
        const clearMid = Math.max(
          Math.sqrt(Math.max(0, rPos * rPos - shaftHalf * shaftHalf)),
          Math.sqrt(Math.max(0, rNeg * rNeg - shaftHalf * shaftHalf)),
        )
        const lift = clearMid + 0.22
        const center = mid.clone().addScaledVector(liftDir, lift)
        this.addBondDipoleArrow(center, dir, desired, true)
        continue
      }

      // Along-bond span between atom surfaces (lateral = along the bond).
      const startDist = rPos + clear
      const endDist = bondLen - (rNeg + clear)
      const span = endDist - startDist
      if (span < 0.35) continue

      const desired = Math.min(
        span,
        Math.max(0.45, 0.5 + bd.magnitude * SCALE * 0.35),
      )
      const pad = (span - desired) * 0.5
      const axisCenter = pos
        .clone()
        .addScaledVector(dir, startDist + pad + desired * 0.5)
      const center = axisCenter.addScaledVector(liftDir, 0.3)
      this.addBondDipoleArrow(center, dir, desired, false)
    }
  }

  private atomDisplayRadius(element: string, representation: Representation): number {
    const info = ELEMENTS[element]
    return (
      (representation === 'spaceFill'
        ? (info?.vanDerWaals ?? 1.4) * 0.55
        : Math.max(0.18, (info?.radius ?? 0.5) * 0.55)) * SCALE
    )
  }

  /** Teaching-style bond dipole: ⊕ shaft → cone, blue to contrast net dipole. */
  private addBondDipoleArrow(
    center: THREE.Vector3,
    dir: THREE.Vector3,
    length: number,
    spaceFill: boolean,
  ) {
    const color = 0x5b6cff
    const headLen = spaceFill ? 0.28 : 0.26
    const shaftLen = Math.max(0.28, length - headLen)
    const shaftR = spaceFill ? 0.048 : 0.04
    const headR = spaceFill ? 0.13 : 0.115
    const crossHalf = spaceFill ? 0.13 : 0.115
    const crossR = shaftR * 0.95
    const origin = center.clone().addScaledVector(dir, -length * 0.5)

    const mat = new THREE.MeshStandardMaterial({
      color,
      emissive: color,
      emissiveIntensity: 0.45,
      metalness: 0.08,
      roughness: 0.4,
      depthTest: true,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    })

    const shaft = new THREE.Mesh(
      new THREE.CylinderGeometry(shaftR, shaftR, shaftLen, 16),
      mat,
    )
    shaft.position.copy(origin).addScaledVector(dir, shaftLen * 0.5)
    shaft.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir)
    shaft.renderOrder = 16
    this.attachTarget.add(shaft)

    const head = new THREE.Mesh(new THREE.ConeGeometry(headR, headLen, 18), mat)
    head.position.copy(origin).addScaledVector(dir, shaftLen + headLen * 0.5)
    head.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir)
    head.renderOrder = 16
    this.attachTarget.add(head)

    // ⊕ cross at the δ+ end (two bars in the plane ⟂ to the bond)
    let perp = new THREE.Vector3(0, 1, 0).cross(dir)
    if (perp.lengthSq() < 1e-8) perp = new THREE.Vector3(1, 0, 0).cross(dir)
    perp.normalize()
    const perp2 = new THREE.Vector3().crossVectors(dir, perp).normalize()
    for (const axis of [perp, perp2]) {
      const bar = new THREE.Mesh(
        new THREE.CylinderGeometry(crossR, crossR, crossHalf * 2, 12),
        mat,
      )
      bar.position.copy(origin)
      bar.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), axis)
      bar.renderOrder = 16
      this.attachTarget.add(bar)
    }
  }

  /**
   * Closest point to `p` on the ball-and-stick skeleton (atom centers and bond
   * segments), so an off-molecule centroid still lands on an atom or bond.
   */
  private nearestOnSkeleton(resolved: ResolvedMolecule, p: Vec3): Vec3 {
    let best: Vec3 = resolved.atoms[0]?.position ?? p
    let bestD = Infinity
    const consider = (q: Vec3) => {
      const d = Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2])
      if (d < bestD) {
        bestD = d
        best = q
      }
    }
    for (const atom of resolved.atoms) consider(atom.position)
    for (const bond of resolved.bonds) {
      const a = resolved.atoms[bond.a]?.position
      const b = resolved.atoms[bond.b]?.position
      if (!a || !b) continue
      const ab: Vec3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]]
      const lenSq = ab[0] ** 2 + ab[1] ** 2 + ab[2] ** 2
      if (lenSq < 1e-8) continue
      const t = Math.min(
        1,
        Math.max(
          0,
          ((p[0] - a[0]) * ab[0] + (p[1] - a[1]) * ab[1] + (p[2] - a[2]) * ab[2]) / lenSq,
        ),
      )
      consider([a[0] + ab[0] * t, a[1] + ab[1] * t, a[2] + ab[2] * t])
    }
    return best
  }

  /** Dipole origin in molecule-local Å (matches atom / measure conventions). */
  private dipoleCenterLocal(resolved: ResolvedMolecule): Vec3 {
    const isCustom =
      resolved.def.id === 'custom' || resolved.def.category === 'Builder'
    const isNonpolarDiatomic =
      resolved.atoms.length === 2 &&
      resolved.atoms[0].element === resolved.atoms[1].element
    if (isCustom) {
      let cx = 0
      let cy = 0
      let cz = 0
      for (const atom of resolved.atoms) {
        cx += atom.position[0]
        cy += atom.position[1]
        cz += atom.position[2]
      }
      const nAt = Math.max(1, resolved.atoms.length)
      return this.nearestOnSkeleton(resolved, [cx / nAt, cy / nAt, cz / nAt])
    }
    if (isNonpolarDiatomic) {
      return midpoint(resolved.atoms[0].position, resolved.atoms[1].position)
    }
    return (
      resolved.atoms[resolved.def.centralAtom]?.position ?? ([0, 0, 0] as Vec3)
    )
  }

  /**
   * Draw the net-dipole arrow + label into `attachTarget`.
   * `dir` is in the same frame as `geomPlacement` (group-local for IMF).
   * When `asDragFx`, meshes are tagged so live IMF refresh can replace them.
   */
  private addNetDipoleOverlay(
    mol: SceneMolecule,
    geomPlacement: WorldPlacement,
    dir: THREE.Vector3,
    representation: Representation,
    asDragFx: boolean,
  ) {
    const { resolved } = mol
    if (dir.lengthSq() < 1e-8) return
    const centerLocal = this.dipoleCenterLocal(resolved)
    const origin = this.worldVec(centerLocal, geomPlacement)
    const dirUnit = dir.clone().normalize()

    let maxProj = 0
    for (const atom of resolved.atoms) {
      const info = ELEMENTS[atom.element]
      const atomR =
        (representation === 'spaceFill'
          ? (info?.vanDerWaals ?? 1.4) * 0.55
          : Math.max(0.18, (info?.radius ?? 0.5) * 0.55)) * SCALE
      const rel = this.worldVec(atom.position, geomPlacement).sub(origin)
      maxProj = Math.max(maxProj, rel.dot(dirUnit) + atomR)
    }

    const baseLen = dir.length() * SCALE * 1.35
    const minClearLen = maxProj + (representation === 'spaceFill' ? 1.15 : 0.75)
    const arrowLen = Math.max(baseLen, minClearLen)
    const arrowVec = dirUnit.clone().multiplyScalar(arrowLen)

    const before = this.attachTarget.children.length
    this.addArrow(
      origin,
      arrowVec,
      0xff4d4d,
      true,
      representation === 'spaceFill',
    )

    const el = document.createElement('div')
    el.className = 'measure-label net-dipole'
    el.textContent = mol.labelPrefix
      ? `${mol.labelPrefix} net dipole`
      : 'Net dipole'
    const label = new CSS2DObject(el)
    label.position.copy(origin.clone().addScaledVector(dirUnit, arrowLen + 0.35))
    this.attachTarget.add(label)

    if (asDragFx) {
      for (let i = before; i < this.attachTarget.children.length; i++) {
        this.attachTarget.children[i].userData.inducedDragFx = true
      }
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
    lite = false,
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
    const segs = lite ? 24 : 36
    const rings = lite ? 16 : 24
    const mesh = new THREE.Mesh(
      new THREE.SphereGeometry(size * 0.5, segs, rings),
      mat,
    )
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
    mesh.userData.electronCloud = true
    mesh.userData.cloudBaseOpacity = opacity
    this.attachTarget.add(mesh)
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
      points.userData.electronCloud = true
      points.userData.cloudBaseOpacity = layer.opacity
      this.attachTarget.add(points)
    }
  }

  private addElectronCloud(
    resolved: ResolvedMolecule,
    clouds: number[],
    visibility: number,
    placement: WorldPlacement,
    charges: number[],
    cloudShift: Vec3[],
    lite = false,
  ) {
    const v = Math.max(0, Math.min(1, visibility))
    if (v < 0.02) return
    const maxAbs = Math.max(0.2, ...charges.map((c) => Math.abs(c)))

    // Clear layered shells — easy to read, still softly orbital.
    // Drag uses two shells + sparse sparkles so induction stays cheap but readable.
    for (const atom of resolved.atoms) {
      const t = Math.max(-1, Math.min(1, charges[atom.index] / maxAbs))
      // Electron-rich atoms get a fuller, warmer cloud
      const richness = Math.max(0.35, 0.55 - t * 0.45)
      const tint = cloudParticleColor(-richness)
      const warp = cloudShift[atom.index] ?? ([0, 0, 0] as Vec3)
      const pos = this.worldVec(atom.position, placement)
      const warpWorld = this.worldDir(warp, placement)
      const cloudR = clouds[atom.index] * SCALE * 1.05
      const glowLayers = lite
        ? [
            {
              scale: 1.9,
              opacity: 0.22 * richness,
              additive: false,
              lean: 1,
            },
            {
              scale: 1.25,
              opacity: 0.3 * richness,
              additive: false,
              lean: 0.65,
            },
          ]
        : [
            { scale: 2.05, opacity: 0.2 * richness, additive: false, lean: 1 },
            {
              scale: 1.45,
              opacity: 0.28 * richness,
              additive: false,
              lean: 0.7,
            },
            {
              scale: 0.95,
              opacity: 0.22 * richness,
              additive: false,
              lean: 0.35,
            },
          ]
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
          lite,
        )
      })
    }

    // Sparse soft sparkles — fewer samples while dragging
    const samples = buildElectronCloudSamples(
      resolved,
      lite ? 40 : 90,
      charges,
      cloudShift,
    )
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
        size: lite ? 1.05 : 1.15,
        opacity: (lite ? 0.08 : 0.1) * v,
        blending: THREE.NormalBlending,
        renderOrder: 2,
      },
    ])
  }

  private frameScene(molecules: SceneMolecule[], representation: Representation) {
    // View mode owns framing (pan / center-shift compensation) — don't yank the camera.
    if (this.builderViewActive) return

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

  /**
   * Ionic attraction: a row of short gold dashes between the ion surfaces (no
   * shared-pair stick), plus an invisible thicker cylinder so it stays clickable.
   */
  private addIonicBond(
    a: THREE.Vector3,
    b: THREE.Vector3,
    radiusA: number,
    radiusB: number,
    selected: boolean,
  ): THREE.Mesh[] {
    const meshes: THREE.Mesh[] = []
    const dir = new THREE.Vector3().subVectors(b, a)
    const len = dir.length()
    if (len < 1e-6) return meshes
    dir.normalize()
    const quat = new THREE.Quaternion().setFromUnitVectors(
      new THREE.Vector3(0, 1, 0),
      dir,
    )

    const start = radiusA + 0.06
    const end = len - radiusB - 0.06
    const span = end - start
    const dash = 0.1
    const gap = 0.075
    if (span > dash) {
      const count = Math.max(1, Math.floor((span + gap) / (dash + gap)))
      const used = count * dash + (count - 1) * gap
      const first = start + (span - used) / 2 + dash / 2
      const mat = new THREE.MeshStandardMaterial({
        color: selected ? 0x2de2c5 : 0xffd166,
        emissive: selected ? 0x1a7a6d : 0x8a6a1a,
        emissiveIntensity: 0.35,
        roughness: 0.7,
        metalness: 0,
      })
      for (let i = 0; i < count; i++) {
        const mesh = new THREE.Mesh(
          new THREE.CylinderGeometry(0.035, 0.035, dash, 10),
          mat,
        )
        mesh.position.copy(a).addScaledVector(dir, first + i * (dash + gap))
        mesh.quaternion.copy(quat)
        mesh.renderOrder = 10
        this.attachTarget.add(mesh)
        meshes.push(mesh)
      }
    }

    const pick = new THREE.Mesh(
      new THREE.CylinderGeometry(0.12, 0.12, len, 8),
      new THREE.MeshBasicMaterial({ visible: false }),
    )
    pick.position.copy(a).addScaledVector(dir, len / 2)
    pick.quaternion.copy(quat)
    this.attachTarget.add(pick)
    meshes.push(pick)
    return meshes
  }

  private addBond(
    a: THREE.Vector3,
    b: THREE.Vector3,
    order: number,
    selected: boolean,
    colorA = 0x7c8a96,
    colorB = 0x7c8a96,
  ): THREE.Mesh[] {
    const meshes: THREE.Mesh[] = []
    const dir = new THREE.Vector3().subVectors(b, a)
    const len = dir.length()
    const mid = new THREE.Vector3().addVectors(a, b).multiplyScalar(0.5)
    dir.normalize()

    const radius = order === 1 ? 0.08 : order === 2 ? 0.058 : 0.05
    const offsets =
      order === 1
        ? [0]
        : order === 2
          ? [-0.125, 0.125]
          : [-0.165, 0, 0.165]

    // Build a basis perpendicular to the bond for multi-bond offset
    const up = Math.abs(dir.y) < 0.9 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0)
    const side = new THREE.Vector3().crossVectors(dir, up).normalize()

    const halfLen = len * 0.48
    const tint = (hex: number) =>
      new THREE.Color(hex).lerp(new THREE.Color(0xb8c8c4), 0.12)

    const bondMat = (hex: number) =>
      new THREE.MeshStandardMaterial({
        color: selected ? 0x1a7a6d : tint(hex),
        metalness: 0,
        roughness: 0.9,
        flatShading: false,
      })
    const matA = bondMat(colorA)
    const matB = bondMat(colorB)

    const quat = new THREE.Quaternion().setFromUnitVectors(
      new THREE.Vector3(0, 1, 0),
      dir,
    )

    for (const off of offsets) {
      const geoA = new THREE.CylinderGeometry(radius, radius, halfLen, 24)
      const meshA = new THREE.Mesh(geoA, matA)
      meshA.position
        .copy(mid)
        .addScaledVector(dir, -halfLen * 0.5)
        .addScaledVector(side, off)
      meshA.quaternion.copy(quat)
      meshA.renderOrder = 10
      this.attachTarget.add(meshA)
      meshes.push(meshA)

      const geoB = new THREE.CylinderGeometry(radius, radius, halfLen, 24)
      const meshB = new THREE.Mesh(geoB, matB)
      meshB.position
        .copy(mid)
        .addScaledVector(dir, halfLen * 0.5)
        .addScaledVector(side, off)
      meshB.quaternion.copy(quat)
      meshB.renderOrder = 10
      this.attachTarget.add(meshB)
      meshes.push(meshB)
    }
    return meshes
  }

  private addLonePairs(
    atom: ResolvedMolecule['atoms'][number],
    resolved: ResolvedMolecule,
    representation: Representation,
    placement: WorldPlacement,
    sphereRadius = 0,
  ) {
    const info = ELEMENTS[atom.element]
    // Enlarged anion spheres would otherwise swallow their lone-pair lobes.
    const baseR = Math.max(
      sphereRadius,
      (representation === 'spaceFill'
        ? (info?.vanDerWaals ?? 1.4) * 0.55
        : Math.max(0.22, (info?.radius ?? 0.5) * 0.85)) * SCALE,
    )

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
      if (bonded === 0 && atom.lonePairs === 4) {
        const tet: [number, number, number][] = [
          [1, 1, 1],
          [1, -1, -1],
          [-1, 1, -1],
          [-1, -1, 1],
        ]
        for (const [x, y, z] of tet) {
          dirs.push(new THREE.Vector3(x, y, z).normalize())
        }
      } else {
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
    }

    for (const dir of dirs) {
      const dotAxis =
        Math.abs(dir.y) < 0.9
          ? new THREE.Vector3().crossVectors(dir, new THREE.Vector3(0, 1, 0)).normalize()
          : new THREE.Vector3().crossVectors(dir, new THREE.Vector3(1, 0, 0)).normalize()

      const pairGroup = new THREE.Group()

      // Soft translucent orbital lobe enclosing the lone pair
      const cloudMat = new THREE.MeshStandardMaterial({
        color: 0xf7d859,
        transparent: true,
        opacity: 0.26,
        roughness: 0.75,
        depthWrite: false,
      })
      const cloud = new THREE.Mesh(new THREE.SphereGeometry(0.24, 18, 14), cloudMat)
      cloud.scale.set(0.95, 1.35, 0.95)
      cloud.position.copy(center).addScaledVector(dir, baseR + 0.24)
      cloud.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir)
      cloud.renderOrder = 9
      pairGroup.add(cloud)

      const lobeMat = new THREE.MeshStandardMaterial({
        color: 0xf6c933,
        emissive: 0xd49b00,
        emissiveIntensity: 0.22,
        roughness: 0.7,
      })
      for (const sign of [-1, 1] as const) {
        const lobe = new THREE.Mesh(new THREE.SphereGeometry(0.085, 16, 14), lobeMat)
        lobe.position.copy(center).addScaledVector(dir, baseR + 0.3)
        lobe.position.addScaledVector(dotAxis, sign * 0.095)
        lobe.renderOrder = 10
        pairGroup.add(lobe)
      }
      this.attachTarget.add(pairGroup)
    }
  }

  private addArrow(
    origin: THREE.Vector3,
    vector: THREE.Vector3,
    color: number,
    bold: boolean,
    alwaysVisible = false,
  ) {
    const length = Math.max(0.35, vector.length())
    const dir = vector.clone().normalize()
    const headLen = bold ? 0.36 : 0.24
    const shaftLen = Math.max(0.2, length - headLen)
    const mid = origin.clone().addScaledVector(dir, shaftLen * 0.5)

    const mat = new THREE.MeshStandardMaterial({
      color,
      emissive: color,
      emissiveIntensity: 0.25,
      metalness: 0.05,
      roughness: 0.55,
      depthTest: !alwaysVisible,
    })

    const shaftRadius = bold ? 0.068 : 0.042
    const shaft = new THREE.Mesh(
      new THREE.CylinderGeometry(shaftRadius, shaftRadius, shaftLen, 14),
      mat,
    )
    shaft.position.copy(mid)
    shaft.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir)
    shaft.renderOrder = 14
    this.attachTarget.add(shaft)

    const head = new THREE.Mesh(
      new THREE.ConeGeometry(bold ? 0.17 : 0.12, headLen, 16),
      mat,
    )
    head.position.copy(origin).addScaledVector(dir, shaftLen + headLen * 0.5)
    head.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir)
    head.renderOrder = 14
    this.attachTarget.add(head)
  }
}
