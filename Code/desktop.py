"""Native desktop shell for OM PDF Reader (Windows)."""
from __future__ import annotations

import ctypes
import hashlib
import importlib
import os
import socket
import subprocess
import sys
import threading
import time
import urllib.request
import uuid
import webbrowser
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
HOST, PORT = "127.0.0.1", 8765
TITLE = "OM PDF Reader"

# Installed builds run from a PyInstaller bundle: the code sits in a read-only _internal folder,
# so the icon comes from the bundle and mutable state goes to the user's local app data.
FROZEN = bool(getattr(sys, "frozen", False))
BUNDLE_DIR = Path(getattr(sys, "_MEIPASS", HERE))


def _state_dir() -> Path:
    base = os.environ.get("LOCALAPPDATA") or os.environ.get("XDG_DATA_HOME") or str(Path.home())
    return Path(base) / "OM PDF Reader"


ICON = (BUNDLE_DIR / "Code" / "om-reader.ico") if FROZEN else HERE / "om-reader.ico"
# Persistent WebView2 profile: keeps localStorage (annotation colors, theme, sidebar width,
# last page, chat model...) between runs. Kept out of Data/ so moving/backing up Data never
# touches files that WebView2 holds open.
PROFILE_DIR = (_state_dir() / "webview-profile") if FROZEN else HERE / "webview-profile"
LOG_FILE = (_state_dir() / "desktop.log") if FROZEN else HERE / "desktop.log"
_ICON_HANDLES = []
_ACTIVITY = {"last": time.time()}


def show_error(message: str) -> None:
    try:
        ctypes.windll.user32.MessageBoxW(None, message, TITLE, 0x10)
    except Exception:
        print(message, file=sys.stderr)


def show_info(message: str) -> None:
    try:
        ctypes.windll.user32.MessageBoxW(None, message, TITLE, 0x40)
    except Exception:
        print(message, file=sys.stderr)


def log(message: str) -> None:
    """Tiny diagnostic log (pythonw has no console). Truncated when it grows large."""
    try:
        LOG_FILE.parent.mkdir(parents=True, exist_ok=True)
        if LOG_FILE.is_file() and LOG_FILE.stat().st_size > 200_000:
            LOG_FILE.unlink()
        with LOG_FILE.open("a", encoding="utf-8") as fh:
            fh.write(f"{time.strftime('%Y-%m-%d %H:%M:%S')} [{os.getpid()}] {message}\n")
    except Exception:
        pass


# The taskbar identity includes a short hash of this folder's path. A pinned button that was made
# earlier from another location / an older or broken build (target missing -> blank "paper" icon,
# click does nothing) can then never capture this window: moving the folder simply creates a new,
# clean identity, and the next "Pin to taskbar" pins the right path and icon.
APP_ID = "OM.Reader.Desktop." + hashlib.sha1(str(HERE).lower().encode("utf-8", "ignore")).hexdigest()[:10]

# System.AppUserModel.* property keys (propkey.h). All four relaunch-related
# values plus the ID must be set together for "Pin to taskbar" to work properly.
_APPUSERMODEL_FMTID = "9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3"
_PID_RELAUNCH_COMMAND = 2
_PID_RELAUNCH_ICON = 3
_PID_RELAUNCH_NAME = 4
_PID_ID = 5


class _GUID(ctypes.Structure):
    _fields_ = [("Data1", ctypes.c_uint32), ("Data2", ctypes.c_uint16),
                ("Data3", ctypes.c_uint16), ("Data4", ctypes.c_ubyte * 8)]

    @classmethod
    def parse(cls, text: str) -> "_GUID":
        u = uuid.UUID(text)
        return cls(u.time_low, u.time_mid, u.time_hi_version, (ctypes.c_ubyte * 8)(*u.bytes[8:]))


class _PROPERTYKEY(ctypes.Structure):
    _fields_ = [("fmtid", _GUID), ("pid", ctypes.c_uint32)]


