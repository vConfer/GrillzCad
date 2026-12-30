"""Teeth, grill shells and tools that follow a drawn curve."""
import dataclasses

import numpy as np

from backend.geometry import curves, segmentation, shell, solid, topology
from backend.ops import GeometryError, mesh_arrays, objects, op


def _labels(arrays, v):
    lab = arrays.get("labels0")
    if lab is None or len(lab) != len(v) or not lab.any():
        raise GeometryError("Find or paint the teeth on this object first.")
    return lab.astype(np.int64)


def fdi(arch, side, position):
    """
    Two-digit FDI tooth number. Scans stand with the biting edge up and the front teeth towards
    the viewer, so an upper arch is upside down and the patient's right lies at +X.
    """
    if not 1 <= position <= 8:
        return 0
    right = side > 0 if arch == "upper" else side < 0
    return 10 * ({True: 1, False: 2} if arch == "upper" else {True: 4, False: 3})[right] + position


@op("segment")
def segment(ctx, meta, arrays):
    name, m, v, f = objects(meta, arrays)[0]
    p = meta.get("params", {})
    try:
        nv, nf, labels, teeth, removed = segmentation.segment_scan(
            solid.apply_matrix(m, v), f, float(np.clip(p.get("sensitivity", 0.5), 0, 1)),
            bool(p.get("clean", True)), ctx.progress)
    except segmentation.SegmentationError as e:
        raise GeometryError(f"{e} The biting edge has to point up (Y) and the front teeth forward (Z): "
                            "use Auto orient arch if they do not.") from None
    arch = "lower" if p.get("arch") == "lower" else "upper"
    out = {"labels0": labels}
    if removed:                                       # the scan itself has changed
        out.update(mesh_arrays([(solid.apply_matrix(np.linalg.inv(m), nv), nf)]))
    return {"removed_mm2": round(removed, 1), "teeth": [{"label": t.label, "fdi": fdi(arch, t.side, t.position), "width": round(t.width, 1),
                       "confidence": round(t.confidence, 2)} for t in teeth]}, out


@op("smooth_labels")
def smooth_labels(ctx, meta, arrays):
    """Straighten jagged borders between teeth and gum. Every label keeps its identity."""
    _, _, v, f = objects(meta, arrays)[0]
    lab = _labels(arrays, v)
    surf = segmentation.Surface(v, f)
    amount = float(np.clip(meta.get("params", {}).get("mm", 0.5), 0.05, 3))
    rounds = int(np.clip(2 * (amount / np.median(surf.length)) ** 2, 1, 120))
    ctx.progress(0.4, "Smoothing the borders")
    ids, compact = np.unique(lab, return_inverse=True)
    return {}, {"labels0": ids[segmentation.clean_labels(surf, compact.reshape(-1), rounds)].astype(np.uint8)}


def _shell_params(p):
    known = {x.name for x in dataclasses.fields(shell.ShellParams)}
    try:
        return shell.ShellParams(**{k: tuple(float(c) for c in x) if k == "direction" else x if isinstance(x, (str, bool))
                                    else float(x) for k, x in p.items() if k in known})
    except (TypeError, ValueError):
        raise GeometryError("The grill settings are not valid.") from None


@op("grill_shell")
def grill_shell(ctx, meta, arrays):
    """Shell over the selected teeth, in world coordinates, with its inner surface labelled."""
    _, m, v, f = objects(meta, arrays)[0]
    lab, p = _labels(arrays, v), meta.get("params", {})
    sp, v = _shell_params(p), solid.apply_matrix(m, v)
    selected = [int(x) for x in p.get("teeth", [])]
    try:
        if p.get("auto_direction"):
            sp.direction = tuple(shell.best_direction(v, f, lab, selected)[0])
        r = shell.build_shell(v, f, lab, selected, sp, p.get("order"), ctx.progress)
    except shell.ShellError as e:
        raise GeometryError(str(e)) from None
    a = topology.analyze(r.v, r.f)
    r.report["watertight"] = a["watertight"]
    return {"report": r.report, "direction": [float(x) for x in sp.direction]}, \
        {**mesh_arrays([(r.v, r.f)]), "labels0": r.labels}


@op("insertion_direction")
def insertion_direction(ctx, meta, arrays):
    _, m, v, f = objects(meta, arrays)[0]
    try:
        u, left = shell.best_direction(solid.apply_matrix(m, v), f, _labels(arrays, v), meta["params"]["teeth"])
    except shell.ShellError as e:
        raise GeometryError(str(e)) from None
    return {"direction": [float(x) for x in u], "undercut_share": left}, {}


