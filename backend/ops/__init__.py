"""
Geometry operations callable from the frontend.

To add a tool: write a function in a module in this package, decorate it with
@op("name"), and list the module in MODULES. The function receives a JobContext
(progress), a meta dict and named arrays, and returns (meta, arrays).

Objects travel as arrays v0, f0, v1, f1, ... with meta["objects"][i] holding the
name and the 4x4 world matrix (column-major, as in three.js).

An object can carry labels{i}: one byte per vertex that marks teeth on a scan or
the inner surface of a grill. When an operation returns new meshes without labels,
they are carried over from the first object by position.
"""
import importlib

import numpy as np

MODULES = ("files", "mesh_tools", "booleans", "shapes", "dental", "offsets", "fitting", "jewelry", "designs", "manufacturing", "ownshell")
_REGISTRY = {}


class GeometryError(ValueError):
    """An error to show to the user. `hint` names a fix the interface can offer."""

    def __init__(self, message, hint=None, object_index=None):
        super().__init__(message)
        self.hint, self.object_index = hint, object_index


def op(name):
    def register(fn):
        _REGISTRY[name] = fn
        return fn
    return register


def objects(meta, arrays):
    """List of (name, matrix 4x4, vertices, faces) after basic validation."""
    out = []
    for i, o in enumerate(meta.get("objects", [])):
        v, f = arrays[f"v{i}"], arrays[f"f{i}"].astype(np.int64)
        name = str(o.get("name") or f"Object {i + 1}")
        if not len(f):
            raise GeometryError(f"'{name}' has no triangles.")
        if f.max() >= len(v) or not np.isfinite(v).all():
            raise GeometryError(f"'{name}' contains invalid data.")
        out.append((name, np.asarray(o.get("matrix", np.eye(4).T.ravel()), float).reshape(4, 4).T, v, f))
    if not out:
        raise GeometryError("Select an object first.")
    return out


def mesh_arrays(meshes):
    """[(v, f), ...] -> {"v0": ..., "f0": ...}"""
    out = {}
    for i, (v, f) in enumerate(meshes):
        out[f"v{i}"] = np.asarray(v, np.float32)
        out[f"f{i}"] = np.asarray(f, np.uint32)
    return out


def run_op(name, ctx, meta, arrays):
    if name not in _REGISTRY:
        raise GeometryError(f"Unknown operation '{name}'")
    meta_out, out = _REGISTRY[name](ctx, meta, arrays)
    lab = arrays.get("labels0")
    if lab is not None and lab.any() and "v0" in out:
        for k in [k[1:] for k in out if k[0] == "v" and k[1:].isdigit()]:
            if f"labels{k}" not in out:
                new = carry_labels(arrays["v0"], arrays["f0"], lab, out[f"v{k}"])
                if new.any():
                    out[f"labels{k}"] = new
    return meta_out, out


def carry_labels(v, f, labels, new_v):
    """Labels for new vertices from the closest old vertex; surfaces that moved away get none."""
    from scipy.spatial import cKDTree
    f = f.astype(np.int64)
    edge = np.linalg.norm(v[f] - v[np.roll(f, -1, axis=1)], axis=2)
    reach = np.zeros(len(v))
    np.maximum.at(reach, f.ravel(), np.maximum(edge, np.roll(edge, 1, axis=1)).ravel())
    d, k = cKDTree(v).query(new_v, workers=-1)
    return np.where(d <= np.minimum(reach[k], 0.6), labels[k], 0).astype(np.uint8)


for _m in MODULES:
    importlib.import_module(f"backend.ops.{_m}")
OP_NAMES = sorted(_REGISTRY)
