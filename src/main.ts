import './style.css'
import { ELEMENTS } from './data/elements'
import { getMolecule } from './data/molecules'
import { resolveMolecule } from './model/geometry'
import type { Vec3 } from './data/molecules'
import {
  addSubstituent,
  createEmptyBuilder,
  moveAtom,
  removeAtom,
  resolveBuilder,
  setAtomLonePairs,
  setActiveCenter,
  setBondOrder,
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
} from './model/builderSmart'
import {
  computeInteraction,
  moleculeExtent,
  type WorldPlacement,
} from './model/interaction'
import { computePolarity, partialCharges } from './model/polarity'
import { composeOrientation } from './model/orientation'
import {
  DEFAULT_ORIENTATION,
  isBuilderMode,
  isInducedMode,
  isVisualizerMode,
  overlaysForMode,
  type LabMode,
  type LabState,
  type MoleculeOrientation,
  type OverlayState,
  type Representation,
  type TopTab,
} from './model/types'
import { MoleculeScene, type SceneMolecule } from './scene/MoleculeScene'
import { bindControls, mountShell, orientReadoutHtml } from './ui/controls'

const ALL_MODES: LabMode[] = [
  'geometry',
  'bonds',
  'polarity',
  'explore',
  'induced',
  'builder',
]

function parseParams(): Pick<LabState, 'moleculeId' | 'mode' | 'embed'> {
  const params = new URLSearchParams(window.location.search)
  const rawId = params.get('molecule') ?? 'h2o'
  // Custom only exists after a builder load in this session
  const moleculeId = rawId === 'custom' ? 'h2o' : getMolecule(rawId).id
  const modeParam = params.get('mode') ?? 'explore'
  const mode: LabMode = ALL_MODES.includes(modeParam as LabMode)
    ? (modeParam as LabMode)
    : 'explore'
  const embed = params.get('embed') === '1'
  return { moleculeId, mode, embed }
}

function degToRad(orient: MoleculeOrientation): Vec3 {
  const d = Math.PI / 180
  return [orient.x * d, orient.y * d, orient.z * d]
}

function cloudOpacityForMode(mode: LabMode, current: number): number {
  // Geometry / Bonds focus on structure — hide the cloud
  if (mode === 'geometry' || mode === 'bonds') return 0
  if (mode === 'polarity' || mode === 'explore') {
    return current < 0.2 ? 0.55 : current
  }
  if (isInducedMode(mode)) return current < 0.35 ? 0.65 : current
  if (isBuilderMode(mode)) return current < 0.35 ? 0.5 : current
  return current
}

