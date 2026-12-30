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

## Phase 4: jewelry design (done)

| Area | Working |
| --- | --- |
| Stones | Sizes 0.8 to 2.0 mm and custom; place, paint, erase, select, move, tilt, raise, resize; snap to the surface; fill teeth, masked areas and curves; grid, offset, rows and outline patterns; rows on a curve; metal spacing |
| Seats | Real cutters with diameter, depth, girdle position, bearing, clearance, casting allowance, back opening; flush, pavé, bead and prong settings; own stone proportions |
| Warnings | Seats that break through, leave too little metal or overlap; the wall that is needed; one click to build the grill thicker or leave the stones out |
| Prongs | By hand or automatic, shared or per stone, rounded or tapered, joined to the metal |
| Text and logos | Included, system and own fonts; SVG, PNG and JPG; raised or engraved; follows the surface; single letters can be moved, turned and resized; thinnest stroke and wall |
| Build | Makes a new object and keeps the metal and the layout for changes |

On the real scan, front six teeth, wall 1.2 mm: 188 flush stones of 1.3 mm, 12 of them with less than 0.3 mm below the seat (at the grooves). Without those, 176 seats are cut into one closed piece, volume 946 to 841 mm³. Filling takes about 20 s, cutting a few seconds. With a wall of 0.8 mm, 161 of 165 seats break through.

## Phase 5: manufacturing and rendering (done)

| Area | Working |
| --- | --- |
| Weight | Ten metals with editable densities, own alloys, grams, dwt and troy ounces, sprue and button, resin, stone carats |
| Casting check | Thin walls, thin details, narrow gaps with colours and a list to click through; separate pieces, closed hollows, crossing triangles |
| Printing | Size against the printer, support areas, parts that start in the air, a search for a good direction |
| Pattern | Casting shrinkage, printer error per axis, polishing allowance; calibration from a test piece; keeps the design |
| Paper | Casting sheet with weight, stones, corrections, results and a picture |
| Measuring | Distance along the surface |
| Pictures | Silver, yellow, white and rose gold, platinum; moissanite, diamond, zirconia, ruby, sapphire, emerald, amethyst, citrine, black diamond; finish per piece; four studios and own surroundings; lamp, background, shadow, mirror ground; PNG and JPG in any size |
| Windows | Installer without Python or Node.js; own window |

On the real scan, the set with 176 stones: 840.9 mm³, 10.99 g in 14K yellow gold (13.07 g/cm³), 1.34 ct of moissanite. The check takes about 45 s and finds one wall of 0.29 mm and one sharp sliver. The pattern with 1.8 % shrinkage and 0.05 mm for polishing is 43.07 instead of 42.20 mm wide and has no crossing triangles.
Checked against known answers: thin walls and gaps, islands, hollows, the size of patterns within 0.0002 mm, distances on a sphere, a cylinder and a box, carats against the usual 6.5 mm = 1 ct. The installer is built, installed, started, used to make a grill with stones, and removed again on a Windows machine at GitHub for every change.

## Version 0.6: full coverage, 2D chart, designs (done)

| Area | Working |
| --- | --- |
| Filling | Smaller stones where the chosen size does not fit; sizes chosen by the wall; tooth sides included; one even row around openings |
| 2D chart | All teeth flat in real proportions, edits stones and prongs with the 3D view following: select, move, place, paint, row, erase, fill, clear, copy, mirror; sizes by color; drawing in real size |
| Designs | Per tooth: open face, bars, lattice, six window shapes, four textures, fangs; can be changed at any time; stones on unchanged teeth stay |

On the real scan, wall 1.2 mm: 243 stones (200 of 1.3 mm, 43 from 0.8 to 1.2 mm) instead of 176, all seats with at least 0.30 mm below. The largest bare circle inside the rim is 1.15 mm wide. Filling takes about 25 s. Six open faces with a 2.2 mm frame take about 10 s and carry 135 stones. Both sets are one closed piece after building.
Checked against known answers on a hollow ball with a 1 mm wall: frame width, open area, direction of the shapes, depth of textures, wall left, spacing of the row around an opening.

