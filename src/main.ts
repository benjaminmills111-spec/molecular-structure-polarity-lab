import './style.css'
import { ELEMENTS } from './data/elements'
import { getMolecule } from './data/molecules'
import { resolveMolecule } from './model/geometry'
import type { Vec3 } from './data/molecules'
import {
  addSubstituent,
  bondAtoms,
  bondRejectReason,
  changeBondOrder,
  completeIonicBonds,
  createEmptyBuilder,
  fillHydrogens,
  ionChargeChangeReason,
  paletteIonCharge,
  removeAtom,
  replaceAtom,
  resolveBuilder,
  setActiveCenter,
  setAtomIonCharge,
  setCentralAtom,
  snapBondToTypical,
  type BuilderPaletteTarget,
  type BuilderState,
  type BuilderTool,
} from './model/builder'
import {
  builderToStudyDef,
  cloneBuilder,
  snapToVsepr,
  snapWholeMoleculeToVsepr,
} from './model/builderSmart'
import {
  computeInteraction,
  moleculeExtent,
  type WorldPlacement,
} from './model/interaction'
import { computePolarity, partialCharges } from './model/polarity'
import { composeOrientation } from './model/orientation'
import { hasIonicBond, isIonicBond } from './model/ionic'
import { formatFormalChargeSuper } from './model/formalCharge'
import { isMultivalent } from './data/ionCharges'
import {
  DEFAULT_ORIENTATION,
  cloudOpacityForState,
  isBuilderMode,
  isInducedMode,
  isVisualizerMode,
  overlaysForMode,
  withCloudOpacity,
  type LabMode,
  type LabState,
  type MoleculeOrientation,
  type OverlayState,
  type Representation,
  type TopTab,
} from './model/types'
import { MoleculeScene, type SceneMolecule } from './scene/MoleculeScene'
import {
  bindControls,
  imfTypeExplanation,
  imfStrengthHtml,
  imfTypeHtml,
  mountShell,
  orientReadoutHtml,
  syncViewportLegend,
} from './ui/controls'

const ALL_MODES: LabMode[] = ['geometry', 'polarity', 'induced', 'builder']

function parseParams(): Pick<LabState, 'moleculeId' | 'mode' | 'embed'> {
  const params = new URLSearchParams(window.location.search)
  const rawId = params.get('molecule') ?? 'h2o'
  // Custom only exists after a builder load in this session
  const moleculeId = rawId === 'custom' ? 'h2o' : getMolecule(rawId).id
  // Legacy ?mode=explore / ?mode=bonds → Geometry focus
  const rawMode = params.get('mode') ?? 'geometry'
  const modeParam =
    rawMode === 'explore' || rawMode === 'bonds' ? 'geometry' : rawMode
  const mode: LabMode = ALL_MODES.includes(modeParam as LabMode)
    ? (modeParam as LabMode)
    : 'geometry'
  const embed = params.get('embed') === '1'
  return { moleculeId, mode, embed }
}

function degToRad(orient: MoleculeOrientation): Vec3 {
  const d = Math.PI / 180
  return [orient.x * d, orient.y * d, orient.z * d]
}

function createState(): LabState {
  const { moleculeId, mode, embed } = parseParams()
  return {
    moleculeId,
    mode,
    representation: 'ballStick',
    overlays: overlaysForMode(mode),
    cloudOpacity: 0,
    inducedCloudOpacity: 0.65,
    builderCloudOpacity: 0,
    inducedMoleculeAId: moleculeId,
    moleculeBId: moleculeId === 'h2o' ? 'hf' : 'h2o',
    separation: 5.5,
    orientationA: { ...DEFAULT_ORIENTATION },
    orientationB: { ...DEFAULT_ORIENTATION },
    builderViewOrient: { ...DEFAULT_ORIENTATION },
    enOverrides: {},
    bondOrderOverrides: {},
    selectedSide: null,
    selectedAtom: null,
    selectedBond: null,
    builder: createEmptyBuilder(),
    builderPast: [],
    builderFuture: [],
    customMolecule: null,
    customMoleculeA: null,
    customMoleculeB: null,
    embed,
  }
}

function syncUrl(state: LabState) {
  const params = new URLSearchParams()
  params.set('molecule', state.moleculeId)
  params.set('mode', state.mode)
  if (state.embed) params.set('embed', '1')
  const next = `${window.location.pathname}?${params.toString()}`
  window.history.replaceState(null, '', next)
}

const app = document.querySelector<HTMLDivElement>('#app')!
const { canvasHost } = mountShell(app)
const scene = new MoleculeScene(canvasHost)

let viewportToastTimer: ReturnType<typeof setTimeout> | null = null

