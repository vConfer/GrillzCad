"""The desktop program: start, one window, and the end when it is closed."""
import os
import subprocess
import sys
import time
import urllib.request

import pytest

from backend import desktop


def test_watch_waits_for_a_reload_and_ends_after_closing():
    now = [0.0]
    w = desktop.Watch(grace=6, first=90, clock=lambda: now[0])
    now[0] = 80
    assert not w.finished()
    w.change(1)
    now[0] = 500
    assert not w.finished()
    w.change(-1)
    now[0] = 503
    assert not w.finished()         # reloading
    w.change(1)
    w.change(-1)
    now[0] = 510
    assert w.finished() and not w.finished(window_open=True)
    now[0] = 1200
    assert w.finished(window_open=True)


def test_never_opened():
    now = [0.0]
    w = desktop.Watch(first=90, clock=lambda: now[0])
    now[0] = 91
    assert w.finished() and not w.finished(window_open=True)


@pytest.mark.skipif(desktop.running_at(desktop.PORT), reason="the program is running")
def test_program_starts_and_ends_with_its_window(tmp_path):
    # a stand-in for the browser: opens the page's connection and closes it after two seconds
    fake = tmp_path / "browser.py"
    fake.write_text("import sys, time, urllib.request\nu = [a for a in sys.argv if a.startswith('--app=')][0][6:]\n"
                    "r = urllib.request.urlopen(u + 'api/window'); r.readline()\nopen(sys.argv[0] + '.seen', 'w').write(u)\ntime.sleep(2)\n")
    env = {**os.environ, "GCAD_DATA_DIR": str(tmp_path / "data"), "LOCALAPPDATA": str(tmp_path), "XDG_STATE_HOME": str(tmp_path), "GCAD_FAKE": str(fake)}
    run = ("import os, subprocess, sys\nfrom backend import desktop\n"
           "desktop.open_window = lambda url, folder: subprocess.Popen([sys.executable, os.environ['GCAD_FAKE'], '--app=' + url])\ndesktop.main()\n")
    p = subprocess.Popen([sys.executable, "-c", run], env=env)
    try:
        end = time.time() + 40
        while not (tmp_path / "browser.py.seen").exists():
            assert time.time() < end and p.poll() is None
            time.sleep(0.1)
        url = (tmp_path / "browser.py.seen").read_text()
        assert urllib.request.urlopen(url + "api/health").status == 200
        assert p.wait(40) == 0
    finally:
        if p.poll() is None:
            p.kill()
