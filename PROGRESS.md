# Progress

## Phase 1: core modeling (done)

| Area | Working |
| --- | --- |
| View | Perspective and orthographic, orientation cube, lighting, grid, wireframe, render quality, full screen, picture export |
| Files | Import STL, OBJ, PLY, GLB, GLTF with unit check; export STL, OBJ, PLY with a mesh check; option to export in the original scan position |
| Scene | List with groups, rename, hide, isolate, lock, duplicate, drag into groups |
| Transform | Move, rotate, scale by gizmo or exact numbers; mirror; quarter turns; automatic arch orientation |
| Sculpting | Clay, Draw, Smooth, Flatten, Inflate, Deflate, Move, Grab, Crease, Pinch, Trim, Scrape, Polish, Mask, Stamp; radius in mm, intensity, falloff, hardness, invert, direction, symmetry, pen pressure, back side protection |
| Resolution | Voxel remesh, subdivide, reduce, refine only the masked area |
| Solids | Union, subtract, intersect, split with live preview; slice with a plane; separate and merge; cube, sphere, cylinder, cone |
| Checks | Holes, non-manifold edges and points, normals, self-intersections, loose parts; repair for each |
| Measuring | Point-to-point caliper with X, Y, Z distances; size, area, volume |
| Projects | Save, open, autosave every 30 s, recovery, undo for every operation |

### Measured

On a 4-core machine, with a real 1.22 million triangle intraoral scan:

| Step | Time |
| --- | --- |
| Read, join and analyse the file | about 5 s |
| Self-intersection check | about 17 s |
| Voxel remesh at 0.2 mm | about 35 s |
| One brush dab (1 million triangle test mesh, without drawing) | 0.7 ms |

Accuracy: a remeshed 12 mm sphere stays within 5 % of the voxel size of the original (0.01 mm at 0.2 mm voxels).

Automated tests: `backend/tests` (geometry against known answers, API, cancelling), `frontend/tests` (brushes), `frontend/e2e.mjs` (the app in a browser).

## Phase 2: dental modeling (done)

| Area | Working |
| --- | --- |
| Teeth | Automatic detection with sensitivity, gum line in the crease, removal of thin scan noise, upper and lower arch, FDI and universal numbers, pick, paint, split, merge, turn into gum, smooth borders, border as an editable curve |
| Grill | One connected piece or separate teeth; wall, clearance, distance above the gum line, coverage per side, edge shape, raised rim, thickness between teeth, polished outside, grooves between teeth, insertion direction (automatic or set), detail |
| Fit report | Pieces, thinnest and typical wall, smallest and typical clearance, grip along the insertion direction |
| Inner surface | Locked against sculpting, can be unlocked |
| Edges | Curves on the surface with editable points; raised border, groove, trim; chamfer and rounding |
| Solids | Offset, hollow, solidify, union, cut and intersect with drawn shapes |

Measured on the same real scan (upper arch, 1.22 million triangles): 14 teeth found, also when the scan is tilted. A grill over the front six teeth is one closed piece, wall at least 0.80 mm for a setting of 0.80 mm, clearance typically 0.05 mm for a setting of 0.05 mm and 0.01 mm at the tightest point. Finding teeth takes about 7 s and building the grill about 40 s.

## Phase 3: precision fitting (done)

| Area | Working |
| --- | --- |
| Clearance | Green, yellow, red, blue map with your own range; smallest and typical value, share of each colour, overlap |
| Way on and off | Adjustable or automatic direction, slider and animation, collision depth at every height |
| Undercuts | Map on the teeth under the grill |
| Wall | Thickness map, thinnest spot, area under the limit |
| Relief | Painted area, whole inside, tight spots, or what grips on the way off; keeps a minimum wall |
| Cross-section | Through a tooth, a clicked point, or any upright or flat plane; opens the 3D view; two-point measuring in the drawing |
| Grills from other programs | Fitting surface is found automatically, then everything above works |

On the real scan with a grill over the front six teeth: 98 % of the inside within 0.03 to 0.15 mm, nothing inside a tooth, thinnest wall 0.75 mm away from the edge, and a grip of at most 0.09 mm on the way off. The whole check takes about 20 s.

Checked against shapes with known answers: clearance and overlap within 0.01 mm, grip within 0.012 mm, wall within 0.03 mm.

## Known limits

- Drawing speed has been tested with software rendering only, not on a real laptop graphics card.
- Brushes do not add triangles. Remesh, or mask and refine, when detail runs out.
- Voxel remesh rounds edges sharper than the voxel size.
- Reducing can leave a few bad edges on open scans. Closed meshes are repaired automatically; run *Repair* on open ones.
- Closing a large, uneven opening such as the base of a scan makes a flat or fan-shaped cap, not a modelled base.
- The self-intersection check does not report triangles that lie exactly on top of each other in the same plane.
- Automatic orientation guesses which side is up and which is the front. Quarter turns correct it.
- Measurements are fixed in space; they do not move with an object.
- Pictures loaded for the Stamp brush are not saved in the project.
- A `.gltf` that refers to separate files cannot be read; use `.glb`.
- Polish can take up to 0.05 mm off the wall, and the groove thins the metal between two teeth by its depth (0.3 mm by default, at least 0.4 mm stays). The panel shows the thinnest wall.
- Only thin loose sheets (under about 1 mm) between teeth are recognised as scan noise and removed. Thicker debris is counted as tooth until it is painted as gum. A film that joins two teeth stays, because it may be a real contact.
- The gum line is the crease between tooth and gum. Where a scan shows no crease, for example on worn or swollen gum, the line is an interpolation: check it and correct it with Paint or Border as curve.
- Tooth numbers count from the middle. A missing tooth is not noticed, so correct the numbers by hand. The back edge of the last molars is the least certain border.
- The smallest clearance is below the setting in sharp creases, because of the size of the grid. A finer *Detail* reduces this.
- The report under the object describes the grill when it was made. After sculpting or moving it, use *Check the fit* for current numbers.
- The fit check measures at the points of the grill. On a very coarse imported grill a tooth can poke through between points; remesh it first.
- The way off is one straight line without turning, and metal and teeth count as rigid. Real grills are often put on with a slight turn.
- The wall map ignores the rounded edge, about 0.5 mm wide.
- Between the 0.5 mm steps after the first 3 mm of the way off, a short collision can be missed.
- Curves for borders and trimming, and drawn cuts, need a closed solid for clean results. On an open scan a cut follows the triangles.
- Nothing here has been checked against a cast piece. Test fitting is still necessary.

## Next

Phase 4, jewelry design: stones, seats, prongs, text and logos; see [DEVELOPMENT_PLAN.md](DEVELOPMENT_PLAN.md).
