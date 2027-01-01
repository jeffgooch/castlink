"""CastLink website: serves the link page anywhere and passes links to paired TVs.

Runs on a free host such as Render (see render.yaml) and needs only Python itself.
There are no accounts. A TV makes its own secret key and shows a short code; whoever
types that code gets a token that can send to that one TV. Tokens are calculated from
SECRET, so pairings survive restarts although nothing is stored. Links are held in
memory only until the TV collects them, are never logged, and are never opened here.
"""
import hashlib
import hmac
import json
import os
import re
import secrets
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlsplit
from urllib.request import Request, urlopen

import downloads

ROOT = os.path.dirname(os.path.abspath(__file__))
with open(os.path.join(ROOT, "platform", "appinfo.json"), encoding="utf-8") as f:
    VERSION = json.load(f)["version"]
SECRET = (os.environ.get("CASTLINK_SECRET") or secrets.token_hex(32)).encode()
PORT = int(os.environ.get("PORT", 8790))
ADDRESS = (os.environ.get("RENDER_EXTERNAL_URL") or "http://localhost:%d" % PORT).rstrip("/")     # Render sets it
DESKTOP_VERSION = downloads.desktop_version(ADDRESS)
ANDROID_VERSION = downloads.android_version(ADDRESS)      # newer than the TV's own app: it shows an Update button
LETTERS = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"     # none that look alike
POLL_SECONDS, ONLINE_SECONDS, KEEP_SECONDS, CODE_SECONDS = 25, 12, 600, 900
MAX_TVS = 2000
CONTROLS = {"size", "pause", "resume", "stop", "jump", "seek", "audio", "full", "quality", "captions"}
# Pages ask for the logo by its fingerprint, so browsers never keep showing an old one.
with open(os.path.join(ROOT, "platform", "icon130.png"), "rb") as f:
    LOGO = b"?v=" + hashlib.sha256(f.read()).hexdigest()[:10].encode()
FILES = {"/": ("phone/home.html", "text/html; charset=utf-8"),
         "/remote": ("phone/index.html", "text/html; charset=utf-8"),
         "/setup": ("phone/setup.html", "text/html; charset=utf-8"),
         "/mark.svg": ("platform/mark.svg", "image/svg+xml"),
         "/icon.png": ("platform/icon130.png", "image/png"),
         "/favicon.ico": ("platform/icon130.png", "image/png"),
         "/apple-touch-icon.png": ("platform/icon180.png", "image/png")}
# The TV screen itself, so a TV with a web browser needs nothing installed.
for name, kind in (("index.html", "text/html; charset=utf-8"), ("style.css", "text/css"), ("logo.png", "image/png"), ("mark.png", "image/png"),
                   ("stream.js", "text/javascript"), ("player.js", "text/javascript"),
                   ("grid.js", "text/javascript"), ("app.js", "text/javascript")):
    FILES["/tv/" + (name if name != "index.html" else "")] = ("tv/" + name, kind)
for name in ("hls.min.js", "qrcode.js"):
    FILES["/tv/" + name] = ("vendor/" + name, "text/javascript")

changed = threading.Condition()
tvs = {}            # public id -> state
codes = {}          # code -> public id
spent = {}          # used code -> (public id, visitor, time), so a lost reply can be asked for again
unpaired = {}       # ids of TVs that unpaired everyone, so their old phones can be told
guesses = {}        # visitor -> times of recent wrong codes
last_id = 0


def with_logo(page):
    return page.replace(b'/icon.png"', b'/icon.png' + LOGO + b'"').replace(b'"logo.png"', b'"logo.png' + LOGO + b'"')


def public_id(key):
    return hashlib.sha256(b"castlink tv " + key.encode()).hexdigest()[:24]


def token_for(tv_id):
    return hmac.new(SECRET, tv_id.encode(), hashlib.sha256).hexdigest()


def allowed_tv(item):
    """The paired TV's id if the token is right, else None."""
    if not isinstance(item, dict):
        return None
    tv_id, token = item.get("id"), item.get("token")
    if isinstance(tv_id, str) and isinstance(token, str) and \
            hmac.compare_digest(token_for(tv_id).encode(), token.encode("utf-8", "replace")):
        return tv_id
    return None


def new_tv():
    # Closed until it asks for something, but not so long ago that tidy() takes it away.
    return {"name": "TV", "seen": time.time() - ONLINE_SECONDS, "waiting": 0, "queue": [], "status": {},
            "code": "", "code_at": 0}