/** Brief toast over the 3D view (e.g. why a Bond-tool link was refused). */
function showViewportToast(message: string) {
  const el = app.querySelector('#viewport-toast') as HTMLElement | null
  if (!el) return
  el.textContent = message
  el.hidden = false
  el.classList.remove('is-leaving')
  // Retrigger enter animation when the same message fires twice.
  void el.offsetWidth
  el.classList.add('is-visible')
  if (viewportToastTimer) clearTimeout(viewportToastTimer)
  viewportToastTimer = setTimeout(() => {
    el.classList.add('is-leaving')
    el.classList.remove('is-visible')
    viewportToastTimer = setTimeout(() => {
      el.hidden = true
      el.classList.remove('is-leaving')
      viewportToastTimer = null
    }, 180)
  }, 3200)
}

let state = createState()
/** Remember last Geometry/Bonds/Polarity focus when leaving Molecule Visualizer. */
let lastVisualizerMode: LabMode = isVisualizerMode(state.mode)
  ? state.mode
  : 'geometry'

function molecule(id: string, side?: 'A' | 'B') {
  if (side === 'A') return getMolecule(id, state.customMoleculeA)
  if (side === 'B') return getMolecule(id, state.customMoleculeB)
  return getMolecule(id, state.customMolecule)
}

function getEn(element: string, index: number): number {
  if (state.enOverrides[index] !== undefined) return state.enOverrides[index]
  return ELEMENTS[element]?.en ?? 2.5
}

function commitBuilder(
  next: BuilderState,
  extras: Partial<LabState> = {},
  label = 'edit',
) {
  state = {
    ...state,
    ...extras,
    builderPast: [
      ...state.builderPast.slice(-49),
      { builder: cloneBuilder(state.builder), label },
    ],
    builderFuture: [],
    builder: completeIonicBonds(next),
  }
  render()
}

/** "Fe³⁺" for a placed metal with a chosen charge, else the element symbol. */
function atomTag(builder: BuilderState, index: number): string {
  const atom = builder.atoms[index]
  if (!atom) return 'atom'
  return atom.ionCharge === undefined
    ? atom.element
    : `${atom.element}${formatFormalChargeSuper(atom.ionCharge)}`
}

function paletteTag(builder: BuilderState): string {
  const charge = isMultivalent(builder.paletteElement)
    ? paletteIonCharge(builder, builder.paletteElement)
    : undefined
  return charge === undefined
    ? builder.paletteElement
    : `${builder.paletteElement}${formatFormalChargeSuper(charge)}`
}

const ORDER_NAMES = { 1: 'single', 2: 'double', 3: 'triple' } as const

/** Selection / re-center only — not an undoable edit. */
function applyBuilder(
  next: BuilderState,
  extras: Partial<LabState> = {},
) {
  state = {
    ...state,
    ...extras,
    builder: next,
  }
  render()
}

/** Change a bond order (stripping H if needed) and keep the selection on the same atom/bond. */
function commitBondOrder(bondIndex: number, order: 1 | 2 | 3): boolean {
  const prev = state.builder
  const { state: next, removed } = changeBondOrder(prev, bondIndex, order)
  if (next === prev) return false
  const mapAtom = (i: number | null): number | null =>
    i === null || removed.includes(i) ? null : i - removed.filter((r) => r < i).length
  let selectedBond: number | null = null
  const oldBond = state.selectedBond !== null ? prev.bonds[state.selectedBond] : undefined
  if (oldBond) {
    const a = mapAtom(oldBond.a)
    const b = mapAtom(oldBond.b)
    const idx = next.bonds.findIndex(
      (bd) => (bd.a === a && bd.b === b) || (bd.a === b && bd.b === a),
    )
    selectedBond = idx >= 0 ? idx : null
  }
  const bond = prev.bonds[bondIndex]
  commitBuilder(
    next,
    {
      selectedAtom: mapAtom(state.selectedAtom),
      selectedBond,
    },
    bond
      ? `make ${prev.atoms[bond.a]?.element}–${prev.atoms[bond.b]?.element} ${ORDER_NAMES[order]}`
      : 'change bond',
  )
  return true
}

/** Why clicking bond `bondIndex` could not change its order. */
function bondOrderRejectReason(builder: BuilderState, bondIndex: number): string {
  const bond = builder.bonds[bondIndex]
  if (!bond) return 'That bond can’t change order.'
  const a = builder.atoms[bond.a]?.element ?? ''
  const b = builder.atoms[bond.b]?.element ?? ''
  if (isIonicBond(builder.atoms, builder.bonds, bond)) {
    return `The ${a}–${b} bond is ionic, so it stays a single attraction.`
  }
  return `The ${a}–${b} bond can’t change order without breaking the atoms’ valence.`
}

