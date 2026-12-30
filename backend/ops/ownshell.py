"""Shells made in another program."""
import numpy as np

from backend.geometry import fitting, ownshell, solid, topology
from backend.geometry.segmentation import SegmentationError
from backend.geometry.shell import INNER
from backend.ops import GeometryError, mesh_arrays, objects, op
from backend.ops.jewelry import _labels


@op("own_shell")
def own_shell(ctx, meta, arrays):
    """
    Make a shell from another program ready for stones and designs. Everything is returned in the coordinates it
    came in; `matrix` is the turn (column-major 4x4, in space) that makes it stand well.
    params: turn - look for the way up; skin - mm for a shell without thickness; count - number of teeth, when known;
    keep - the metal is fine and its labels are known, only find the teeth again.
    v0, f0, labels0: the shell. v1, f1, labels1: its outside in a light copy, with the number of the tooth per point.
    """
    name, m, v, f = objects(meta, arrays)[0]
    p = meta.get("params", {})
    count = p.get("count")
    if count is not None and not 1 <= int(count) <= 16:
        raise GeometryError("A shell can have 1 to 16 teeth.")
    skin = float(np.clip(p.get("skin", 1.2), 0.3, 4))
    w = solid.apply_matrix(m, v).astype(np.float64)
    labels, log = _labels(arrays, v) if p.get("keep") else None, []
    try:
        if labels is None:
            ctx.progress(0.05, "Checking the shell")
            w, f, log = ownshell.make_solid(w, f, skin, ctx.progress)
        middle = (w.min(axis=0) + w.max(axis=0)) / 2
        turn = np.eye(3)
        if p.get("turn"):
            ctx.progress(0.6, "Finding the way up")
            turn, _ = ownshell.way_up(w, f)
        q = (w - middle) @ turn.T
        if labels is None:
            ctx.progress(0.7, "Finding the side that faces the teeth")
            labels = ownshell.label_inside(q, f, ownshell.room_for_teeth(q, f))
        ctx.progress(0.8, "Finding the teeth")
        gq, gf, tooth, cuts = ownshell.split_teeth(q, f, labels, None if count is None else int(count))
    except (ownshell.OwnShellError, SegmentationError) as e:
        raise GeometryError(str(e)) from None
    except solid.NotSolid as e:
        raise GeometryError(str(e), "repair", 0) from None
    ctx.progress(0.92, "Measuring the wall")
    wall = fitting.wall_thickness(q, f, labels)
    area = fitting.vertex_area(q, f)
    out = labels == 0
    typical = _weighted_median(wall[out], area[out]) if out.any() else None
    back = np.linalg.inv(m)
    t = np.eye(4)
    t[:3, :3], t[:3, 3] = turn, middle - turn @ middle
    a = topology.analyze(w, f)
    arr = mesh_arrays([(solid.apply_matrix(back, w), f), (solid.apply_matrix(back, gq @ turn + middle), gf)])
    arr["labels0"], arr["labels1"] = labels.astype(np.uint8), tooth
    return {"matrix": t.T.ravel().tolist(), "log": log, "teeth": [{"label": k + 1, "width": float(b - a_)} for k, (a_, b) in enumerate(zip(cuts[:-1], cuts[1:]))],
            "watertight": a["watertight"], "pieces": a["components"], "volume": a["volume"], "wall": typical,
            "inside": float(area[labels == INNER].sum() / area.sum())}, arr


def _weighted_median(x, w):
    k = np.argsort(x)
    c = np.cumsum(w[k])
    return float(x[k][np.searchsorted(c, c[-1] / 2)])


@op("shell_thicker")
def shell_thicker(ctx, meta, arrays):
    """Grow the outside of a shell by `by` mm. The side that faces the teeth does not move."""
    _, m, v, f = objects(meta, arrays)[0]
    by = float(meta.get("params", {}).get("by", 0.3))
    if not 0.02 <= by <= 2:
        raise GeometryError("The outside can grow by 0.02 to 2 mm.")
    labels = _labels(arrays, v)
    if labels is None:
        raise GeometryError("The side that faces the teeth is not known on this shell.")
    w = solid.apply_matrix(m, v).astype(np.float64)
    try:
        q, left = ownshell.thicker(w, f, labels, by, progress=lambda x, t="": ctx.progress(0.05 + 0.8 * x, t))
    except ownshell.OwnShellError as e:
        raise GeometryError(str(e)) from None
    if left:
        raise GeometryError("The outside folds over itself when it grows this much. Try less, or smooth the grooves first.")
    ctx.progress(0.9, "Measuring the wall")
    out, area = labels == 0, fitting.vertex_area(q, f)
    wall = _weighted_median(fitting.wall_thickness(q, f, labels)[out], area[out])
    arr = mesh_arrays([(solid.apply_matrix(np.linalg.inv(m), q), f)])
    arr["v0"] = np.asarray(arr["v0"]).copy()
    still = np.repeat(labels == INNER, 3)                                 # not even a rounding error on the inside
    arr["v0"].reshape(-1)[still] = np.asarray(v, np.float32).reshape(-1)[still]
    arr["labels0"] = labels.astype(np.uint8)
    return {"wall": wall, "volume": topology.analyze(q, f)["volume"]}, arr
