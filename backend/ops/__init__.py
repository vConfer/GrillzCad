"""
Geometry operations callable from the frontend.

To add a tool: write a function in a module in this package, decorate it with
@op("name"), and list the module in MODULES. The function receives a JobContext
(progress), a meta dict and named arrays, and returns (meta, arrays).

Objects travel as arrays v0, f0, v1, f1, ... with meta["objects"][i] holding the
name and the 4x4 world matrix (column-major, as in three.js).
"""
import importlib

import numpy as np

MODULES = ("files", "mesh_tools", "booleans", "shapes")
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
    return _REGISTRY[name](ctx, meta, arrays)


for _m in MODULES:
    importlib.import_module(f"backend.ops.{_m}")
OP_NAMES = sorted(_REGISTRY)