class _PROPVARIANT(ctypes.Structure):
    # 24 bytes on 64-bit Windows, 16 on 32-bit: header + one pointer-sized value + padding.
    _fields_ = [("vt", ctypes.c_ushort), ("r1", ctypes.c_ushort), ("r2", ctypes.c_ushort),
                ("r3", ctypes.c_ushort), ("value", ctypes.c_void_p), ("extra", ctypes.c_void_p)]


def set_windows_app_identity() -> None:
    """Process-wide AppUserModelID; must run before any window is created."""
    if os.name == "nt":
        try:
            ctypes.windll.shell32.SetCurrentProcessExplicitAppUserModelID(APP_ID)
        except Exception:
            pass


def relaunch_command() -> str:
    """Command Windows runs when the pinned taskbar button is clicked (no console, no editor)."""
    if FROZEN:
        return f'"{Path(sys.executable).resolve()}"'
    exe = Path(sys.executable)
    pythonw = exe.with_name("pythonw.exe")
    if pythonw.is_file():
        exe = pythonw
    return f'"{exe}" "{Path(__file__).resolve()}"'


def set_taskbar_identity(hwnd: int) -> bool:
    """Give the window its own taskbar identity so 'Pin to taskbar' pins OM PDF Reader,
    with the OM icon and a relaunch command, instead of pinning python(w).exe."""
    if os.name != "nt" or not hwnd:
        return False
    from ctypes import wintypes
    shell32, ole32 = ctypes.windll.shell32, ctypes.windll.ole32
    ole32.CoTaskMemAlloc.restype = ctypes.c_void_p
    ole32.CoTaskMemAlloc.argtypes = [ctypes.c_size_t]
    ole32.PropVariantClear.argtypes = [ctypes.POINTER(_PROPVARIANT)]
    shell32.SHGetPropertyStoreForWindow.restype = ctypes.c_long
    shell32.SHGetPropertyStoreForWindow.argtypes = [wintypes.HWND, ctypes.POINTER(_GUID),
                                                    ctypes.POINTER(ctypes.c_void_p)]
    iid_property_store = _GUID.parse("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99")
    store = ctypes.c_void_p()
    hr = shell32.SHGetPropertyStoreForWindow(hwnd, ctypes.byref(iid_property_store), ctypes.byref(store))
    if hr != 0 or not store:
        return False

    # IPropertyStore vtable: 2 = Release, 6 = SetValue, 7 = Commit.
    vtbl = ctypes.cast(store, ctypes.POINTER(ctypes.POINTER(ctypes.c_void_p))).contents
    set_value = ctypes.WINFUNCTYPE(ctypes.c_long, ctypes.c_void_p, ctypes.POINTER(_PROPERTYKEY),
                                   ctypes.POINTER(_PROPVARIANT))(vtbl[6])
    commit = ctypes.WINFUNCTYPE(ctypes.c_long, ctypes.c_void_p)(vtbl[7])
    release = ctypes.WINFUNCTYPE(ctypes.c_ulong, ctypes.c_void_p)(vtbl[2])

    values = [
        (_PID_ID, APP_ID),
        (_PID_RELAUNCH_COMMAND, relaunch_command()),
        (_PID_RELAUNCH_ICON, f"{ICON},0"),
        (_PID_RELAUNCH_NAME, TITLE),
    ]
    ok = True
    try:
        for pid, text in values:
            key = _PROPERTYKEY(_GUID.parse(_APPUSERMODEL_FMTID), pid)
            buf = ctypes.create_unicode_buffer(text)
            size = ctypes.sizeof(buf)
            mem = ole32.CoTaskMemAlloc(size)
            if not mem:
                ok = False
                break
            ctypes.memmove(mem, buf, size)
            pv = _PROPVARIANT(31, 0, 0, 0, mem, None)  # VT_LPWSTR
            if set_value(store, ctypes.byref(key), ctypes.byref(pv)) != 0:
                ok = False
            ole32.PropVariantClear(ctypes.byref(pv))  # frees mem; the store keeps its own copy
        if ok:
            ok = commit(store) == 0
    finally:
        release(store)
    return ok