function createState(): LabState {
  const { moleculeId, mode, embed } = parseParams()
  return {
    moleculeId,
    mode,
    representation: 'ballStick',
    overlays: overlaysForMode(mode),
    cloudOpacity: cloudOpacityForMode(mode, 0),
    moleculeBId: moleculeId === 'h2o' ? 'hf' : 'h2o',
    separation: 5.5,
    orientationA: { ...DEFAULT_ORIENTATION },
    orientationB: { ...DEFAULT_ORIENTATION },
    enOverrides: {},
    bondOrderOverrides: {},
    selectedSide: null,
    selectedAtom: null,
    selectedBond: null,
    builder: createEmptyBuilder(),
    builderPast: [],
    builderFuture: [],
    customMolecule: null,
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

let state = createState()
/** Remember last Geometry/Bonds/Polarity/Explore focus when leaving Molecule Visualizer. */
let lastVisualizerMode: LabMode = isVisualizerMode(state.mode)
  ? state.mode
  : 'explore'

function molecule(id: string) {
  return getMolecule(id, state.customMolecule)
}

function getEn(element: string, index: number): number {
  if (state.enOverrides[index] !== undefined) return state.enOverrides[index]
  return ELEMENTS[element]?.en ?? 2.5
}

function commitBuilder(
  next: BuilderState,
  extras: Partial<LabState> = {},
) {
  state = {
    ...state,
    ...extras,
    builderPast: [...state.builderPast.slice(-49), cloneBuilder(state.builder)],
    builderFuture: [],
    builder: next,
  }
  render()
}

function undoBuilder() {
  const prev = state.builderPast[state.builderPast.length - 1]
  if (!prev) return
  state = {
    ...state,
    builderPast: state.builderPast.slice(0, -1),
    builderFuture: [cloneBuilder(state.builder), ...state.builderFuture],
    builder: cloneBuilder(prev),
    selectedSide: null,
    selectedAtom: null,
    selectedBond: null,
  }
  render()
}

function redoBuilder() {
  const next = state.builderFuture[0]
  if (!next) return
  state = {
    ...state,
    builderPast: [...state.builderPast, cloneBuilder(state.builder)],
    builderFuture: state.builderFuture.slice(1),
    builder: cloneBuilder(next),
    selectedSide: null,
    selectedAtom: null,
    selectedBond: null,
  }
  render()
}

function deleteSelectedBuilderAtom() {
  if (!isBuilderMode(state.mode)) return
  if (state.selectedSide !== 'A' || state.selectedAtom === null) return
  commitBuilder(removeAtom(state.builder, state.selectedAtom), {
    selectedSide: null,
    selectedAtom: null,
    selectedBond: null,
  })
}

function buildScenePack() {
  if (isBuilderMode(state.mode)) {
    const resolvedA = resolveBuilder(state.builder, getEn)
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
      defA: resolvedA.def,
      resolvedA,
      resolvedB: null as ReturnType<typeof resolveMolecule> | null,
      polarity,
      molecules: resolvedA.atoms.length ? [mol] : [],
      interaction: null as ReturnType<typeof computeInteraction> | null,
    }
  }

  const defA = molecule(state.moleculeId)
  const resolvedA = resolveMolecule(defA, state, getEn)
  const induced = isInducedMode(state.mode)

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

  const defB = molecule(state.moleculeBId)
  const resolvedB = resolveMolecule(defB, state, getEn)
  void moleculeExtent(resolvedA)
  void moleculeExtent(resolvedB)

  const half = state.separation / 2
  const placeA: WorldPlacement = {
    offset: [-half, 0, 0],
    rotation: degToRad(state.orientationA),
  }
  const placeB: WorldPlacement = {
    offset: [half, 0, 0],
    rotation: degToRad(state.orientationB),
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
  const cloud = document.querySelector('#cloud-opacity-readout')
  if (cloud) cloud.textContent = `${Math.round(state.cloudOpacity * 100)}%`
  const sep = document.querySelector('#separation-readout')
  if (sep) sep.textContent = `${state.separation.toFixed(1)} Å`

  const aReadout = document.querySelector('#orient-a-readout')
  if (aReadout) aReadout.innerHTML = orientReadoutHtml(state.orientationA)
  const bReadout = document.querySelector('#orient-b-readout')
  if (bReadout) bReadout.innerHTML = orientReadoutHtml(state.orientationB)
}

function softRender() {
  const pack = buildScenePack()
  scene.builderActive = isBuilderMode(state.mode)
  scene.inducedActive = isInducedMode(state.mode)
  scene.update(state, pack.molecules, pack.interaction)
  patchSliderReadouts()
  const legend = document.querySelector('#legend') as HTMLElement | null
  if (legend) {
    const show = state.overlays.enColors || state.cloudOpacity > 0.05
    legend.hidden = !show
    legend.style.display = show ? 'flex' : 'none'
  }
}

function patchInteractionInspector() {
  const pack = buildScenePack()
  if (!pack.interaction) return
  const ix = pack.interaction
  const setText = (id: string, text: string) => {
    const el = document.querySelector(`#${id}`)
    if (el) el.textContent = text
  }
  const strengthEl = document.querySelector('#inspect-strength')
  if (strengthEl) {
    strengthEl.innerHTML = `<span class="strength-${ix.strengthLabel.toLowerCase()}">${ix.strengthLabel}</span> · <span id="inspect-strength-pct">${Math.round(ix.strength * 100)}%</span>`
  }
  setText('inspect-type', ix.interactionType)
  setText('inspect-warp-a', `${ix.warpA.toFixed(2)} Å`)
  setText('inspect-warp-b', `${ix.warpB.toFixed(2)} Å`)
  setText('inspect-summary', ix.summary)
  const hbondBox = document.querySelector<HTMLElement>('#inspect-hbond')
  if (hbondBox) {
    const hasHb = ix.hydrogenBonds.length > 0
    hbondBox.hidden = !hasHb
    if (hasHb) {
      setText('inspect-hbond-dist', `${ix.hydrogenBonds[0].distance.toFixed(1)} Å`)
    }
  }
  const tip = document.querySelector('.inspector .notes')
  if (tip) tip.textContent = ix.tip
}

let dragSnapshot: BuilderState | null = null

function syncBuilderPointer() {
  const building = isBuilderMode(state.mode)
  scene.builderActive = building
  scene.inducedActive = isInducedMode(state.mode)
  scene.onEmptyClick = building
    ? (pos) => {
        if (!state.builder.atoms.length) {
          commitBuilder(setCentralAtom(state.builder, state.builder.paletteElement), {
            selectedSide: 'A',
            selectedAtom: 0,
            selectedBond: null,
          })
          return
        }
        if (
          state.builder.tool === 'substituent' &&
          state.builder.paletteTarget === 'substituent'
        ) {
          const next = addSubstituent(
            state.builder,
            state.builder.paletteElement,
            pos,
          )
          if (next !== state.builder) {
            commitBuilder(next, {
              selectedSide: 'A',
              selectedAtom: next.atoms.length - 1,
              selectedBond: null,
            })
          }
          return
        }
        state = {
          ...state,
          selectedSide: null,
          selectedAtom: null,
          selectedBond: null,
        }
        render()
      }
    : null
  scene.onAtomDrag =
    building && state.builder.tool === 'move'
      ? (index, pos) => {
          if (index === 0) return
          if (!dragSnapshot) dragSnapshot = cloneBuilder(state.builder)
          state = {
            ...state,
            builder: moveAtom(state.builder, index, pos),
            selectedSide: 'A',
            selectedAtom: index,
          }
          softRender()
        }
      : null
  scene.onInducedRotate = isInducedMode(state.mode)
    ? (side, rotations) => {
        const apply = (o: MoleculeOrientation): MoleculeOrientation => {
          let v: Vec3 = [o.x, o.y, o.z]
          for (const r of rotations) {
            v = composeOrientation(v, r.axis, r.angle)
          }
          return { x: v[0], y: v[1], z: v[2] }
        }
        if (side === 'A') {
          state = { ...state, orientationA: apply(state.orientationA) }
        } else {
          state = { ...state, orientationB: apply(state.orientationB) }
        }
        softRender()
        patchInteractionInspector()
      }
    : null
  scene.onBondClick = building
    ? (bondIndex) => {
        const bond = state.builder.bonds[bondIndex]
        if (!bond) return
        const nextOrder = ((bond.order % 3) + 1) as 1 | 2 | 3
        commitBuilder(setBondOrder(state.builder, bondIndex, nextOrder))
      }
    : null
  scene.onAtomDragEnd = building
    ? () => {
        if (dragSnapshot) {
          state = {
            ...state,
            builderPast: [
              ...state.builderPast.slice(-49),
              dragSnapshot,
            ],
            builderFuture: [],
          }
          dragSnapshot = null
        }
        render()
      }
    : null
}

function setMode(mode: LabMode) {
  if (isVisualizerMode(mode)) lastVisualizerMode = mode
  state = {
    ...state,
    mode,
    overlays: overlaysForMode(mode),
    cloudOpacity: cloudOpacityForMode(mode, state.cloudOpacity),
    selectedSide: null,
    selectedAtom: null,
    selectedBond: null,
  }
  syncUrl(state)
  render()
}

const refreshUi = bindControls(app, {
  onMolecule(id) {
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
      setMode(isVisualizerMode(lastVisualizerMode) ? lastVisualizerMode : 'explore')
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
    state = { ...state, cloudOpacity: value }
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
    state = {
      ...state,
      builder: { ...state.builder, tool },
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
    if (!state.builder.atoms.length || state.builder.paletteTarget === 'central') {
      const next = setCentralAtom(state.builder, element)
      commitBuilder(next, {
        selectedSide: 'A',
        selectedAtom: next.centralAtom,
        selectedBond: null,
      })
      return
    }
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
  onBuilderSetActiveCenter(atomIndex) {
    commitBuilder(setActiveCenter(state.builder, atomIndex), {
      selectedSide: 'A',
      selectedAtom: atomIndex,
      selectedBond: null,
    })
  },
  onBuilderAddSubstituent() {
    if (state.builder.paletteTarget !== 'substituent') return
    const next = addSubstituent(state.builder, state.builder.paletteElement)
    if (next === state.builder) return
    commitBuilder(next, {
      selectedSide: 'A',
      selectedAtom: next.atoms.length - 1,
      selectedBond: null,
    })
  },
  onBuilderLonePairs(count) {
    const targetIndex =
      state.selectedSide === 'A' &&
      state.selectedAtom !== null &&
      state.selectedAtom < state.builder.atoms.length
        ? state.selectedAtom
        : 0
    const next = setAtomLonePairs(state.builder, targetIndex, count)
    if (next === state.builder) return
    commitBuilder(next, {
      selectedSide: 'A',
      selectedAtom: targetIndex,
      selectedBond: null,
    })
  },
  onBuilderBondOrder(order) {
    state = {
      ...state,
      builder: { ...state.builder, bondOrder: order },
    }
    render()
  },
  onBuilderClear() {
    if (!state.builder.atoms.length && !state.builder.bonds.length) return
    commitBuilder(createEmptyBuilder(), {
      selectedSide: null,
      selectedAtom: null,
      selectedBond: null,
    })
  },
  onBuilderSnapBond(bondIndex) {
    commitBuilder(snapBondToTypical(state.builder, bondIndex))
  },
  onBuilderSetBondOrder(bondIndex, order) {
    commitBuilder(setBondOrder(state.builder, bondIndex, order))
  },
  onBuilderSnapVsepr() {
    commitBuilder(snapToVsepr(state.builder))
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
    setMode(isVisualizerMode(lastVisualizerMode) ? lastVisualizerMode : 'explore')
  },
  onBuilderLoadInduced() {
    if (!state.builder.atoms.length) return
    const custom = builderToStudyDef(state.builder)
    const other =
      state.moleculeBId === 'custom' || state.moleculeBId === state.moleculeId
        ? 'h2o'
        : state.moleculeBId
    state = {
      ...state,
      customMolecule: custom,
      moleculeId: 'custom',
      moleculeBId: other === 'custom' ? 'hf' : other,
    }
    setMode('induced')
  },
})

function handleAtomSelect(side: 'A' | 'B', index: number) {
  if (isBuilderMode(state.mode)) {
    const tool = state.builder.tool
    if (tool === 'delete') {
      commitBuilder(removeAtom(state.builder, index), {
        selectedSide: null,
        selectedAtom: null,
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

  const def = molecule(side === 'B' ? state.moleculeBId : state.moleculeId)
  const bond = def.bonds.findIndex((b) => b.a === index || b.b === index)
  state = {
    ...state,
    selectedSide: side,
    selectedAtom: index,
    selectedBond: bond >= 0 ? bond : null,
  }
  render()
}

scene.onAtomClick = (side, index) => {
  handleAtomSelect(side, index)
}

scene.onAtomDeselect = () => {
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
