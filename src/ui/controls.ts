import {
  COMMON_ELEMENTS,
  ELEMENT_LIST,
  ELEMENTS,
} from '../data/elements'
import { MOLECULE_GROUPS, MOLECULES, type MoleculeDef } from '../data/molecules'
import {
  defaultIonCharge,
  ionChargeOptions,
  isDimerCharge,
  isMultivalent,
  romanNumeral,
} from '../data/ionCharges'
import {
  addBondIonicViolation,
  canAddBondToAtom,
  canReplaceAtom,
  isRecharge,
  paletteIonCharge,
  replaceIonicViolation,
  totalNeededHydrogens,
  type BuilderPaletteTarget,
  type BuilderTool,
} from '../model/builder'
import {
  stericSummary,
  suggestVsepr,
  suggestVseprForResolved,
} from '../model/builderSmart'
import {
  formalChargeForAtom,
  formalCharges,
  formatFormalCharge,
  formatFormalChargeSuper,
} from '../model/formalCharge'
import { renderLewisSvg } from './lewisSvg'
import { hasIonicBond, ionListLabel } from '../model/ionic'
import { ionicCompoundName } from '../model/ionNames'
import type { ResolvedMolecule } from '../model/geometry'
import {
  formatAngleList,
  geometryFocusAtom,
  measuredAngles,
} from '../model/geometry'
import type { InteractionResult } from '../model/interaction'
import type { PolarityResult } from '../model/polarity'
import {
  cloudOpacityForState,
  isBuilderMode,
  isInducedMode,
  isVisualizerMode,
  topTabForMode,
  type LabMode,
  type LabState,
  type MoleculeOrientation,
  type OverlayState,
  type Representation,
  type TopTab,
  VISUALIZER_MODES,
} from '../model/types'

export interface ControlHandlers {
  onMolecule: (id: string) => void
  onMoleculeB: (id: string) => void
  onSeparation: (value: number) => void
  onOrient: (
    which: 'A' | 'B',
    axis: keyof MoleculeOrientation,
    value: number,
  ) => void
  onOrientAction: (which: 'A' | 'B', action: 'flip' | 'snap' | 'reset') => void
  onMode: (mode: LabMode) => void
  onTopTab: (tab: TopTab) => void
  onRepresentation: (rep: Representation) => void
  onOverlay: (key: keyof OverlayState, value: boolean) => void
  onCloudOpacity: (value: number) => void
  onSelectAtom: (side: 'A' | 'B', index: number) => void
  onBuilderTool: (tool: BuilderTool) => void
  onBuilderPaletteTarget: (target: BuilderPaletteTarget) => void
  onBuilderElement: (element: string) => void
  /** Palette charge chip for the selected multivalent metal (Fe²⁺ / Fe³⁺) */
  onBuilderIonCharge: (charge: number) => void
  /** Change a placed metal atom's ion charge */
  onBuilderSetAtomCharge: (atomIndex: number, charge: number) => void
  onBuilderSetActiveCenter: (atomIndex: number) => void
  onBuilderAddSubstituent: () => void
  onBuilderAutoSelectAdded: (enabled: boolean) => void
  onBuilderBondOrder: (order: 1 | 2 | 3) => void
  onBuilderFillHydrogens: () => void
  onBuilderReplaceSelected: () => void
  onBuilderDeleteSelected: () => void
  onBuilderClear: () => void
  onBuilderSnapBond: (bondIndex: number) => void
  onBuilderSetBondOrder: (bondIndex: number, order: 1 | 2 | 3) => void
  onBuilderSnapVsepr: () => void
  onBuilderSnapWholeVsepr: () => void
  onBuilderUndo: () => void
  onBuilderRedo: () => void
  onBuilderLoadVisualizer: () => void
  onBuilderLoadInduced: (side: 'A' | 'B') => void
}

const MODE_LABELS: Record<LabMode, string> = {
  geometry: 'Geometry',
  polarity: 'Polarity',
  induced: 'Intermolecular Force Visualizer',
  builder: 'Molecule Builder',
}

/** Plain-language IMF type blurbs (one shown at a time in the Inspector). */
const IMF_TYPE_EXPLAIN: Record<string, { title: string; body: string }> = {
  'Hydrogen bonding': {
    title: 'Hydrogen bonding',
    body: 'An H on N, O, or F strongly attracts a lone pair on a nearby N, O, or F, making it stronger than regular dipole attractions.',
  },
  'Dipole–dipole': {
    title: 'Dipole–dipole',
    body: 'Both molecules are polar, so the δ+ end of one pulls on the δ− end of the other. Stronger when the dipoles line up and the molecules are closer.',
  },
  'Induced dipole': {
    title: 'Induced dipole',
    body: 'A polar molecule’s charge cloud can temporarily push electrons in a nearby nonpolar molecule, creating a short-lived dipole that the two then attract.',
  },
  'London dispersion': {
    title: 'London dispersion',
    body: 'Even nonpolar molecules have fleeting uneven electron clouds. Those temporary dipoles attract each other, usually the weakest IMF here.',
  },
}

export function imfTypeExplanation(type: string): { title: string; body: string } {
  return (
    IMF_TYPE_EXPLAIN[type] ?? {
      title: type,
      body: 'Intermolecular forces between these molecules depend on polarity, shape, and how close they are.',
    }
  )
}

const IMF_STRENGTH_TITLE =
  'Estimated attraction: London dispersion grows with the number of electrons, dipole–dipole with each molecule’s dipole moment and how the dipoles line up, hydrogen bonds add the most when H points at a lone pair, and all of it weakens with distance.'

const IMF_METER_CELLS = 20

/** Inspector Strength row: level pill, percent, and a thin tick bar. */
export function imfStrengthHtml(ix: Pick<InteractionResult, 'strengthLabel' | 'attraction'>): string {
  const pct = Math.round(ix.attraction * 100)
  const lit = Math.round(ix.attraction * IMF_METER_CELLS)
  const cells = Array.from(
    { length: IMF_METER_CELLS },
    (_, i) => `<i${i < lit ? ' class="on"' : ''}></i>`,
  ).join('')
  return `<dt>Strength</dt><dd class="imf-strength-value"><span class="imf-level strength-${ix.strengthLabel.toLowerCase()}">${ix.strengthLabel}</span><span class="imf-pct">${pct}<small>%</small></span></dd><div class="imf-meter strength-${ix.strengthLabel.toLowerCase()}" role="meter" aria-label="Attraction strength" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct}">${cells}</div>`
}

/** Inspector Type value: the main IMF plus a note that London dispersion is always present. */
export function imfTypeHtml(type: string): string {
  const main = `<span class="imf-type-main">${type}</span>`
  if (type === 'London dispersion') return main
  return `${main}<span class="imf-type-ldf" title="London dispersion forces act between all molecules">+ London dispersion</span>`
}

/** Viewport corner legend for EN coloring and/or electron cloud. */
export function syncViewportLegend(legend: HTMLElement, state: LabState) {
  const en = state.overlays.enColors
  const cloud = cloudOpacityForState(state) > 0.05
  const show = en || cloud
  legend.hidden = !show
  legend.toggleAttribute('hidden', !show)
  legend.style.display = show ? 'flex' : 'none'
  if (!show) {
    legend.innerHTML = ''
    return
  }
  if (en && cloud) {
    legend.innerHTML = `
      <span class="legend-swatch poor" title="Electron-poor"></span> δ+
      <span class="legend-sep">·</span>
      <span class="legend-swatch rich"></span> Electron cloud (δ−)`
    return
  }
  if (en) {
    legend.innerHTML = `
      <span class="legend-swatch poor" title="Electron-poor"></span> δ+
      <span class="legend-swatch rich" title="Electron-rich"></span> δ−
      <span class="legend-muted">EN coloring</span>`
    return
  }
  legend.innerHTML = `
    <span class="legend-swatch rich"></span> Electron cloud (δ−)`
}

const TOP_TAB_ORDER: TopTab[] = ['visualizer', 'induced', 'builder']

const TOP_TAB_LABELS: Record<TopTab, string> = {
  visualizer: 'Molecule Visualizer',
  induced: 'Intermolecular Force Visualizer',
  builder: 'Molecule Builder',
}

const OVERLAY_META: { key: keyof OverlayState; label: string; modes: LabMode[] }[] =
  [
    { key: 'bondAngles', label: 'Bond angles', modes: ['geometry', 'builder'] },
    {
      key: 'bondLengths',
      label: 'Bond lengths',
      modes: ['geometry', 'builder'],
    },
    {
      key: 'lonePairs',
      label: 'Lone pairs',
      modes: ['geometry', 'polarity', 'induced', 'builder'],
    },
    {
      key: 'enColors',
      label: 'EN coloring',
      modes: ['polarity', 'induced', 'builder'],
    },
    {
      key: 'bondDipoles',
      label: 'Bond dipoles',
      modes: ['polarity'],
    },
    {
      key: 'netDipole',
      label: 'Net dipole',
      modes: ['polarity', 'induced', 'builder'],
    },
  ]

const TOOL_META: { id: BuilderTool; label: string; hint: string }[] = [
  {
    id: 'substituent',
    label: 'Add substituent',
    hint: 'Use the left panel to add substituents, or click an atom in 3D or the Lewis structure to set it as the central atom',
  },
  {
    id: 'bond',
    label: 'Bond',
    hint: 'Click an atom to bond it to the selection · Esc or click Bond again to cancel',
  },
  {
    id: 'view',
    label: 'View',
    hint: 'Drag the molecule to rotate (Shift-drag to roll) · Drag empty space to pan · Click an atom to select · Esc or click View again to exit',
  },
  {
    id: 'delete',
    label: 'Delete',
    hint: 'Delete the selected atom from the left panel',
  },
]

function formatMass(mass: number): string {
  return mass >= 10 ? mass.toFixed(2) : mass.toFixed(3)
}

function periodicTileHtml(element: string, en: number): string {
  const info = ELEMENTS[element]
  const color = info?.color ?? 0xcccccc
  const hex = `#${color.toString(16).padStart(6, '0')}`
  const num = info?.atomicNumber ?? '—'
  const name = info?.name ?? element
  const mass = info ? formatMass(info.atomicMass) : '—'
  return `
    <div class="pt-tile" style="--pt-color:${hex}">
      <span class="pt-num">${num}</span>
      <span class="pt-sym">${element}</span>
      <span class="pt-name">${name}</span>
      <span class="pt-meta">EN ${en.toFixed(2)}</span>
      <span class="pt-meta">${mass} u</span>
    </div>`
}