def find_main_window() -> int:
    """Top-level, visible, unowned window of this process (prefers the exact title)."""
    if os.name != "nt":
        return 0
    from ctypes import wintypes
    user32 = ctypes.windll.user32
    user32.GetWindowThreadProcessId.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.DWORD)]
    user32.IsWindowVisible.argtypes = [wintypes.HWND]
    user32.GetWindow.argtypes = [wintypes.HWND, wintypes.UINT]
    user32.GetWindow.restype = wintypes.HWND
    user32.GetWindowTextLengthW.argtypes = [wintypes.HWND]
    user32.GetWindowTextW.argtypes = [wintypes.HWND, wintypes.LPWSTR, ctypes.c_int]
    pid = os.getpid()
    found = []

    @ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)
    def visit(hwnd, _lparam):
        owner_pid = wintypes.DWORD()
        user32.GetWindowThreadProcessId(hwnd, ctypes.byref(owner_pid))
        if owner_pid.value != pid or not user32.IsWindowVisible(hwnd) or user32.GetWindow(hwnd, 4):  # GW_OWNER
            return True
        length = user32.GetWindowTextLengthW(hwnd)
        title = ctypes.create_unicode_buffer(length + 1)
        user32.GetWindowTextW(hwnd, title, length + 1)
        found.append((title.value == TITLE, int(hwnd or 0)))
        return True

    user32.EnumWindows(visit, 0)
    found.sort(reverse=True)  # exact title matches first
    return found[0][1] if found else 0


def apply_native_icon(hwnd: int) -> None:
    """Apply large and small ICO images to the native top-level app window."""
    if os.name != "nt" or not hwnd or not ICON.is_file():
        return
    from ctypes import wintypes
    user32 = ctypes.windll.user32
    user32.LoadImageW.restype = wintypes.HANDLE
    user32.LoadImageW.argtypes = [wintypes.HINSTANCE, wintypes.LPCWSTR, wintypes.UINT,
                                  ctypes.c_int, ctypes.c_int, wintypes.UINT]
    user32.SendMessageW.restype = wintypes.LPARAM
    user32.SendMessageW.argtypes = [wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM]
    IMAGE_ICON, LR_LOADFROMFILE = 1, 0x10
    WM_SETICON, ICON_SMALL, ICON_BIG = 0x80, 0, 1
    GCLP_HICON, GCLP_HICONSM = -14, -34
    # Load explicit native sizes from the multi-resolution ICO; retain handles for window lifetime.
    large = user32.LoadImageW(None, str(ICON), IMAGE_ICON, 256, 256, LR_LOADFROMFILE)
    small = user32.LoadImageW(None, str(ICON), IMAGE_ICON, 32, 32, LR_LOADFROMFILE)
    if large:
        user32.SendMessageW(hwnd, WM_SETICON, ICON_BIG, large)
    if small:
        user32.SendMessageW(hwnd, WM_SETICON, ICON_SMALL, small)
    try:
        if large:
            user32.SetClassLongPtrW(hwnd, GCLP_HICON, large)
        if small:
            user32.SetClassLongPtrW(hwnd, GCLP_HICONSM, small)
    except AttributeError:
        if large:
            user32.SetClassLongW(hwnd, GCLP_HICON, large)
        if small:
            user32.SetClassLongW(hwnd, GCLP_HICONSM, small)
    # Keep native icon handles alive while the window is open.
    _ICON_HANDLES[:] = [h for h in (large, small) if h]


def port_free() -> bool:
    """True if we can bind our port right now (asks the OS; a connect test can be fooled by a
    server that is shutting down). Without SO_REUSEADDR, Windows refuses while anything listens."""
    probe = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    try:
        if os.name != "nt":
            probe.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        probe.bind((HOST, PORT))
        return True
    except OSError:
        return False
    finally:
        probe.close()


