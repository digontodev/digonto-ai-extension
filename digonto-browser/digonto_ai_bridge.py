"""Digonto AI in Digonto Browser - the same job as the Chrome extension, built into the browser (Qt WebEngine).

Copy this file and ../extension/page-agent.js next to digonto_browser.py and call, once the main window exists:

    import digonto_ai_bridge
    digonto_ai_bridge.install(main_window)           # adds the "Digonto AI" menu (connect, on/off, activity)

It long-polls the user's Digonto AI server (/api/bridge/poll, device token from Digonto AI → Connections → Browser),
runs the commands in the browser's tabs with page-agent.js (in its own JavaScript world, the page can't see it) and
posts the answers back. Same safety as the extension: no typing into password / card / code fields, no pay / buy
clicks (page-agent.js and the server both refuse), the server asks the user before send / delete clicks.

Needs from the window (Digonto Browser has them): add_tab(url, background=False) -> page with .view (QWebEngineView),
tabs (QTabBar, tabData = page), index_of(page), close_tab(index), menuBar().
"""
import base64
import json
import os
import platform
import ssl
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request

from PySide6.QtCore import QBuffer, QByteArray, QIODevice, QObject, QTimer, QUrl, Signal
from PySide6.QtGui import QAction
from PySide6.QtWidgets import QDialog, QDialogButtonBox, QFormLayout, QLabel, QLineEdit, QListWidget, QVBoxLayout
from PySide6.QtWebEngineCore import QWebEngineScript

VERSION = "1.0.0"
HERE = os.path.dirname(os.path.abspath(__file__))
WORLD = QWebEngineScript.ScriptWorldId.ApplicationWorld      # our own JS world: pages can't see or change the agent


def _page_js():
    for p in (os.path.join(HERE, "page-agent.js"), os.path.join(HERE, "..", "extension", "page-agent.js")):
        if os.path.exists(p):
            with open(p, encoding="utf-8") as f:
                return f.read()
    raise FileNotFoundError("page-agent.js missing next to digonto_ai_bridge.py")


def _conf_path():
    if sys.platform == "win32":
        d = os.path.join(os.environ.get("APPDATA") or os.path.expanduser("~"), "Digonto", "Browser")
    elif sys.platform == "darwin":
        d = os.path.expanduser("~/Library/Application Support/Digonto/Browser")
    else:
        d = os.path.join(os.environ.get("XDG_CONFIG_HOME") or os.path.expanduser("~/.config"), "digonto-browser")
    os.makedirs(d, exist_ok=True)
    return os.path.join(d, "digonto-ai.json")