function moleculeLabel(
  id: string,
  custom?: { formula: string; name: string } | null,
): string {
  if (id === 'custom' && custom) return `${custom.formula} — ${custom.name}`
  const m = MOLECULES.find((x) => x.id === id)
  return m ? `${m.formula} — ${m.name}` : id
}

function moleculeFormula(
  id: string,
  custom?: { formula: string; name: string } | null,
): string {
  if (id === 'custom' && custom) return custom.formula
  return MOLECULES.find((x) => x.id === id)?.formula ?? id
}

function moleculeDropdown(
  id: 'molecule-select' | 'molecule-b-select',
  selectedId: string,
  ariaLabel: string,
  custom?: { formula: string; name: string } | null,
): string {
  const customGroup = custom
    ? `<div class="hud-select-group">
        <div class="hud-select-group-label">From builder</div>
        <button type="button" role="option" class="hud-select-option ${selectedId === 'custom' ? 'is-selected' : ''}" data-select-target="${id}" data-value="custom" aria-selected="${selectedId === 'custom'}">${custom.formula} — ${custom.name}</button>
      </div>`
    : ''
  const groups = MOLECULE_GROUPS.map(
    (g) => `
    <div class="hud-select-group">
      <div class="hud-select-group-label">${g.label}</div>
      ${g.ids
        .map((mid) => {
          const m = MOLECULES.find((x) => x.id === mid)!
          const sel = m.id === selectedId
          return `<button type="button" role="option" class="hud-select-option ${sel ? 'is-selected' : ''}" data-select-target="${id}" data-value="${m.id}" aria-selected="${sel}">${m.formula} — ${m.name}</button>`
        })
        .join('')}
    </div>`,
  ).join('')
  return `
    <div class="hud-select" data-hud-select="${id}">
      <button type="button" id="${id}" class="hud-select-trigger" aria-haspopup="listbox" aria-expanded="false" aria-label="${ariaLabel}">
        <span class="hud-select-value">${moleculeLabel(selectedId, custom)}</span>
        <span class="hud-select-caret" aria-hidden="true">▾</span>
      </button>
      <div class="hud-select-menu" role="listbox" hidden>
        ${customGroup}${groups}
      </div>
    </div>
  `
}

/**
 * Fixed-width X / Y / Z angle chips, each with a small dial filled to the
 * angle. The degree text has a set monospace width so the row never shifts.
 */
export function orientReadoutHtml(orient: MoleculeOrientation): string {
  const chip = (axis: string, deg: number) => {
    const d = ((Math.round(deg) % 360) + 360) % 360
    return `<span class="orient-chip orient-chip-${axis.toLowerCase()}" style="--deg: ${d}" title="${axis} rotation ${d}°">
      <span class="orient-dial" aria-hidden="true">${axis}</span><span class="orient-deg">${d}°</span>
    </span>`
  }
  return chip('X', orient.x) + chip('Y', orient.y) + chip('Z', orient.z)
}

/** One line per distinct element-pair + order (e.g. both O–H bonds → one entry). */
function distinctBondLengthLines(resolved: ResolvedMolecule): string[] {
  const kind = (order: 1 | 2 | 3) =>
    order === 1 ? 'single' : order === 2 ? 'double' : 'triple'
  const seen = new Set<string>()
  const lines: string[] = []
  for (const b of resolved.bonds) {
    const ea = resolved.atoms[b.a]?.element ?? '?'
    const eb = resolved.atoms[b.b]?.element ?? '?'
    const [lo, hi] = ea <= eb ? [ea, eb] : [eb, ea]
    const key = `${lo}-${hi}-${b.order}`
    if (seen.has(key)) continue
    seen.add(key)
    lines.push(`${lo}–${hi} ${b.length.toFixed(2)} Å (${kind(b.order)})`)
  }
  return lines
}

const IONIC_IMF_TITLE =
  'Ionic compounds aren’t molecules; the IMF Visualizer compares molecular substances.'

/** Overall charge as the sum of atom formal charges ("Neutral", "1+", "2−"). */
function netChargeHtml(resolved: ResolvedMolecule): string {
  if (!resolved.atoms.length) return '—'
  const net = formalCharges(resolved).reduce((sum, fc) => sum + fc, 0)
  if (net === 0) return 'Neutral'
  const cls = net > 0 ? 'fc-pos' : 'fc-neg'
  return `<span class="${cls}">${Math.abs(net)}${net > 0 ? '+' : '−'}</span>`
}

/**
 * One-line fix for an unbalanced compound with a multivalent metal:
 * "Fe³⁺ needs 1 more Cl⁻, or switch to Fe²⁺." Empty when neutral.
 */
function balanceHint(resolved: ResolvedMolecule): string {
  const unpaired = resolved.atoms.find(
    (a) =>
      isDimerCharge(a.element, a.ionCharge) &&
      resolved.bonds.some((b) => b.ionic && b.cation === a.index) &&
      !resolved.bonds.some(
        (b) =>
          !b.ionic &&
          (b.a === a.index || b.b === a.index) &&
          resolved.atoms.find((o) => o.index === (b.a === a.index ? b.b : b.a))?.element ===
            a.element,
      ),
  )
  if (unpaired) {
    const ion = ionLabel(unpaired.element, unpaired.ionCharge)
    return `${ion} only exists paired as ${unpaired.element}₂${formatFormalChargeSuper(
      2 * unpaired.ionCharge!,
    )}: bond it to another ${ion}.`
  }
  const charges = formalCharges(resolved)
  const net = charges.reduce((sum, fc) => sum + fc, 0)
  if (net === 0) return ''
  const metal = resolved.atoms.find(
    (a) =>
      isMultivalent(a.element) &&
      resolved.bonds.some((b) => b.ionic && b.cation === a.index),
  )
  if (!metal) return ''
  const charge = charges[metal.index]
  const options = ionChargeOptions(metal.element)
  const here = ionLabel(metal.element, charge)
  if (net > 0) {
    const partnerBond = resolved.bonds.find((b) => b.ionic && b.cation === metal.index)
    const partner = partnerBond ? (partnerBond.a === metal.index ? partnerBond.b : partnerBond.a) : -1
    const partnerAtom = resolved.atoms.find((a) => a.index === partner)
    const q = partnerAtom ? charges[partnerAtom.index] : 0
    const lower = options.includes(charge - net) ? ionLabel(metal.element, charge - net) : null
    const need =
      partnerAtom && q < 0 && net % -q === 0
        ? `${here} needs ${net / -q} more ${ionLabel(partnerAtom.element, q)}`
        : `${net}+ charge is left over on ${here}`
    return `${need}${lower ? `, or switch to ${lower}` : ''}.`
  }
  const higher = options.includes(charge - net) ? ionLabel(metal.element, charge - net) : null
  return higher
    ? `Too much negative charge for ${here}; switch to ${higher} to balance it.`
    : `Too much negative charge for ${here}; remove an anion to balance it.`
}

/**
 * Polarity explanation for a Builder molecule in the Visualizer (its `notes`
 * describe the VSEPR snap, not polarity), naming the most polar bond and the
 * shape when it has a single center.
 */
function customPolarityExplain(
  def: MoleculeDef,
  resolved: ResolvedMolecule,
  polarity: PolarityResult,
): string {
  if (polarity.isIonic || !resolved.bonds.length) return polarity.verdict
  const formula = def.formula
  if (polarity.maxDeltaEN < 0.05) {
    return `Every bond in ${formula} joins atoms of equal electronegativity, so electrons are shared equally and it’s nonpolar.`
  }
  let top = polarity.bondDipoles[0]
  for (const d of polarity.bondDipoles) if (d.deltaEN > top.deltaEN) top = d
  const el = (i: number) => resolved.atoms[i]?.element ?? '?'
  const ends = [el(top.positiveAtom), el(top.negativeAtom)]
  if (ends[0] === 'H') ends.reverse()
  const order = resolved.bonds[top.bondIndex]?.order ?? 1
  const bond = `${top.deltaEN < 0.5 ? 'slightly ' : ''}polar ${ends.join(order === 3 ? '≡' : order === 2 ? '=' : '–')}`
  if (resolved.bonds.length === 1) {
    return polarity.isPolar
      ? `The ${bond} bond in ${formula} gives the molecule a net dipole, so it’s polar.`
      : `The ${bond} bond in ${formula} is too slight to make the molecule polar.`
  }
  const hub = def.centralAtom
  const singleCenter = resolved.bonds.every((b) => b.a === hub || b.b === hub)
  const geo = def.molecularGeometry
  const shape =
    singleCenter && geo && !['Custom', 'Empty', '—'].includes(geo)
      ? `${geo.toLowerCase()} shape`
      : 'shape'
  return polarity.isPolar
    ? `The ${bond} bonds in ${formula} don’t cancel in its ${shape}, leaving a net dipole, so it’s polar overall.`
    : `${formula} has ${bond} bonds, but they cancel out in its ${shape}, so it’s nonpolar overall.`
}

function hybridizationForSteric(steric: number): string | null {
  const hybridMap: Record<number, string> = {
    2: 'sp',
    3: 'sp²',
    4: 'sp³',
    5: 'sp³d',
    6: 'sp³d²',
  }
  return hybridMap[steric] ?? null
}

function orientCard(
  which: 'A' | 'B',
  formula: string,
  orient: MoleculeOrientation,
): string {
  const id = which === 'A' ? 'orient-a-readout' : 'orient-b-readout'
  return `
    <div class="orient-card">
      <div class="orient-card-head">
        <h3 title="Molecule ${which}"><span class="orient-badge" aria-hidden="true">${which}</span><span class="orient-formula">${formula}</span></h3>
        <div class="orient-readout" id="${id}">${orientReadoutHtml(orient)}</div>
      </div>
      <div class="orient-actions" role="group" aria-label="Molecule ${which} orientation">
        <button type="button" class="orient-seg-btn" data-orient-which="${which}" data-orient-action="flip" title="Flip 180° around the vertical axis">Flip 180°</button>
        <button type="button" class="orient-seg-btn" data-orient-which="${which}" data-orient-action="snap" title="Snap X, Y, Z to the nearest 90°">Snap 90°</button>
        <button type="button" class="orient-seg-btn" data-orient-which="${which}" data-orient-action="reset" title="Reset orientation to 0°">Reset</button>
      </div>
    </div>`
}

/** Survives panel re-renders so typing isn't wiped when an element is picked. */
let paletteSearchQuery = ''
/** Remembers whether the full periodic table dropdown is expanded. */
let periodicTableOpen = false
/** Remembers whether the builder's View & Overlays section is expanded. */
let builderViewOpen = false
/** Remembers whether the IMF Visualizer's View section is expanded. */
let inducedViewOpen = true

