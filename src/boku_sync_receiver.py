#!/usr/bin/env python3
"""Local receiver for the boku-sync userscript (optional sink).

The userscript can hand every file to this program instead of writing it through the browser's
File System Access API. That API only exists in Chromium-based browsers and only on https pages,
so use the receiver when you run Firefox, for www.bokuwiese.at (plain http), or when the files
should be written on another computer.

One receiver serves all three sites. They share one tree below --root: one folder per course
(2026W/ABCD1234 Example course/) with a subfolder per site (Moodle/, BOKUonline/, Bokuwiese/).

Usage:
    python3 src/boku_sync_receiver.py [--root ~/boku-sync] [--port 8765] [--token SECRET] [--host 127.0.0.1]

Then set the mode to "receiver script" in the userscript settings (URL http://127.0.0.1:8765, same token).
Only standard-library modules are used. Paths are confined to the sync root.

The sync root is --root, or the folder picked with "Choose folder…" in the panel: the receiver then opens the
folder dialog of this computer (zenity, kdialog, macOS, Windows or Tk). The choice is remembered in
~/.config/boku-sync/chosen-root.json and replaces --root until --root is changed. The dialog is only offered to
the computer the receiver runs on.
"""
import argparse
import importlib.util
import ipaddress
import json
import os
import re
import secrets
import shlex
import shutil
import subprocess
import sys
import tempfile
import threading
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

ROOT = None  # the sync root in use; None until a folder is chosen when the receiver was started without --root
DEFAULT_ROOT = None  # --root as given
TOKEN = ""
PENDING = {}  # ticket -> folder picked in the dialog, waiting for the panel to apply it
CHOOSE_LOCK = threading.Lock()
DIALOG_TITLE = "boku-sync - choose the folder to sync into"
DIALOG_TIMEOUT = 240  # seconds; the panel waits 300
TK_SCRIPT = (
    "import sys, tkinter, tkinter.filedialog as fd\n"
    "r = tkinter.Tk(); r.withdraw(); r.attributes('-topmost', True)\n"
    "print(fd.askdirectory(title=sys.argv[1], initialdir=sys.argv[2] or None, mustexist=True) or '')\n"
)


def choice_file() -> str:
    conf = os.environ.get("XDG_CONFIG_HOME") or os.path.join(os.path.expanduser("~"), ".config")
    return os.path.join(conf, "boku-sync", "chosen-root.json")


def load_choice():
    """The folder chosen in the panel, as long as the receiver is started with the same --root as back then."""
    try:
        with open(choice_file(), "r", encoding="utf-8") as fh:
            data = json.load(fh)
    except (OSError, ValueError):
        return None
    root = data.get("root") if isinstance(data, dict) else None
    if not isinstance(root, str) or data.get("default") != DEFAULT_ROOT:
        return None
    if not os.path.isdir(root):
        print(f"The folder chosen in the panel ({root}) does not exist any more - ignoring it.")
        return None
    return root


def set_root(path: str, remember: bool = True):
    global ROOT
    os.makedirs(path, exist_ok=True)
    ROOT = path
    if not remember:
        return
    try:
        if path == DEFAULT_ROOT:
            if os.path.exists(choice_file()):
                os.remove(choice_file())
        else:
            os.makedirs(os.path.dirname(choice_file()), exist_ok=True)
            with open(choice_file(), "w", encoding="utf-8") as fh:
                json.dump({"default": DEFAULT_ROOT, "root": path}, fh)
    except OSError as exc:
        print(f"Could not remember the chosen folder ({exc}); it is used until the receiver stops.")


def is_loopback(addr: str) -> bool:
    try:
        ip = ipaddress.ip_address(addr)
    except ValueError:
        return False
    return ip.is_loopback or bool(getattr(ip, "ipv4_mapped", None) and ip.ipv4_mapped.is_loopback)


def chooser_commands(start: str):
    """The folder dialogs this computer has, best first. BOKU_SYNC_CHOOSER names another program: it gets the
    current folder as its last argument and prints the chosen folder (nothing = cancelled)."""
    custom = os.environ.get("BOKU_SYNC_CHOOSER")
    if custom:
        return [shlex.split(custom) + [start]]
    cmds = []
    if sys.platform == "darwin":
        where = ' default location POSIX file "%s"' % start.replace("\\", "\\\\").replace('"', '\\"') if start else ""
        cmds.append(["osascript", "-e", 'POSIX path of (choose folder with prompt "%s"%s)' % (DIALOG_TITLE, where)])
    elif os.name == "nt":
        ps = (
            "Add-Type -AssemblyName System.Windows.Forms; $d = New-Object System.Windows.Forms.FolderBrowserDialog; "
            "$d.Description = '%s'; $d.SelectedPath = '%s'; "
            "if ($d.ShowDialog() -eq 'OK') { [Console]::OutputEncoding = [Text.Encoding]::UTF8; Write-Output $d.SelectedPath }"
        ) % (DIALOG_TITLE, start.replace("'", "''"))
        cmds.append(["powershell", "-NoProfile", "-STA", "-Command", ps])
    else:
        cmds.append(["zenity", "--file-selection", "--directory", "--title=" + DIALOG_TITLE] + (["--filename=" + start.rstrip("/") + "/"] if start else []))
        cmds.append(["kdialog", "--title", DIALOG_TITLE, "--getexistingdirectory", start or os.path.expanduser("~")])
    if importlib.util.find_spec("tkinter"):
        cmds.append([sys.executable, "-c", TK_SCRIPT, DIALOG_TITLE, start])
    return [c for c in cmds if shutil.which(c[0])]


