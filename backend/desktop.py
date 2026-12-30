"""
Grand Couer CAD as a desktop program: starts the local server and shows the interface in a window of
its own. The window is drawn by Microsoft Edge, which is part of Windows, or by Chrome. Closing the
window ends the program.
"""
import json
import multiprocessing
import os
import shutil
import socket
import subprocess
import sys
import threading
import time
import urllib.request
import webbrowser
from pathlib import Path

PORT = 8787                 # always the same if it is free, so that the browser finds its saved settings again
NAME = "Grand Couer CAD"


def private_folder():
    base = os.environ.get("LOCALAPPDATA") or os.environ.get("XDG_STATE_HOME") or Path.home() / ".local" / "state"
    p = Path(base) / "GrandCouerCAD"
    p.mkdir(parents=True, exist_ok=True)
    return p


def find_browser():
    """Path of a browser that can show a page as a program window, or None."""
    for var in ("PROGRAMFILES(X86)", "PROGRAMFILES", "LOCALAPPDATA"):
        for rel in (r"Microsoft\Edge\Application\msedge.exe", r"Google\Chrome\Application\chrome.exe"):
            p = Path(os.environ.get(var, "")) / rel
            if os.environ.get(var) and p.exists():
                return str(p)
    for n in ("msedge", "microsoft-edge", "google-chrome", "chromium", "chromium-browser"):
        if shutil.which(n):
            return shutil.which(n)
    return None


def open_window(url, folder):
    """Start the window. Returns its process, or None when only the ordinary browser is there."""
    browser = os.environ.get("GCAD_BROWSER") or find_browser()
    if not browser:
        webbrowser.open(url)
        return None
    return subprocess.Popen([browser, f"--app={url}", f"--user-data-dir={folder / 'window'}", "--no-first-run", "--no-default-browser-check",
                             "--disable-background-mode", "--window-size=1500,950", *os.environ.get("GCAD_BROWSER_ARGS", "").split()])


def running_at(port):
    """True when this program already answers at the port."""
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/health", timeout=2) as r:
            return json.load(r).get("app") == NAME
    except (OSError, ValueError):
        return False


def take_port():
    for port in (PORT, 0):
        s = socket.socket()
        try:
            s.bind(("127.0.0.1", port))
            return s
        except OSError:
            s.close()
    raise OSError("No free port")


class Watch:
    """Says when the program can end: every page is closed, and for long enough that it was not just reloaded."""
    def __init__(self, grace=6.0, first=90.0, frozen=600.0, clock=time.monotonic):
        self.grace, self.first, self.frozen, self.clock = grace, first, frozen, clock
        self.pages, self.seen, self.since = 0, False, clock()

    def change(self, by):
        self.pages += by
        self.seen |= by > 0
        self.since = self.clock()

    def finished(self, window_open=False):
        if self.pages:
            return False
        alone = self.clock() - self.since
        if not self.seen:
            return alone > self.first and not window_open
        # a window that is still there may only be asleep
        return alone > (self.frozen if window_open else self.grace)


def main():
    multiprocessing.freeze_support()            # job workers are started from the same exe
    folder = private_folder()
    if sys.stdout is None or getattr(sys, "frozen", False):
        sys.stdout = sys.stderr = open(folder / "log.txt", "w", encoding="utf-8", buffering=1)
    if running_at(PORT):                        # a second start shows another window of the running program
        open_window(f"http://127.0.0.1:{PORT}/", folder)
        return
    import uvicorn
    from backend.main import create_app

    sock, watch = take_port(), Watch()
    url = f"http://127.0.0.1:{sock.getsockname()[1]}/"
    server = uvicorn.Server(uvicorn.Config(create_app(watch=watch), log_level="warning", timeout_graceful_shutdown=2))
    print(f"{NAME} at {url}")

    def control():
        while not server.started:
            time.sleep(0.05)
        window = open_window(url, folder)
        print(f"Window process {window.pid if window else 0}")
        while not (watch.seen or watch.finished()):
            time.sleep(0.1)
        print("The window is open" if watch.seen else "No window opened")
        while not watch.finished(window is not None and window.poll() is None):
            time.sleep(0.5)
        print("The window was closed")
        server.should_exit = True
    threading.Thread(target=control, daemon=True).start()
    server.run(sockets=[sock])


if __name__ == "__main__":
    main()