/** Collapsible section header with "n on" / cloud % summary chips. */
function collapsibleViewHeader(
  which: 'builder' | 'induced',
  title: string,
  open: boolean,
  overlaysOn: number,
  cloudOpacity: number,
): string {
  return `
          <h2>
            <button type="button" class="collapsible-toggle" data-toggle-view="${which}"
              aria-expanded="${open}" aria-controls="${which}-view-body">
              <span>${title}</span>
              <span class="collapsible-summary">
                <span class="summary-chip ${overlaysOn ? 'is-on' : ''}" title="Overlays on">
                  <span class="summary-dot" aria-hidden="true"></span>${overlaysOn} on
                </span>
                <span class="summary-chip summary-cloud" id="view-cloud-chip" title="Electron cloud" style="--cloud: ${cloudOpacity.toFixed(4)}">
                  <span class="summary-meter" aria-hidden="true"></span><span id="view-cloud-summary">${Math.round(cloudOpacity * 100)}%</span>
                </span>
              </span>
              <span class="hud-select-caret" aria-hidden="true">▾</span>
            </button>
          </h2>`
}

/** Alternate spellings / nicknames → canonical lowercase name tokens. */
const NAME_ALIASES: Record<string, string[]> = {
  aluminum: ['aluminium'],
  aluminium: ['aluminum'],
  sulfur: ['sulphur'],
  sulphur: ['sulfur'],
  cesium: ['caesium'],
  caesium: ['cesium'],
}

function normalizeSearch(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]/g, '')
}

/** Higher score = better match. 0 = no match. */
function scoreElementMatch(
  symbol: string,
  name: string,
  z: number,
  query: string,
): number {
  const q = normalizeSearch(query)
  if (!q) return 0
  const sym = symbol.toLowerCase()
  const nm = name.toLowerCase()
  const nmKey = normalizeSearch(name)
  const zStr = String(z)

  if (sym === q) return 1000
  if (nmKey === q || nm === q) return 900
  if (zStr === q) return 850

  const aliases = NAME_ALIASES[q] ?? []
  for (const a of aliases) {
    if (nmKey === normalizeSearch(a) || nm.includes(a)) return 880
  }
  for (const [alias, targets] of Object.entries(NAME_ALIASES)) {
    if (targets.some((t) => normalizeSearch(t) === nmKey) && q === alias) {
      return 880
    }
    if (nmKey === normalizeSearch(alias) && targets.includes(q)) return 880
  }

  if (sym.startsWith(q)) return 700 + (3 - sym.length)
  if (nmKey.startsWith(q) || nm.startsWith(q)) return 600
  if (nmKey.includes(q) || nm.includes(q)) return 400
  if (zStr.startsWith(q)) return 300
  // Fuzzy: query letters appear in order inside the name (e.g. "mgne" → manganese)
  if (q.length >= 2 && fuzzySubsequence(q, nmKey)) return 200
  return 0
}

function fuzzySubsequence(query: string, text: string): boolean {
  let i = 0
  for (const ch of text) {
    if (ch === query[i]) i++
    if (i >= query.length) return true
  }
  return false
}

function searchElements(query: string): { symbol: string; score: number }[] {
  const q = query.trim()
  if (!q) return []
  const hits: { symbol: string; score: number }[] = []
  for (const e of ELEMENT_LIST) {
    const score = scoreElementMatch(e.symbol, e.name, e.atomicNumber, q)
    if (score > 0) hits.push({ symbol: e.symbol, score })
  }
  hits.sort((a, b) => b.score - a.score || a.symbol.localeCompare(b.symbol))
  return hits
}

function elementButton(
  el: string,
  selected: string,
  opts: { compact?: boolean; row?: number; col?: number } = {},
): string {
  const info = ELEMENTS[el]
  if (!info) return ''
  const hex = `#${info.color.toString(16).padStart(6, '0')}`
  const title = `${info.name} (${info.symbol}) · Z ${info.atomicNumber} · EN ${info.en || '—'}`
  const col = opts.col ?? info.xpos
  const row = opts.row ?? info.ypos
  const gridStyle = opts.compact
    ? `--pt-color:${hex}`
    : `--pt-color:${hex}; grid-column:${col}; grid-row:${row}`
  return `
    <button type="button"
      class="palette-tile ${opts.compact ? 'compact' : ''} ${el === selected ? 'active' : ''}"
      data-element="${el}"
      data-name="${info.name.toLowerCase()}"
      data-symbol="${info.symbol.toLowerCase()}"
      data-z="${info.atomicNumber}"
      style="${gridStyle}"
      title="${title}"
      aria-label="${title}">
      <span class="palette-num">${info.atomicNumber}</span>
      <span class="palette-sym">${el}</span>
    </button>`
}

function searchResultButton(el: string, selected: string): string {
  const info = ELEMENTS[el]
  if (!info) return ''
  const hex = `#${info.color.toString(16).padStart(6, '0')}`
  return `
    <button type="button" class="search-result ${el === selected ? 'active' : ''}"
      data-element="${el}" style="--pt-color:${hex}">
      <span class="search-result-sym">${info.symbol}</span>
      <span class="search-result-meta">
        <strong>${info.name}</strong>
        <span>Z ${info.atomicNumber}${info.en ? ` · EN ${info.en}` : ''}</span>
      </span>
    </button>`
}

/** "Fe³⁺" for a metal symbol plus charge. */
function ionLabel(element: string, charge: number | undefined): string {
  return charge === undefined ? element : `${element}${formatFormalChargeSuper(charge)}`
}

/** Segmented "Charge [Fe²⁺] [Fe³⁺]" chips; empty unless the metal is multivalent. */
function ionChargeChipsHtml(
  element: string,
  active: number | undefined,
  atomIndex: number | null = null,
): string {
  if (!isMultivalent(element)) return ''
  const name = (ELEMENTS[element]?.name ?? element).toLowerCase()
  const target =
    atomIndex === null
      ? 'data-builder-ion-charge'
      : `data-builder-atom-index="${atomIndex}" data-builder-atom-charge`
  const chips = ionChargeOptions(element)
    .map(
      (c) => `<button type="button" class="ion-charge-chip ${c === active ? 'active' : ''}"
        ${target}="${c}" aria-pressed="${c === active}"
        title="${name}(${romanNumeral(c)}): ${element} gives away ${c} electron${c === 1 ? '' : 's'}${
          isDimerCharge(element, c)
            ? `; it pairs with another ${ionLabel(element, c)} as ${element}₂${formatFormalChargeSuper(2 * c)}`
            : ''
        }">${ionLabel(element, c)}</button>`,
    )
    .join('')
  return `
    <div class="ion-charge-row" role="group" aria-label="${element} ion charge">
      <span class="ion-charge-label">Charge</span>
      <div class="ion-charge-chips">${chips}</div>
    </div>`
}

function paletteHtml(selected: string, chargeChips = ''): string {
  const selectedInfo = ELEMENTS[selected]
  const selectedHex = selectedInfo
    ? `#${selectedInfo.color.toString(16).padStart(6, '0')}`
    : '#1a7a6d'
  const main = ELEMENT_LIST.filter((e) => e.ypos >= 1 && e.ypos <= 7)
    .map((e) => elementButton(e.symbol, selected))
    .join('')
  // f-block rows sit in their own 18-col grid (visual rows 1–2)
  const fblock = ELEMENT_LIST.filter((e) => e.ypos >= 9)
    .map((e) =>
      elementButton(e.symbol, selected, {
        row: e.ypos === 9 ? 1 : 2,
        col: e.xpos,
      }),
    )
    .join('')
  const commons = COMMON_ELEMENTS.filter((el) => ELEMENTS[el])
    .map((el) => elementButton(el, selected, { compact: true }))
    .join('')

  const escapedQuery = paletteSearchQuery
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')

  return `
    <div class="builder-selected" style="--pt-color:${selectedHex}">
      <span class="builder-selected-label">Selected</span>
      <strong class="builder-selected-sym">${selected}</strong>
      <span class="builder-selected-name">${selectedInfo?.name ?? selected}</span>
    </div>
    ${chargeChips}
    <div class="builder-quick">
      <span class="field-label">Common</span>
      <div class="builder-quick-row" role="listbox" aria-label="Common elements">
        ${commons}
      </div>
    </div>
    <div class="pt-dropdown ${periodicTableOpen ? 'is-open' : ''}">
      <button type="button" class="pt-dropdown-toggle" data-toggle-pt aria-expanded="${periodicTableOpen}">
        <span>Full periodic table</span>
        <span class="hud-select-caret" aria-hidden="true">▾</span>
      </button>
      <div class="pt-dropdown-body" ${periodicTableOpen ? '' : 'hidden'}>
        <label class="field palette-search-field">
          <span class="field-label">Find element</span>
          <div class="palette-search-row">
            <input id="palette-search" type="search" value="${escapedQuery}"
              placeholder="Fe, iron, 26…" autocomplete="off" spellcheck="false"
              aria-label="Search periodic table" aria-controls="palette-search-results" />
            <button type="button" class="palette-search-clear" id="palette-search-clear"
              title="Clear search" aria-label="Clear search" ${paletteSearchQuery ? '' : 'hidden'}>×</button>
          </div>
          <p class="help palette-search-hint">Type a symbol, name, or atomic number. Press Enter to pick the top match.</p>
        </label>
        <div id="palette-search-results" class="palette-search-results" hidden></div>
        <div class="builder-table-wrap" id="builder-table-wrap">
          <div class="builder-palette" role="listbox" aria-label="Periodic table">
            ${main}
          </div>
          <div class="builder-palette builder-fblock" role="listbox" aria-label="Lanthanides and actinides">
            ${fblock}
          </div>
        </div>
      </div>
    </div>`
}

