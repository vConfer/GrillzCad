"""
Diamond setting engine v1.

teeth STL -> grill solid -> pave layout -> prongs / bezels -> seats cut ->
castable grill STL + stones STL + layout JSON + browser preview.
"""
from dataclasses import dataclass, asdict, field
from pathlib import Path
import json

import numpy as np
import trimesh

from engine.grill_solid import make_grill_solid
from engine.manifold_ops import to_manifold, to_trimesh, union_all, place
from engine.visibility_classifier import estimate_visibility_axis
from engine.settings import pave_prong_positions, make_prongs, make_bezels
from engine.stone_geometry import RoundBrilliant, seat_cutter, stone_mesh_at

# g/cm^3. GUESS: typical published alloy densities; check with your caster.
METAL_DENSITY = {"10k": 11.6, "14k": 13.1, "18k": 15.6, "silver_925": 10.4}


@dataclass
class SettingParams:
    style: str = "pave"              # "pave" (shared prongs) or "bezel"
    stone_diameter: float = 1.0      # mm, round brilliant
    gap: float = 0.12                # mm between girdles (pave)
    edge_margin: float = 0.3         # mm from girdle to edge of front surface
    thickness: float = 1.0           # mm metal over the teeth
    girdle_depth: float | None = None  # mm below surface, default 0.15*d
    prong_diameter: float | None = None  # default max(0.3, 0.35*d)
    prong_height: float = 0.05       # mm the bead centre sits above the surface (low beads)
    bezel_wall: float = 0.3
    seat_clearance: float = 0.02
    view_direction: list | None = None   # towards the viewer; auto if None
    trim_axis: list | None = None        # gum-line trim plane normal
    trim_height: float | None = None     # mm above lowest point along trim_axis
    crown_height: float | None = None    # or: keep top N mm along trim_axis
    front_depth: float | None = None     # keep N mm back from the front (needs view_direction)
    fit_gap: float = 0.05                # mm between tooth and grill (open scans)
    teeth_count: int | None = None       # cover the front N teeth, following the gum line
    gum_margin: float = 0.4              # mm the grill stops short of the gum line (smooth, rounded edge)
    open_front_gap: bool = False         # real gap between the two front teeth: keep it open,
                                         # bridge it on the back so the grill stays one piece
    gap_margin: float = 0.6              # mm the metal stops short of a gap's middle
    voxel_pitch: float = 0.1
    min_culet_clearance: float = 0.05    # mm of metal/air kept above the tooth


@dataclass
class SettingResult:
    grill: trimesh.Trimesh
    stones_mesh: trimesh.Trimesh | None
    stones: list
    prongs: list
    report: dict = field(default_factory=dict)


@dataclass
class GrillBody:
    """Grill before stones: what the editor loads once and edits on."""
    grill: trimesh.Trimesh          # watertight metal body (with any bridges)
    design: trimesh.Trimesh | None  # front surface where stones may go
    direction: np.ndarray           # front/view direction
    teeth_info: dict | None = None
    labels: np.ndarray | None = None


def _stone_for(d):
    return RoundBrilliant(diameter=float(d))


def _girdle_depth(p, d):
    return p.girdle_depth if p.girdle_depth is not None else 0.15 * d