/** Selection to keep after undo / redo, dropped when that atom or bond no longer exists. */
function keptSelection(builder: BuilderState): Partial<LabState> {
  const atom =
    state.selectedSide === 'A' &&
    state.selectedAtom !== null &&
    state.selectedAtom < builder.atoms.length
      ? state.selectedAtom
      : null
  const bond =
    state.selectedBond !== null && state.selectedBond < builder.bonds.length
      ? state.selectedBond
      : null
  return {
    selectedSide: atom !== null ? 'A' : null,
    selectedAtom: atom,
    selectedBond: bond,
  }
}

function undoBuilder() {
  const prev = state.builderPast[state.builderPast.length - 1]
  if (!prev) return
  const paletteElement = state.builder.paletteElement
  const builder = { ...cloneBuilder(prev.builder), paletteElement }
  state = {
    ...state,
    builderPast: state.builderPast.slice(0, -1),
    builderFuture: [
      { builder: cloneBuilder(state.builder), label: prev.label },
      ...state.builderFuture,
    ],
    builder,
    ...keptSelection(builder),
  }
  render()
}

function redoBuilder() {
  const next = state.builderFuture[0]
  if (!next) return
  const paletteElement = state.builder.paletteElement
  const builder = { ...cloneBuilder(next.builder), paletteElement }
  state = {
    ...state,
    builderPast: [
      ...state.builderPast,
      { builder: cloneBuilder(state.builder), label: next.label },
    ],
    builderFuture: state.builderFuture.slice(1),
    builder,
    ...keptSelection(builder),
  }
  render()
}

function deleteSelectedBuilderAtom() {
  if (!isBuilderMode(state.mode)) return
  if (state.selectedSide !== 'A' || state.selectedAtom === null) return
  commitBuilder(
    removeAtom(state.builder, state.selectedAtom),
    {
      selectedSide: null,
      selectedAtom: null,
      selectedBond: null,
    },
    `delete ${atomTag(state.builder, state.selectedAtom)}`,
  )
}

function buildScenePack() {
  if (isBuilderMode(state.mode)) {
    const resolvedA = resolveBuilder(state.builder, getEn)
    const polarity = computePolarity(resolvedA)
    const zeroShift = resolvedA.atoms.map(() => [0, 0, 0] as Vec3)
    const mol: SceneMolecule = {
      resolved: resolvedA,
      placement: {
        offset: [0, 0, 0],
        rotation: degToRad(state.builderViewOrient),
      },
      charges: partialCharges(resolvedA),
      cloudShift: zeroShift,
      polarity,
      showMeasures: true,
      selectable: true,
      side: 'A',
    }
    return {
      defA: resolvedA.def,
      resolvedA,
      resolvedB: null as ReturnType<typeof resolveMolecule> | null,
      polarity,
      molecules: resolvedA.atoms.length ? [mol] : [],
      interaction: null as ReturnType<typeof computeInteraction> | null,
    }
  }

  const induced = isInducedMode(state.mode)
  const defA = molecule(
    induced ? state.inducedMoleculeAId : state.moleculeId,
    induced ? 'A' : undefined,
  )
  const resolvedA = resolveMolecule(defA, state, getEn)

  if (!induced) {
    const polarity = computePolarity(resolvedA)
    const zeroShift = resolvedA.atoms.map(() => [0, 0, 0] as Vec3)
    const mol: SceneMolecule = {
      resolved: resolvedA,
      placement: { offset: [0, 0, 0], rotation: [0, 0, 0] },
      charges: partialCharges(resolvedA),
      cloudShift: zeroShift,
      polarity,
      showMeasures: true,
      selectable: true,
      side: 'A',
    }
    return {
      defA,
      resolvedA,
      resolvedB: null as ReturnType<typeof resolveMolecule> | null,
      polarity,
      molecules: [mol],
      interaction: null as ReturnType<typeof computeInteraction> | null,
    }
  }

  return buildInducedPack(state.orientationA, state.orientationB)
}

