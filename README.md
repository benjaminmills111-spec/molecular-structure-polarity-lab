# Molecular Structure & Polarity Lab

Interactive 3D chemistry lab for high school and AP Chemistry. Students explore molecular geometry, bonding, electronegativity, dipoles, intermolecular forces, and qualitative electron-density models—and can build custom structures.

Built for PhysicsGraph lessons (PhET-like controls, iframe-ready).

## Workspaces

Three top-level tabs:

| Tab | What students do |
|-----|------------------|
| **Molecule Visualizer** | Inspect a catalog molecule with Geometry, Bonds, or Polarity focus |
| **Intermolecular Force Visualizer** | Pair two molecules, change distance/orientation, and read IMF type and strength |
| **Molecule Builder** | Build a structure (periodic table, bonds, VSEPR snap), then load it into Study |

## Run locally

```bash
npm install
npm run dev
```

Open the URL Vite prints (usually `http://127.0.0.1:5173`).

## Production build

```bash
npm run build
npm run preview
```

The `dist/` folder is a static site you can host or embed.

## Lesson URL presets

| Parameter | Values | Purpose |
|-----------|--------|---------|
| `molecule` | `h2`, `cl2`, `o2`, `hcl`, `hf`, `co2`, `becl2`, `bf3`, `ch4`, `nh3`, `h2o`, `ch3cl`, `pcl5`, `sf6` | Starting catalog molecule (Visualizer / IMF A) |
| `mode` | `geometry`, `bonds`, `polarity`, `induced`, `builder` | Starting workspace / Visualizer focus |
| `embed` | `1` | Compact chrome for iframe lessons |

Examples:

- Geometry focus: `/?molecule=nh3&mode=geometry`
- Polarity focus: `/?molecule=h2o&mode=polarity`
- Bond lengths: `/?molecule=o2&mode=bonds`
- IMF Visualizer: `/?molecule=h2o&mode=induced`
- Molecule Builder: `/?mode=builder`
- Embed: `/?molecule=co2&mode=polarity&embed=1`

### iframe example

```html
<iframe
  src="https://your-host.example/chem-lab/?molecule=h2o&mode=polarity&embed=1"
  title="Molecular Structure and Polarity Lab"
  width="100%"
  height="640"
  style="border:0;border-radius:12px;"
  allow="fullscreen"
></iframe>
```

## What students can do

### Molecule Visualizer

- Rotate the molecule; switch ball-and-stick or space-filling representation
- Adjust electron-cloud visibility; toggle overlays (bond angles, lone pairs, bond lengths, EN coloring, bond dipoles, net dipole)
- Use Geometry / Bonds / Polarity focus to emphasize the matching overlays
- Click an atom to inspect it; read geometry, polarity verdict, and notes in the Inspector
- View a 2D Lewis structure alongside the 3D model

### Intermolecular Force Visualizer

- Choose Molecule A and Molecule B (including custom builds from the Builder)
- Change separation and orientation (or drag a molecule in 3D; Shift-drag to roll)
- See interaction type (e.g. hydrogen bonding, dipole–dipole), strength, and short explanations
- Keep independent electron-cloud visibility from the Visualizer

### Molecule Builder

- Place atoms from the periodic table, bond them, replace/delete, fill hydrogens, undo/redo
- Snap to VSEPR; inspect formal charge and Lewis preview
- **Study:** load the build into the Molecule Visualizer, or into IMF as A or B (each side keeps its own custom)

Electron clouds and EN coloring are **qualitative teaching models**, not quantum-chemistry calculations.
