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
- Section 12 items left for Phase 2, because they share the shell code: hollow, offset, solidify, booleans with drawn shapes.

## Next

Phase 2, starting with tooth segmentation; see [DEVELOPMENT_PLAN.md](DEVELOPMENT_PLAN.md).