export function mountShell(app: HTMLElement): {
  canvasHost: HTMLElement
  refresh: (
    state: LabState,
    def: MoleculeDef,
    resolved: ResolvedMolecule,
    polarity: PolarityResult,
    interaction: InteractionResult | null,
  ) => void
} {
  app.innerHTML = `
    <div class="lab" id="lab-root">
      <header class="lab-header">
        <div class="brand">
          <span class="brand-mark" aria-hidden="true">
            <svg viewBox="0 0 40 40" fill="none" xmlns="http://www.w3.org/2000/svg">
              <defs>
                <linearGradient id="brand-tile" x1="4" y1="2" x2="36" y2="38" gradientUnits="userSpaceOnUse">
                  <stop stop-color="#243d4a"/>
                  <stop offset=".55" stop-color="#13222b"/>
                  <stop offset="1" stop-color="#0a1419"/>
                </linearGradient>
                <linearGradient id="brand-sheen" x1="8" y1="2" x2="20" y2="22" gradientUnits="userSpaceOnUse">
                  <stop stop-color="#fff" stop-opacity=".14"/>
                  <stop offset="1" stop-color="#fff" stop-opacity="0"/>
                </linearGradient>
                <radialGradient id="brand-haze" cx="0" cy="0" r="1" gradientUnits="userSpaceOnUse" gradientTransform="translate(20 23) scale(17 14)">
                  <stop stop-color="#2de2c5" stop-opacity=".62"/>
                  <stop offset=".4" stop-color="#19c7ab" stop-opacity=".22"/>
                  <stop offset="1" stop-color="#409cff" stop-opacity="0"/>
                </radialGradient>
                <radialGradient id="brand-core-glow" cx="0" cy="0" r="1" gradientUnits="userSpaceOnUse" gradientTransform="translate(20 21.5) scale(9)">
                  <stop stop-color="#2de2c5" stop-opacity=".55"/>
                  <stop offset="1" stop-color="#2de2c5" stop-opacity="0"/>
                </radialGradient>
                <radialGradient id="brand-o" cx="0" cy="0" r="1" gradientUnits="userSpaceOnUse" gradientTransform="translate(17.6 18.8) scale(7.5)">
                  <stop stop-color="#f4fffc"/>
                  <stop offset=".28" stop-color="#5ff0d4"/>
                  <stop offset=".7" stop-color="#14b89a"/>
                  <stop offset="1" stop-color="#086657"/>
                </radialGradient>
                <radialGradient id="brand-h1" cx="0" cy="0" r="1" gradientUnits="userSpaceOnUse" gradientTransform="translate(9.2 10.6) scale(3.8)">
                  <stop stop-color="#ffffff"/>
                  <stop offset=".55" stop-color="#d7ebe7"/>
                  <stop offset="1" stop-color="#7a9a96"/>
                </radialGradient>
                <radialGradient id="brand-h2" cx="0" cy="0" r="1" gradientUnits="userSpaceOnUse" gradientTransform="translate(27.6 10.8) scale(3.8)">
                  <stop stop-color="#ffffff"/>
                  <stop offset=".55" stop-color="#d7ebe7"/>
                  <stop offset="1" stop-color="#7a9a96"/>
                </radialGradient>
                <linearGradient id="brand-bond" x1="10" y1="11" x2="21" y2="22" gradientUnits="userSpaceOnUse">
                  <stop stop-color="#e8fff9"/>
                  <stop offset=".45" stop-color="#2de2c5"/>
                  <stop offset="1" stop-color="#0e8a76"/>
                </linearGradient>
                <linearGradient id="brand-ring-a" x1="6" y1="8" x2="34" y2="32" gradientUnits="userSpaceOnUse">
                  <stop stop-color="#2de2c5" stop-opacity=".75"/>
                  <stop offset=".5" stop-color="#409cff" stop-opacity=".25"/>
                  <stop offset="1" stop-color="#2de2c5" stop-opacity="0"/>
                </linearGradient>
                <linearGradient id="brand-ring-b" x1="32" y1="8" x2="8" y2="34" gradientUnits="userSpaceOnUse">
                  <stop stop-color="#ffd166" stop-opacity=".55"/>
                  <stop offset=".55" stop-color="#ffd166" stop-opacity=".12"/>
                  <stop offset="1" stop-color="#ffd166" stop-opacity="0"/>
                </linearGradient>
                <filter id="brand-soft" x="-40%" y="-40%" width="180%" height="180%">
                  <feGaussianBlur stdDeviation="1.05" result="b"/>
                  <feMerge>
                    <feMergeNode in="b"/>
                    <feMergeNode in="SourceGraphic"/>
                  </feMerge>
                </filter>
              </defs>
              <rect width="40" height="40" rx="12" fill="url(#brand-tile)"/>
              <rect x="1" y="1" width="38" height="38" rx="11" stroke="#2de2c5" stroke-opacity=".28"/>
              <path d="M12 1.2h16c6 0 10.8 4.8 10.8 10.8V14c-4-8-12-11.5-20.8-11.5C12.5 2.5 12 1.8 12 1.2Z" fill="url(#brand-sheen)"/>
              <circle cx="20" cy="23" r="15.5" fill="url(#brand-haze)"/>
              <ellipse cx="20" cy="20.5" rx="14.2" ry="5.2" stroke="url(#brand-ring-a)" stroke-width="1.25" transform="rotate(-34 20 20.5)"/>
              <ellipse cx="20" cy="20.5" rx="12.4" ry="4.4" stroke="url(#brand-ring-b)" stroke-width="1" transform="rotate(48 20 20.5)"/>
              <circle cx="20" cy="21.5" r="8.5" fill="url(#brand-core-glow)"/>
              <g filter="url(#brand-soft)">
                <path d="M10.8 12L19.1 20.8" stroke="url(#brand-bond)" stroke-width="2.35" stroke-linecap="round"/>
                <path d="M29.4 12.2L20.9 20.8" stroke="url(#brand-bond)" stroke-width="2.35" stroke-linecap="round"/>
                <circle cx="10.6" cy="11.3" r="3.45" fill="url(#brand-h1)"/>
                <circle cx="29.5" cy="11.5" r="3.45" fill="url(#brand-h2)"/>
                <circle cx="20" cy="21.6" r="5.55" fill="url(#brand-o)"/>
              </g>
              <circle cx="17.6" cy="19.2" r="1.55" fill="#fff" fill-opacity=".82"/>
              <circle cx="18.8" cy="20.6" r=".55" fill="#fff" fill-opacity=".45"/>
              <circle cx="9.6" cy="10.2" r=".7" fill="#fff" fill-opacity=".75"/>
              <circle cx="28.5" cy="10.4" r=".7" fill="#fff" fill-opacity=".75"/>
              <circle cx="24.2" cy="26.4" r="1.05" fill="#ffd166" fill-opacity=".9"/>
              <circle cx="24.2" cy="26.4" r="2.1" fill="#ffd166" fill-opacity=".18"/>
              <circle cx="7.2" cy="22.5" r=".55" fill="#2de2c5" fill-opacity=".7"/>
              <circle cx="33.2" cy="19.8" r=".45" fill="#409cff" fill-opacity=".65"/>
            </svg>
          </span>
          <div>
            <h1>Molecule Lab</h1>
            <p class="tagline">Build shapes, see polarity, watch forces</p>
          </div>
        </div>
        <div class="mode-tabs" id="mode-tabs" role="tablist" aria-label="Lesson mode"></div>
      </header>

      <div class="lab-body">
        <aside class="panel panel-left" id="panel-left"></aside>
        <main class="viewport">
          <div class="canvas-host" id="canvas-host"></div>
          <div class="viewport-mode-badge" id="viewport-mode-badge" hidden>View</div>
          <div class="viewport-toast" id="viewport-toast" hidden role="status" aria-live="polite"></div>
          <div class="viewport-hint" id="viewport-hint">Drag to rotate · Scroll to zoom · Click an atom to select · Click empty space to deselect</div>
          <div class="scale-ruler" id="scale-ruler" aria-label="Vertical distance scale"></div>
          <div class="legend" id="legend" hidden></div>
        </main>
        <aside class="panel panel-right" id="panel-right"></aside>
      </div>

    </div>
  `

  return {
    canvasHost: app.querySelector('#canvas-host')!,
    refresh() {
      /* replaced by bindControls */
    },
  }
}