def dialog_env():
    """A receiver started as a systemd user service may predate the desktop session and not know its display."""
    env = dict(os.environ)
    if sys.platform.startswith("linux") and not (env.get("DISPLAY") or env.get("WAYLAND_DISPLAY")):
        try:
            out = subprocess.run(["systemctl", "--user", "show-environment"], capture_output=True, text=True, timeout=5).stdout
        except (OSError, subprocess.SubprocessError):
            out = ""
        for line in out.splitlines():
            key, _, value = line.partition("=")
            if key in ("DISPLAY", "WAYLAND_DISPLAY", "XAUTHORITY", "XDG_RUNTIME_DIR", "DBUS_SESSION_BUS_ADDRESS") and key not in env:
                env[key] = value
    return env


def pick_folder(start: str):
    """Opens the folder dialog and returns the chosen folder, or None when it was cancelled."""
    cmds = chooser_commands(start)
    if not cmds:
        raise RuntimeError("no folder dialog on this computer (install zenity, kdialog or python3-tk) - start the receiver with --root instead")
    env = dialog_env()
    problems = []
    for cmd in cmds:
        try:
            r = subprocess.run(cmd, capture_output=True, text=True, timeout=DIALOG_TIMEOUT, env=env)
        except subprocess.TimeoutExpired:
            return None
        except OSError as exc:
            problems.append(f"{cmd[0]}: {exc}")
            continue
        lines = [ln.strip() for ln in r.stdout.splitlines() if ln.strip()]
        if r.returncode == 0 and lines:
            return lines[-1]
        no_display = re.search(r"cannot open display|unable to init|failed to open display|no protocol specified", r.stderr, re.I)
        if r.returncode in (0, 1) and not no_display:
            return None
        errs = [ln.strip() for ln in r.stderr.splitlines() if ln.strip()]
        problems.append(f"{cmd[0]}: {errs[-1] if errs else 'exit %d' % r.returncode}")
    raise RuntimeError("could not open a folder dialog (" + "; ".join(problems) + ") - start the receiver with --root instead")


def safe_path(rel: str) -> str:
    if not ROOT:
        raise ValueError('no folder chosen yet - click "Choose folder…" in the panel or start the receiver with --root')
    rel = urllib.parse.unquote(rel or "").replace("\\", "/").lstrip("/")
    parts = [p for p in rel.split("/") if p not in ("", ".")]
    if any(p == ".." for p in parts):
        raise ValueError("path traversal rejected")
    full = os.path.normpath(os.path.join(ROOT, *parts)) if parts else ROOT
    if os.path.commonpath([ROOT, full]) != ROOT:
        raise ValueError("outside root")
    return full


