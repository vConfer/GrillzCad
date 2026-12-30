"""
Project files on this computer. One project = one .gcad file (see protocol.py).

Default folder: <home>/GrandCouerCAD/projects, or set GCAD_DATA_DIR.
"""
import os
import re
import time
from pathlib import Path

from backend import protocol

AUTOSAVE = "autosave"
_NAME = re.compile(r"[\w][\w .()\-]{0,79}", re.UNICODE)
_RESERVED = {"con", "prn", "aux", "nul", *(f"com{i}" for i in range(1, 10)), *(f"lpt{i}" for i in range(1, 10))}


class ProjectError(ValueError):
    pass


def check_name(name: str) -> str:
    name = name.strip()
    if (not _NAME.fullmatch(name) or name.endswith(".")
            or name.split(".")[0].strip().lower() in _RESERVED):
        raise ProjectError("Use letters, numbers, spaces, dots, dashes and brackets (up to 80 characters).")
    return name


class ProjectStore:
    def __init__(self, root: Path | None = None):
        self.root = Path(root or os.environ.get("GCAD_DATA_DIR") or Path.home() / "GrandCouerCAD")
        self.projects = self.root / "projects"
        self.projects.mkdir(parents=True, exist_ok=True)

    def _path(self, name):
        return self.projects / f"{check_name(name)}.gcad"

    @property
    def autosave_path(self):
        return self.root / f"{AUTOSAVE}.gcad"

    def _write(self, path: Path, data: bytes):
        protocol.unpack(data)  # refuse to store a file that could not be opened again
        tmp = path.with_name(path.name + ".tmp")
        with open(tmp, "wb") as f:
            f.write(data)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, path)  # atomic: a crash leaves the old version intact

    def list(self):
        out = [{"name": p.stem, "modified": p.stat().st_mtime, "bytes": p.stat().st_size}
               for p in self.projects.glob("*.gcad")]
        return sorted(out, key=lambda p: -p["modified"])

    def exists(self, name):
        return self._path(name).exists()

    def save(self, name, data):
        self._write(self._path(name), data)

    def load(self, name) -> bytes:
        return self._path(name).read_bytes()

    def delete(self, name):
        self._path(name).unlink()

    # ---- crash recovery ----------------------------------------------
    def save_autosave(self, data):
        self._write(self.autosave_path, data)

    def autosave_info(self):
        p = self.autosave_path
        if not p.exists():
            return None
        try:
            meta, _ = protocol.unpack(p.read_bytes())
        except protocol.ProtocolError:
            return None
        return {"project": meta.get("name"), "objects": len(meta.get("objects", [])),
                "modified": p.stat().st_mtime, "age_s": time.time() - p.stat().st_mtime}

    def clear_autosave(self):
        self.autosave_path.unlink(missing_ok=True)
