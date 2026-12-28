# Development plan

Each phase ends with working, tested tools. What is done and what is known to be wrong is in [PROGRESS.md](PROGRESS.md).

| Phase | Content | State |
| --- | --- | --- |
| 1 Core modeling | Viewport, import/export, transforms, scene list, sculpting, booleans, measuring, undo, projects | Done |
| 2 Dental modeling | Tooth segmentation, boundary drawing, grill shell, clearance, edge tools, locked inner surface | Next |
| 3 Precision fitting | Undercuts, insertion path, collision and clearance colours, thickness, relief, cross-sections | |
| 4 Jewelry design | Stone placement, pavé, seat cutters, prongs, text, logos | |
| 5 Manufacturing and rendering | Metal weight, casting compensation, minimum feature checks, realistic materials, photo mode, Windows installer | |

## Decisions

- **Sculpting in the browser, solids in Python.** A brush has to respond within a frame; a round trip to Python cannot. Booleans, distance fields and repair need the Python libraries and may take seconds.
- **Exact booleans with Manifold**, not approximate mesh cutting. It guarantees closed results but only accepts closed solids, so open scans get an explanation and a repair offer.
- **Distance fields for offsets.** `backend/geometry/sdf.py` measures exact distances near the surface. Voxel remesh uses it now; clearance, wall thickness and the shell use it in Phase 2.
- **Object matrices are rigid.** Scaling is written into the vertices, so a brush radius or wall thickness is always real millimetres.
- **PyVista and VTK are not installed yet.** Nothing in Phase 1 needs them and they add several hundred megabytes. They come in when a feature uses them, most likely cross-sections in Phase 3.

## Phase 2: dental modeling

1. Tooth segmentation: curvature on the scan, watershed regions, sensitivity setting. `engine/gum_line.py` already separates front teeth from gum on a real scan and is the starting point.
2. Editing regions: select, split, merge, draw boundaries, number the teeth, upper and lower arch.
3. Surface curves: spline points that slide on the mesh and follow its curvature, used for coverage and later for borders.
4. Shell: inner surface = scan offset by the clearance, outer surface = inner offset by the wall, cut along the coverage curve, rounded rim. `engine/grill_solid.py` does this for front teeth.
5. Locked inner surface: faces carry an "inner" label that every brush and edge tool respects.
6. Edge tools: bevel, chamfer, rounding, a uniform border such as 0.5 mm.

Check with the synthetic arch (known sizes) and a real scan: clearance and wall measured everywhere, closed solid, one piece.

## Phase 3: precision fitting

Undercuts and insertion along an adjustable axis, collision against the scan at each step, clearance in green, yellow, red and blue, wall thickness map, local relief, section view.

## Phase 4: jewelry design

Bring `engine/pave_layout.py`, `stone_geometry.py` and `setting_engine.py` into the app as operations. Default: flush-set 1.3 mm round moissanite, minimal visible metal. Seats get their own profile settings and a warning when they thin the wall or reach the inner surface. Then text and SVG/PNG logos that follow the tooth surface.

## Phase 5: manufacturing and rendering

Weight from solid volume and editable densities, casting and printing compensation, minimum feature checks, gem and metal rendering, photo mode, installer.