/** IMF scene pack for the given molecule orientations (degrees). */
function buildInducedPack(
  orientationA: MoleculeOrientation,
  orientationB: MoleculeOrientation,
) {
  const defA = molecule(state.inducedMoleculeAId, 'A')
  const defB = molecule(state.moleculeBId, 'B')
  const resolvedA = resolveMolecule(defA, state, getEn)
  const resolvedB = resolveMolecule(defB, state, getEn)
  void moleculeExtent(resolvedA)
  void moleculeExtent(resolvedB)

  const half = state.separation / 2
  const placeA: WorldPlacement = {
    offset: [-half, 0, 0],
    rotation: degToRad(orientationA),
  }
  const placeB: WorldPlacement = {
    offset: [half, 0, 0],
    rotation: degToRad(orientationB),
  }

  const interaction = computeInteraction(resolvedA, resolvedB, placeA, placeB)

  const molecules: SceneMolecule[] = [
    {
      resolved: resolvedA,
      placement: placeA,
      charges: interaction.chargesA,
      cloudShift: interaction.cloudShiftA,
      polarity: interaction.polarityA,
      showMeasures: true,
      selectable: true,
      side: 'A',
      labelPrefix: 'A·',
    },
    {
      resolved: resolvedB,
      placement: placeB,
      charges: interaction.chargesB,
      cloudShift: interaction.cloudShiftB,
      polarity: interaction.polarityB,
      showMeasures: false,
      selectable: true,
      side: 'B',
      labelPrefix: 'B·',
    },
  ]

  return {
    defA,
    resolvedA,
    resolvedB,
    polarity: interaction.polarityA,
    molecules,
    interaction,
  }
}

function patchSliderReadouts() {
  const cloudVal = cloudOpacityForState(state)
  const cloud = document.querySelector('#cloud-opacity-readout')
  if (cloud) {
    cloud.textContent = `${Math.round(cloudVal * 100)}%`
  }
  const cloudSummary = document.querySelector('#view-cloud-summary')
  if (cloudSummary) cloudSummary.textContent = `${Math.round(cloudVal * 100)}%`
  const cloudChip = document.querySelector<HTMLElement>('#view-cloud-chip')
  if (cloudChip) cloudChip.style.setProperty('--cloud', cloudVal.toFixed(4))
  const cloudField = document.querySelector(
    '.cloud-slider-field',
  ) as HTMLElement | null
  if (cloudField) {
    cloudField.style.setProperty('--cloud', cloudVal.toFixed(4))
  }
  const sep = document.querySelector('#separation-readout')
  if (sep) sep.textContent = `${state.separation.toFixed(1)} Å`
  const sepField = document.querySelector(
    '.separation-slider-field',
  ) as HTMLElement | null
  if (sepField) {
    sepField.style.setProperty(
      '--sep',
      ((state.separation - 2.5) / 7.5).toFixed(4),
    )
  }

  const aReadout = document.querySelector('#orient-a-readout')
  if (aReadout) aReadout.innerHTML = orientReadoutHtml(state.orientationA)
  const bReadout = document.querySelector('#orient-b-readout')
  if (bReadout) bReadout.innerHTML = orientReadoutHtml(state.orientationB)
}

function softRender() {
  const pack = buildScenePack()
  scene.builderActive = isBuilderMode(state.mode)
  scene.builderViewActive =
    isBuilderMode(state.mode) && state.builder.tool === 'view'
  scene.inducedActive = isInducedMode(state.mode)
  scene.update(state, pack.molecules, pack.interaction)
  patchSliderReadouts()
  const legend = document.querySelector('#legend') as HTMLElement | null
  if (legend) syncViewportLegend(legend, state)
  return pack
}

function patchInteractionInspector(
  existingPack?: ReturnType<typeof buildScenePack>,
) {
  const pack = existingPack ?? buildScenePack()
  if (!pack.interaction) return
  const ix = pack.interaction
  const setText = (id: string, text: string) => {
    const el = document.querySelector(`#${id}`)
    if (el) el.textContent = text
  }
  const strengthEl = document.querySelector('#inspect-strength')
  if (strengthEl) {
    strengthEl.innerHTML = imfStrengthHtml(ix)
  }
  const typeEl = document.querySelector('#inspect-type')
  if (typeEl) typeEl.innerHTML = imfTypeHtml(ix.interactionType)
  setText('inspect-summary', ix.summary)
  const distLabel = ix.hydrogenBonds.length
    ? ix.hydrogenBonds.map((hb) => `${hb.distance.toFixed(1)} Å`).join(', ')
    : ''
  setText(
    'inspect-hbond-dist',
    distLabel
      ? `${ix.hydrogenBonds.length > 1 ? 'Distances' : 'Distance'}: ${distLabel}`
      : '',
  )
  setText('inspect-imf-body', imfTypeExplanation(ix.interactionType).body)
  const tip = document.querySelector('.inspector .notes')
  if (tip) tip.textContent = ix.tip
}