# ---- curves ----------------------------------------------------------------------------------
def _curve(arrays):
    c = np.asarray(arrays.get("curve", ()), np.float64).reshape(-1, 3)
    if len(c) < 2 or not np.isfinite(c).all():
        raise GeometryError("Draw a curve on the object first.")
    return c


@op("curve_region")
def curve_region(ctx, meta, arrays):
    """1 for every vertex enclosed by a closed curve."""
    _, _, v, f = objects(meta, arrays)[0]
    ctx.progress(0.2, "Filling the curve")
    try:
        return {}, {"inside": curves.region_inside(v, f, _curve(arrays)).astype(np.uint8)}
    except curves.CurveError as e:
        raise GeometryError(str(e)) from None


@op("label_border")
def label_border(ctx, meta, arrays):
    """Smooth line around the given labels, as points on the surface."""
    _, _, v, f = objects(meta, arrays)[0]
    p = meta.get("params", {})
    try:
        loops = curves.border_loops(v, f, np.isin(_labels(arrays, v), p.get("labels", [])),
                                    float(p.get("smooth_mm", 0.4)), float(p.get("spacing_mm", 2.0)))
    except curves.CurveError as e:
        raise GeometryError(str(e)) from None
    return {}, {"curve": loops[0].astype(np.float32)}


@op("curve_strip")
def curve_strip(ctx, meta, arrays):
    """Raised border or groove along a curve: joined with the object, cut out of it, or as a separate object."""
    name, _, v, f = objects(meta, arrays)[0]
    p = meta.get("params", {})
    width, height = float(p.get("width", 0.5)), float(p.get("height", 0.3))
    if not (0.1 <= width <= 10 and 0.05 <= height <= 5):
        raise GeometryError("The width must be 0.1 to 10 mm and the height 0.05 to 5 mm.")
    kind = p.get("kind", "border")
    try:
        sv, sf = curves.strip(v, f, _curve(arrays), bool(p.get("closed")), width, height,
                              p.get("profile", "flat"), p.get("place", "centre"), float(p.get("rounding", 0.1)),
                              float(np.clip(p.get("detail", 0.06), 0.03, 0.3)), groove=kind == "groove",
                              progress=ctx.progress)
    except curves.CurveError as e:
        raise GeometryError(str(e)) from None
    return _apply(ctx, name, v, f, sv, sf, {"border": "add", "groove": "cut", "separate": "alone"}[kind])


@op("curve_trim")
def curve_trim(ctx, meta, arrays):
    """Cut away the area inside a closed curve, or keep only that area."""
    name, _, v, f = objects(meta, arrays)[0]
    p = meta.get("params", {})
    keep = p.get("keep") == "inside"
    pts = _curve(arrays)
    try:
        if topology.build_edges(f).boundary.size:                    # open scan: cut the triangles themselves
            inside = curves.region_inside(v, f, pts)
            t = inside[f].sum(axis=1) >= 2
            from backend.geometry.repair import compact
            out = compact(v, f[t if keep else ~t])
            if not len(out[1]):
                raise GeometryError("Nothing would be left.")
            return {"report": topology.analyze(*out), "log": ["The scan is open, so the cut follows its triangles"]}, \
                mesh_arrays([out])
        depth = float(np.clip(p.get("depth", 1.5), 0.1, 30))
        sv, sf = curves.trim_wall(v, f, pts, depth, float(np.clip(p.get("detail", 0.06), 0.03, 0.3)), ctx.progress)
    except curves.CurveError as e:
        raise GeometryError(str(e)) from None
    return _apply(ctx, name, v, f, sv, sf, "common" if keep else "cut")


def _apply(ctx, name, v, f, sv, sf, how):
    if how == "alone":
        return {"report": topology.analyze(sv, sf), "log": []}, mesh_arrays([(sv, sf)])
    ctx.progress(0.75, "Joining" if how == "add" else "Cutting")
    try:
        base = solid.to_solid(v, f, name)
    except solid.NotSolid as e:
        raise GeometryError(f"{e} Repair it first, or create the border as a separate object.", "repair", 0) from None
    tool = solid.to_solid(sv, sf, "The band")
    r = {"add": base + tool, "cut": base - tool, "common": base ^ tool}[how]
    if r.is_empty():
        raise GeometryError("Nothing would be left.")
    v, f = solid.from_solid(r)
    return {"report": topology.analyze(v, f), "log": []}, mesh_arrays([(v, f)])
