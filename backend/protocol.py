"""
The binary container shared by the frontend and backend (also the .gcad file format).

    bytes 0-3    b"GCAD"
    bytes 4-7    uint32 LE, length of the JSON header
    header       {"meta": {...}, "arrays": [{"name","dtype","shape","offset"}]}
    padding      zeros up to a multiple of 8
    data         raw little-endian arrays; offsets are relative to the data start
                 and are multiples of 8

Meshes travel as raw float32/uint32 arrays, so a 1.2 M triangle scan is ~22 MB
and needs no text parsing. There is nothing executable in the format.
The TypeScript twin is frontend/src/core/protocol.ts.
"""
import json
import struct

import numpy as np

MAGIC = b"GCAD"
DTYPES = {"f4": "<f4", "f8": "<f8", "u4": "<u4", "i4": "<i4", "u1": "|u1"}


class ProtocolError(ValueError):
    pass


def _pad(n):
    return (-n) % 8


def pack(meta: dict, arrays: dict[str, np.ndarray] | None = None) -> bytes:
    entries, chunks, offset = [], [], 0
    for name, arr in (arrays or {}).items():
        arr = np.asarray(arr)
        code = arr.dtype.str[1:]
        if code not in DTYPES:
            raise ProtocolError(f"Array '{name}' has unsupported type {arr.dtype}")
        raw = arr.astype(DTYPES[code], copy=False).tobytes()
        entries.append({"name": name, "dtype": code, "shape": list(arr.shape), "offset": offset})
        chunks += [raw, b"\0" * _pad(len(raw))]
        offset += len(raw) + _pad(len(raw))
    header = json.dumps({"meta": meta, "arrays": entries}, separators=(",", ":")).encode()
    return b"".join([MAGIC, struct.pack("<I", len(header)), header, b"\0" * _pad(8 + len(header)), *chunks])


def unpack(data) -> tuple[dict, dict[str, np.ndarray]]:
    if len(data) < 8 or bytes(data[:4]) != MAGIC:
        raise ProtocolError("Not a Grand Couer CAD data block")
    (hlen,) = struct.unpack("<I", data[4:8])
    start = 8 + hlen
    start += _pad(start)
    try:
        header = json.loads(bytes(data[8:8 + hlen]))
        arrays = {}
        for e in header["arrays"]:
            count = int(np.prod(e["shape"], dtype=np.int64))
            arrays[e["name"]] = np.frombuffer(
                data, DTYPES[e["dtype"]], count=count, offset=start + e["offset"]).reshape(e["shape"])
        return header["meta"], arrays
    except (KeyError, TypeError, ValueError) as e:
        raise ProtocolError(f"Damaged data block: {e}") from None