function syncBuilderPointer() {
  const building = isBuilderMode(state.mode)
  const viewTool = building && state.builder.tool === 'view'
  scene.builderActive = building
  scene.builderViewActive = viewTool
  scene.inducedActive = isInducedMode(state.mode)
  scene.onEmptyClick = null
  scene.onAtomDrag = null
  // IMF / builder View: spin the molecule group live; orientation bakes on pointer-up.
  const applyInducedRotations = (
    o: MoleculeOrientation,
    rotations: { axis: Vec3; angle: number }[],
  ): MoleculeOrientation => {
    let v: Vec3 = [o.x, o.y, o.z]
    for (const r of rotations) {
      v = composeOrientation(v, r.axis, r.angle)
    }
    return { x: v[0], y: v[1], z: v[2] }
  }
  scene.onInducedLiveClouds = isInducedMode(state.mode)
    ? (side, rotations) => {
        // Preview only — keep app state unchanged so the drag quaternion stays valid.
        const orientationA =
          side === 'A' && rotations.length
            ? applyInducedRotations(state.orientationA, rotations)
            : state.orientationA
        const orientationB =
          side === 'B' && rotations.length
            ? applyInducedRotations(state.orientationB, rotations)
            : state.orientationB
        const pack = buildInducedPack(orientationA, orientationB)
        scene.refreshInducedDragFx(
          pack.molecules,
          pack.interaction,
          cloudOpacityForState(state),
          state.overlays.netDipole,
          state.representation,
        )
        patchInteractionInspector(pack)
      }
    : null
  scene.onInducedRotate = isInducedMode(state.mode)
    ? (side, rotations) => {
        if (rotations.length) {
          if (side === 'A') {
            state = {
              ...state,
              orientationA: applyInducedRotations(state.orientationA, rotations),
            }
          } else {
            state = {
              ...state,
              orientationB: applyInducedRotations(state.orientationB, rotations),
            }
          }
        }
        const pack = softRender()
        patchInteractionInspector(pack)
      }
    : null
  scene.onBuilderViewRotate = viewTool
    ? (rotations) => {
        if (rotations.length) {
          state = {
            ...state,
            builderViewOrient: applyInducedRotations(
              state.builderViewOrient,
              rotations,
            ),
          }
        }
        softRender()
      }
    : null
  scene.onBondClick =
    building && state.builder.tool !== 'bond' && state.builder.tool !== 'view'
      ? (bondIndex) => {
          const bond = state.builder.bonds[bondIndex]
          if (!bond) return
          for (let step = 1; step <= 2; step++) {
            const candidate = (((bond.order - 1 + step) % 3) + 1) as 1 | 2 | 3
            if (commitBondOrder(bondIndex, candidate)) return
          }
          showViewportToast(bondOrderRejectReason(state.builder, bondIndex))
        }
      : null
  scene.onAtomDragEnd = null
}

function setMode(mode: LabMode) {
  if (isVisualizerMode(mode)) lastVisualizerMode = mode
  const leavingBuilder = isBuilderMode(state.mode) && !isBuilderMode(mode)
  state = {
    ...state,
    mode,
    overlays: overlaysForMode(mode),
    selectedSide: null,
    selectedAtom: null,
    selectedBond: null,
    ...(leavingBuilder
      ? { builderViewOrient: { ...DEFAULT_ORIENTATION } }
      : {}),
  }
  syncUrl(state)
  render()
}