export function bindControls(
  app: HTMLElement,
  handlers: ControlHandlers,
): (
  state: LabState,
  def: MoleculeDef,
  resolved: ResolvedMolecule,
  polarity: PolarityResult,
  interaction: InteractionResult | null,
  resolvedB?: ResolvedMolecule | null,
) => void {
  const left = app.querySelector('#panel-left')!
  const right = app.querySelector('#panel-right')!
  const tabs = app.querySelector('#mode-tabs')!
  const legend = app.querySelector('#legend') as HTMLElement
  const hint = app.querySelector('#viewport-hint') as HTMLElement
  const modeBadge = app.querySelector('#viewport-mode-badge') as HTMLElement
  const root = app.querySelector('#lab-root')!

  tabs.innerHTML = TOP_TAB_ORDER.map(
    (tab) =>
      `<button type="button" class="mode-tab" data-top-tab="${tab}" role="tab">${TOP_TAB_LABELS[tab]}</button>`,
  ).join('')

  tabs.addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-top-tab]')
    if (btn?.dataset.topTab) handlers.onTopTab(btn.dataset.topTab as TopTab)
  })

  left.addEventListener('click', (e) => {
    const focusBtn = (e.target as HTMLElement).closest<HTMLElement>(
      '[data-visualizer-mode]',
    )
    if (focusBtn?.dataset.visualizerMode) {
      handlers.onMode(focusBtn.dataset.visualizerMode as LabMode)
    }
  })

  left.addEventListener('change', (e) => {
    const t = e.target as HTMLElement
    if (t instanceof HTMLSelectElement && t.id === 'molecule-select') {
      handlers.onMolecule(t.value)
    }
    if (t instanceof HTMLSelectElement && t.id === 'molecule-b-select') {
      handlers.onMoleculeB(t.value)
    }
    if (t instanceof HTMLSelectElement && t.id === 'rep-select') {
      handlers.onRepresentation(t.value as Representation)
    }
    if (t instanceof HTMLSelectElement && t.id === 'builder-bond-order') {
      handlers.onBuilderBondOrder(parseInt(t.value, 10) as 1 | 2 | 3)
    }
    if (t instanceof HTMLInputElement && t.dataset.overlay) {
      handlers.onOverlay(t.dataset.overlay as keyof OverlayState, t.checked)
    }
    if (t instanceof HTMLInputElement && t.hasAttribute('data-builder-auto-select')) {
      handlers.onBuilderAutoSelectAdded(t.checked)
    }
  })

  left.addEventListener('input', (e) => {
    const t = e.target as HTMLInputElement
    if (t.id === 'cloud-opacity-slider') {
      handlers.onCloudOpacity(parseFloat(t.value))
    }
    if (t.id === 'separation-slider') {
      handlers.onSeparation(parseFloat(t.value))
    }
    const orientMatch = t.id.match(/^orient-([ab])-([xyz])$/)
    if (orientMatch) {
      const which = orientMatch[1] === 'a' ? 'A' : 'B'
      const axis = orientMatch[2] as keyof MoleculeOrientation
      handlers.onOrient(which, axis, parseFloat(t.value))
    }
  })

  const onBuilderClick = (e: Event) => {
    const t = (e.target as HTMLElement).closest<HTMLElement>(
      '[data-builder-tool], [data-builder-target], [data-element], [data-builder-bond-order], [data-builder-add-sub], [data-builder-make-center], [data-builder-fill-h], [data-builder-replace], [data-builder-delete-selected], [data-builder-clear], [data-snap-bond], [data-set-order], [data-builder-snap-vsepr], [data-builder-snap-whole-vsepr], [data-builder-undo], [data-builder-redo], [data-builder-load-viz], [data-builder-load-induced], [data-builder-ion-charge], [data-builder-atom-charge]',
    )
    if (!t) return
    if (t.dataset.builderIonCharge) {
      handlers.onBuilderIonCharge(parseInt(t.dataset.builderIonCharge, 10))
    }
    if (t.dataset.builderAtomCharge && t.dataset.builderAtomIndex) {
      handlers.onBuilderSetAtomCharge(
        parseInt(t.dataset.builderAtomIndex, 10),
        parseInt(t.dataset.builderAtomCharge, 10),
      )
    }
    if (t.dataset.builderTool) {
      handlers.onBuilderTool(t.dataset.builderTool as BuilderTool)
    }
    if (t.dataset.builderTarget) {
      handlers.onBuilderPaletteTarget(
        t.dataset.builderTarget as BuilderPaletteTarget,
      )
    }
    if (t.dataset.element) {
      handlers.onBuilderElement(t.dataset.element)
    }
    if (t.dataset.builderBondOrder) {
      handlers.onBuilderBondOrder(
        parseInt(t.dataset.builderBondOrder, 10) as 1 | 2 | 3,
      )
    }
    if (t.hasAttribute('data-builder-make-center')) {
      handlers.onBuilderSetActiveCenter(
        parseInt(t.getAttribute('data-builder-make-center')!, 10),
      )
      return
    }
    if (t.hasAttribute('data-builder-add-sub')) {
      handlers.onBuilderAddSubstituent()
    }
    if (t.hasAttribute('data-builder-fill-h')) {
      handlers.onBuilderFillHydrogens()
    }
    if (t.hasAttribute('data-builder-replace')) {
      handlers.onBuilderReplaceSelected()
    }
    if (t.hasAttribute('data-builder-delete-selected')) {
      handlers.onBuilderDeleteSelected()
    }
    if (t.hasAttribute('data-builder-clear')) {
      handlers.onBuilderClear()
    }
    if (t.hasAttribute('data-builder-snap-vsepr')) {
      handlers.onBuilderSnapVsepr()
    }
    if (t.hasAttribute('data-builder-snap-whole-vsepr')) {
      handlers.onBuilderSnapWholeVsepr()
    }
    if (t.hasAttribute('data-builder-undo')) {
      handlers.onBuilderUndo()
    }
    if (t.hasAttribute('data-builder-redo')) {
      handlers.onBuilderRedo()
    }
    if (t.hasAttribute('data-builder-load-viz')) {
      handlers.onBuilderLoadVisualizer()
    }
    if (t.hasAttribute('data-builder-load-induced')) {
      const side = t.getAttribute('data-builder-load-induced')
      if (side === 'A' || side === 'B') handlers.onBuilderLoadInduced(side)
    }
    if (t.dataset.snapBond !== undefined) {
      handlers.onBuilderSnapBond(parseInt(t.dataset.snapBond, 10))
    }
    if (t.dataset.setOrder !== undefined && t.dataset.bondIndex !== undefined) {
      handlers.onBuilderSetBondOrder(
        parseInt(t.dataset.bondIndex, 10),
        parseInt(t.dataset.setOrder, 10) as 1 | 2 | 3,
      )
    }
  }
  left.addEventListener('click', onBuilderClick)
  right.addEventListener('click', onBuilderClick)

  const lewisAtomIndex = (target: EventTarget | null): number | null => {
    const hit = (target as Element | null)?.closest?.('[data-lewis-atom]')
    const raw = hit?.getAttribute('data-lewis-atom')
    return raw == null ? null : parseInt(raw, 10)
  }
  right.addEventListener('click', (e) => {
    const index = lewisAtomIndex(e.target)
    if (index !== null) handlers.onSelectAtom('A', index)
  })
  right.addEventListener('keydown', (e) => {
    const ke = e as KeyboardEvent
    if (ke.key !== 'Enter' && ke.key !== ' ') return
    const index = lewisAtomIndex(ke.target)
    if (index === null) return
    ke.preventDefault()
    handlers.onSelectAtom('A', index)
    // The panel re-renders, so put keyboard focus back on the same atom.
    right.querySelector<SVGGElement>(`[data-lewis-atom="${index}"]`)?.focus()
  })

  function applyPaletteSearch(query: string, selectedSymbol: string) {
    paletteSearchQuery = query
    const resultsEl = left.querySelector('#palette-search-results') as HTMLElement | null
    const tableWrap = left.querySelector('#builder-table-wrap') as HTMLElement | null
    const clearBtn = left.querySelector('#palette-search-clear') as HTMLElement | null
    const q = query.trim()
    if (clearBtn) clearBtn.hidden = !q

    if (!resultsEl || !tableWrap) return

    if (!q) {
      resultsEl.hidden = true
      resultsEl.innerHTML = ''
      tableWrap.hidden = false
      root.classList.remove('palette-filtering')
      return
    }

    const hits = searchElements(q)
    tableWrap.hidden = true
    resultsEl.hidden = false
    root.classList.add('palette-filtering')

    if (!hits.length) {
      resultsEl.innerHTML = `<p class="palette-search-empty">No elements match “${q
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/"/g, '&quot;')}”. Try a symbol (Fe), name (iron), or atomic number (26).</p>`
      return
    }

    const top = hits.slice(0, 24)
    resultsEl.innerHTML = `
      <div class="palette-search-count">${hits.length} match${hits.length === 1 ? '' : 'es'}${
        hits.length > 24 ? ' · showing top 24' : ''
      }</div>
      <div class="palette-search-list" role="listbox" aria-label="Search results">
        ${top.map((h) => searchResultButton(h.symbol, selectedSymbol)).join('')}
      </div>`
  }

  left.addEventListener('input', (e) => {
    const t = e.target as HTMLInputElement
    if (t.id !== 'palette-search') return
    const selected =
      left.querySelector<HTMLElement>('.builder-selected-sym')?.textContent?.trim() ??
      'C'
    applyPaletteSearch(t.value, selected)
  })

  left.addEventListener('keydown', (e) => {
    const ke = e as KeyboardEvent
    const t = ke.target as HTMLInputElement
    if (t.id !== 'palette-search') return
    if (ke.key === 'Escape') {
      ke.preventDefault()
      t.value = ''
      applyPaletteSearch('', '')
      return
    }
    if (ke.key === 'Enter') {
      ke.preventDefault()
      const hits = searchElements(t.value)
      if (hits[0]) {
        handlers.onBuilderElement(hits[0].symbol)
        // Keep query so the student sees what they searched; focus stays useful
        requestAnimationFrame(() => {
          const input = left.querySelector<HTMLInputElement>('#palette-search')
          input?.focus()
          if (input) {
            const len = input.value.length
            input.setSelectionRange(len, len)
          }
        })
      }
    }
  })

  const closeHudSelects = () => {
    left.querySelectorAll<HTMLElement>('.hud-select.is-open').forEach((el) => {
      el.classList.remove('is-open')
      el.querySelector('.hud-select-trigger')?.setAttribute('aria-expanded', 'false')
      const menu = el.querySelector<HTMLElement>('.hud-select-menu')
      if (menu) menu.hidden = true
    })
  }

  left.addEventListener('click', (e) => {
    const target = e.target as HTMLElement
    const trigger = target.closest<HTMLButtonElement>('.hud-select-trigger')
    if (trigger) {
      e.preventDefault()
      const wrap = trigger.closest<HTMLElement>('.hud-select')
      if (!wrap) return
      const wasOpen = wrap.classList.contains('is-open')
      closeHudSelects()
      if (!wasOpen) {
        wrap.classList.add('is-open')
        trigger.setAttribute('aria-expanded', 'true')
        const menu = wrap.querySelector<HTMLElement>('.hud-select-menu')
        if (menu) {
          menu.hidden = false
          menu.querySelector<HTMLElement>('.is-selected')?.scrollIntoView({ block: 'nearest' })
        }
      }
      return
    }
    const opt = target.closest<HTMLButtonElement>('.hud-select-option')
    if (opt) {
      e.preventDefault()
      const selectTarget = opt.dataset.selectTarget
      const val = opt.dataset.value
      closeHudSelects()
      if (selectTarget === 'molecule-select' && val) {
        handlers.onMolecule(val)
      } else if (selectTarget === 'molecule-b-select' && val) {
        handlers.onMoleculeB(val)
      }
      return
    }
    const orientBtn = target.closest<HTMLButtonElement>('[data-orient-action]')
    if (orientBtn) {
      e.preventDefault()
      const which = orientBtn.dataset.orientWhich as 'A' | 'B' | undefined
      const action = orientBtn.dataset.orientAction as 'flip' | 'snap' | 'reset' | undefined
      if (which && action) handlers.onOrientAction(which, action)
      return
    }
    const viewToggle = target.closest<HTMLButtonElement>('[data-toggle-view]')
    if (viewToggle) {
      e.preventDefault()
      const open =
        viewToggle.dataset.toggleView === 'induced'
          ? (inducedViewOpen = !inducedViewOpen)
          : (builderViewOpen = !builderViewOpen)
      const block = viewToggle.closest<HTMLElement>('.collapsible-block')
      if (block) {
        block.classList.toggle('is-open', open)
        viewToggle.setAttribute('aria-expanded', String(open))
        const body = block.querySelector<HTMLElement>('.collapsible-body')
        if (body) body.hidden = !open
      }
      return
    }
    const ptToggle = target.closest<HTMLButtonElement>('[data-toggle-pt]')
    if (ptToggle) {
      e.preventDefault()
      periodicTableOpen = !periodicTableOpen
      const wrap = ptToggle.closest<HTMLElement>('.pt-dropdown')
      if (wrap) {
        wrap.classList.toggle('is-open', periodicTableOpen)
        ptToggle.setAttribute('aria-expanded', String(periodicTableOpen))
        const body = wrap.querySelector<HTMLElement>('.pt-dropdown-body')
        if (body) body.hidden = !periodicTableOpen
      }
      return
    }
    const clear = target.closest('#palette-search-clear')
    if (!clear) return
    e.preventDefault()
    paletteSearchQuery = ''
    const input = left.querySelector<HTMLInputElement>('#palette-search')
    if (input) input.value = ''
    applyPaletteSearch('', '')
    input?.focus()
  })

  document.addEventListener('click', (e) => {
    if (!(e.target as HTMLElement).closest('.hud-select')) {
      closeHudSelects()
    }
  })

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeHudSelects()
  })

  return (state, def, resolved, polarity, interaction, resolvedB?) => {
    root.classList.toggle('embed', state.embed)
    root.classList.toggle('builder-mode', isBuilderMode(state.mode))
    const induced = isInducedMode(state.mode)
    const builder = isBuilderMode(state.mode)
    const visualizer = isVisualizerMode(state.mode)
    const activeTop = topTabForMode(state.mode)

    tabs.querySelectorAll<HTMLButtonElement>('.mode-tab').forEach((btn) => {
      const on = btn.dataset.topTab === activeTop
      btn.classList.toggle('active', on)
      btn.setAttribute('aria-selected', String(on))
    })

    const cloudOpacity = cloudOpacityForState(state)
    syncViewportLegend(legend, state)

    const viewActive = builder && state.builder.tool === 'view'
    const bondActive = builder && state.builder.tool === 'bond'
    const modeBadgeLabel = viewActive ? 'View' : bondActive ? 'Bond' : ''
    modeBadge.hidden = !modeBadgeLabel
    modeBadge.toggleAttribute('hidden', !modeBadgeLabel)
    modeBadge.textContent = modeBadgeLabel

    if (builder) {
      const tool = TOOL_META.find((t) => t.id === state.builder.tool)
      if (viewActive) {
        hint.textContent = `${tool?.hint ?? ''} · Scroll to zoom`
      } else {
        hint.textContent = `${tool?.hint ?? ''} · Drag to orbit · Scroll to zoom`
      }
    } else if (induced) {
      hint.textContent =
        'Drag a molecule to rotate (Shift-drag to roll) · Scroll to zoom · Click an atom to select'
    } else {
      hint.textContent =
        'Drag to rotate · Scroll to zoom · Click an atom to select · Click empty space to deselect'
    }

    // Visualizer focus only presets overlays; the Inspector always shows every fact.
    const showGeometry = visualizer || builder
    const showBonds = visualizer || builder
    const showPolarity = visualizer || induced || builder
    const polarityExplain = visualizer
      ? def.id === 'custom'
        ? customPolarityExplain(def, resolved, polarity)
        : def.notes || (resolved.atoms.length >= 2 ? polarity.verdict : '')
      : builder && polarity.isIonic
        ? polarity.verdict
        : ''

    const selectedSource =
      state.selectedSide === 'B' && resolvedB
        ? resolvedB
        : resolved
    const selected =
      state.selectedAtom !== null
        ? selectedSource.atoms[state.selectedAtom] ?? null
        : null
    const focusAtomIdx =
      !induced && !builder
        ? geometryFocusAtom(
            resolved,
            state.selectedSide === 'A' ? state.selectedAtom : null,
          )
        : resolved.def.centralAtom
    const focusVsepr =
      !induced && !builder
        ? suggestVseprForResolved(resolved, focusAtomIdx)
        : null
    const focusAtom = resolved.atoms.find((a) => a.index === focusAtomIdx)
    const angles = measuredAngles(resolved, focusAtomIdx)
    const vsepr = builder
      ? suggestVsepr(
          state.builder,
          state.selectedAtom !== null &&
            state.selectedAtom < state.builder.atoms.length
            ? state.selectedAtom
            : state.builder.centralAtom,
        )
      : null
    const customOpt = state.customMolecule
      ? {
          formula: state.customMolecule.formula,
          name: state.customMolecule.name,
        }
      : null
    const customOptA = state.customMoleculeA
      ? {
          formula: state.customMoleculeA.formula,
          name: state.customMoleculeA.name,
        }
      : null
    const customOptB = state.customMoleculeB
      ? {
          formula: state.customMoleculeB.formula,
          name: state.customMoleculeB.name,
        }
      : null
    const undoLabel = state.builderPast[state.builderPast.length - 1]?.label
    const redoLabel = state.builderFuture[0]?.label
    const canUndo = undoLabel !== undefined
    const canRedo = redoLabel !== undefined
    const canLoad = state.builder.atoms.length > 0
    const builderIonic = hasIonicBond(state.builder.atoms, state.builder.bonds)
    const canLoadImf = canLoad && !builderIonic
    const imfLoadLabelA = moleculeFormula(state.inducedMoleculeAId, customOptA)
    const imfLoadLabelB = moleculeFormula(state.moleculeBId, customOptB)

    // In the visualizer, keep every overlay visible; focus only checks the relevant ones.
    const shownOverlays = OVERLAY_META.filter((o) =>
      visualizer
        ? o.modes.some((m) => VISUALIZER_MODES.includes(m))
        : o.modes.includes(state.mode),
    )
    const overlaysOn = shownOverlays.filter((o) => state.overlays[o.key]).length
    const overlaysHtml = shownOverlays
      .map(
        (o) => `
              <label class="toggle">
                <input type="checkbox" data-overlay="${o.key}" ${state.overlays[o.key] ? 'checked' : ''} />
                <span>${o.label}</span>
              </label>`,
      )
      .join('')

    if (builder) {
      const centralIdx = state.builder.centralAtom
      const centralAtom = state.builder.atoms[centralIdx] ?? null
      const hasCentral = centralAtom !== null
      const hasSelection =
        hasCentral &&
        state.selectedSide === 'A' &&
        state.selectedAtom !== null &&
        state.selectedAtom < state.builder.atoms.length
      const selectedIdx = hasSelection ? state.selectedAtom! : centralIdx
      const selectedAtom = hasSelection
        ? state.builder.atoms[selectedIdx] ?? null
        : null
      const addParent = hasCentral ? centralIdx : 0
      const canAdd =
        !hasCentral ||
        canAddBondToAtom(
          state.builder,
          addParent,
          state.builder.paletteElement,
          state.builder.bondOrder,
        )
      const neededH = hasCentral ? totalNeededHydrogens(state.builder) : 0
      const activePaletteEl = state.builder.paletteElement
      const paletteCharge = isMultivalent(activePaletteEl)
        ? paletteIonCharge(state.builder, activePaletteEl)
        : undefined
      const paletteLabel = ionLabel(activePaletteEl, paletteCharge)
      const canReplace =
        hasSelection &&
        selectedAtom !== null &&
        canReplaceAtom(state.builder, selectedIdx, activePaletteEl)
      const addTitle = canAdd
        ? `Add ${paletteLabel}`
        : (addBondIonicViolation(
            state.builder,
            addParent,
            state.builder.paletteElement,
            state.builder.bondOrder,
          ) ?? `No room on ${centralAtom?.element ?? 'the center'} for another bond of this order`)
      const replaceTitle = !hasSelection
        ? 'Select an atom to replace'
        : selectedAtom?.element === activePaletteEl &&
            !isRecharge(state.builder, selectedIdx, activePaletteEl)
          ? `Selected atom is already ${paletteLabel}`
          : !canReplace
            ? (replaceIonicViolation(state.builder, selectedIdx, activePaletteEl) ??
              `Cannot replace with ${activePaletteEl} — too many bonds for that element`)
            : `Change selected ${
                selectedAtom
                  ? ionLabel(
                      selectedAtom.element,
                      isMultivalent(selectedAtom.element) ? selectedAtom.ionCharge : undefined,
                    )
                  : 'atom'
              } to ${paletteLabel}`
      const bondFromReady = state.builder.tool === 'bond' && hasSelection
      left.innerHTML = `
        <section class="control-block">
          <h2>Build</h2>
          <p class="help">${
            !hasCentral
              ? 'Pick an element below and click Add to place the central atom.'
              : state.builder.tool === 'bond'
                ? bondFromReady
                  ? `Click an atom to bond it to selected ${selectedAtom?.element ?? 'atom'} (order ${state.builder.bondOrder}). Esc or click Bond again to cancel.`
                  : 'Select an atom first, then click another to bond them. Esc or click Bond again to cancel.'
                : state.builder.tool === 'view'
                  ? 'Drag the molecule to rotate (Shift-drag to roll). Drag empty space to pan. Click an atom to select. Esc or click View again to exit.'
                  : 'Add grows from the highlighted central atom. Replace swaps the selected atom.'
          }</p>
          ${paletteHtml(activePaletteEl, ionChargeChipsHtml(activePaletteEl, paletteCharge))}
          <div class="builder-add-row ${hasCentral ? 'has-bonds' : ''}">
            <button type="button" class="primary-btn" data-builder-add-sub title="${addTitle}" ${canAdd ? '' : 'disabled'}>
              + Add ${paletteLabel}
            </button>
            ${
              hasCentral
                ? `
            <div class="builder-bond-controls">
              <div class="builder-bond-strip" role="group" aria-label="Bond order">
                <button type="button" class="tool-btn ${state.builder.bondOrder === 1 ? 'active' : ''}"
                  data-builder-bond-order="1" title="Single bond (click any bond in 3D to cycle)">—</button>
                <button type="button" class="tool-btn ${state.builder.bondOrder === 2 ? 'active' : ''}"
                  data-builder-bond-order="2" title="Double bond (click any bond in 3D to cycle)">=</button>
                <button type="button" class="tool-btn ${state.builder.bondOrder === 3 ? 'active' : ''}"
                  data-builder-bond-order="3" title="Triple bond (click any bond in 3D to cycle)">≡</button>
              </div>
              ${
                state.builder.bonds.length > 0
                  ? `<p class="builder-bond-hint">Click a bond in 3D to cycle</p>`
                  : ''
              }
            </div>`
                : ''
            }
          </div>
          <label class="builder-add-opt" title="On: after Add, the new non-H atom becomes selected and the central atom. Off: keep the current center until you click another atom.">
            <input type="checkbox" data-builder-auto-select ${state.builder.autoSelectAdded ? 'checked' : ''} />
            <span>After Add, make new atom central <span class="builder-add-opt-hint">(skips H)</span></span>
          </label>
          <div class="builder-actions">
            <div class="builder-tools-3">
              <button type="button" class="tool-btn builder-icon-btn ${state.builder.tool === 'bond' ? 'active' : ''}"
                data-builder-tool="bond"
                title="${
                  state.builder.tool === 'bond'
                    ? 'Exit Bond mode'
                    : !hasSelection
                      ? 'Select an atom first'
                      : 'Bond another atom to the selection'
                }"
                ${
                  state.builder.tool === 'bond' || hasSelection ? '' : 'disabled'
                }>
                <svg class="builder-action-icon" viewBox="0 0 16 16" aria-hidden="true">
                  <circle cx="3.5" cy="8" r="2" fill="none" stroke="currentColor" stroke-width="1.5"/>
                  <circle cx="12.5" cy="8" r="2" fill="none" stroke="currentColor" stroke-width="1.5"/>
                  <path fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" d="M5.5 8h5"/>
                </svg>
                Bond
              </button>
              <button type="button" class="tool-btn builder-icon-btn" data-builder-fill-h
                title="Saturate open valences with hydrogens"
                ${neededH > 0 ? '' : 'disabled'}>
                <svg class="builder-action-icon" viewBox="0 0 16 16" aria-hidden="true">
                  <path fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"
                    d="M3.2 3.2v9.6M8.2 3.2v9.6M3.2 8h5"/>
                  <path fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"
                    d="M12.2 4.2v5M9.7 6.7h5"/>
                </svg>
                Fill H${neededH > 0 ? ` (+${neededH})` : ''}
              </button>
              <button type="button" class="tool-btn" data-builder-replace
                title="${replaceTitle}"
                ${canReplace ? '' : 'disabled'}>Replace → ${paletteLabel}</button>
            </div>
            <button type="button" class="tool-btn builder-icon-btn builder-view-btn ${state.builder.tool === 'view' ? 'active' : ''}"
              data-builder-tool="view"
              title="${
                state.builder.tool === 'view'
                  ? 'Exit View mode'
                  : 'Rotate the molecule and pan the viewer'
              }">
              <svg class="builder-action-icon" viewBox="0 0 16 16" aria-hidden="true">
                <circle cx="8" cy="8" r="2.2" fill="none" stroke="currentColor" stroke-width="1.5"/>
                <path fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"
                  d="M8 2.5v1.6M8 11.9v1.6M2.5 8h1.6M11.9 8h1.6"/>
                <path fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"
                  d="M11.2 3.6 12.6 3.2 12.2 4.6M4.8 12.4 3.4 12.8 3.8 11.4"/>
              </svg>
              View
            </button>
            <div class="builder-tools-2">
              <button type="button" class="tool-btn builder-icon-btn builder-history-btn" data-builder-undo
                ${canUndo ? `title="Undo: ${undoLabel}" aria-label="Undo ${undoLabel}"` : 'disabled'}>
                <svg class="builder-action-icon" viewBox="0 0 16 16" aria-hidden="true">
                  <path fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"
                    d="M4.5 6.5H10a3 3 0 0 1 0 6H8.5"/>
                  <path fill="currentColor" d="M4.5 3.2 1.8 6.5l2.7 3.3V3.2z"/>
                </svg>
                <span class="builder-history-text">Undo${
                  undoLabel ? `<small>${undoLabel}</small>` : ''
                }</span>
              </button>
              <button type="button" class="tool-btn builder-icon-btn builder-history-btn" data-builder-redo
                ${canRedo ? `title="Redo: ${redoLabel}" aria-label="Redo ${redoLabel}"` : 'disabled'}>
                <svg class="builder-action-icon" viewBox="0 0 16 16" aria-hidden="true">
                  <path fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"
                    d="M11.5 6.5H6a3 3 0 0 0 0 6h1.5"/>
                  <path fill="currentColor" d="M11.5 3.2 14.2 6.5l-2.7 3.3V3.2z"/>
                </svg>
                <span class="builder-history-text">Redo${
                  redoLabel ? `<small>${redoLabel}</small>` : ''
                }</span>
              </button>
            </div>
            <div class="builder-tools-2">
              <button type="button" class="tool-btn danger-btn"
                data-builder-delete-selected
                title="${hasSelection ? 'Removes this atom and anything that would disconnect with it' : 'Select an atom to delete'}"
                ${hasSelection ? '' : 'disabled'}>${hasSelection && selectedAtom ? `Delete ${selectedAtom.element} + branch` : 'Delete'}</button>
              <button type="button" class="tool-btn danger-btn builder-icon-btn"
                data-builder-clear
                title="Remove every atom and start over"
                ${hasCentral ? '' : 'disabled'}>
                <svg class="builder-action-icon" viewBox="0 0 16 16" aria-hidden="true">
                  <path fill="currentColor" d="M6 2h4l.5 1H14v1.5H2V3h3.5L6 2zm1 4v6H5.5V6H7zm2.5 0v6H8V6h1.5zM4 5h8l-.7 9H4.7L4 5z"/>
                </svg>
                Clear
              </button>
            </div>
          </div>
        </section>

        <section class="control-block">
          <h2>VSEPR</h2>
          <button type="button" class="primary-btn vsepr-snap-btn" data-builder-snap-whole-vsepr
            ${state.builder.atoms.length >= 2 ? '' : 'disabled'}>
            <svg class="vsepr-snap-icon" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true">
              <g class="vsepr-snap-molecule">
                <path d="M10.5 13.5 L10.5 4.5 M10.5 13.5 L3.5 18" />
                <path d="M10.5 13.5 L17 10" stroke-dasharray="1.6 1.9" opacity="0.75" />
                <path d="M10.5 13.5 L15.6 21.6 L18.4 19.4 Z" fill="currentColor" stroke-width="0.8" stroke-linejoin="round" />
                <g fill="currentColor" stroke="none">
                  <circle cx="10.5" cy="4" r="2.1" />
                  <circle cx="3.2" cy="18.3" r="2.1" />
                  <circle cx="17.4" cy="9.8" r="1.6" opacity="0.75" />
                  <circle cx="17.2" cy="20.6" r="2.6" />
                  <circle cx="10.5" cy="13.5" r="3.3" />
                </g>
              </g>            </svg>
            Snap molecule to VSEPR
          </button>
        </section>

        <section class="control-block">
          <h2>Study</h2>
          <div class="builder-history builder-history-study">
            <button type="button" class="tool-btn builder-study-viz" data-builder-load-viz ${canLoad ? '' : 'disabled'}
              title="Open your build in the Molecule Visualizer">
              <span class="builder-study-viz-badge" aria-hidden="true">
                <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8">
                  <line x1="12" y1="12" x2="5" y2="6" /><line x1="12" y1="12" x2="19" y2="6" /><line x1="12" y1="12" x2="12" y2="20" />
                  <circle cx="12" cy="12" r="3.2" fill="currentColor" /><circle cx="5" cy="6" r="2" /><circle cx="19" cy="6" r="2" /><circle cx="12" cy="20" r="2" />
                </svg>
              </span>
              <span class="builder-study-imf-text">
                <span class="builder-study-imf-action">Open in Visualizer</span>
                <span class="builder-study-imf-slot">${canLoad ? def.formula : 'Build a molecule first'}</span>
              </span>
              <span class="builder-study-viz-arrow" aria-hidden="true">→</span>
            </button>
            <button type="button" class="tool-btn builder-study-imf" data-builder-load-induced="A"
              title="${builderIonic ? IONIC_IMF_TITLE : `Load your build as Molecule A in the IMF Visualizer (currently ${imfLoadLabelA})`}"
              ${canLoadImf ? '' : 'disabled'}>
              <span class="builder-study-imf-badge" aria-hidden="true">A</span>
              <span class="builder-study-imf-text">
                <span class="builder-study-imf-action">IMF · Load as A</span>
                <span class="builder-study-imf-slot"><span class="builder-study-imf-now">now</span> ${imfLoadLabelA}</span>
              </span>
            </button>
            <button type="button" class="tool-btn builder-study-imf" data-builder-load-induced="B"
              title="${builderIonic ? IONIC_IMF_TITLE : `Load your build as Molecule B in the IMF Visualizer (currently ${imfLoadLabelB})`}"
              ${canLoadImf ? '' : 'disabled'}>
              <span class="builder-study-imf-badge" aria-hidden="true">B</span>
              <span class="builder-study-imf-text">
                <span class="builder-study-imf-action">IMF · Load as B</span>
                <span class="builder-study-imf-slot"><span class="builder-study-imf-now">now</span> ${imfLoadLabelB}</span>
              </span>
            </button>
          </div>
        </section>

        <section class="control-block collapsible-block ${builderViewOpen ? 'is-open' : ''}">
          ${collapsibleViewHeader('builder', 'View &amp; Overlays', builderViewOpen, overlaysOn, cloudOpacity)}
          <div id="builder-view-body" class="collapsible-body" ${builderViewOpen ? '' : 'hidden'}>
            <label class="field slider-field cloud-slider-field" style="--cloud: ${cloudOpacity.toFixed(4)}">
              <span class="field-label">Electron cloud = <strong id="cloud-opacity-readout">${Math.round(cloudOpacity * 100)}%</strong></span>
              <input id="cloud-opacity-slider" type="range" min="0" max="1" step="0.01" value="${cloudOpacity}" aria-label="Electron cloud visibility" />
              <span class="slider-ends"><span>Hidden</span><span>Visible</span></span>
            </label>
            ${
              overlaysHtml
                ? `<span class="field-label overlay-toggles-label">Overlays</span><div class="toggles">${overlaysHtml}</div>`
                : ''
            }
          </div>
        </section>
      `
      applyPaletteSearch(paletteSearchQuery, activePaletteEl)
    } else {
      root.classList.remove('palette-filtering')
      left.innerHTML = `
      <section class="control-block">
        <h2>${induced ? 'Molecules' : 'Molecule'}</h2>
        <div class="field">
          <span class="field-label">${induced ? 'Molecule A' : 'Choose'}</span>
          ${moleculeDropdown(
            'molecule-select',
            induced ? state.inducedMoleculeAId : state.moleculeId,
            induced ? 'Molecule A' : 'Molecule',
            induced ? customOptA : customOpt,
          )}
        </div>
        ${
          induced
            ? `
          <div class="field">
            <span class="field-label">Molecule B</span>
            ${moleculeDropdown('molecule-b-select', state.moleculeBId, 'Molecule B', customOptB)}
          </div>
        `
            : ''
        }
      </section>
      ${
        induced
          ? `
      <section class="control-block induced-block">
        <h2>Arrangement</h2>
        <label class="field slider-field separation-slider-field" style="--sep: ${((state.separation - 2.5) / 7.5).toFixed(4)}">
          <span class="field-label">Distance = <strong id="separation-readout">${state.separation.toFixed(1)} Å</strong></span>
          <input id="separation-slider" type="range" min="2.5" max="10" step="0.1" value="${state.separation}" aria-label="Molecule separation" />
          <span class="slider-ends"><span>Close</span><span>Far</span></span>
        </label>
        <span class="field-label orient-grid-label">Rotation</span>
        <div class="orient-grid">
          ${orientCard('A', imfLoadLabelA, state.orientationA)}
          ${orientCard('B', imfLoadLabelB, state.orientationB)}
        </div>
        <p class="help">Drag a molecule in 3D to rotate (Shift-drag to roll).</p>
      </section>
      `
          : ''
      }

      <section class="control-block ${induced ? `collapsible-block ${inducedViewOpen ? 'is-open' : ''}` : ''}">
        ${
          induced
            ? `${collapsibleViewHeader('induced', 'View', inducedViewOpen, overlaysOn, cloudOpacity)}
        <div id="induced-view-body" class="collapsible-body" ${inducedViewOpen ? '' : 'hidden'}>`
            : '<h2>View</h2>'
        }
        ${
          visualizer
            ? `
        <div class="focus-modes" role="group" aria-label="Lesson focus">
          ${VISUALIZER_MODES.map(
            (m) =>
              `<button type="button" class="tool-btn ${state.mode === m ? 'active' : ''}"
                data-visualizer-mode="${m}">${MODE_LABELS[m]}</button>`,
          ).join('')}
        </div>`
            : ''
        }
        <label class="field">
          <span class="field-label">Representation</span>
          <select id="rep-select">
            <option value="ballStick" ${state.representation === 'ballStick' ? 'selected' : ''}>Ball-and-stick</option>
            <option value="spaceFill" ${state.representation === 'spaceFill' ? 'selected' : ''}>Space-filling</option>
          </select>
        </label>
        <label class="field slider-field compact cloud-slider-field" style="--cloud: ${cloudOpacity.toFixed(4)}">
          <span class="field-label">Electron cloud = <strong id="cloud-opacity-readout">${Math.round(cloudOpacity * 100)}%</strong></span>
          <input id="cloud-opacity-slider" type="range" min="0" max="1" step="0.01" value="${cloudOpacity}" aria-label="Electron cloud visibility" />
          <span class="slider-ends"><span>Hidden</span><span>Visible</span></span>
        </label>
        ${
          overlaysHtml
            ? `<span class="field-label overlay-toggles-label">Overlays</span><div class="toggles">${overlaysHtml}</div>`
            : ''
        }
        ${induced ? '</div>' : ''}
      </section>
    `
    }

    const molBDef = resolvedB?.def ?? null
    const imfExplain = interaction
      ? imfTypeExplanation(interaction.interactionType)
      : null
    const hbondDistLabel = interaction?.hydrogenBonds.length
      ? interaction.hydrogenBonds
          .map((hb) => `${hb.distance.toFixed(1)} Å`)
          .join(', ')
      : ''
    const inducedFacts =
      induced && interaction && molBDef && imfExplain
        ? `
          <div class="imf-pair-row" role="group" aria-label="Molecule pair">
            <div class="imf-pair-chip ${interaction.basePolarA ? 'polar-yes' : 'polar-no'}">
              <span class="imf-pair-side">A</span>
              <span class="imf-pair-formula">${def.formula}</span>
              <span class="imf-pair-polarity" id="inspect-mol-a">${interaction.basePolarA ? 'Polar' : 'Nonpolar'}</span>
            </div>
            <span class="imf-pair-plus" aria-hidden="true">+</span>
            <div class="imf-pair-chip ${interaction.basePolarB ? 'polar-yes' : 'polar-no'}">
              <span class="imf-pair-side">B</span>
              <span class="imf-pair-formula">${molBDef.formula}</span>
              <span class="imf-pair-polarity" id="inspect-mol-b">${interaction.basePolarB ? 'Polar' : 'Nonpolar'}</span>
            </div>
          </div>
          <div class="imf-strength" id="inspect-strength" title="${IMF_STRENGTH_TITLE}">${imfStrengthHtml(interaction)}</div>
          <div class="facts-polarity"><dt>Type</dt><dd id="inspect-type" class="imf-type">${imfTypeHtml(interaction.interactionType)}</dd><div class="polarity-explain"><span class="imf-hbond-dist" id="inspect-hbond-dist">${
            hbondDistLabel
              ? `${interaction.hydrogenBonds.length > 1 ? 'Distances' : 'Distance'}: ${hbondDistLabel}`
              : ''
          }</span><span id="inspect-imf-body">${imfExplain.body}</span></div></div>
        `
        : ''

    const focusHybrid = focusVsepr
      ? hybridizationForSteric(focusVsepr.stericNumber)
      : null
    const focusLabel = focusAtom
      ? state.selectedSide === 'A' && state.selectedAtom === focusAtomIdx
        ? focusAtom.element
        : `${focusAtom.element} (central)`
      : 'central'

    const oldLewisCard = right.querySelector('.lewis-card')
    const lewisScroll = oldLewisCard
      ? { left: oldLewisCard.scrollLeft, top: oldLewisCard.scrollTop }
      : null
    right.innerHTML = `
      ${
        !induced
          ? `
      <section class="control-block lewis-block">
        <h2>Lewis Structure</h2>
        <div class="lewis-card">
          ${renderLewisSvg(
            resolved,
            state.selectedSide === 'A' ? state.selectedAtom : null,
            formalCharges(resolved),
            true,
          )}
        </div>
      </section>
      `
          : ''
      }
      <section class="control-block inspector">
        <h2>Inspector</h2>
        <dl class="facts">
          ${
            induced
              ? inducedFacts
              : `
          <div><dt>Formula</dt><dd>${def.formula}</dd></div>
          ${
            builder
              ? `
            ${(() => {
              const name = ionicCompoundName(resolved.atoms, resolved.bonds)
              return name ? `<div><dt>Name</dt><dd class="compound-name">${name}</dd></div>` : ''
            })()}
            <div><dt>Atoms</dt><dd>${state.builder.atoms.length}</dd></div>
            <div><dt>Bonds</dt><dd>${state.builder.bonds.length}</dd></div>
            ${(() => {
              const hint = balanceHint(resolved)
              return `<div class="${hint ? 'facts-polarity' : ''}"><dt>Charge</dt><dd>${netChargeHtml(resolved)}</dd>${
                hint ? `<p class="polarity-explain balance-hint">${hint}</p>` : ''
              }</div>`
            })()}
            ${
              resolved.bonds.length
                ? `<div><dt>Bonding</dt><dd>${
                    polarity.isIonic
                      ? resolved.bonds.every((b) => b.ionic)
                        ? 'Ionic'
                        : 'Ionic + covalent'
                      : 'Covalent'
                  }</dd></div>`
                : ''
            }
            ${
              polarity.isIonic
                ? `<div><dt>Ions</dt><dd class="ion-list">${
                    ionListLabel(resolved.atoms, resolved.bonds, formalCharges(resolved)) ?? '—'
                  }</dd></div>`
                : ''
            }
          `
              : `
            <div><dt>Electron geometry</dt><dd>${focusVsepr?.electronGeometry ?? def.electronGeometry}</dd></div>
            <div><dt>Molecular geometry</dt><dd>${focusVsepr?.molecularGeometry ?? def.molecularGeometry}</dd></div>
            ${
              focusHybrid && focusVsepr
                ? `
            <div><dt>Hybridization (${focusLabel})</dt><dd><span class="hybrid-badge">${focusHybrid}</span></dd></div>
            <div><dt>Steric domains</dt><dd class="steric-domains">${focusVsepr.stericNumber}&nbsp;<span class="steric-detail">(${focusVsepr.bondedAtoms} bond${focusVsepr.bondedAtoms === 1 ? '' : 's'} + ${focusVsepr.lonePairs} LP)</span></dd></div>`
                : ''
            }
          `
          }
          ${
            showGeometry && !builder && angles.length > 0
              ? `<div><dt>Bond angles${focusAtom && resolved.atoms.length >= 3 ? ` at ${focusLabel}` : ''}</dt><dd>${formatAngleList(angles)}</dd></div>`
              : ''
          }
          ${
            showBonds && !builder
              ? `<div><dt>Bond lengths</dt><dd>${
                  resolved.bonds.length
                    ? distinctBondLengthLines(resolved).join('<br>')
                    : '—'
                }</dd></div>`
              : ''
          }
          ${
            showPolarity
              ? `
            ${
              builder
                ? ''
                : `<div><dt>Largest ΔEN</dt><dd>${polarity.maxDeltaEN.toFixed(2)}</dd></div>`
            }
            <div class="${polarityExplain ? 'facts-polarity' : ''}"><dt>Polarity</dt><dd class="${polarity.isIonic ? 'polar-ionic' : polarity.isPolar ? 'polar-yes' : 'polar-no'}">${
              resolved.atoms.length < 2
                ? '—'
                : polarity.isIonic
                  ? 'Ionic'
                  : polarity.isPolar
                    ? 'Polar'
                    : 'Nonpolar'
            }</dd>${
              polarityExplain
                ? `<p class="polarity-explain">${polarityExplain}</p>`
                : ''
            }</div>
          `
              : ''
          }
          `
          }
        </dl>
        ${
          builder && vsepr
            ? `
          <div class="builder-insight">
            <h3>VSEPR</h3>
            <p>${stericSummary(vsepr)}</p>
          </div>`
            : ''
        }
        ${
          selected
            ? `
          <div class="selected-atom">
            <h3>Selected atom${
              induced && state.selectedSide
                ? ` (${state.selectedSide})`
                : builder
                  ? ` · ${selected.lonePairs} lone pair${selected.lonePairs === 1 ? '' : 's'}`
                  : ''
            }</h3>
            ${periodicTileHtml(selected.element, selected.en)}
            ${(() => {
              const fcResolved =
                induced && state.selectedSide === 'B' && resolvedB
                  ? resolvedB
                  : resolved
              const fc = formalChargeForAtom(fcResolved, selected.index)
              if (fc === 0) return ''
              const cls = fc > 0 ? 'fc-pos' : 'fc-neg'
              return `<p class="fc-inspector">Formal charge · <span class="${cls}">${formatFormalCharge(fc)}</span></p>`
            })()}
            ${
              builder
                ? ionChargeChipsHtml(
                    selected.element,
                    state.builder.atoms[selected.index]?.ionCharge ??
                      defaultIonCharge(selected.element),
                    selected.index,
                  )
                : ''
            }
          </div>`
            : ''
        }
      </section>
    `
    const newLewisCard = right.querySelector('.lewis-card')
    if (newLewisCard && lewisScroll) {
      newLewisCard.scrollLeft = lewisScroll.left
      newLewisCard.scrollTop = lewisScroll.top
    }
  }
}
