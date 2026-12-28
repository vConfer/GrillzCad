"""Fonts for the text tool: a few that come with the app, the user's own, and those installed on this computer."""
import os
import re
import sys
from pathlib import Path

BUNDLED = Path(__file__).resolve().parent / "assets" / "fonts"
KINDS = (".ttf", ".otf", ".ttc")


class FontError(ValueError):
    pass


def system_folders():
    if sys.platform == "win32":
        found = [Path(os.environ.get("WINDIR", r"C:\Windows")) / "Fonts"]
        if os.environ.get("LOCALAPPDATA"):
            found.append(Path(os.environ["LOCALAPPDATA"]) / "Microsoft" / "Windows" / "Fonts")
        return found
    if sys.platform == "darwin":
        return [Path("/System/Library/Fonts"), Path("/Library/Fonts"), Path.home() / "Library" / "Fonts"]
    return [Path("/usr/share/fonts"), Path("/usr/local/share/fonts"), Path.home() / ".local" / "share" / "fonts"]


def font_name(path):
    from fontTools.ttLib import TTFont
    f = TTFont(path, fontNumber=0, lazy=True)
    try:
        if not (f.getBestCmap() or {}).get(ord("A")) or not ({"glyf", "CFF ", "CFF2"} & set(f.keys())):
            return None
        n = f["name"]
        family, style = n.getBestFamilyName() or Path(path).stem, n.getBestSubFamilyName() or ""
        return family if style in ("", "Regular") else f"{family} {style}"
    finally:
        f.close()


class FontStore:
    """Fonts are named by where they come from and their file name, such as bundled:Anton.ttf."""

    def __init__(self, root):
        self.own = Path(root) / "fonts"
        self._system = None

    def _folder(self, kind):
        return {"bundled": [BUNDLED], "own": [self.own]}.get(kind) or system_folders()

    def _scan(self, kind):
        out = []
        for folder in self._folder(kind):
            if not folder.is_dir():
                continue
            for p in sorted(folder.rglob("*") if kind == "system" and sys.platform != "win32" else folder.iterdir()):
                if p.suffix.lower() in KINDS and p.is_file():
                    try:
                        name = font_name(p)
                    except Exception:            # damaged or unusual files are left out
                        continue
                    if name:
                        out.append({"id": f"{kind}:{p.name}", "name": name, "source": kind})
        return sorted(out, key=lambda x: x["name"].lower())

    def list(self):
        if self._system is None:
            self._system = self._scan("system")
        return self._scan("bundled") + self._scan("own") + self._system

    def path(self, font_id):
        kind, _, name = str(font_id).partition(":")
        if kind not in ("bundled", "own", "system") or not name or Path(name).name != name or "\\" in name:
            raise FontError("Choose a font first.")
        for folder in self._folder(kind):
            if (folder / name).is_file():
                return folder / name
            if kind == "system" and sys.platform != "win32" and folder.is_dir():
                hit = next((p for p in folder.rglob(name) if p.is_file()), None)
                if hit:
                    return hit
        raise FontError(f"The font file '{name}' is not on this computer. Choose another font.")

    def add(self, name, data):
        name = re.sub(r"[^\w .()-]", "_", Path(name.replace("\\", "/")).name).strip(" .")
        if Path(name).suffix.lower() not in KINDS:
            raise FontError("Fonts must be .ttf, .otf or .ttc files.")
        self.own.mkdir(parents=True, exist_ok=True)
        p = self.own / name
        part = p.with_name(p.name + ".part")
        part.write_bytes(data)
        try:
            label = font_name(part)
        except Exception:
            label = None
        if not label:
            part.unlink()
            raise FontError(f"'{name}' is not a font with Latin letters that can be used here.")
        part.replace(p)
        return {"id": f"own:{name}", "name": label, "source": "own"}