def server_alive() -> bool:
    """True only if a server on our port actually answers an HTTP request.
    A process that is still shutting down may keep accepting connections without serving them."""
    try:
        with urllib.request.urlopen(f"http://{HOST}:{PORT}/", timeout=3) as response:
            return response.status == 200
    except Exception:
        return False


def wait_until(condition, timeout: float, interval: float = 0.25) -> bool:
    deadline = time.time() + timeout
    while time.time() < deadline:
        if condition():
            return True
        time.sleep(interval)
    return condition()


def focus_existing_window() -> bool:
    """Bring an already-open OM PDF Reader window to the front (single-window behaviour)."""
    if os.name != "nt":
        return False
    try:
        from ctypes import wintypes
        user32 = ctypes.windll.user32
        user32.FindWindowW.restype = wintypes.HWND
        user32.FindWindowW.argtypes = [wintypes.LPCWSTR, wintypes.LPCWSTR]
        user32.IsIconic.argtypes = [wintypes.HWND]
        user32.ShowWindow.argtypes = [wintypes.HWND, ctypes.c_int]
        user32.SetForegroundWindow.argtypes = [wintypes.HWND]
        hwnd = user32.FindWindowW(None, TITLE)
        if not hwnd:
            return False
        if user32.IsIconic(hwnd):
            user32.ShowWindow(hwnd, 9)  # SW_RESTORE
        user32.SetForegroundWindow(hwnd)
        return True
    except Exception:
        return False


def start_server():
    """Start the Flask service on a server object we can shut down cleanly (frees the port at once)."""
    from app import create_app
    from werkzeug.serving import make_server
    app = create_app()
    _ACTIVITY["last"] = time.time()

    @app.before_request
    def note_activity():
        _ACTIVITY["last"] = time.time()

    server = make_server(HOST, PORT, app, threaded=True)
    threading.Thread(target=server.serve_forever, name="OMReader-Flask", daemon=True).start()
    return server


def load_webview():
    """Import pywebview, repairing a broken install once.

    Returns (module, error). The window backend needs pythonnet on Windows; a venv built before
    it was listed in requirements.txt, or one whose pythonnet has no wheel for that Python, leaves
    `import webview` raising ImportError even though the app itself is fine.
    """
    try:
        return importlib.import_module("webview"), ""
    except Exception as exc:
        first_error = f"{type(exc).__name__}: {exc}".strip()
        log(f"webview import failed: {first_error}")
    if FROZEN:
        return None, first_error
    if repair_webview():
        try:
            importlib.invalidate_caches()
            module = importlib.import_module("webview")
            log("webview import repaired")
            return module, ""
        except Exception as exc:
            log(f"webview still failing after repair: {type(exc).__name__}: {exc}")
            return None, f"{type(exc).__name__}: {exc}"
    return None, first_error


def repair_webview() -> bool:
    """Install the window backend into the interpreter that is running this launcher."""
    packages = ["pywebview>=5.4"]
    if os.name == "nt":
        packages.append("pythonnet>=3.0.3")
    command = [sys.executable, "-m", "pip", "install", "--upgrade", "--disable-pip-version-check", *packages]
    flags = 0x08000000 if os.name == "nt" else 0  # CREATE_NO_WINDOW: pythonw has no console
    try:
        done = subprocess.run(command, capture_output=True, text=True, timeout=900, creationflags=flags)
    except Exception as exc:
        log(f"pip repair failed to run: {exc!r}")
        return False
    log(f"pip repair exit {done.returncode}: {(done.stderr or done.stdout or '').strip()[-800:]}")
    return done.returncode == 0


