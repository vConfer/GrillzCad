"""Primitive shapes and the sample arch."""
from backend.geometry import samples, solid, topology
from backend.ops import GeometryError, mesh_arrays, op


@op("primitive")
def primitive(ctx, meta, arrays):
    p = meta.get("params", {})
    try:
        v, f = solid.from_solid(solid.primitive(p.get("kind"), p))
    except ValueError as e:
        raise GeometryError(str(e)) from None
    return {"report": topology.analyze(v, f)}, mesh_arrays([(v, f)])


@op("sample_arch")
def sample_arch(ctx, meta, arrays):
    ctx.progress(0.1, "Building the sample arch")
    v, f = solid.from_solid(samples.dental_arch())
    return {"report": topology.analyze(v, f)}, mesh_arrays([(v, f)])