**0.6.1, grid layout:** level rows and straight columns as on a hand-set full-pave grill, now the standard layout, also chosen in the 2D chart. Each stone has a bead in all four corners. On the real scan: 214 stones, 162 of 1.3 mm, the smaller ones only at the ends of rows and columns. It holds fewer stones than the offset layout (243), because a square grid leaves more metal in the corners.

## 0.7: your own shell from another program (done)

| Area | Working |
| --- | --- |
| Import | *My own grill shell* or *A scan or another model*; clean-up without changing the shape; a wall for skins without thickness; right way up on request |
| Teeth | Found on the shell itself, without scan or gum line; number of teeth can be typed; split, merge and paint on a coloured copy |
| Tools | Automatic stones, 2D chart, designs, sculpting, fit lock, casting check and export work as on a grill made here |
| Wall | *Thicken the outside* by a set amount or by what the stones need; the inside does not move |
| Stones | On premolars the filling stays on the front and no longer runs round to the far cusp; a seat stops before the neighbouring tooth; a thin wall gets a smaller main size when one fits |

Measured on a real two-tooth shell from Nomad Sculpt (173,000 triangles, 16.4 x 12.0 x 11.1 mm): both teeth found, largest change of the shape 0.07 mm. Its wall is 0.86 mm, too thin for flush 1.3 mm stones. Thickened by 0.4 mm to 1.25 mm it takes 84 stones and every seat leaves at least 0.3 mm.

Limits: the way teeth are told apart needs a visible groove, a waist or a dip in the biting edge; a completely smooth bar counts as one tooth until you type the number. A solid block without room for teeth can be decorated, but the teeth have to be cut out of it before casting. Between two teeth that nearly touch, thickening adds less than elsewhere.

## Known limits

- A grill with open faces is weaker than a closed one. The app measures frames and walls, but not strength.
- Fangs and textures are not checked against the other jaw. Fangs make the bite higher.
- A design is made from the plain grill. Sculpting done on the designed copy is lost when it is updated.
- The 2D chart shows the fronts of the teeth. Stones on the back or in the grooves can only be edited in 3D.

- Densities are typical values. Alloys of the same karat differ by a few percent, and so does the weight.
- The casting check knows sizes, not metal flow: it cannot predict porosity, or say where a sprue belongs.
- Shrinkage is applied evenly. A real casting shrinks a little less where the investment holds it.
- Supports for printing are not generated.
- Pictures: pieces do not mirror each other or themselves, only the surroundings; stones do not throw coloured light. Pictures are for presentation and do not promise a colour.
- The installer is not signed, so Windows warns at the first start. It has been tested on a Windows machine at GitHub, not on a laptop.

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
- Stones are round only.
- Beads and prongs are cut back where they reach over a seat, so that stones can drop in after casting. Pushing them over the stone is hand work and is not simulated.
- Beads under about 0.3 mm and strokes under 0.2 mm may not fill when cast. The app warns, but the limit depends on the caster.
- The metal check covers each seat on its own. It does not judge the strength of the whole piece.
- Rows are laid tooth by tooth; they do not continue over the grooves.
- Text across a deep groove is bridged with *Even out*, not bent into it. Scripts that need joined letter shaping, such as Arabic, are not supported.
- The thinnest stroke is an estimate, within about 10 % on straight strokes and less exact on short, thick shapes.
- Building the grill thicker moves the outside further out, which changes the bite.
- Nothing here has been checked against a cast piece. Test fitting is still necessary.

## Next

All planned phases are built. The most useful next step is a printed and cast test piece, to set the shrinkage, the limits and the clearance. Ideas are in [DEVELOPMENT_PLAN.md](DEVELOPMENT_PLAN.md).