class Handler(BaseHTTPRequestHandler):
    server_version = "boku-sync-receiver/2.2"

    def _json(self, code, obj):
        body = json.dumps(obj).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Access-Control-Allow-Origin", "*")
        self.end_headers()
        self.wfile.write(body)

    def _authorized(self):
        if not TOKEN:
            return True
        return self.headers.get("X-Sync-Token", "") == TOKEN

    def do_OPTIONS(self):  # for plain fetch() clients; GM_xmlhttpRequest does not need it
        self.send_response(204)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Headers", "Content-Type, X-Sync-Token")
        self.send_header("Access-Control-Allow-Methods", "GET, PUT, POST, OPTIONS")
        self.end_headers()

    def do_GET(self):
        if not self._authorized():
            return self._json(403, {"error": "bad token"})
        url = urllib.parse.urlparse(self.path)
        q = urllib.parse.parse_qs(url.query)
        try:
            if url.path == "/ping":
                can_choose = is_loopback(self.client_address[0]) and bool(chooser_commands(""))
                return self._json(200, {"ok": True, "root": ROOT, "canChoose": can_choose})
            if url.path == "/stat":
                p = safe_path(q.get("path", [""])[0])
                if os.path.isfile(p):
                    st = os.stat(p)
                    return self._json(200, {"exists": True, "size": st.st_size, "mtime": int(st.st_mtime)})
                return self._json(200, {"exists": False})
            if url.path == "/text":
                p = safe_path(q.get("path", [""])[0])
                if not os.path.isfile(p):
                    return self._json(200, {"exists": False})
                with open(p, "r", encoding="utf-8", errors="replace") as fh:
                    return self._json(200, {"exists": True, "text": fh.read()})
            return self._json(404, {"error": "unknown endpoint"})
        except Exception as exc:  # noqa: BLE001
            return self._json(400, {"error": str(exc)})

    def do_PUT(self):
        if not self._authorized():
            return self._json(403, {"error": "bad token"})
        url = urllib.parse.urlparse(self.path)
        q = urllib.parse.parse_qs(url.query)
        try:
            if url.path != "/file":
                return self._json(404, {"error": "unknown endpoint"})
            p = safe_path(q.get("path", [""])[0])
            if p == ROOT:
                raise ValueError("empty path")
            length = int(self.headers.get("Content-Length", "0"))
            os.makedirs(os.path.dirname(p), exist_ok=True)
            fd, tmp = tempfile.mkstemp(prefix=".bokusync-", dir=os.path.dirname(p))
            remaining = length
            with os.fdopen(fd, "wb") as out:
                while remaining > 0:
                    chunk = self.rfile.read(min(1 << 20, remaining))
                    if not chunk:
                        break
                    out.write(chunk)
                    remaining -= len(chunk)
            os.replace(tmp, p)
            return self._json(200, {"ok": True, "size": length})
        except Exception as exc:  # noqa: BLE001
            return self._json(400, {"error": str(exc)})

    def _choose_root(self, q):
        # Two steps, so that only a folder picked in the dialog of this computer can become the root:
        # POST /choose-root opens the dialog and answers { picked, ticket }; POST /choose-root?ticket=.. applies it.
        if not is_loopback(self.client_address[0]):
            return self._json(403, {"error": "the folder can only be chosen on the computer the receiver runs on - change --root there"})
        ticket = q.get("ticket", [""])[0]
        if ticket:
            picked = PENDING.pop(ticket, None)
            if not picked:
                return self._json(400, {"error": "this folder choice has expired - choose the folder again"})
            set_root(picked)
            print(f"Sync root chosen in the panel: {ROOT}")
            return self._json(200, {"ok": True, "root": ROOT})
        if not CHOOSE_LOCK.acquire(blocking=False):
            return self._json(409, {"error": "a folder dialog is already open on this computer - finish or close it first"})
        try:
            picked = pick_folder(ROOT or os.path.expanduser("~"))
        finally:
            CHOOSE_LOCK.release()
        if not picked:
            return self._json(200, {"ok": True, "cancelled": True, "root": ROOT})
        picked = os.path.realpath(os.path.abspath(os.path.expanduser(picked)))
        if not os.path.isdir(picked):
            raise ValueError(f"not a folder: {picked}")
        PENDING.clear()
        ticket = secrets.token_urlsafe(12)
        PENDING[ticket] = picked
        return self._json(200, {"ok": True, "picked": picked, "ticket": ticket, "root": ROOT})

    def do_POST(self):
        # /move?from=..&to=..  moves a folder (or file) inside the root; nothing is ever overwritten
        # /choose-root         lets the user pick the sync root in a folder dialog of this computer
        if not self._authorized():
            return self._json(403, {"error": "bad token"})
        url = urllib.parse.urlparse(self.path)
        q = urllib.parse.parse_qs(url.query)
        try:
            if url.path == "/choose-root":
                return self._choose_root(q)
            if url.path != "/move":
                return self._json(404, {"error": "unknown endpoint"})
            src = safe_path(q.get("from", [""])[0])
            dst = safe_path(q.get("to", [""])[0])
            if src == ROOT or dst == ROOT or os.path.commonpath([src, dst]) == src:
                raise ValueError("cannot move a folder into itself")
            if not os.path.exists(src):
                return self._json(200, {"ok": True, "moved": False})
            if os.path.exists(dst) and not (os.path.isdir(dst) and not os.listdir(dst)):
                raise ValueError("target exists")
            if os.path.isdir(dst):
                os.rmdir(dst)
            os.makedirs(os.path.dirname(dst), exist_ok=True)
            shutil.move(src, dst)
            return self._json(200, {"ok": True, "moved": True})
        except Exception as exc:  # noqa: BLE001
            return self._json(400, {"error": str(exc)})

    def log_message(self, fmt, *args):  # quieter log
        sys.stderr.write("%s %s\n" % (self.address_string(), fmt % args))


def main():
    global DEFAULT_ROOT, TOKEN
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--root", help='sync root; all three sites write into it (one folder per course). Without it, or to change it later, use "Choose folder…" in the panel')
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--port", type=int, default=8765)
    ap.add_argument("--token", default="", help="shared secret; the userscript sends it as X-Sync-Token")
    args = ap.parse_args()
    DEFAULT_ROOT = os.path.realpath(os.path.abspath(os.path.expanduser(args.root))) if args.root else None
    TOKEN = args.token
    chosen = load_choice()
    if chosen:
        set_root(chosen, remember=False)
        if DEFAULT_ROOT and chosen != DEFAULT_ROOT:
            print(f"Using the folder chosen in the panel instead of --root {DEFAULT_ROOT} (to undo: delete {choice_file()}).")
    elif DEFAULT_ROOT:
        set_root(DEFAULT_ROOT, remember=False)
    srv = ThreadingHTTPServer((args.host, args.port), Handler)
    where = ROOT or 'no folder yet: click "Choose folder…" in the boku-sync panel'
    print(f"boku-sync receiver listening on http://{args.host}:{args.port}  ->  {where}", flush=True)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