def serve_in_browser(webview_error: str) -> int:
    """Degraded mode: the native window is unavailable, so serve the same app in the default
    browser instead of leaving the user with a dialog and no reader."""
    url = f"http://{HOST}:{PORT}"
    log("serving in default browser (no desktop window)")
    try:
        webbrowser.open(url)
    except Exception as exc:
        show_error(f"OM PDF Reader is running at {url}.\n\nOpen that address in a browser.\n\n({exc})")
    else:
        detail = f"\n\nDetails: {webview_error}" if webview_error else ""
        show_info("The desktop window could not start, so OM PDF Reader opened in your browser."
                  f"{detail}\n\nEverything works the same there. Reinstalling the app from the "
                  "official installer restores the desktop window.")
    # Keep the service alive while it is in use; exit after a long idle stretch so no orphan
    # process is left behind on the user's machine.
    idle_limit, started = 30 * 60, time.time()
    while True:
        time.sleep(5)
        if time.time() - started > 60 and time.time() - _ACTIVITY["last"] > idle_limit:
            log("browser mode idle timeout - closing")
            return 0


def stop_server(server) -> None:
    if server is None:
        return
    try:
        server.shutdown()
        server.server_close()
        log("local service stopped, port released")
    except Exception as exc:
        log(f"server shutdown problem: {exc!r}")


def main() -> int:
    set_windows_app_identity()
    log("starting")
    try:
        from storage import get_data_dir
        get_data_dir()  # fail clearly if the configured external drive is unavailable
    except Exception as exc:
        show_error(f"The configured data folder is unavailable.\n\n{exc}")
        return 1

    server = None
    if not port_free():
        if server_alive():
            # A reader is already running: just show its window instead of opening a second one
            # (a second window would die together with the first one's server).
            if focus_existing_window():
                log("reader already open - focused existing window")
                return 0
            log("reader service already running but no window found - attaching a window to it")
        else:
            # The previous run is still shutting down: it accepts connections but no longer serves.
            log("port busy but not serving (previous run closing) - waiting for it to release")
            if not wait_until(port_free, timeout=20):
                show_error("OM PDF Reader's local port (8765) is still held by a previous run or another program.\n\n"
                           "Wait a few seconds and try again, or restart the computer if it persists.")
                return 1

    if port_free():
        try:
            server = start_server()
        except Exception as exc:
            log(f"service start failed: {exc!r}")
            show_error(f"OM PDF Reader could not start its local service.\n\n{exc}")
            return 1
        if not wait_until(server_alive, timeout=50):
            stop_server(server)
            show_error("OM PDF Reader's local service did not start on port 8765.")
            return 1
        log("local service ready")

    webview, webview_error = load_webview()
    if webview is None:
        log(f"desktop window unavailable ({webview_error}) - using browser mode")
        try:
            return serve_in_browser(webview_error)
        finally:
            stop_server(server)

    window = webview.create_window(TITLE, f"http://{HOST}:{PORT}", width=1440, height=920, min_size=(900, 600), text_select=True)
    def on_shown(*_args):
        # Runs after WebView2 creates its HWND, off the GUI thread so the window never blocks.
        def apply_later():
            ole32 = ctypes.windll.ole32 if os.name == "nt" else None
            com_ready = bool(ole32) and ole32.CoInitializeEx(None, 2) in (0, 1)
            try:
                identity_done, icon_passes = False, 0
                for _ in range(80):  # give up after ~20 s
                    hwnd = find_main_window()
                    if hwnd:
                        if not identity_done:
                            identity_done = set_taskbar_identity(hwnd)
                        apply_native_icon(hwnd)
                        icon_passes += 1
                        if identity_done and icon_passes >= 12:
                            break
                    time.sleep(0.25)
            finally:
                if com_ready:
                    ole32.CoUninitialize()
        threading.Thread(target=apply_later, name="OMReader-Icon", daemon=True).start()
    try:
        window.events.shown += on_shown
    except Exception:
        pass
    try:
        PROFILE_DIR.mkdir(parents=True, exist_ok=True)
        # private_mode=False + storage_path: browser storage survives closing the app.
        webview.start(debug=False, private_mode=False, storage_path=str(PROFILE_DIR))
    except Exception as exc:
        # Usually the Microsoft Edge WebView2 Runtime is missing on this machine.
        log(f"window failed: {exc!r}")
        return serve_in_browser(f"{type(exc).__name__}: {exc}")
    finally:
        # Release the port immediately so the next launch never sees a half-dead server.
        stop_server(server)
    log("closed normally")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
