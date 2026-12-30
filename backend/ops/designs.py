"""Custom faces for the teeth of a grill."""
import numpy as np
from scipy.spatial import cKDTree

from backend.geometry import designs, jewelry, pave, solid, topology
from backend.geometry.charts import ChartError
from backend.ops import GeometryError, mesh_arrays, objects, op
from backend.ops.jewelry import _fine, _labels


class _Teeth:
    """Finds the front of every tooth on the metal as it is at the moment."""

    def __init__(self, matrix, scan_v, scan_labels):
        self.matrix, self.v, self.labels = matrix, scan_v, scan_labels
        ids = scan_labels > 0
        self.tree, self.own = cKDTree(scan_v[ids]), scan_labels[ids]
        teeth = np.unique(self.own)
        middle = np.array([scan_v[ids][self.own == t].mean(axis=0) for t in teeth])
        self.ways = dict(zip(teeth.tolist(), pave.outward(middle, scan_v=scan_v, scan_labels=scan_labels)))

    def __call__(self, v, f, labels, lean):
        return pave.tooth_fronts(solid.apply_matrix(self.matrix, v), f, labels, self.v, self.labels, lean)

    def near(self, world):
        return self.own[self.tree.query(world, workers=-1)[1]]

    def out(self, key):
        return self.ways[key]


def _spots(spots):
    """Without a scan: the even area around the place that was clicked on each tooth."""
    return lambda v, f, labels, lean: {k: pave.around(v, f, labels, q) for k, q in spots.items()}


@op("tooth_designs")
def tooth_designs(ctx, meta, arrays):
    """
    Give teeth of a grill their design. teeth: list of {key, ...design}; key is the label on the scan (second
    object), or any number together with `spot`, a point on the front of the tooth, when there is no scan.
    """
    objs = objects(meta, arrays)
    name, m, v, f = objs[0]
    labels = _labels(arrays, v)
    p = meta.get("params", {})
    try:
        teeth = {int(t["key"]): t for t in p.get("teeth", [])}
        spots = {int(t["key"]): np.asarray(t["spot"], float).reshape(3) for t in p.get("teeth", []) if t.get("spot") is not None}
    except (KeyError, TypeError, ValueError):
        raise GeometryError("The design is not valid.") from None
    if not teeth:
        raise GeometryError("Choose at least one tooth and a design for it.")
    a = topology.analyze(v, f)
    if not a["watertight"]:
        raise GeometryError(f"'{name}' is not a closed solid, so it cannot be cut. Repair it first.", "repair", 0)
    if len(objs) > 1:
        _, sm, sv, _ = objs[1]
        sl = _labels(arrays, sv, "labels1")
        if sl is None or not sl.any():
            raise GeometryError("The scan of this grill has no teeth marked any more.")
        where = _Teeth(m, solid.apply_matrix(sm, sv), sl)
    else:
        if len(spots) < len(teeth):
            raise GeometryError("Click on the front of each tooth to choose it.")
        v, f, labels = _fine(v, f, labels)
        where = _spots(spots)
    floor = float(np.clip(p.get("floor", 0.3), 0.05, 2))
    try:
        nv, nf, nl, report = designs.apply(v, f, labels, m, teeth, where, floor, ctx.progress)
    except (designs.DesignError, ChartError) as e:
        raise GeometryError(str(e)) from None
    except solid.NotSolid as e:
        raise GeometryError(str(e), "repair", 0) from None
    ctx.progress(0.95, "Checking the result")
    b = topology.analyze(nv, nf)
    out = mesh_arrays([(nv, nf)])
    if nl is not None:
        out["labels0"] = nl.astype(np.uint8)
    return {"teeth": [{"key": k, **r} for k, r in report.items()], "watertight": b["watertight"], "pieces": b["components"], "pieces_before": a["components"],
            "volume_before": a["volume"], "volume": b["volume"]}, out