def is_online(tv):
    return tv["waiting"] > 0 or time.time() - tv["seen"] < ONLINE_SECONDS


def tidy():
    now = time.time()
    for tv_id in [i for i, t in tvs.items() if not is_online(t) and now - t["seen"] > 3600]:
        codes.pop(tvs.pop(tv_id)["code"], None)
    for who in [w for w, times in guesses.items() if now - times[-1] > 600]:
        del guesses[who]


def fresh_code(tv_id, tv):
    if time.time() - tv["code_at"] > CODE_SECONDS:
        codes.pop(tv["code"], None)
        code = "".join(secrets.choice(LETTERS) for _ in range(6))
        while code in codes:
            code = "".join(secrets.choice(LETTERS) for _ in range(6))
        codes[code] = tv_id
        tv.update(code=code, code_at=time.time())
    return tv["code"]


def clean_items(items):
    if not isinstance(items, list) or len(items) not in (1, 2, 4):
        raise ValueError("Pick 1, 2 or 4 boxes.")
    out = []
    for n, url in enumerate(items, 1):
        url = str(url or "").strip()
        if url and "://" not in url:
            url = "https://" + url
        if len(url) > 8000 or url and (not re.match(r"https?://[^/\s]+", url, re.I) or re.search(r"\s", url)):
            raise ValueError("Box %d needs one full link that starts with http:// or https://" % n)
        out.append(url)
    if not any(out):
        raise ValueError("Paste at least one link.")
    return out


