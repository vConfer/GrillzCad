# Grand Couer CAD

A 3D CAD and sculpting app for custom dental grillz. It runs on your own computer, in the browser, without accounts, subscriptions or cloud services.

**Status: all five planned phases are built.** Importing, sculpting, booleans, measuring, repair, checked export, tooth segmentation, grill shells, edge tools, fit checks, cross-sections, stones with cut seats, prongs, text, logos, metal weight, casting checks, compensated patterns and product pictures work. See [DEVELOPMENT_PLAN.md](DEVELOPMENT_PLAN.md) and [PROGRESS.md](PROGRESS.md). The earlier stone setting tools still work and are described [below](#stone-setting-tools).

## Install and start on Windows

**With the installer:** run `GrandCouerCAD-Setup.exe`. It needs no Python, no Node.js and no administrator password, and the app opens in a window of its own (drawn by Microsoft Edge, which is part of Windows). Closing the window ends the program. GitHub builds the installer for every change: open the latest green run of [Windows app](../../actions/workflows/windows-app.yml) while signed in, and download *GrandCouerCAD-Setup* at the bottom. The installer is not signed, because a certificate costs money, so Windows shows "Windows protected your PC" the first time: choose *More info*, then *Run anyway*. Uninstalling keeps your projects.

**From the source folder** you need [Python 3.12](https://www.python.org/downloads/) (3.13 also works) and, unless you have a copy with the interface already built, [Node.js 22](https://nodejs.org/) or newer. Git is not needed: use **Code > Download ZIP** on GitHub and unpack it.

**Easy way:** double-click `Start Grand Couer CAD.bat`. The first start installs everything it needs.

**PowerShell:** open the unpacked folder in PowerShell and run

```powershell
py -3.12 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
cd frontend
npm.cmd ci
npm.cmd run build
cd ..
.\.venv\Scripts\python.exe -m backend
```

The app opens at <http://127.0.0.1:8787>. Next time only the last line is needed; after an update, run the `pip install` line again. Skip the three `npm` steps if `frontend\dist` already exists. With Python 3.13, write `py -3.13` in the first line. Use `--port 8800` if the port is taken.

macOS and Linux: the same commands with `python3 -m venv .venv` and `.venv/bin/python`.

A graphics card with WebGL 2 is needed, which every laptop of the last ten years has. If a large scan feels slow, choose **View > Quality > Fast**, or reduce the triangles under **Resolution**.

## First steps

1. **Import** an STL, OBJ, PLY, GLB or GLTF, or drop it on the window. Confirm the unit: STL files do not store one.
2. Turn on *Lay the arch flat* for scans. The app expects the biting edge up (Y) and the front teeth forward (Z).
3. Pick a **brush** and drag on the model. Drag beside the model to orbit. `Shift` smooths, `Ctrl` inverts, `[` and `]` change the size.
4. For **Booleans**, select the base first, then the tool. The gold preview changes nothing until you press Apply.
5. **Export** checks every object for holes, non-manifold edges and self-intersections before it writes the file.

## From a scan to a grill

1. Import the scan with *Lay the arch flat* on.
2. **Teeth** (`T`): choose upper or lower and press *Find teeth*. Correct the result by hand: *Paint* moves a border, *Split* cuts one tooth in two, *Merge picked* joins teeth, *Turn into gum* removes one. *Remove scan noise between teeth* cuts off thin loose sheets that a scanner leaves in gaps and closes the spot; thicker debris still has to be painted as gum. If a tooth is missing in the mouth, correct the numbers by hand.
3. Pick the teeth to cover, for example *Front six*, and press *Build a grill*.
4. **Grill** (`G`): set wall thickness, clearance and the distance above the gum line, then press *Create grill*. *Polish* keeps small bumps of the scan off the outside and *Groove between teeth* sets the teeth apart on the front; neither touches the fitting side. *Coverage*, *Edge*, *Insertion* and *Detail* hold the finer settings.
5. Select the grill and read *Fit and wall*: thinnest wall, smallest clearance and how much the grill grips when it comes off. These are measurements of the mesh, not a promise that the metal fits.
6. Sculpt the outside. The fitting surface is locked until you unlock it there.
7. **Curve** (`C`) draws a line that follows the surface, for raised borders, grooves and trimming. **Cut** (`K`) cuts a drawn shape through a closed solid.

## Start with your own shell from Nomad Sculpt

Model the shell in Nomad (hollow, with a wall, open towards the gum) and export it as STL, OBJ, PLY or GLB. No scan and no gum line are needed in the app.

1. **Import** the file and leave *What is it?* on **My own grill shell**. Check the size in millimetres. *Turn it the right way up automatically* is there for shells that lie on their side.
2. The app keeps your shape. It only repairs what a caster could not use: loose crumbs, small holes, parts that were pushed into each other without being joined, and tiny folds. The message says what was done, how many teeth were found, and how thick the wall is. A skin without thickness gets a wall on the inside.
3. Press `T` to see the teeth. If the number is wrong, type the right one. **Correct by hand** shows a coloured copy on which you split, merge or paint teeth.
4. Stones, the 2D chart, designs, sculpting, the casting check and export then work as on a grill made here.

Flush stones need metal. A 1.3 mm stone takes a wall of about 1.2 mm, a 1 mm stone about 1 mm. When the wall is thinner, the *Metal check* under Stones offers **Thicken the outside**. The side that faces the teeth does not move, and neither does the edge at the gum, but the grill stands further out, so check the bite.

## Check the fit

1. **Fit** (`J`): press *Check the fit*. The app picks the grill and its scan; both can be changed.
2. *Clearance* colours the inside: green is within your range, yellow too tight, red inside a tooth, blue loose. Blue is normal where an undercut was filled.
3. *Wall* shows where the metal is thinner than your limit. The rounded edge is left out.
4. *On and off* takes the grill off along the arrow. The slider shows where it grips or collides at every height. Change the tilt and check again to try another direction; *Map undercuts* shows the undercuts on the teeth themselves.
5. *Make room inside* moves the fitting surface into the metal: a painted area, the whole inside, only the tight spots, or only what grips on the way off. It never goes below your thinnest wall.
6. **Section** (`V`): choose a tooth or click the model to cut through it. Click two points in the drawing to measure.

The ranges are under *Limits*. A grill made in another program, such as Nomad Sculpt, works too: import it with *Match first import*, choose it in the Fit panel and press *Find the fitting surface*.

The fit check compares two digital shapes. Scanning, printing, casting and polishing all add their own errors, so always try on a printed piece before you cast.

## Open faces and other designs

*Design* (`Y`) gives each tooth of a grill its own look. Pick teeth on the grill or in the panel, choose a look, set its sizes and press *Make the design*. The plain grill is kept, and *Update the design* makes it again after a change.

| Look | What it does |
| --- | --- |
| Open face | A frame around the tooth, the front stays open |
| Bars, Lattice | An open face with one or more bars, upright, turned or crossing |
| Heart, Star, Diamond, Cross, Drop, Oval | A window of that shape, as large as the frame allows |
| Diamond cut, Nugget, Hammered, Fluted | Textures cut into the metal; the grill gets no thicker, and 0.3 mm of wall stays |
| Fang | Draws the biting edge out to a point; can be added to any look |

*Fill the fronts with stones* sets one even row around every opening and covers closed teeth. The button under *Frame width* sets the frame that a row of your stones needs, about 2.2 mm for 1.3 mm stones.

Your own shells work as well: they must be closed solids with a hollow inside. Click the front of each tooth to mark it. Fangs need a grill made from a scan.

## Stones, prongs and text

These tools work on a grill, or on any other closed solid, also one imported from Nomad Sculpt. You arrange everything first; nothing is cut until you press *Build into the metal*. That makes a new object and keeps your metal with its layout, so you can go back, change something and build again.

**Stones** (`D`)

1. Choose the diameter and the setting: *Flush*, *Pavé*, *Bead* or *Prong*.
2. *Fill all teeth*, *Fill one tooth*, fill a masked area or the inside of a closed curve, or set a *Row on the curve*. Or place and paint stones by hand. *Grid* lays level rows and straight columns with beads in every corner; *Offset* is a honeycomb and holds the most stones; *Rows* and *Outline* follow the width and the shape of the tooth. *Between stones* is the smallest metal between two seats and *Rim* the metal left at the edge of the tooth. *Fill gaps with smaller stones* closes the places where the chosen size does not fit, and *Only sizes the metal can carry* takes a smaller stone where the wall is too thin for a large one.
3. *Select* moves stones along the surface. The panel then tilts, raises or resizes them.
4. *Metal check* measures the wall under every seat. Red seats break through or overlap, orange ones leave too little metal.
5. *Seat* holds the seat diameter, depth, girdle position, bearing, pavilion clearance, casting allowance and the opening at the back. *Stone proportions* describes your actual stones; measure a few.

**The 2D chart** (*Edit on a 2D chart*, in Stones and Prongs) lays every tooth flat below the 3D view, in real proportions. Both show the same layout, so a change on one side is a change on the other.

- *Select* (click, Shift, or drag a box), *Place*, *Paint*, *Row* (drag a line) and *Erase*. Drag a selected stone to move all selected ones. The wheel zooms, the right mouse button moves the sheet.
- Colors show the sizes; click a size in the list to select all of its stones. A red or orange ring is a warning of the metal check.
- Click a tooth to *Fill* or *Clear* it, or to *Copy* or *Mirror* its layout to another tooth.
- *Prongs* at the top switches to placing, moving and erasing prongs.
- The disk button saves the chart as an SVG drawing in real size with a list of stones, for the bench. Print it at 100 %.
- On your own shell without a scan, press *Add an area* and click a tooth of it.

**A flush 1.3 mm stone needs a wall of about 1.2 mm**: 0.22 mm down to the girdle, 0.64 mm for the rest of the seat, and 0.3 mm of metal below. In a 0.8 mm grill nearly every seat breaks through to the tooth. The panel offers to build the grill again with a thicker wall. Smaller stones also help: a 0.8 mm stone needs about 0.85 mm.

**Prongs** (`P`) are placed by hand or as beads for the stones, shared or per stone. *Follow the stones* keeps them up to date until you move one yourself.

**Text** (`L`) places text or a logo (SVG, or a PNG or JPG silhouette) that follows the curve of the metal, raised or engraved. Every letter can be moved, turned and resized. Eight free fonts are included; the fonts of your computer and your own TTF and OTF files work too. The panel shows the thinnest stroke.

## Weight, casting and printing

Press `N` and select the grill.

- **Metal weight** is the volume of the closed solid times the density. Silver, 10K, 14K and 18K gold, platinum and brass are included; change the density to that of your supplier, or add your own alloys. The app remembers them on this computer.
- **Check for casting** marks walls (red), details (orange) and gaps (purple) that are thinner than your limits, and lists them so that you can click your way through. It also looks for loose pieces, closed hollows and crossing triangles. The limits are starting values; ask your caster.
- **Printing** shows the size on the printer, what needs support, and parts that start in the air. *Find a good direction* keeps supports off the fitting side where it can. Supports themselves are added in the software of your printer.
- **Pattern for printing** makes an enlarged copy for the caster: shrinkage of the casting, error of the printer per axis, and an allowance for polishing that leaves the fitting side and the seats alone. All start at zero, because they depend on the machine, resin, alloy and caster. *Work it out from a test piece* turns two measured sizes into the percentage. Ask whether your caster corrects for shrinkage too, or it is counted twice.
- **Save the casting sheet** writes one page with weight, stones, corrections and check results.

*Measure* (`M`) can now also follow the surface instead of a straight line.

## Pictures

Press `U`. Choose a look, a metal and the stones, turn the model, and *Save the picture* as PNG or JPG up to 8192 pixels. Backgrounds can be plain, fading or transparent; the ground can show a shadow or a mirror image. *Light* moves the lamp and the surroundings, and takes your own surround picture (HDR or JPG, twice as wide as high). Hold still for a moment and the view gets clear. Colour, roughness, metallic look and reflections can be set per piece.

Press `?` for all shortcuts. Projects are saved in `GrandCouerCAD\projects` in your user folder (`GCAD_DATA_DIR` changes that), and a recovery copy is written every 30 seconds while there are unsaved changes.

Good to know:

- Booleans need closed solids. An intraoral scan is an open surface, so close it with *Check and repair* or *Voxel remesh* first.
- Sculpting moves existing points; it does not add any. The app tells you when the mesh is too coarse for the brush and offers to remesh.
- *Protect the back side* is on by default, so sculpting the outside of a thin grill leaves the inside alone. Paint a **Mask** for complete protection.
- The checks cover the mesh. They do not guarantee that a cast piece fits; test fitting is still necessary.

## How it is built

```
frontend/            React, TypeScript, Three.js
  src/core/            store and undo history, actions, backend client, mesh data
  src/sculpt/          sculpting kernel and brushes (no UI code, tested on its own)
  src/viewport/        3D view, camera, pointer and pen input
  src/workers/         Web Worker that builds the BVH and adjacency
  src/ui/              panels, dialogs, shortcuts
  e2e.mjs              browser test of the whole app
backend/             Python, FastAPI
  main.py, jobs.py     HTTP API; one worker process that can be cancelled
  protocol.py          binary mesh format, also used for .gcad project files
  geometry/            topology, repair, distance fields, booleans (Manifold), checks,
                       segmentation, shell, surface curves, offsets, fitting
                       stone seats, stone layout, tooth designs, lettering, casting checks
  desktop.py           starts the server and a window of its own
  assets/fonts/        free fonts (Open Font License)
  ops/                 the operations the interface can call
packaging/           Windows program and installer
engine/, editor/     earlier stone setting engine and stone editor
```

**Who does what.** The frontend owns the scene. Sculpting, transforms and undo run in the browser, because they must respond within a frame. Everything heavier is a job: the frontend posts the raw vertex and index arrays to `POST /api/jobs/<operation>`, polls `GET /api/jobs/<id>` for progress, and fetches the new mesh from `/result`. `DELETE` cancels by ending the worker process, so it stops at once even inside native code. The backend keeps no scene, so a crash there cannot damage your design.

**Adding a tool.** Write a function with `@op("name")` in a module in `backend/ops`, list the module in `backend/ops/__init__.py`, and call it from `frontend/src/core/actions.ts`. Brushes are a `case` in `sculpt/kernel.ts` and an entry in `sculpt/brushes.ts`.

**Security.** The server only listens on 127.0.0.1 and refuses requests from other web pages.

## Development

In VS Code, open the folder and use two terminals:

```powershell
.\.venv\Scripts\python.exe -m backend --dev      # API on port 8787
cd frontend; npm.cmd run dev                        # interface with live reload on http://localhost:5173
```

Tests:

```powershell
.\.venv\Scripts\python.exe -m pip install -r requirements-dev.txt
.\.venv\Scripts\python.exe -m pytest backend/tests tests
cd frontend; npm.cmd test; npm.cmd run build
```

Windows program and installer (needs [Inno Setup 6](https://jrsoftware.org/isdl.php) for the last line):

```powershell
.\.venv\Scripts\python.exe -m pip install pyinstaller
.\.venv\Scripts\python.exe -m PyInstaller packaging\GrandCouerCAD.spec --noconfirm
.\.venv\Scripts\python.exe packaging\smoke.py dist\GrandCouerCAD\GrandCouerCAD.exe
& "${env:ProgramFiles(x86)}\Inno Setup 6\ISCC.exe" packaging\installer.iss
```

`frontend/e2e.mjs` drives the built app in a real browser; its header explains how to run it.

# Stone setting tools

These command line tools and the separate stone editor turn a teeth scan into a grill with set diamonds. The main app now has its own stone tools; these stay for scripted use.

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
