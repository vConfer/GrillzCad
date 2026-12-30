# Development plan

Each phase ends with working, tested tools. What is done and what is known to be wrong is in [PROGRESS.md](PROGRESS.md).

| Phase | Content | State |
| --- | --- | --- |
| 1 Core modeling | Viewport, import/export, transforms, scene list, sculpting, booleans, measuring, undo, projects | Done |
| 2 Dental modeling | Tooth segmentation, boundary drawing, grill shell, clearance, edge tools, locked inner surface | Done |
| 3 Precision fitting | Undercuts, insertion path, collision and clearance colours, thickness, relief, cross-sections | Done |
| 4 Jewelry design | Stone placement, pavé, seat cutters, prongs, text, logos | Next |
| 5 Manufacturing and rendering | Metal weight, casting compensation, minimum feature checks, realistic materials, photo mode, Windows installer | |

## Decisions

- **Sculpting in the browser, solids in Python.** A brush has to respond within a frame; a round trip to Python cannot. Booleans, distance fields and repair need the Python libraries and may take seconds.
- **Exact booleans with Manifold**, not approximate mesh cutting. It guarantees closed results but only accepts closed solids, so open scans get an explanation and a repair offer.
- **Distance fields for offsets.** `backend/geometry/sdf.py` measures exact distances near the surface. Voxel remesh, clearance, wall thickness and the shell use it.
- **Object matrices are rigid.** Scaling is written into the vertices, so a brush radius or wall thickness is always real millimetres.
- **PyVista and VTK are not installed yet.** Nothing so far needs them and they add several hundred megabytes. Cross-sections turned out faster in the browser, on the search tree that brushes already use.

## Phase 2: dental modeling (how it works)

1. **Segmentation** (`geometry/segmentation.py`): the scan is levelled, the ridge of the crowns gives the arch curve, and cross-sections along it give the folds between teeth. Dynamic programming picks the borders; tooth and gum then spread over the surface like heat, held back by creases (`geometry/creases.py`), first from sure areas and then in a narrowing band round the border. The result is interpolated on the full scan, so the line does not follow triangles. Thin sheets with a free edge between teeth are cut off and the hole is patched.
2. **Labels**: every vertex carries a small number, a tooth on a scan or the inner surface and rim on a grill. Operations pass labels on to new meshes, so remeshing keeps them.
3. **Shell** (`geometry/shell.py`): a distance field around the scan, not a scaled copy. Inner surface = scan + clearance with undercuts filled along the insertion direction; outer surface = inner surface + wall.
4. **Locked inner surface**: brushes skip vertices labelled as inner.
5. **Surface curves** (`geometry/curves.py`): spline points on the mesh, used for borders, grooves and trimming.
6. **Offsets** (`geometry/offsets.py`): offset, hollow, solidify, chamfer and rounding.

## Phase 3: precision fitting (how it works)

- **Clearance** (`geometry/fitting.py`): exact distance from every grill vertex to the triangles of the scan. The sign follows the direction the scan faces; past the outer border of an open scan nothing counts as inside.
- **Way on and off**: the grill moves along the insertion direction in steps of 0.1 mm for the first 3 mm, then 0.5 mm. A coarse grid sorts out points that cannot touch; the rest is measured exactly. The depth of every vertex at every step goes to the interface, so the slider needs no further calculation.
- **Undercuts**: the same movement, applied to the points of the teeth.
- **Wall**: distance through the metal to the nearest surface that faces the other way.
- **Relief**: moves the inner vertices into the metal, fades out around the area, and stops at the wall limit. For the way off it measures again and repeats.
- **Cross-section** (`frontend/src/core/section.ts`): cut in the browser with the BVH, so it follows the slider.

## Phase 4: jewelry design (done)

- **Layout, then build.** Stones, prongs and texts are data on an object (`frontend/src/core/gems.ts`), in the object's own coordinates, with undo and project files. `set_jewelry` cuts and joins on a copy; the metal with its layout stays.
- **Packing** (`backend/geometry/charts.py`, `pave.py`): each tooth front is flattened with little distortion, rows are laid in the flat chart, and every distance is checked in 3D between the seats, so stones do not bunch or overlap on a curve.
- **Seats** (`gems.py`): a bore, a bearing ring and a pavilion cone from the stone's proportions, plus clearance, allowance and an optional hole. All seats are cut in one Boolean.
- **Wall check** (`jewelry.py`): distance from the real cutter to the other side of the metal, per seat.
- **Lettering** (`lettering.py`): outlines from fonts, SVG or pictures are cut into small pieces, mapped through the same chart and lifted along the normals into a closed solid.

## Phase 5: manufacturing and rendering (done)

- **Thin parts and gaps** (`backend/geometry/manufacturing.py`): from every point a ball is pushed into the metal, or out of it, as far as the surface around it allows. The widest ball is the size of the detail or the gap there. Walls use the ray and distance measure of phase 3.
- **Printing**: the solid is cut into layers along the build direction. A region with nothing below it is an island; faces flatter than the limit need support.
- **Pattern**: the polishing allowance moves only points that a wheel reaches, then everything is scaled by 1 / (1 - shrinkage) and 1 / (1 - printer error) per axis. The result is an object of its own that knows its design, so it cannot be corrected twice.
- **Distance along the surface** (`frontend/src/core/surfacePath.ts`): shortest way over the edges, then pulled tight on the surface, never through a wall.
- **Stones** (`frontend/src/viewport/gemMaterial.ts`): rays are followed through the real facets in the shader, with total reflection, body colour and dispersion.
- **Pictures** (`frontend/src/viewport/photo.ts`): many renderings with slightly moved camera and lamps are averaged. The surroundings are computed (`core/photo.ts`), so no pictures with licences are needed.
- **Desktop** (`backend/desktop.py`, `packaging/`): PyInstaller folder, window from Edge or Chrome in app mode, ends when the last page closes. Chosen over Electron (100 MB more and a second runtime) and a WebView package (needs .NET parts).

## Version 0.6: full coverage, 2D chart, designs (done)

- **Grid** (`pave.py`, `grid`, `ends`): a square net is tried in 960 turns and places, level ones preferred, then relaxed on the curved metal so that all steps are equal. Crossings where the main size does not fit, by room or by wall, get the largest smaller stone that does.
- **No bare metal** (`pave.py`, `cover`): the main size is laid as one even honeycomb, tried in 108 positions. The best four are completed with ever smaller sizes, each stone put into the tightest free corner, and the layout that covers most wins. `Suitable` measures the largest seat that the wall carries at every spot.
- **2D chart** (`stone_chart`, `frontend/src/core/chart.ts`): the flat maps used for packing are sent to the interface as grids of surface points. The chart holds no stones of its own: places are looked up in the grid in both directions and snapped to the mesh, so 2D and 3D cannot drift apart.
- **Designs** (`backend/geometry/designs.py`): numbers per tooth, stored with the object and made from the plain grill every time. Openings are outlined on the flat map and cut along the normals, only as deep as the wall is there. Their walls carry a label of their own, so stones keep off them.

## Version 0.7: own shells (done)

Johan models the shell in Nomad Sculpt; the app sets the stones. `backend/geometry/ownshell.py` makes one clean solid, finds the room for the teeth on a voxel grid (metal above and around, open below), labels the inside from it, and cuts the outside into teeth along the arch where folds, waists and dips are clearest. The result is a hidden light copy of the outside with a number per tooth, the guide. It takes the place of the scan for stones, chart and designs, and moves with the shell (`frontend/src/core/ownShell.ts`).

## Ideas for later

Fancy stone shapes, sprue design, supports, thicker walls only where stones sit, code signing for the installer.