const refreshUi = bindControls(app, {
  onMolecule(id) {
    if (isInducedMode(state.mode)) {
      state = {
        ...state,
        inducedMoleculeAId: id,
        selectedSide: null,
        selectedAtom: null,
        selectedBond: null,
      }
      render()
      return
    }
    state = {
      ...state,
      moleculeId: id,
      selectedSide: null,
      selectedAtom: null,
      selectedBond: null,
    }
    syncUrl(state)
    render()
  },
  onMoleculeB(id) {
    state = {
      ...state,
      moleculeBId: id,
      selectedSide: state.selectedSide === 'B' ? null : state.selectedSide,
      selectedAtom: state.selectedSide === 'B' ? null : state.selectedAtom,
      selectedBond: state.selectedSide === 'B' ? null : state.selectedBond,
    }
    render()
  },
  onSeparation(value) {
    state = { ...state, separation: value }
    softRender()
    patchInteractionInspector()
  },
  onOrient(which, axis, value) {
    if (which === 'A') {
      state = {
        ...state,
        orientationA: { ...state.orientationA, [axis]: value },
      }
    } else {
      state = {
        ...state,
        orientationB: { ...state.orientationB, [axis]: value },
      }
    }
    softRender()
    patchInteractionInspector()
  },
  onOrientAction(which, action) {
    // Flip turns 180° about world Y; Snap rounds each angle to the nearest 90°.
    const snap90 = (deg: number) => (((Math.round(deg / 90) * 90) % 360) + 360) % 360
    const next = (o: MoleculeOrientation): MoleculeOrientation => {
      if (action === 'reset') return { x: 0, y: 0, z: 0 }
      if (action === 'snap') {
        return { x: snap90(o.x), y: snap90(o.y), z: snap90(o.z) }
      }
      const v = composeOrientation([o.x, o.y, o.z], [0, 1, 0], Math.PI)
      return { x: v[0], y: v[1], z: v[2] }
    }
    if (which === 'A') {
      state = { ...state, orientationA: next(state.orientationA) }
    } else {
      state = { ...state, orientationB: next(state.orientationB) }
    }
    softRender()
    patchInteractionInspector()
  },
  onTopTab(tab: TopTab) {
    if (tab === 'visualizer') {
      setMode(isVisualizerMode(lastVisualizerMode) ? lastVisualizerMode : 'geometry')
      return
    }
    if (tab === 'induced') {
      setMode('induced')
      return
    }
    setMode('builder')
  },
  onMode(mode) {
    setMode(mode)
  },
  onRepresentation(rep: Representation) {
    state = { ...state, representation: rep }
    render()
  },
  onCloudOpacity(value: number) {
    state = withCloudOpacity(state, value)
    softRender()
  },
  onOverlay(key: keyof OverlayState, value: boolean) {
    state = {
      ...state,
      overlays: { ...state.overlays, [key]: value },
    }
    render()
  },
  onSelectAtom(side, index) {
    handleAtomSelect(side, index)
  },
  onBuilderTool(tool: BuilderTool) {
    // Bond requires a selected atom to enter; clicking Bond again still exits.
    if (tool === 'bond' && state.builder.tool !== 'bond') {
      if (
        state.selectedSide !== 'A' ||
        state.selectedAtom === null ||
        state.selectedAtom >= state.builder.atoms.length
      ) {
        return
      }
    }
    // Bond / View toggle off → back to Add (substituent).
    const nextTool =
      (tool === 'bond' && state.builder.tool === 'bond') ||
      (tool === 'view' && state.builder.tool === 'view')
        ? 'substituent'
        : tool
    state = {
      ...state,
      builder: { ...state.builder, tool: nextTool },
    }
    render()
  },
  onBuilderPaletteTarget(target: BuilderPaletteTarget) {
    if (target === 'substituent' && !state.builder.atoms.length) return
    state = {
      ...state,
      builder: { ...state.builder, paletteTarget: target },
    }
    render()
  },
  onBuilderElement(element) {
    state = {
      ...state,
      builder: {
        ...state.builder,
        paletteElement: element,
        tool: 'substituent',
      },
    }
    render()
  },
  onBuilderIonCharge(charge) {
    const element = state.builder.paletteElement
    state = {
      ...state,
      builder: {
        ...state.builder,
        paletteIonCharge: { ...state.builder.paletteIonCharge, [element]: charge },
      },
    }
    render()
  },
  onBuilderSetAtomCharge(atomIndex, charge) {
    const reason = ionChargeChangeReason(state.builder, atomIndex, charge)
    if (reason) {
      showViewportToast(reason)
      return
    }
    const next = setAtomIonCharge(state.builder, atomIndex, charge)
    if (next !== state.builder) {
      commitBuilder(
        next,
        {},
        `switch to ${state.builder.atoms[atomIndex].element}${formatFormalChargeSuper(charge)}`,
      )
    }
  },
  onBuilderSetActiveCenter(atomIndex) {
    applyBuilder(setActiveCenter(state.builder, atomIndex), {
      selectedSide: 'A',
      selectedAtom: atomIndex,
      selectedBond: null,
    })
  },
  onBuilderAutoSelectAdded(enabled) {
    // Resync selection to the active center so the next Add grows from there,
    // not from a previously placed (unselected) substituent.
    const hasAtoms = state.builder.atoms.length > 0
    state = {
      ...state,
      builder: { ...state.builder, autoSelectAdded: enabled },
      selectedSide: hasAtoms ? 'A' : state.selectedSide,
      selectedAtom: hasAtoms ? state.builder.centralAtom : state.selectedAtom,
      selectedBond: hasAtoms ? null : state.selectedBond,
    }
    render()
  },
  onBuilderAddSubstituent() {
    if (!state.builder.atoms.length) {
      const next = setCentralAtom(state.builder, state.builder.paletteElement)
      commitBuilder(
        { ...next, tool: 'substituent' },
        {
          selectedSide: 'A',
          selectedAtom: next.centralAtom,
          selectedBond: null,
        },
        `place ${paletteTag(state.builder)}`,
      )
      return
    }
    // Always grow from the active central atom. Clicking an atom promotes it
    // to center; do not attach to a stale selection that is not the center.
    const parent = state.builder.centralAtom
    const element = state.builder.paletteElement
    const next = addSubstituent(state.builder, element, undefined, parent)
    if (next === state.builder) return
    const newIndex = next.atoms.length - 1
    const follow =
      state.builder.autoSelectAdded && element !== 'H' && newIndex >= 0
    if (follow) {
      const focused = setActiveCenter(
        { ...next, tool: 'substituent' },
        newIndex,
      )
      commitBuilder(
        focused,
        {
          selectedSide: 'A',
          selectedAtom: newIndex,
          selectedBond: null,
        },
        `add ${paletteTag(state.builder)}`,
      )
      return
    }
    commitBuilder(
      { ...next, tool: 'substituent' },
      {
        selectedSide: 'A',
        selectedAtom: parent,
        selectedBond: null,
      },
      `add ${paletteTag(state.builder)}`,
    )
  },
  onBuilderBondOrder(order) {
    state = {
      ...state,
      builder: { ...state.builder, bondOrder: order },
    }
    render()
  },
  onBuilderFillHydrogens() {
    const next = fillHydrogens(state.builder)
    if (next === state.builder) return
    const added = next.atoms.length - state.builder.atoms.length
    commitBuilder(next, {}, added === 1 ? 'add H' : `add ${added} H`)
  },
  onBuilderReplaceSelected() {
    if (!state.builder.atoms.length) return
    if (
      state.selectedSide !== 'A' ||
      state.selectedAtom === null ||
      state.selectedAtom >= state.builder.atoms.length
    ) {
      return
    }
    const targetIndex = state.selectedAtom
    const next = replaceAtom(
      state.builder,
      targetIndex,
      state.builder.paletteElement,
    )
    if (next === state.builder) return
    const before = state.builder.atoms[targetIndex]
    const after = next.atoms[targetIndex]
    const label =
      before.element === after.element
        ? `switch to ${atomTag(next, targetIndex)}`
        : `replace ${atomTag(state.builder, targetIndex)} with ${atomTag(next, targetIndex)}`
    commitBuilder(
      next,
      {
        selectedSide: 'A',
        selectedAtom: targetIndex,
        selectedBond: null,
      },
      label,
    )
  },
  onBuilderDeleteSelected() {
    deleteSelectedBuilderAtom()
  },
  onBuilderClear() {
    if (!state.builder.atoms.length && !state.builder.bonds.length) return
    const empty = createEmptyBuilder()
    commitBuilder(
      {
        ...empty,
        autoSelectAdded: state.builder.autoSelectAdded,
        paletteElement: state.builder.paletteElement,
        paletteIonCharge: state.builder.paletteIonCharge,
      },
      {
        selectedSide: null,
        selectedAtom: null,
        selectedBond: null,
        builderViewOrient: { ...DEFAULT_ORIENTATION },
      },
      'clear',
    )
  },
  onBuilderSnapBond(bondIndex) {
    commitBuilder(snapBondToTypical(state.builder, bondIndex), {}, 'snap bond')
  },
  onBuilderSetBondOrder(bondIndex, order) {
    commitBondOrder(bondIndex, order)
  },
  onBuilderSnapVsepr() {
    commitBuilder(snapToVsepr(state.builder), {}, 'snap to VSEPR')
  },
  onBuilderSnapWholeVsepr() {
    commitBuilder(snapWholeMoleculeToVsepr(state.builder), {}, 'snap to VSEPR')
  },
  onBuilderUndo() {
    undoBuilder()
  },
  onBuilderRedo() {
    redoBuilder()
  },
  onBuilderLoadVisualizer() {
    if (!state.builder.atoms.length) return
    const custom = builderToStudyDef(state.builder)
    state = {
      ...state,
      customMolecule: custom,
      moleculeId: 'custom',
    }
    setMode(isVisualizerMode(lastVisualizerMode) ? lastVisualizerMode : 'geometry')
  },
  onBuilderLoadInduced(side) {
    if (!state.builder.atoms.length) return
    if (hasIonicBond(state.builder.atoms, state.builder.bonds)) return
    const custom = builderToStudyDef(state.builder)
    if (side === 'A') {
      state = {
        ...state,
        customMoleculeA: custom,
        inducedMoleculeAId: 'custom',
      }
    } else {
      state = {
        ...state,
        customMoleculeB: custom,
        moleculeBId: 'custom',
      }
    }
    setMode('induced')
  },
})

