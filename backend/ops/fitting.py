"""Fit check, undercut map and relief of the fitting surface. Objects: the grill first, then the scan."""
import numpy as np

from backend.geometry import fitting, solid, topology
from backend.geometry.shell import INNER
from backend.ops import GeometryError, mesh_arrays, objects, op

DEPTH_UNIT = 0.005        # mm per step of the depth frames


def _pair(meta, arrays):
    objs = objects(meta, arrays)
    if len(objs) != 2:
        raise GeometryError("Choose a grill and the scan it belongs to.")
    (_, gm, gv, gf), (_, sm, sv, sf) = objs
    labels = arrays.get("labels0")
    labels = np.zeros(len(gv), np.uint8) if labels is None or len(labels) != len(gv) else labels
    return gm, solid.apply_matrix(gm, gv).astype(np.float64), gf, labels, solid.apply_matrix(sm, sv).astype(np.float64), sf


def _need_inner(labels):
    if not (labels == INNER).any():
        raise GeometryError("The fitting surface of this grill is not known yet. Use Find the fitting surface first.")


def _part(progress, a, b):
    return lambda x, m="": progress(a + (b - a) * x, m)


@op("fit_surface")
def fit_surface(ctx, meta, arrays):
    """Label the side of a grill that faces the teeth, for grills made in another program."""
    _, gv, gf, _, sv, sf = _pair(meta, arrays)
    ctx.progress(0.2, "Comparing the grill with the scan")
    try:
        labels = fitting.find_inner(gv, gf, fitting.scan_for(gv, sv, sf))
    except fitting.FitError as e:
        raise GeometryError(str(e)) from None
    if not labels.any():
        raise GeometryError("No side of this object faces the teeth closely enough. Place it on the scan first.")
    return {}, {"labels0": labels}


@op("fit_check")
def fit_check(ctx, meta, arrays):
    """
    clearance  mm per grill vertex to the scan, negative inside a tooth
    wall       mm of metal at every grill vertex
    depth      one row per lift: how deep each vertex is inside a tooth, in steps of DEPTH_UNIT
    lifts      mm along the insertion direction for every row
    edge       1 along the rounded edge, where the wall does not count
    """
    _, gv, gf, labels, sv, sf = _pair(meta, arrays)
    _need_inner(labels)
    p = meta.get("params", {})
    try:
        u = fitting.unit(p.get("direction", (0, 1, 0)))
        ctx.progress(0.02, "Preparing the scan")
        inner = gv[labels == INNER]
        travel = fitting.travel_needed(inner, sv, u)
        scan = fitting.scan_for(gv, sv, sf, u, travel)
        ctx.progress(0.12, "Measuring the clearance")
        clearance = scan.query(gv)[0]
        path = fitting.sweep(gv, scan, u, fitting.lift_steps(travel), _part(ctx.progress, 0.15, 0.7))
        wall = fitting.wall_thickness(gv, gf, labels, progress=_part(ctx.progress, 0.7, 1))
    except fitting.FitError as e:
        raise GeometryError(str(e)) from None
    return {"direction": [float(x) for x in u], "depth_unit": DEPTH_UNIT, "volume": abs(topology.volume(gv, gf))}, {
        "clearance": clearance.astype(np.float32), "wall": wall.astype(np.float32),
        "depth": np.minimum(np.ceil(path.depth / DEPTH_UNIT - 1e-3), 255).astype(np.uint8).reshape(-1),
        "lifts": path.lifts.astype(np.float32), "edge": fitting.edge_band(gv, labels).astype(np.uint8),
    }


