# Molecular Structure & Polarity Lab

Interactive 3D chemistry lab for high school and AP Chemistry. Students explore molecular geometry, bonding, electronegativity, dipoles, intermolecular forces, and qualitative electron-density models. The Molecule Builder can also make ionic compounds and molecular metal compounds such as BeCl₂, AlCl₃, SnCl₄, and HgCl₂.

Built for PhysicsGraph lessons (PhET-like controls, iframe-ready).

## Workspaces

Three top-level tabs:

| Tab | What students do |
|-----|------------------|
| **Molecule Visualizer** | Inspect a catalog molecule, or a structure loaded from the Builder |
| **Intermolecular Force Visualizer** | Pair two molecular substances, change distance and orientation, and read IMF type and strength |
| **Molecule Builder** | Build a structure from the periodic table, then open it in the Visualizer or, if it is molecular, load it into the IMF Visualizer |

The page title in the browser is **Molecule Lab**.

## Run locally

```bash
npm install
npm run dev
```

Open the URL Vite prints (usually `http://localhost:5173`).

## Production build

```bash
npm run build
npm run preview
```

The `dist/` folder is a static site you can host or embed.

## Lesson URL presets

The address bar updates as the molecule and workspace change.

| Parameter | Values | Purpose |
|-----------|--------|---------|
| `molecule` | `h2`, `cl2`, `o2`, `hcl`, `hf`, `co2`, `becl2`, `bf3`, `ch4`, `nh3`, `h2o`, `ch3cl`, `pcl5`, `sf6` | Starting catalog molecule (Visualizer, or IMF molecule A). The default is `h2o`. |
| `mode` | `geometry`, `polarity`, `induced`, `builder` | Starting workspace. In the Visualizer, `geometry` and `polarity` set the lesson focus. |
| `embed` | `1` | Compact chrome for iframe lessons |

Legacy values `mode=explore` and `mode=bonds` still open Geometry focus.

`molecule=custom` falls back to water. A Builder structure stays available only for the current session, after **Open in Visualizer** or **IMF · Load as A/B**.

Examples:

- Geometry focus (angles, lone pairs, bond lengths): `/?molecule=nh3&mode=geometry`
- Polarity focus: `/?molecule=h2o&mode=polarity`
- IMF Visualizer: `/?molecule=h2o&mode=induced` (molecule B starts as HF)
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

## Catalog molecules

| Group | Molecules |
|-------|-----------|
| Nonpolar covalent | H₂, Cl₂, O₂ |
| Polar diatomic | HCl, HF |
| Linear | CO₂, BeCl₂ |
| Trigonal planar | BF₃ |
| Tetrahedral | CH₄ |
| Trigonal pyramidal | NH₃ |
| Bent | H₂O |
| Substituted polarity | CH₃Cl |
| Expanded octet | PCl₅, SF₆ |

## What students can do

### Molecule Visualizer

- Rotate the structure; switch ball-and-stick or space-filling
- Adjust electron-cloud visibility
- Toggle overlays: bond angles, bond lengths, lone pairs, EN coloring, bond dipoles, and net dipole
- Use **Geometry** or **Polarity** focus to preset the matching overlays. The Inspector still shows the full set of facts
- Click an atom in the 3D view or the Lewis structure to inspect it
- Read formula, geometry, hybridization, steric domains, bond angles, bond lengths, largest ΔEN, and the polarity verdict with a short explanation
- For an ionic structure loaded from the Builder, read the ion list and the ionic polarity label

### Intermolecular Force Visualizer

- Choose molecule A and molecule B, including a molecular build from the Builder. Each side keeps its own custom structure
- Change separation. The Distance slider is the spacing between molecule centers, from 2.5 to 10 Å (default 5.5 Å)
- Rotate each molecule with the X/Y/Z readout, **Flip 180°**, **Snap 90°**, and **Reset**, or drag a molecule in 3D (Shift-drag to roll)
- Read the IMF type. Hydrogen bonding, dipole–dipole, and induced dipole also note that London dispersion is present
- Read a strength estimate from London dispersion, dipole moment, dipole alignment, hydrogen-bond geometry, and distance
- See hydrogen-bond distances when an H on N, O, or F approaches a lone pair on N, O, or F
- Keep electron-cloud visibility separate from the Visualizer. The IMF cloud starts partly visible so induction is easier to see

Ionic compounds cannot be loaded here. The IMF Visualizer compares molecular substances.

### Molecule Builder

- Start from the common-element list (C, H, O, N, Cl, F, Br, S, P, I, B, Si, Xe) or the full periodic table
- Place a central atom, add substituents, choose single, double, or triple bonds, and use **Bond** to join existing atoms into chains or rings
- Click an atom in the 3D view or the Lewis structure to make it the atom that new substituents attach to
- Replace or delete the selected atom, fill open valences with hydrogen, and clear the canvas. Clear keeps the chosen palette element
- Undo and redo. The buttons name the action they will reverse or restore. Ctrl+Z undoes, Ctrl+Y or Ctrl+Shift+Z redoes, and Delete or Backspace removes the selected atom
- For metals with more than one common charge, choose the charge before placing the atom, or switch the charge of a placed atom. Mercury(I) is the Hg₂²⁺ pair
- Snap one center or the whole structure to VSEPR
- Read formula, atom and bond counts, net charge, bonding type, and polarity. Ionic compounds also show a name, the ion list, and a hint when the charges do not yet balance
- **Study:** **Open in Visualizer** works for any build. **IMF · Load as A** and **IMF · Load as B** work for molecular builds

Bonding follows a teaching rule: a metal bonded to a nonmetal is ionic when the metal is the less electronegative atom. Metalloids stay covalent. Beryllium, aluminum, and gallium share electrons with hydrogen and the halogens. Tin(IV) and titanium(IV) share electrons with hydrogen, chlorine, bromine, and iodine. Mercury(II) shares electrons with chlorine, bromine, and iodine. Their oxides, and the fluorides of tin, titanium, and mercury, stay ionic, as do SnCl₂ and Hg₂Cl₂.

Bond lengths in the Visualizer use a small table of typical values when the pair is listed, and otherwise the sum of covalent radii.

Electron clouds, partial charges, IMF strength, and EN coloring are **qualitative teaching models**, not quantum-chemistry calculations.
