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
from engine.pave_layout import layout_stones
from engine.visibility_classifier import estimate_visibility_axis
from engine.settings import pave_prong_positions, make_prongs, make_bezels
from engine.stone_geometry import RoundBrilliant, seat_cutter, stone_mesh_at

# g/cm^3. GUESS: typical published alloy densities; check with your caster.
METAL_DENSITY = {"10k": 11.6, "14k": 13.1, "18k": 15.6, "silver_925": 10.4}


@dataclass
class SettingParams:
    style: str = "pave"              # "pave" (shared prongs) or "bezel"
    stone_diameter: float = 1.0      # mm, round brilliant
    gap: float = 0.15                # mm between girdles (pave)
    edge_margin: float = 0.3         # mm from girdle to edge of front surface
    thickness: float = 1.0           # mm metal over the teeth
    girdle_depth: float | None = None  # mm below surface, default 0.15*d
    prong_diameter: float | None = None  # default max(0.3, 0.35*d)
    prong_height: float = 0.3        # mm above the surface
    bezel_wall: float = 0.3
    seat_clearance: float = 0.02
    view_direction: list | None = None   # towards the viewer; auto if None
    trim_axis: list | None = None        # gum-line trim plane normal
    trim_height: float | None = None     # mm above lowest point along trim_axis
    crown_height: float | None = None    # or: keep top N mm along trim_axis
    front_depth: float | None = None     # keep N mm back from the front (needs view_direction)
    fit_gap: float = 0.05                # mm between tooth and grill (open scans)
    teeth_count: int | None = None       # cover the front N teeth, following the gum line
    gum_margin: float = 1.6              # mm the grill stops short of the gum line; its rounded
                                         # edge reaches ~1 mm further; 1.6 leaves no gum contact on the test scan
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


def run_setting(teeth: trimesh.Trimesh, params: SettingParams) -> SettingResult:
    p = params
    stone = RoundBrilliant(diameter=p.stone_diameter)
    girdle_depth = p.girdle_depth if p.girdle_depth is not None else 0.15 * stone.diameter
    prong_r = (p.prong_diameter or max(0.3, 0.35 * stone.diameter)) / 2

    region_faces = None
    teeth_info = None
    if p.teeth_count:
        if p.view_direction is None or p.trim_axis is None:
            raise ValueError("teeth_count needs view_direction and trim_axis (gums -> biting edge)")
        from engine.gum_line import segment_front_teeth, erode_faces
        gaps = (p.teeth_count // 2 - 1,) if p.open_front_gap else ()
        mask, labels, teeth_info = segment_front_teeth(
            teeth, p.view_direction, p.trim_axis, n_teeth=p.teeth_count, open_gaps=gaps
        )
        not_tooth = labels < 3
        gum_side = (labels >= 0) & not_tooth
        region_faces = erode_faces(teeth, mask, p.gum_margin, toward=gum_side)
        region_faces = erode_faces(teeth, region_faces, p.gap_margin, toward=labels == -1)

    grill, _outer = make_grill_solid(
        teeth, thickness=p.thickness, pitch=p.voxel_pitch,
        trim_axis=p.trim_axis, trim_height=p.trim_height, crown_height=p.crown_height,
        view=p.view_direction, front_depth=p.front_depth, fit_gap=p.fit_gap,
        region_faces=region_faces,
    )

    pitch = stone.diameter + p.gap
    edge_margin = p.edge_margin
    if p.style == "bezel":
        pitch = stone.diameter + 2 * p.bezel_wall + max(p.gap, 0.05)
        edge_margin += p.bezel_wall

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

    stones, design, direction = layout_stones(
        grill, stone, gap=p.gap, edge_margin=edge_margin,
        girdle_depth=girdle_depth, direction=p.view_direction, pitch=pitch,
        axis=axis, exclude=exclude,
    )

    # Drop stones whose culet would hit the tooth (metal too thin there).
    kept, dropped = [], 0
    if stones:
        culets = np.array([
            np.array(s["girdle_center"]) + np.array(s["normal"]) * stone.culet_z for s in stones
        ])
        closest, _, tri = teeth.nearest.on_surface(culets)
        # signed distance from the tooth surface (negative = inside the tooth)
        signed = np.einsum("ij,ij->i", culets - closest, teeth.face_normals[tri])
        for s, d in zip(stones, signed):
            if d < p.min_culet_clearance:
                dropped += 1
            else:
                kept.append(s)
    stones = kept

    body = to_manifold(grill)
    if teeth_info is not None:
        for (pa, na), (pb, nb) in teeth_info["connectors"]:
            a = np.asarray(pa) + np.asarray(na) * (p.fit_gap + p.thickness / 2)
            b = np.asarray(pb) + np.asarray(nb) * (p.fit_gap + p.thickness / 2)
            body = body + _capsule(a, b, p.thickness * 0.6)
    prong_pts = []
    adds = []
    if p.style == "pave" and stones:
        pts, nrms, radii = pave_prong_positions(stones, design, stone.radius, prong_r, p.gap)
        prong_pts = [
            {"point": a.tolist(), "normal": b.tolist(), "diameter": float(2 * c)}
            for a, b, c in zip(pts, nrms, radii)
        ]
        adds = make_prongs(pts, nrms, radii, p.prong_height)
    elif p.style == "bezel" and stones:
        adds = make_bezels(stones, wall=p.bezel_wall)
    elif p.style not in ("pave", "bezel"):
        raise ValueError(f"Unknown setting style: {p.style}")

    body = union_all([body] + adds)

    cutters = []
    hole_depth = p.thickness * 3 + 2
    for s in stones:
        for piece in seat_cutter(stone, clearance=p.seat_clearance, hole_depth=hole_depth,
                                 bore_above=girdle_depth + 1.0):
            cutters.append(place(piece, s["girdle_center"], s["normal"]))
    if cutters:
        body = body - union_all(cutters)

    grill_set = to_trimesh(body)
    # drop zero-volume slivers some booleans leave behind
    parts = grill_set.split(only_watertight=False)
    if len(parts) > 1:
        grill_set = trimesh.util.concatenate([q for q in parts if abs(q.volume) > 0.01])
    stones_mesh = None
    if stones:
        stones_mesh = trimesh.util.concatenate([
            stone_mesh_at(stone, s["girdle_center"], s["normal"]) for s in stones
        ])

    volume_cm3 = grill_set.volume / 1000.0
    report = {
        "params": asdict(p),
        "view_direction": [float(x) for x in direction],
        "stone_count": len(stones),
        "stones_dropped_too_thin": dropped,
        "prong_count": len(prong_pts),
        "stone_diameter_mm": stone.diameter,
        "approx_carat_each": round(stone.approx_carat, 4),
        "approx_total_carat": round(stone.approx_carat * len(stones), 3),
        "front_area_mm2": round(float(design.area), 1) if design is not None else 0.0,
        "metal_volume_mm3": round(float(grill_set.volume), 1),
        "metal_weight_g": {k: round(volume_cm3 * v, 2) for k, v in METAL_DENSITY.items()},
        "watertight": bool(grill_set.is_watertight),
    }
    if teeth_info is not None:
        report["teeth_intervals_mm"] = teeth_info["teeth_intervals_mm"]
        report["open_gaps_mm"] = teeth_info["gaps_mm"]
        report["gum_contact_mm2"], contact_pts = _gum_contact_area(teeth, labels, grill_set, p.fit_gap)
        report["gum_contact_points"] = contact_pts
    report["pieces"] = len(grill_set.split(only_watertight=False))  # 1 = one-piece grill
    return SettingResult(grill_set, stones_mesh, stones, prong_pts, report)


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