def load_conf():
    try:
        with open(_conf_path(), encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return {"server": "", "token": "", "on": True}


def save_conf(c):
    fd = os.open(_conf_path() + ".tmp", os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        json.dump(c, f)
    os.replace(_conf_path() + ".tmp", _conf_path())


class Bridge(QObject):
    got = Signal(dict)                   # a command from the server -> the window's thread
    state = Signal(str)                  # connected / offline / not paired / off

    def __init__(self, win):
        super().__init__(win)
        self.win = win
        self.js = _page_js()
        self.conf = load_conf()
        self.ai_pages = []                       # tabs the AI opened
        self.last = None
        self.log = []
        self.status = "off"
        self._stop = threading.Event()
        self._th = None
        self.got.connect(self.run)                   # queued: commands run on the window's thread
        self.state.connect(self._show_state)         # queued as well (never touch widgets from the poll thread)
        self.status_action = None
        self.name = "Digonto Browser on " + {"Darwin": "Mac"}.get(platform.system(), platform.system())

    # ---------------------------------------------------------------- server
    def start(self):
        if self._th and self._th.is_alive():
            return
        self._stop.clear()
        self._th = threading.Thread(target=self._loop, daemon=True)
        self._th.start()

    def stop(self):
        self._stop.set()

    def _req(self, path, body=None, timeout=30):
        c = self.conf
        url = c["server"].rstrip("/") + path
        data = json.dumps(body).encode() if body is not None else None
        req = urllib.request.Request(url, data=data, method="POST" if data else "GET",
                                     headers={"Authorization": "Bearer " + c["token"], "Content-Type": "application/json"})
        ctx = ssl.create_default_context(cafile=c.get("ca") or None) if url.startswith("https") else None
        with urllib.request.urlopen(req, timeout=timeout, context=ctx) as r:
            return json.loads(r.read() or b"{}")

    def _loop(self):
        wait = 1
        while not self._stop.is_set():
            c = self.conf
            if not (c.get("server") and c.get("token") and c.get("on", True)):
                self._set("not paired" if c.get("on", True) else "off")
                return
            try:
                q = urllib.parse.urlencode({"wait": 20, "version": VERSION, "name": self.name, "on": 1})
                j = self._req("/api/bridge/poll?" + q, timeout=35)
                self._set("connected")
                wait = 1
                if j.get("cmd"):
                    self.got.emit(j["cmd"])
            except urllib.error.HTTPError as e:
                self._set("not paired" if e.code == 401 else "offline")
                if e.code == 401:
                    return
                time.sleep(wait)
                wait = min(wait * 2, 30)
            except (OSError, ValueError):
                self._set("offline")
                time.sleep(wait)
                wait = min(wait * 2, 30)

    def _set(self, s):
        if s != self.status:
            self.status = s
            self.state.emit(s)

    def _show_state(self, s):
        if self.status_action is not None:
            self.status_action.setText({"connected": "● Connected to Digonto AI", "offline": "Server not reachable",
                                        "not paired": "Not connected", "off": "Switched off"}.get(s, s))

    def _answer(self, cid, ok, data):
        def go():
            try:
                self._req("/api/bridge/result", {"id": cid, "ok": ok, "data": data}, timeout=30)
            except (OSError, ValueError):
                pass
        threading.Thread(target=go, daemon=True).start()

    # ---------------------------------------------------------------- tabs
    def _pages(self):
        t = self.win.tabs
        return [t.tabData(i) for i in range(t.count()) if t.tabData(i) is not None]

    def _tid(self, page):
        return id(page) & 0x7FFFFFFF

    def _page(self, tid):
        pages = self._pages()
        if tid:
            for p in pages:
                if self._tid(p) == int(tid):
                    return p
            raise RuntimeError("That tab is closed.")
        if self.last in pages:
            return self.last
        cur = self.win.tabs.currentIndex()
        if cur < 0:
            raise RuntimeError("No tab to work in - open one with browser_open.")
        return self.win.tabs.tabData(cur)

    def _call(self, page, fn, args, done):
        """run window.__digontoAgent[fn](...args) in the page (own JS world) -> done(ok, value)"""
        code = (self.js + "\n;JSON.stringify((()=>{try{return {ok:true,v:window.__digontoAgent[%s](...%s)}}"
                "catch(e){return {ok:false,v:String(e.message||e)}}})())") % (json.dumps(fn), json.dumps(args))
        if not page.view.url().scheme() in ("http", "https", "file"):
            return done(False, "The AI can only work on normal web pages.")

        def cb(res):
            try:
                r = json.loads(res) if isinstance(res, str) else None
            except ValueError:
                r = None
            if not r:
                return done(False, "The page did not answer.")
            done(r["ok"], r["v"])
        page.view.page().runJavaScript(code, WORLD, cb)

    def _after_load(self, page, then, ms=15000):
        """call then() when the page finished loading (or after ms)"""
        fired = [False]

        def fin(*_):
            if fired[0]:
                return
            fired[0] = True
            try:
                page.view.loadFinished.disconnect(fin)
            except (RuntimeError, TypeError):
                pass
            QTimer.singleShot(400, then)
        page.view.loadFinished.connect(fin)
        QTimer.singleShot(ms, fin)

    def _now(self, page):
        return {"id": self._tid(page), "title": page.view.title(), "url": page.view.url().toString()}

    # ---------------------------------------------------------------- commands
    def run(self, cmd):
        cid, op, a = cmd.get("id"), cmd.get("op"), cmd.get("args") or {}

        def ok(v):
            self._answer(cid, True, v)

        def bad(msg):
            self.log.insert(0, "✕ " + str(msg))
            self._answer(cid, False, str(msg))

        def note(t):
            self.log.insert(0, time.strftime("%H:%M ") + t)
            del self.log[40:]
        try:
            if not self.conf.get("on", True):
                return bad("The user switched Digonto AI off in this browser.")
            if op == "tabs":
                cur = self.win.tabs.currentIndex()
                return ok([dict(self._now(p), active=(self.win.index_of(p) == cur), ai=p in self.ai_pages) for p in self._pages()])
            if op == "open":
                url = a.get("url", "")
                if not url.lower().startswith(("http://", "https://")):
                    return bad("only http(s) addresses")
                if not a.get("new", True) and self.last in self._pages():
                    p = self.last
                    p.view.setUrl(QUrl(url))
                else:
                    p = self.win.add_tab(url)
                    self.ai_pages.append(p)
                self.last = p
                note("Opened " + url)
                return self._after_load(p, lambda: ok(self._now(p)), 30000)
            p = self._page(a.get("tab"))
            self.last = p
            if op == "read":
                note("Read " + p.view.title()[:50])
                return self._call(p, "read", [a.get("max") or 8000],
                                  lambda s, v: ok(dict(v, tab=self._tid(p))) if s else bad(v))
            if op == "describe":
                return self._call(p, "describe", [a["ref"]], lambda s, v: ok(v) if s else bad(v))
            if op == "click":
                def clicked(s, v):
                    if not s:
                        return bad(v)
                    note("Clicked [%s]" % a["ref"])
                    QTimer.singleShot(800, lambda: ok(self._now(p)))
                return self._call(p, "describe", [a["ref"]], lambda s, d: bad(d) if not s else
                                  bad("Refused: paying or buying is never done by the AI.") if d.get("pay") else
                                  self._call(p, "click", [a["ref"]], clicked))
            if op == "type":
                note("Typed into a field")
                return self._call(p, "type", [a["ref"], a.get("text", ""), bool(a.get("submit"))],
                                  lambda s, v: (QTimer.singleShot(900 if a.get("submit") else 50, lambda: ok(self._now(p))) if s else bad(v)))
            if op in ("select", "key", "scroll"):
                args = {"select": [a.get("ref"), a.get("option")], "key": [a.get("key")], "scroll": [a.get("dir", "down")]}[op]
                return self._call(p, op, args, lambda s, v: ok(v) if s else bad(v))
            if op == "back":
                p.view.back()
                return self._after_load(p, lambda: ok(self._now(p)), 10000)
            if op == "shot":
                self.win.tabs.setCurrentIndex(self.win.index_of(p))
                img = p.view.grab().toImage()
                ba = QByteArray()
                buf = QBuffer(ba)
                buf.open(QIODevice.WriteOnly)
                img.save(buf, "JPEG", 70)
                note("Took a screenshot")
                return ok({"data": "data:image/jpeg;base64," + base64.b64encode(bytes(ba)).decode(), "title": p.view.title()})
            if op == "close":
                if p not in self.ai_pages:
                    return bad("Only tabs the AI opened can be closed by it.")
                self.ai_pages.remove(p)
                self.win.close_tab(self.win.index_of(p))
                return ok({"ok": True})
            return bad("unknown command " + str(op))
        except Exception as e:                       # never break the browser
            bad(e)


# ---------------------------------------------------------------- menu + pairing
def pair_dialog(win, bridge):
    d = QDialog(win)
    d.setWindowTitle("Connect to Digonto AI")
    v = QVBoxLayout(d)
    v.addWidget(QLabel("In Digonto AI open your menu → Connections → Browser → Add a browser, then copy the two lines here.\n"
                       "The AI then can read pages, click and fill forms in this browser. It never types passwords or\n"
                       "card numbers and never pays; sending and deleting ask you first."))
    f = QFormLayout()
    srv = QLineEdit(bridge.conf.get("server", ""), placeholderText="https://192.168.2.100:3000")
    tok = QLineEdit("", placeholderText="dgb_…", echoMode=QLineEdit.Password)
    f.addRow("Server address", srv)
    f.addRow("Pairing key", tok)
    v.addLayout(f)
    bb = QDialogButtonBox(QDialogButtonBox.Ok | QDialogButtonBox.Cancel)
    bb.accepted.connect(d.accept)
    bb.rejected.connect(d.reject)
    v.addWidget(bb)
    if d.exec() and tok.text().strip().startswith("dgb_"):
        s = srv.text().strip().rstrip("/")
        if not s.startswith(("http://", "https://")):
            s = "https://" + s
        bridge.conf.update(server=s, token=tok.text().strip(), on=True)
        save_conf(bridge.conf)
        bridge.start()


def activity(win, bridge):
    d = QDialog(win)
    d.setWindowTitle("What Digonto AI did in this browser")
    v = QVBoxLayout(d)
    lst = QListWidget()
    lst.addItems(bridge.log or ["Nothing yet."])
    v.addWidget(QLabel("Status: " + bridge.status))
    v.addWidget(lst)
    d.resize(460, 360)
    d.exec()


def install(win):
    b = Bridge(win)
    m = win.menuBar().addMenu("Digonto AI")
    a_on = QAction("Let Digonto AI use this browser", win, checkable=True, checked=b.conf.get("on", True))

    def toggle(on):
        b.conf["on"] = on
        save_conf(b.conf)
        b.start() if on else b.stop()
    a_on.toggled.connect(toggle)
    m.addAction(a_on)
    m.addAction(QAction("Connect to Digonto AI …", win, triggered=lambda: pair_dialog(win, b)))
    m.addAction(QAction("What the AI did here …", win, triggered=lambda: activity(win, b)))
    m.addSeparator()
    st = QAction("Not connected", win, enabled=False)
    m.addAction(st)
    b.status_action = st
    win._digonto_ai = b
    b.start()
    return b