function handleAtomSelect(side: 'A' | 'B', index: number) {
  if (isBuilderMode(state.mode)) {
    if (state.builder.tool === 'bond') {
      const from =
        state.selectedSide === 'A' &&
        state.selectedAtom !== null &&
        state.selectedAtom < state.builder.atoms.length
          ? state.selectedAtom
          : null
      // First click (or re-click): choose the bond source atom.
      if (from === null || from === index) {
        state = {
          ...state,
          selectedSide: 'A',
          selectedAtom: index,
          selectedBond: null,
        }
        render()
        return
      }
      const order = state.builder.bondOrder
      const next = bondAtoms(state.builder, from, index, order)
      if (next === state.builder) {
        // Invalid target — keep Bond mode, remember the source, explain why.
        const reason =
          bondRejectReason(state.builder, from, index, order) ??
          'Can’t form that bond.'
        state = {
          ...state,
          selectedSide: 'A',
          selectedAtom: from,
          selectedBond: null,
        }
        render()
        showViewportToast(reason)
        return
      }
      // Stripped H can shift indices; the new bond's `a` is the source atom.
      const source = next.bonds[next.bonds.length - 1]?.a ?? from
      commitBuilder(
        { ...next, tool: 'substituent' },
        {
          selectedSide: 'A',
          selectedAtom: Math.min(source, next.atoms.length - 1),
          selectedBond: null,
        },
        `bond ${state.builder.atoms[from]?.element ?? ''}–${state.builder.atoms[index]?.element ?? ''}`,
      )
      return
    }
    // View: re-center coords on the atom, then shift the camera so the view
    // does not appear to jump.
    if (state.builder.tool === 'view') {
      if (index !== state.builder.centralAtom) {
        const localBefore = [
          ...state.builder.atoms[index].position,
        ] as Vec3
        applyBuilder(setActiveCenter(state.builder, index), {
          selectedSide: 'A',
          selectedAtom: index,
          selectedBond: null,
        })
        scene.compensateBuilderCenterShift(
          localBefore,
          degToRad(state.builderViewOrient),
        )
      } else {
        state = {
          ...state,
          selectedSide: 'A',
          selectedAtom: index,
          selectedBond: null,
        }
        render()
      }
      return
    }
    if (index !== state.builder.centralAtom) {
      applyBuilder(setActiveCenter(state.builder, index), {
        selectedSide: 'A',
        selectedAtom: index,
        selectedBond: null,
      })
      return
    }
    state = {
      ...state,
      selectedSide: 'A',
      selectedAtom: index,
      selectedBond: null,
    }
    render()
    return
  }

  state = {
    ...state,
    selectedSide: side,
    selectedAtom: index,
    selectedBond: null,
  }
  render()
}

