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

## Phase 4: jewelry design

Bring `engine/pave_layout.py`, `stone_geometry.py` and `setting_engine.py` into the app as operations. Default: flush-set 1.3 mm round moissanite, minimal visible metal. Seats get their own profile settings and a warning when they thin the wall or reach the inner surface. Then text and SVG/PNG logos that follow the tooth surface.

## Phase 5: manufacturing and rendering

Weight from solid volume and editable densities, casting and printing compensation, minimum feature checks, gem and metal rendering, photo mode, installer.