def prepare_body(teeth: trimesh.Trimesh, params: SettingParams) -> GrillBody:
    """Step 1: the metal grill over the teeth, plus where stones can go."""
    p = params
    region_faces = None
    field = None
    teeth_info = None
    labels = None
    if p.teeth_count:
        if p.view_direction is None or p.trim_axis is None:
            raise ValueError("teeth_count needs view_direction and trim_axis (gums -> biting edge)")
        from engine.gum_line import segment_front_teeth, erode_faces, region_field
        gaps = (p.teeth_count // 2 - 1,) if p.open_front_gap else ()
        mask, labels, teeth_info = segment_front_teeth(
            teeth, p.view_direction, p.trim_axis, n_teeth=p.teeth_count, open_gaps=gaps
        )
        gum_side = (labels >= 0) & (labels < 3)
        region_faces = erode_faces(teeth, mask, p.gum_margin, toward=gum_side)
        region_faces = erode_faces(teeth, region_faces, p.gap_margin, toward=labels == -1)
        field = region_field(teeth, mask, [(gum_side, p.gum_margin), (labels == -1, p.gap_margin)])

    webs = []
    if teeth_info is not None:
        for (pa, na), (pb, nb) in teeth_info["connectors"]:
            w = _back_web(teeth, pa, pb, p.view_direction, p.trim_axis, p.fit_gap + 0.8 * p.thickness,
                          gum=labels == 1)
            if w is not None:
                webs.append(w)

    grill, _outer = make_grill_solid(
        teeth, thickness=p.thickness, pitch=p.voxel_pitch,
        trim_axis=p.trim_axis, trim_height=p.trim_height, crown_height=p.crown_height,
        view=p.view_direction, front_depth=p.front_depth, fit_gap=p.fit_gap,
        region_faces=None if field is not None else region_faces, region_field=field, webs=webs,
    )

    # Front/back axis from the teeth themselves (thinnest direction). With a
    # gum trim the front is taken perpendicular to the trim axis, and the flat
    # trim face can never hold stones.
    axis = estimate_visibility_axis(teeth)
    exclude = None
    if p.trim_axis is not None and (p.trim_height is not None or p.crown_height is not None):
        t = np.asarray(p.trim_axis, dtype=float)
        t /= np.linalg.norm(t)
        flat = axis - t * (axis @ t)
        if np.linalg.norm(flat) > 1e-6:
            axis = flat / np.linalg.norm(flat)
        exclude = grill.face_normals @ t < -0.95

    from engine.pave_layout import front_faces
    faces, direction = front_faces(grill, p.view_direction, 0.35, axis=axis, exclude=exclude)
    if teeth_info is not None:
        from engine.pave_layout import arch_front_faces
        faces = arch_front_faces(grill, p.view_direction, p.trim_axis, exclude=exclude)
    design = grill.submesh([faces], append=True) if faces else None

    if teeth_info is not None and teeth_info["connectors"]:
        body = to_manifold(grill)
        for (pa, na), (pb, nb) in teeth_info["connectors"]:
            a = np.asarray(pa) + np.asarray(na) * (p.fit_gap + p.thickness / 2)
            b = np.asarray(pb) + np.asarray(nb) * (p.fit_gap + p.thickness / 2)
            if not webs:
                body = body + _capsule(a, b, p.thickness * 0.6)
        grill = to_trimesh(body)

    return GrillBody(grill, design, np.asarray(direction, float), teeth_info, labels)


def auto_layout(body: GrillBody, teeth: trimesh.Trimesh, params: SettingParams):
    """Step 2: fill the front with stones. Returns (stones, dropped_count)."""
    p = params
    stone = _stone_for(p.stone_diameter)
    pitch = stone.diameter + p.gap
    edge_margin = p.edge_margin
    if p.style == "bezel":
        pitch = stone.diameter + 2 * p.bezel_wall + max(p.gap, 0.05)
        edge_margin += p.bezel_wall
    if body.design is None:
        return [], 0
    from engine.pave_layout import pack_on_design
    stones = []
    for patch in _tooth_patches(body, teeth):
        # each tooth is packed on its own, so a polished rim runs round every
        # tooth and no stone straddles the groove between two teeth
        stones += pack_on_design(
            patch, stone, gap=p.gap, edge_margin=edge_margin,
            girdle_depth=_girdle_depth(p, stone.diameter), direction=body.direction, pitch=pitch,
        )
    stones = drop_overlaps(stones, pitch - stone.diameter)
    return check_culets(stones, teeth, p)


def _tooth_patches(body, teeth, min_area=2.0):
    """The stone area split per tooth (whole area when teeth are not segmented)."""
    if body.labels is None or body.teeth_info is None:
        return [body.design]
    from scipy.spatial import cKDTree
    tooth = np.flatnonzero(body.labels >= 3)
    if len(tooth) == 0:
        return [body.design]
    _, i = cKDTree(teeth.triangles_center[tooth]).query(body.design.triangles_center)
    lab = body.labels[tooth[i]]
    patches = []
    for t in np.unique(lab):
        f = np.flatnonzero(lab == t)
        sub = body.design.submesh([f], append=True)
        # keep the largest connected bit of each tooth
        parts = sub.split(only_watertight=False)
        if len(parts):
            sub = max(parts, key=lambda m: m.area)
        if sub.area >= min_area:
            patches.append(sub)
    return patches


def drop_overlaps(stones, gap, tol=0.02):
    """Greedy filter: keep stones in order, skip any closer than the gap to a kept one."""
    kept, pts = [], []
    for s in stones:
        g = np.asarray(s["girdle_center"], float)
        r = s["diameter"] / 2
        if any(np.linalg.norm(g - q) < r + kr + gap - tol for q, kr in pts):
            continue
        kept.append(s)
        pts.append((g, r))
    return kept


def complete_stone(s, p):
    """Fill in girdle centre for a stone given by surface point + normal + diameter."""
    s = dict(s)
    n = np.asarray(s["normal"], float)
    n /= np.linalg.norm(n)
    s["normal"] = n.tolist()
    s["diameter"] = float(s.get("diameter", p.stone_diameter))
    if "girdle_center" not in s:
        s["girdle_center"] = (np.asarray(s["surface_point"]) - n * _girdle_depth(p, s["diameter"])).tolist()
    return s


def check_culets(stones, teeth, p):
    """Drop stones whose culet would hit the tooth (metal too thin there)."""
    if not stones:
        return [], 0
    culets = np.array([
        np.asarray(s["girdle_center"]) + np.asarray(s["normal"]) * _stone_for(s["diameter"]).culet_z
        for s in stones
    ])
    closest, _, tri = teeth.nearest.on_surface(culets)
    signed = np.einsum("ij,ij->i", culets - closest, teeth.face_normals[tri])
    kept = [s for s, d in zip(stones, signed) if d >= p.min_culet_clearance]
    return kept, len(stones) - len(kept)


def finish(body: GrillBody, teeth, stones, params: SettingParams, dropped=0) -> SettingResult:
    """Step 3: prongs or bezels, seats cut, castable result + report."""
    p = params
    stones = [complete_stone(s, p) for s in stones]
    metal = to_manifold(body.grill)
    prong_pts = []
    adds = []
    surface = body.design if body.design is not None else body.grill
    if p.style == "pave" and stones:
        prong_r = p.prong_diameter / 2 if p.prong_diameter else None
        pts, nrms, radii = pave_prong_positions(stones, surface, p.stone_diameter / 2, prong_r, p.gap)
        prong_pts = [
            {"point": a.tolist(), "normal": b.tolist(), "diameter": float(2 * c)}
            for a, b, c in zip(pts, nrms, radii)
        ]
        adds = make_prongs(pts, nrms, radii, p.prong_height)
    elif p.style == "bezel" and stones:
        adds = make_bezels(stones, wall=p.bezel_wall)
    elif p.style not in ("pave", "bezel"):
        raise ValueError(f"Unknown setting style: {p.style}")

    metal = union_all([metal] + adds)

    cutters = []
    hole_depth = p.thickness * 3 + 2
    for s in stones:
        st = _stone_for(s["diameter"])
        for piece in seat_cutter(st, clearance=p.seat_clearance, hole_depth=hole_depth,
                                 bore_above=_girdle_depth(p, st.diameter) + 1.0):
            cutters.append(place(piece, s["girdle_center"], s["normal"]))
    if cutters:
        metal = metal - union_all(cutters)

    grill_set = to_trimesh(metal)
    # drop zero-volume slivers some booleans leave behind
    parts = grill_set.split(only_watertight=False)
    if len(parts) > 1:
        grill_set = trimesh.util.concatenate([q for q in parts if abs(q.volume) > 0.01])
    stones_mesh = None
    if stones:
        stones_mesh = trimesh.util.concatenate([
            stone_mesh_at(_stone_for(s["diameter"]), s["girdle_center"], s["normal"]) for s in stones
        ])

    carats = [_stone_for(s["diameter"]).approx_carat for s in stones]
    sizes = {}
    for s in stones:
        sizes[f'{s["diameter"]:.2f}'] = sizes.get(f'{s["diameter"]:.2f}', 0) + 1
    volume_cm3 = grill_set.volume / 1000.0
    report = {
        "params": asdict(p),
        "view_direction": [float(x) for x in body.direction],
        "stone_count": len(stones),
        "stone_sizes_mm": sizes,
        "stones_dropped_too_thin": dropped,
        "prong_count": len(prong_pts),
        "stone_diameter_mm": p.stone_diameter,
        "approx_carat_each": round(_stone_for(p.stone_diameter).approx_carat, 4),
        "approx_total_carat": round(float(sum(carats)), 3),
        "front_area_mm2": round(float(body.design.area), 1) if body.design is not None else 0.0,
        "metal_volume_mm3": round(float(grill_set.volume), 1),
        "metal_weight_g": {k: round(volume_cm3 * v, 2) for k, v in METAL_DENSITY.items()},
        "watertight": bool(grill_set.is_watertight),
    }
    if body.teeth_info is not None:
        report["teeth_intervals_mm"] = body.teeth_info["teeth_intervals_mm"]
        report["open_gaps_mm"] = body.teeth_info["gaps_mm"]
        report["gum_contact_mm2"], _pts = _gum_contact_area(teeth, body.labels, grill_set, p.fit_gap)
    report["pieces"] = len(grill_set.split(only_watertight=False))  # 1 = one-piece grill
    return SettingResult(grill_set, stones_mesh, stones, prong_pts, report)


def run_setting(teeth: trimesh.Trimesh, params: SettingParams) -> SettingResult:
    """All three steps: body, automatic layout, finished grill."""
    body = prepare_body(teeth, params)
    stones, dropped = auto_layout(body, teeth, params)
    return finish(body, teeth, stones, params, dropped)


def _back_web(teeth, a, b, view, up, offset, gum=None, below=1.5, overlap=1.5, open_depth=3.0, gum_margin=1.0):
    """
    Points whose convex hull is solid metal across the back of an open gap:
    the back surface of the teeth around the gap pushed out to the grill's
    outer surface, from `below` mm under the bridge points to just short of
    the lower of the two biting edges. The front of the gap stays open.
    """
    v = np.asarray(view, float) / np.linalg.norm(view)
    u = np.asarray(up, float) / np.linalg.norm(up)
    a, b = np.asarray(a, float), np.asarray(b, float)
    ab = b - a
    L = float(np.linalg.norm(ab))
    ab /= L
    mid = (a + b) / 2
    rel = teeth.vertices - mid
    along, depth, height = rel @ ab, rel @ v, rel @ u
    vn = teeth.vertex_normals @ v
    win = (np.abs(along) < L / 2 + overlap) & (np.abs(depth) < 4.0) & (height > -below) & (height < 8.0) & (vn < -0.3)
    if not win.any():
        return None
    left, right = win & (along < -L / 4), win & (along > L / 4)
    if left.sum() < 20 or right.sum() < 20:
        return None
    top = min(height[left].max(), height[right].max()) - 1.0
    if gum is not None and gum.any():
        # stay clear of the gum that fills the gap from below (the papilla)
        g = teeth.triangles_center[gum] - mid
        gwin = (np.abs(g @ ab) < L / 2 + overlap) & (np.abs(g @ v) < 4.0) & (g @ u < top)
        if gwin.any():
            win &= height > (g @ u)[gwin].max() + gum_margin
    # the front of the gap stays open: nothing within open_depth of the front
    band = (np.abs(along) < L / 2 + overlap) & (height > -below) & (height < top)
    front = depth[band].max()
    win &= (height < top) & (depth < front - open_depth)
    return teeth.vertices[win] + teeth.vertex_normals[win] * offset


def _capsule(a, b, radius, sections=24):
    import manifold3d
    length = float(np.linalg.norm(b - a))
    cyl = manifold3d.Manifold.cylinder(length, radius, radius, sections)
    cyl = cyl + manifold3d.Manifold.sphere(radius, sections) + \
        manifold3d.Manifold.sphere(radius, sections).translate([0, 0, length])
    return place(cyl, a, (b - a) / length)


def _gum_contact_area(scan, labels, grill, fit_gap):
    """Area (mm2) of gum surface that the grill touches or covers."""
    gum = np.flatnonzero(labels == 1)
    if len(gum) == 0:
        return 0.0, []
    lo, hi = grill.bounds
    c = scan.triangles_center[gum]
    near = np.all((c > lo - 0.5) & (c < hi + 0.5), axis=1)
    gum = gum[near]
    if len(gum) == 0:
        return 0.0, []
    from scipy.spatial import cKDTree
    d, _ = cKDTree(grill.vertices).query(scan.triangles_center[gum])
    touching = d < fit_gap + 0.1
    pts = scan.triangles_center[gum[touching]]
    return round(float(scan.area_faces[gum[touching]].sum()), 2), pts[::max(1, len(pts) // 200)].round(2).tolist()


def export_result(result: SettingResult, output_dir):
    out = Path(output_dir)
    out.mkdir(parents=True, exist_ok=True)
    result.grill.export(out / "grill_set.stl")
    if result.stones_mesh is not None:
        result.stones_mesh.export(out / "stones.stl")
    with open(out / "stone_layout.json", "w", encoding="utf-8") as f:
        json.dump({"stones": result.stones, "prongs": result.prongs}, f, indent=2)
    with open(out / "report.json", "w", encoding="utf-8") as f:
        json.dump(result.report, f, indent=2)

    from engine.web_preview import write_preview
    write_preview(result.grill, result.stones_mesh, out / "preview.html", result.report)
    return out
