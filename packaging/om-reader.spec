# -*- mode: python ; coding: utf-8 -*-
"""PyInstaller build for OM PDF Reader (one folder, wrapped by om-reader.iss).

    pyinstaller packaging/om-reader.spec --noconfirm

Output: dist/OM PDF Reader/OM PDF Reader.exe
The bundle carries the Flask app, its plugins, the research hub and the built React assets, so an
installed copy needs no Python, pip or virtualenv on the user's machine.
"""
from pathlib import Path

ROOT = Path(SPECPATH).resolve().parent
CODE = ROOT / "Code"
PLUGINS = ["annotations", "crops", "gemini", "notebook", "pomodoro", "stats"]

datas = [
    (str(CODE / "static"), "Code/static"),
    (str(CODE / "om-reader.ico"), "Code"),
    (str(ROOT / "VERSION"), "."),
]
# plugins/__init__.py discovers modules by scanning its own folder on disk, so the sources
# have to ship as data as well as being frozen in the archive.
datas += [(str(path), "plugins") for path in sorted((CODE / "plugins").glob("*.py"))]

hiddenimports = (
    [f"plugins.{name}" for name in PLUGINS]
    + [
        "research",
        "research.db",
        "research.service",
        "research.seed",
        "werkzeug.serving",
        # pywebview's Windows backend; absent on other platforms, where the launcher falls
        # back to the default browser instead.
        "webview.platforms.winforms",
        "webview.platforms.edgechromium",
        "clr",
        "clr_loader",
    ]
)

a = Analysis(
    [str(CODE / "desktop.py")],
    pathex=[str(CODE)],
    binaries=[],
    datas=datas,
    hiddenimports=hiddenimports,
    hookspath=[],
    hooksconfig={},
    runtime_hooks=[],
    excludes=["tkinter", "unittest", "pydoc", "pytest", "matplotlib", "numpy", "pandas"],
    noarchive=False,
)
pyz = PYZ(a.pure)

exe = EXE(
    pyz,
    a.scripts,
    [],
    exclude_binaries=True,
    name="OM PDF Reader",
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=False,
    console=False,
    disable_windowed_traceback=False,
    icon=str(CODE / "om-reader.ico"),
)

coll = COLLECT(
    exe,
    a.binaries,
    a.datas,
    strip=False,
    upx=False,
    name="OM PDF Reader",
)
