# Molecular Structure & Polarity Lab

Interactive 3D chemistry lab for high school and AP Chemistry. Students explore molecular geometry, bond length, electronegativity, dipoles, and qualitative electron-density / polarity maps.

Built for PhysicsGraph lessons (PhET-like controls, iframe-ready).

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
| `molecule` | `h2`, `cl2`, `o2`, `hcl`, `hf`, `co2`, `becl2`, `bf3`, `ch4`, `nh3`, `h2o`, `ch3cl`, `pcl5`, `sf6` | Starting molecule |
| `mode` | `geometry`, `bonds`, `polarity`, `explore` | Which controls / overlays are emphasized |
| `embed` | `1` | Compact chrome for iframe lessons |

Examples:

- Geometry focus: `/?molecule=nh3&mode=geometry`
- Polarity focus: `/?molecule=h2o&mode=polarity`
- Bond order: `/?molecule=o2&mode=bonds`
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

- Rotate molecules; switch ball-and-stick, space-filling, or electron-cloud views
- Toggle bond angles, lone pairs, bond lengths, EN coloring, bond dipoles, net dipole, polarity map
- Click an atom and change electronegativity to see polarity update
- Change bond order to see bond length change
- Read geometry, polarity verdict, and short teaching notes in the inspector

Polarity maps and electron clouds are **qualitative teaching models**, not quantum-chemistry calculations.