scene.onAtomClick = (side, index) => {
  handleAtomSelect(side, index)
}

scene.onAtomDeselect = () => {
  // Keep the first Bond-tool pick so empty-space clicks don't cancel it
  if (isBuilderMode(state.mode) && state.builder.tool === 'bond') return
  state = {
    ...state,
    selectedSide: null,
    selectedAtom: null,
    selectedBond: null,
  }
  render()
}

function render() {
  syncBuilderPointer()
  const pack = buildScenePack()
  scene.update(state, pack.molecules, pack.interaction)
  refreshUi(
    state,
    pack.defA,
    pack.resolvedA,
    pack.polarity,
    pack.interaction,
    pack.resolvedB,
  )
}

function isTypingTarget(el: EventTarget | null): boolean {
  if (!(el instanceof HTMLElement)) return false
  const tag = el.tagName
  return (
    tag === 'INPUT' ||
    tag === 'TEXTAREA' ||
    tag === 'SELECT' ||
    el.isContentEditable
  )
}

window.addEventListener('keydown', (e: KeyboardEvent) => {
  if (!isBuilderMode(state.mode) || isTypingTarget(e.target)) return

  if (e.key === 'Escape') {
    if (state.builder.tool === 'bond' || state.builder.tool === 'view') {
      e.preventDefault()
      state = {
        ...state,
        builder: { ...state.builder, tool: 'substituent' },
      }
      render()
    }
    return
  }

  const mod = e.ctrlKey || e.metaKey
  if (mod && e.key.toLowerCase() === 'z' && !e.shiftKey) {
    e.preventDefault()
    undoBuilder()
    return
  }
  if (mod && (e.key.toLowerCase() === 'y' || (e.key.toLowerCase() === 'z' && e.shiftKey))) {
    e.preventDefault()
    redoBuilder()
    return
  }
  if (e.key === 'Delete' || e.key === 'Backspace') {
    if (state.selectedAtom === null) return
    e.preventDefault()
    deleteSelectedBuilderAtom()
  }
})

render()
