# PyInstaller recipe. From the project folder, after building the interface:
#   python -m PyInstaller packaging/GrandCouerCAD.spec --noconfirm
from pathlib import Path

from PyInstaller.utils.hooks import collect_submodules

root = Path(SPECPATH).parent
a = Analysis(
    [str(root / "packaging" / "start.py")], pathex=[str(root)],
    datas=[(str(root / "frontend" / "dist"), "frontend/dist"), (str(root / "backend" / "assets"), "backend/assets")],
    # the operations are imported by name when they are needed
    hiddenimports=[m for m in collect_submodules("backend") if ".tests" not in m],
    excludes=["tkinter", "matplotlib", "pytest", "IPython", "backend.tests"],
)
exe = EXE(PYZ(a.pure), a.scripts, [], exclude_binaries=True, name="GrandCouerCAD", console=False, icon=str(root / "packaging" / "icon.ico"))
COLLECT(exe, a.binaries, a.datas, name="GrandCouerCAD")
