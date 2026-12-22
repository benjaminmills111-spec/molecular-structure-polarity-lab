import type { MoleculeDef } from '../data/molecules'
import type { BuilderState } from './builder'

export type LabMode =
  | 'geometry'
  | 'polarity'
  | 'induced'
  | 'builder'
export type Representation = 'ballStick' | 'spaceFill'

/** A builder snapshot plus a short name for the edit that came after it ("add Cl"). */
export interface BuilderHistoryEntry {
  builder: BuilderState
  label: string
}

export interface OverlayState {
  bondLengths: boolean
  bondAngles: boolean
  lonePairs: boolean
  enColors: boolean
  bondDipoles: boolean
  netDipole: boolean
}

/** Euler orientation in degrees (pitch X, yaw Y, roll Z). */
export interface MoleculeOrientation {
  x: number
  y: number
  z: number
}

export interface LabState {
  /** Molecule shown in Geometry / Polarity */
  moleculeId: string
  mode: LabMode
  representation: Representation
  overlays: OverlayState
  /** Electron-cloud visibility in Molecule Visualizer (0–1) */
  cloudOpacity: number
  /** Electron-cloud visibility in IMF Visualizer (independent) */
  inducedCloudOpacity: number
  /** Electron-cloud visibility in Molecule Builder (independent) */
  builderCloudOpacity: number
  /** Molecule A in IMF mode (independent of visualizer `moleculeId`) */
  inducedMoleculeAId: string
  /** Molecule B in IMF mode */
  moleculeBId: string
  /** Center-to-center separation in Å */
  separation: number
  /** Orientation of molecule A (degrees) */
  orientationA: MoleculeOrientation
  /** Orientation of molecule B (degrees) */
  orientationB: MoleculeOrientation
  /**
   * Visual-only builder View orientation (degrees). Does not change atom
   * coordinates; reset when clearing the builder or leaving builder mode.
   */
  builderViewOrient: MoleculeOrientation
  /** Per-atom electronegativity overrides (atom index → EN) */
  enOverrides: Record<number, number>
  /** Per-bond order overrides (bond index → 1|2|3) */
  bondOrderOverrides: Record<number, number>
  /** Which molecule the selection belongs to (Induced Dipole mode) */
  selectedSide: 'A' | 'B' | null
  selectedAtom: number | null
  selectedBond: number | null
  /** Student-built structure (Molecule Builder mode) */
  builder: BuilderState
  /** Undo / redo stacks for builder edits; `label` names the edit that follows the snapshot. */
  builderPast: BuilderHistoryEntry[]
  builderFuture: BuilderHistoryEntry[]
  /** Custom structure loaded from the builder into the Molecule Visualizer */
  customMolecule: MoleculeDef | null
  /** Custom structure for IMF Molecule A */
  customMoleculeA: MoleculeDef | null
  /** Custom structure for IMF Molecule B */
  customMoleculeB: MoleculeDef | null
  embed: boolean
}

export const DEFAULT_OVERLAYS: OverlayState = {
  bondLengths: false,
  bondAngles: false,
  lonePairs: false,
  enColors: false,
  bondDipoles: false,
  netDipole: false,
}

export const DEFAULT_ORIENTATION: MoleculeOrientation = { x: 0, y: 0, z: 0 }

/** Top-level workspace tabs in the header. */
export type TopTab = 'visualizer' | 'induced' | 'builder'

export const VISUALIZER_MODES: LabMode[] = ['geometry', 'polarity']

export function isVisualizerMode(mode: LabMode): boolean {
  return VISUALIZER_MODES.includes(mode)
}

export function isInducedMode(mode: LabMode): boolean {
  return mode === 'induced'
}

export function isBuilderMode(mode: LabMode): boolean {
  return mode === 'builder'
}

export function topTabForMode(mode: LabMode): TopTab {
  if (isBuilderMode(mode)) return 'builder'
  if (isInducedMode(mode)) return 'induced'
  return 'visualizer'
}

/** Active workspace's electron-cloud visibility. */
export function cloudOpacityForState(state: LabState): number {
  if (isBuilderMode(state.mode)) return state.builderCloudOpacity
  if (isInducedMode(state.mode)) return state.inducedCloudOpacity
  return state.cloudOpacity
}

/** Write cloud visibility into the store for the current workspace only. */
export function withCloudOpacity(state: LabState, value: number): LabState {
  if (isBuilderMode(state.mode)) return { ...state, builderCloudOpacity: value }
  if (isInducedMode(state.mode)) return { ...state, inducedCloudOpacity: value }
  return { ...state, cloudOpacity: value }
}

export function overlaysForMode(mode: LabMode): OverlayState {
  switch (mode) {
    case 'geometry':
      return {
        ...DEFAULT_OVERLAYS,
        bondAngles: true,
        lonePairs: true,
        bondLengths: true,
      }
    case 'polarity':
      return {
        ...DEFAULT_OVERLAYS,
        lonePairs: true,
        bondDipoles: true,
        netDipole: true,
        enColors: true,
      }
    case 'induced':
      return {
        ...DEFAULT_OVERLAYS,
        netDipole: true,
        enColors: true,
      }
    case 'builder':
      return {
        ...DEFAULT_OVERLAYS,
        lonePairs: true,
      }
    default:
      return { ...DEFAULT_OVERLAYS }
  }
}