@op("undercuts")
def undercuts(ctx, meta, arrays):
    """Undercut depth in mm per scan vertex, seen along a direction. Only the given teeth, or all of them."""
    _, m, v, f = objects(meta, arrays)[0]
    p = meta.get("params", {})
    lab = arrays.get("labels0")
    if lab is None or not lab.any():
        raise GeometryError("Find or paint the teeth on this object first.")
    at = np.flatnonzero(np.isin(lab, p["teeth"]) if p.get("teeth") else lab > 0)
    if not len(at):
        raise GeometryError("The picked teeth contain no surface.")
    out = np.zeros(len(v), np.float32)
    try:
        out[at] = fitting.undercuts(solid.apply_matrix(m, v).astype(np.float64), f, at,
                                    p.get("direction", (0, 1, 0)), ctx.progress)
    except fitting.FitError as e:
        raise GeometryError(str(e)) from None
    return {}, {"undercut": out}


@op("relief")
def relief(ctx, meta, arrays):
    """
    Make room on the inside of a grill, by moving its fitting surface into the metal.
    area  all | masked   move by `amount`
          tight          where the clearance is below `amount`, up to that clearance
          path           where the grill grips by more than `amount` on its way off
    """
    gm, gv, gf, labels, sv, sf = _pair(meta, arrays)
    _need_inner(labels)
    p = meta.get("params", {})
    area, amount = p.get("area", "masked"), float(p.get("amount", 0.05))
    min_wall = float(np.clip(p.get("min_wall", 0.5), 0.1, 5))
    if not (np.isfinite(amount) and 0 <= amount <= 1) or area not in ("all", "masked", "tight", "path") or \
            (amount == 0 and area in ("all", "masked")):
        raise GeometryError("The relief must be between 0 and 1 mm.")
    inner = (labels == INNER).astype(float)
    mask = arrays.get("mask")
    if area == "masked" and (mask is None or len(mask) != len(gv) or not (mask * inner > 0.05).any()):
        raise GeometryError("Paint the inside of the grill with the Mask brush first.")
    where = mask * inner if area == "masked" else inner
    volume = abs(topology.volume(gv, gf))
    try:
        v, f, labels, where = fitting.fine_enough(gv, gf, labels, where.astype(np.float64))
        ctx.progress(0.1, "Measuring")
        moved = np.zeros(len(v))
        if area in ("all", "masked"):
            v, moved = fitting.relieve(v, f, labels, amount * np.clip(where, 0, 1), min_wall,
                                       progress=_part(ctx.progress, 0.1, 0.9))
        else:
            u = fitting.unit(p.get("direction", (0, 1, 0)))
            at = labels == INNER
            travel = fitting.travel_needed(v[at], sv, u) if area == "path" else 0.0
            scan = fitting.scan_for(v, sv, sf, u, travel)
            lifts = fitting.lift_steps(travel) if area == "path" else None
            rounds = 3
            for i in range(rounds):                    # the surface moves along itself a little, so look again
                part = _part(ctx.progress, 0.1 + 0.8 * i / rounds, 0.1 + 0.8 * (i + 1) / rounds)
                need = np.zeros(len(v))
                if area == "tight":
                    need[at] = np.maximum(amount - scan.query(v[at])[0], 0)
                else:
                    need = fitting.catching(v, labels, scan, u, lifts, amount, _part(part, 0, 0.7))
                need[~at | (need < 0.004)] = 0
                if not need.any():
                    break
                v, step = fitting.relieve(v, f, labels, need * 1.05 + 0.002 * (need > 0), min_wall, progress=_part(part, 0.7, 1))
                moved += step
                if step.max() < 0.002:                 # held back by the wall
                    break
    except fitting.FitError as e:
        raise GeometryError(str(e)) from None
    if moved.max() < 0.002:
        raise GeometryError("Nothing to relieve: the inside already has this much room."
                            if area in ("tight", "path") else f"The wall is already at {min_wall:g} mm there, so nothing could be moved.")
    v = solid.apply_matrix(np.linalg.inv(gm), v)
    return {"moved_max": float(moved.max()), "moved_area": float(fitting.vertex_area(v, f)[moved > 0.002].sum()),
            "removed_mm3": volume - abs(topology.volume(v, f))}, {**mesh_arrays([(v, f)]), "labels0": labels}
