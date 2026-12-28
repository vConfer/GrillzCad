"""Reading and writing mesh files."""
import io

import numpy as np
import trimesh

IMPORT_FORMATS = ("stl", "obj", "ply", "glb", "gltf")
EXPORT_FORMATS = ("stl", "obj", "ply")


def read(data: bytes, ext: str):
    """List of (name, vertices, faces), exactly as stored in the file (no unit conversion)."""
    ext = ext.lower().lstrip(".")
    if ext not in IMPORT_FORMATS:
        raise ValueError(f"'.{ext}' files are not supported. Use {', '.join(IMPORT_FORMATS).upper()}.")
    kw = {"skip_materials": True} if ext == "obj" else {}
    try:
        loaded = trimesh.load(io.BytesIO(data), file_type=ext, process=False, **kw)
    except Exception as e:
        extra = (" A .gltf that refers to separate files cannot be read; export it as .glb instead."
                 if ext == "gltf" else "")
        raise ValueError(f"The file could not be read as {ext.upper()} ({e}).{extra}") from None
    if isinstance(loaded, trimesh.Scene):
        meshes = [(g.metadata.get("name") or f"Part {i + 1}", g) for i, g in enumerate(loaded.dump())
                  if isinstance(g, trimesh.Trimesh)]
    else:
        meshes = [("", loaded)] if isinstance(loaded, trimesh.Trimesh) else []
    out = [(n, np.asarray(m.vertices, np.float64), np.asarray(m.faces, np.int64)) for n, m in meshes if len(m.faces)]
    if not out:
        raise ValueError("The file contains no triangles.")
    for _, v, _ in out:
        if not np.isfinite(v).all():
            raise ValueError("The file contains invalid (infinite or missing) coordinates.")
    return out


def write(parts, fmt: str) -> bytes:
    """parts: list of (name, vertices, faces) in world millimetres."""
    if fmt not in EXPORT_FORMATS:
        raise ValueError(f"Cannot export '{fmt}'")
    if fmt == "obj":
        out, base = ["# Grand Couer CAD, units: millimetres\n"], 1
        for name, v, f in parts:
            out.append("o " + "_".join(name.split() or ["object"]) + "\n")
            buf = io.StringIO()
            np.savetxt(buf, v, fmt="v %.6f %.6f %.6f")
            np.savetxt(buf, f + base, fmt="f %d %d %d")
            out.append(buf.getvalue())
            base += len(v)
        return "".join(out).encode()
    offsets = np.cumsum([0] + [len(v) for _, v, _ in parts[:-1]])
    m = trimesh.Trimesh(np.concatenate([v for _, v, _ in parts]),
                        np.concatenate([f + o for (_, _, f), o in zip(parts, offsets)]), process=False)
    data = m.export(file_type=fmt)
    return data if isinstance(data, bytes) else data.encode()