class Handler(BaseHTTPRequestHandler):
    server_version = "CastLink"
    sys_version = ""
    timeout = 60        # drops visitors who connect and say nothing

    def log_message(self, *args):
        pass

    def reply(self, code, body, ctype="application/json", cors=False, save_as=None):
        if not isinstance(body, bytes):
            body = json.dumps(body).encode()
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("X-Frame-Options", "DENY")
        if save_as:
            self.send_header("Content-Disposition", 'attachment; filename="%s"' % save_as)
        if cors:        # TV apps are local files, so their requests are cross-origin
            self.send_header("Access-Control-Allow-Origin", "*")
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def visitor(self):
        """Tells visitors apart, to limit wrong codes. The address itself is never kept, only a scramble of it
        that cannot be turned back without SECRET."""
        return hmac.new(SECRET, b"visitor " + self.address().encode(), hashlib.sha256).hexdigest()[:20]

    def address(self):
        # On Render every visitor comes through Cloudflare, which writes this header itself, so it
        # cannot be faked. X-Forwarded-For ends in Render's own changing machines there.
        if os.environ.get("RENDER") and self.headers.get("CF-Connecting-IP"):
            return self.headers["CF-Connecting-IP"].strip()
        return (self.headers.get("X-Forwarded-For") or self.client_address[0]).split(",")[-1].strip()

    def do_GET(self):
        url = urlsplit(self.path)
        typed = url.path.strip("/").lower()       # TV keyboards like to start with a capital
        if url.path in FILES:
            name, ctype = FILES[url.path]
            with open(os.path.join(ROOT, name), "rb") as f:
                body = f.read()
            self.reply(200, with_logo(body) if ctype.startswith("text/html") else body, ctype)
        elif url.path == "/tv/config.js":
            self.reply(200, ("var CASTLINK_CONFIG = { server: '', site: location.origin, version: '%s' };" % VERSION).encode(), "text/javascript")
        elif url.path == "/tv":
            self.send_response(302)
            self.send_header("Location", "/tv/")
            self.send_header("Content-Length", "0")
            self.end_headers()
        elif typed in downloads.APPS or typed in downloads.DESKTOP:
            app = downloads.app(typed, ADDRESS)
            if app:
                self.reply(200, app[2], app[1], save_as=app[0])
            else:
                self.reply(404, {"error": "That file is not ready yet."})
        elif url.path in downloads.PICTURES:
            name = downloads.PICTURES[url.path]
            with open(os.path.join(ROOT, "docs", "images", name), "rb") as f:
                self.reply(200, f.read(), {"svg": "image/svg+xml", "gif": "image/gif", "ebp": "image/webp"}.get(name[-3:], "image/jpeg"))
        elif re.match(r"/get(/[a-z-]*)?$", url.path):
            page = downloads.page(url.path[5:], ADDRESS)
            self.reply(200 if page else 404, with_logo(page) if page else {"error": "Not found"}, "text/html; charset=utf-8" if page else "application/json")
        elif url.path == "/api/hello":
            self.reply(200, {"app": "castlink", "site": True}, cors=True)
        elif url.path == "/manifest.json":
            self.reply(200, {"name": "CastLink", "short_name": "CastLink", "start_url": "/remote", "display": "standalone",
                             "background_color": "#0a1424", "theme_color": "#0a1424",
                             "icons": [{"src": "/apple-touch-icon.png", "sizes": "180x180", "type": "image/png"}]})
        else:
            self.reply(404, {"error": "Not found"})

    do_HEAD = do_GET

    def do_POST(self):
        try:
            size = int(self.headers.get("Content-Length", 0))
            if not 0 < size <= 65536:
                raise ValueError
            data = json.loads(self.rfile.read(size))
            if not isinstance(data, dict):
                raise ValueError
        except ValueError:
            self.reply(400, {"error": "Bad request"}, cors=True)
            return
        action = {"/api/poll": self.poll, "/api/status": self.status, "/api/pair": self.pair, "/api/unpair": self.unpair,
                  "/api/tvs": self.list_tvs, "/api/send": self.send}.get(self.path)
        if action:
            action(data)
        else:
            self.reply(404, {"error": "Not found"})

    # -- from the TV, which proves itself with its secret key --
    def tv_from_key(self, data):
        key = data.get("key")
        if not isinstance(key, str) or not re.fullmatch(r"[0-9a-f]{40,64}", key):
            return None, None
        tv_id = public_id(key)
        if tv_id in unpaired:
            return None, None
        tv = tvs.get(tv_id)
        if not tv:
            tidy()
            if len(tvs) >= MAX_TVS:
                return None, None
            tv = tvs[tv_id] = new_tv()
        return tv_id, tv

    def poll(self, data):
        ack = data.get("ack")
        ack = ack if isinstance(ack, int) else 0
        with changed:
            tv_id, tv = self.tv_from_key(data)
            if tv:
                tv["name"] = str(data.get("name") or "TV")[:40]
                tv["seen"] = time.time()
                tv["waiting"] += 1
                tv["queue"] = [c for c in tv["queue"] if c["id"] > ack]
                if not data.get("hello"):
                    changed.wait_for(lambda: tv["queue"] or tv_id in unpaired, POLL_SECONDS)
                tv["waiting"] -= 1
                tv["seen"] = time.time()
                commands = [c for c in tv["queue"] if c["sent"] > time.time() - KEEP_SECONDS]
                if tv_id in unpaired:
                    tv = None
                else:
                    code = fresh_code(tv_id, tv)
        if not tv:
            self.reply(400, {"error": "Bad TV"}, cors=True)
            return
        try:
            self.reply(200, {"commands": commands, "code": code, "android": ANDROID_VERSION, "desktop": DESKTOP_VERSION}, cors=True)
        except OSError:
            pass        # the TV went away: the queue keeps the link until it is acknowledged

    def status(self, data):
        with changed:
            _, tv = self.tv_from_key(data)
            if tv:
                tv["status"] = {k: data[k] for k in ("state", "time", "duration", "boxes", "audio", "full", "best", "now", "limit", "seek", "can", "back", "late", "caption", "size", "sizes", "order")
                                if isinstance(data.get(k), (int, float, str)) and len(str(data[k])) < 20}
                tv["status"]["error"] = str(data.get("error") or "")[:300]
                errors = data.get("errors")
                tv["errors"] = [str(e)[:200] for e in errors[:4]] if isinstance(errors, list) else []
                names = data.get("captions")
                tv["captions"] = [str(n)[:40] for n in names[:12]] if isinstance(names, list) else []
        self.reply(200 if tv else 400, {}, cors=True)

    def unpair(self, data):
        """The TV gives up this key and comes back with a new one, so every token for it is dead."""
        with changed:
            tv_id, tv = self.tv_from_key(data)
            if tv:
                codes.pop(tv["code"], None)
                del tvs[tv_id]
                unpaired[tv_id] = True
                if len(unpaired) > 5000:
                    del unpaired[next(iter(unpaired))]
                changed.notify_all()
        self.reply(200 if tv else 400, {}, cors=True)

    # -- from the page --
    def pair(self, data):
        code = re.sub(r"[^A-Z0-9]", "", str(data.get("code", "")).upper())
        who, now = self.visitor(), time.time()
        with changed:
            recent = [t for t in guesses.get(who, []) if now - t < 600]
            if len(recent) >= 60 or sum(len(t) for t in guesses.values()) > 1000:
                answer = 429, {"error": "Too many wrong codes. Wait 10 minutes and try again."}
            else:
                for old in [c for c, s in spent.items() if now - s[2] > 60]:
                    del spent[old]
                for old in [w for w, times in guesses.items() if now - times[-1] > 600]:
                    del guesses[old]
                again = spent.get(code)
                tv_id = again[0] if again and again[1] == who else codes.get(code)
                tv = tvs.get(tv_id)
                if tv and is_online(tv) and (code in spent or now - tv["code_at"] < CODE_SECONDS + POLL_SECONDS):
                    if code in codes:           # each code works for one visitor
                        tv["code_at"] = 0
                        codes.pop(code)
                        spent[code] = (tv_id, who, now)
                        tv["queue"].append(stamp({"type": "paired"}))
                        changed.notify_all()
                    answer = 200, {"id": tv_id, "token": token_for(tv_id), "name": tv["name"]}
                else:
                    guesses[who] = recent + [now]
                    answer = 404, {"error": "That code is not on any TV right now. Check the TV and try again."}
        self.reply(*answer)

    def list_tvs(self, data):
        asked = data.get("tvs")
        out = []
        with changed:
            for item in (asked if isinstance(asked, list) else [])[:20]:
                tv_id = allowed_tv(item)
                tv = tvs.get(tv_id)
                if tv_id in unpaired:
                    out.append({"id": tv_id, "unpaired": True})
                elif tv:
                    out.append(dict(tv["status"], id=tv_id, name=tv["name"], online=is_online(tv),
                                    errors=tv.get("errors", []), captions=tv.get("captions", [])))
                elif tv_id:
                    out.append({"id": tv_id, "name": str(item.get("name") or "TV")[:40], "online": False})
        self.reply(200, {"tvs": out})

    def send(self, data):
        tv_id = allowed_tv({"id": data.get("tv"), "token": data.get("token")})
        if not tv_id or tv_id in unpaired:
            self.reply(403, {"error": "This TV is no longer paired. Pair it again with the code on its screen."})
            return
        kind = data.get("type")
        if kind == "play":
            try:
                cmd = {"type": "play", "items": clean_items(data.get("items"))}
            except ValueError as e:
                self.reply(400, {"error": str(e)})
                return
        elif kind in CONTROLS:
            value = data.get("value")
            cmd = {"type": kind, "value": value if isinstance(value, int) and abs(value) < 100000 else 0}
        elif kind == "rename":
            name = " ".join(str(data.get("name") or "").split())[:40]
            if not name:
                self.reply(400, {"error": "Type a name first."})
                return
            cmd = {"type": "rename", "text": name}
        else:
            self.reply(400, {"error": "Unknown command"})
            return
        with changed:
            tv = tvs.get(tv_id)
            online = bool(tv) and is_online(tv)
            if not tv and kind == "play" and len(tvs) < MAX_TVS:       # closed since the site last restarted
                tv = tvs[tv_id] = new_tv()
            wait = bool(tv) and kind == "play"          # a link waits for a TV that is closed or asleep
            if online or wait:
                if kind == "play":
                    tv["queue"] = []
                if kind == "rename":
                    tv["name"] = cmd["text"]        # the TV saves it, and says it from then on
                tv["queue"] = tv["queue"][-20:] + [stamp(cmd)]
                changed.notify_all()
        if online or wait:
            self.reply(200, {"online": online})
        else:
            self.reply(409, {"error": "CastLink is closed on that TV. Open it and try again."})


def stamp(cmd):
    global last_id
    last_id = max(last_id + 1, int(time.time() * 1000))     # keeps rising after a restart
    return dict(cmd, id=last_id, sent=time.time())


class Server(ThreadingHTTPServer):
    daemon_threads = True
    request_queue_size = 512     # Python's own 5 turns people away when a few pages open at once

    def handle_error(self, request, client_address):
        pass


def stay_awake():
    """Render's free plan stops a website that nobody has visited for 15 minutes, and starting it again
    takes about a minute. So it visits itself. One site running all month fits in the plan's 750 hours."""
    while True:
        time.sleep(600)
        try:
            with urlopen(Request(ADDRESS + "/api/hello", headers={"User-Agent": "CastLink"}), timeout=60) as r:
                r.read()
        except (OSError, ValueError):
            pass        # the next round tries again


if __name__ == "__main__":
    if os.environ.get("RENDER") and os.environ.get("CASTLINK_AWAKE") != "0":
        threading.Thread(target=stay_awake, daemon=True).start()
    print("CastLink site on port", PORT, flush=True)
    Server(("0.0.0.0", PORT), Handler).serve_forever()
