# GrillzCad

Python tools that turn a teeth scan into a grill with set diamonds.

## Diamond setting engine (v1)

```
python -m venv .venv && .venv/bin/pip install -r requirements.txt
.venv/bin/python run_setting.py teeth.stl --trim-axis 0,0,1 --trim-height 3
```

Input: a teeth STL in millimetres, either a closed stone model or an open intraoral scan (teeth + gums, normals pointing out of the teeth). For an open scan the grill is built on the air side of the surface with a `--fit-gap` clearance.

Example on a full-arch intraoral scan (front 12 mm of the arch, top 9 mm of the crowns):

```
.venv/bin/python run_setting.py scan.stl --view 0,0,1 --trim-axis 0,1,0 --crown-height 9 --front-depth 12
```

`--view` points from the teeth towards the viewer; `--trim-axis` points from the gums to the biting edge.

To cover a number of front teeth and follow the gum line (open scans), use `--teeth`:

```
.venv/bin/python run_setting.py scan.stl --view 0,0,1 --trim-axis 0,1,0 --teeth 6
```

`engine/gum_line.py` unrolls the front of the arch (facial and lingual sides) into images of surface concavity, finds the gaps between teeth from dips in biting-edge height, and splits teeth from gum with a marker watershed along the gum-line valley. The grill covers the chosen crowns front and back and stops `--gum-margin` mm (default 0.4) short of the gum line, with a smooth rounded edge. Stones are packed tooth by tooth, leaving a polished rim round each tooth; `report.json` gives `gum_contact_mm2` (gum area within 0.1 mm of the metal) and `pieces`.

`--front-gap` keeps a real gap between the two front teeth open: the scan between the two side walls (often scanner noise) is left uncovered, the opening widens towards the gum, and a bar on the back bridges the gap so the grill stays one piece.

Steps (`engine/setting_engine.py`):

1. **Grill body**: outer surface `--thickness` mm off the teeth (distance field), minus the teeth, optionally trimmed at the gum line by a plane (`--trim-axis`, `--trim-height`).
2. **Front surface**: faces seen from the front direction (auto, or `--view x,y,z`).
3. **Layout**: stones packed in hex rows that follow the surface, `--gap` mm between girdles and `--edge-margin` mm from the edge.
4. **Stones**: round brilliant (table 57 %, crown 16.2 %, pavilion 43.1 %), girdle `--girdle-depth` below the surface (default 0.15 × diameter, table about flush).
5. **Setting**: `--style pave` adds shared prongs (one per pocket between three stones, extras on edge stones), `--style bezel` adds a bezel around each stone.
6. **Seats**: bore + pavilion cone + cleaning hole cut into the metal for every stone. Stones whose culet would hit the tooth are dropped.

Output folder:

| File | What |
| --- | --- |
| `grill_set.stl` | castable grill with seats and prongs/bezels |
| `stones.stl` | stones in place (render / check only) |
| `stone_layout.json` | stone and prong positions, normals, sizes |
| `report.json` | counts, approx carat, metal volume and weight (10k/14k/18k/925) |
| `preview.html` | 3D preview, open in a browser |

Tests: `.venv/bin/pip install -r requirements-dev.txt && .venv/bin/python -m pytest tests`

The older pipeline (`run_project.py`, `engine/grill_engine.py`) is unchanged.

## Stone editor

A browser app that runs on your computer. It opens your scan, places stones
automatically, and lets you edit them by hand before building the castable grill.

```bash
pip install -r requirements.txt
python run_editor.py scan.stl --view 0,0,1 --trim-axis 0,1,0 --teeth 6 --front-gap
```

It opens http://127.0.0.1:8765 in your browser (use `--port` to change it,
`--no-browser` to skip opening). The grill body takes about 30 s to build.

- **Select** (S): click a stone, shift-click for more, drag to move it along the metal.
- **Add** (A): click on the metal to place a stone at the current size.
- **Erase** (E): click a stone to remove it. Del removes the selection.
- **Size**: the slider and ±0.1 set the new-stone size, or resize the selected stones. `[` and `]` also work.
- **Auto fill** re-packs the front with the chosen gap and setting style. **Undo/Redo**: Ctrl+Z / Ctrl+Shift+Z.
- Stones closer than the gap turn red and are counted under "Too close".
- **Build castable grill** adds prongs or bezels, cuts the seats, and saves
  `grill_set.stl`, `stones.stl`, `report.json` and `editor_stones.json` to the
  output folder (default `outputs_editor/`). The download links appear in the sidebar.

The 3D view needs internet access the first time to load three.js from a CDN.
