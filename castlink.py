"""CastLink PC helper: serves the link page, passes links to your TVs, runs the mixer.

Run:  python castlink.py        (needs only Python 3.8+, no extra packages)
It answers devices on your home network only.
"""
import atexit
import ipaddress
import json
import os
import re
import secrets
import socket
import sys
import threading
import time
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlsplit

import cast
import mixer

PORT = 8787
ROOT = os.path.dirname(os.path.abspath(__file__))
FAVOURITES = os.path.join(ROOT, "favourites.json")
POLL_SECONDS = 25       # how long a TV's request waits for something to do
ONLINE_SECONDS = 12     # a TV with no open request for this long counts as closed
KEEP_SECONDS = 600      # links sent to a closed TV wait this long
CONTROLS = {"pause", "resume", "stop", "jump", "seek", "audio", "full"}
TYPES = {".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".png": "image/png", ".svg": "image/svg+xml",
         ".m3u8": "application/vnd.apple.mpegurl", ".ts": "video/mp2t"}

changed = threading.Condition()
tvs = {}                # id -> {name, seen, waiting, queue, status, mix, job, items, errors}
last_id = 0


def site():
    """The CastLink website's address, if you use one (kept in site.txt)."""
    try:
        with open(os.path.join(ROOT, "site.txt")) as f:
            return f.read().strip().rstrip("/")
    except OSError:
        return ""


def lan_ip():
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        s.connect(("192.0.2.1", 9))  # sends nothing, just picks the outgoing adapter
        return s.getsockname()[0]
    except OSError:
        return "127.0.0.1"
    finally:
        s.close()


def get_tv(tv_id, name=None):
    tv = tvs.setdefault(tv_id, {"name": "TV", "seen": 0, "waiting": 0, "queue": [], "status": {},
                                "mix": None, "job": 0, "items": [], "errors": [], "cast": None, "session": None,
                                "all": None, "tries": 0})
    if name:
        tv["name"] = name[:40]
    return tv


def is_online(tv):
    if tv["cast"]:
        return bool(tv["session"]) or time.time() - tv["seen"] < 150
    return tv["waiting"] > 0 or time.time() - tv["seen"] < ONLINE_SECONDS


class Handler(BaseHTTPRequestHandler):
    server_version = "CastLink"

    def log_message(self, *args):
        pass

    def reply(self, code, body, ctype="application/json", cors=False):
        if not isinstance(body, bytes):
            body = json.dumps(body).encode()
        self.send_response(code)
        self.send_header("Content-Type", ctype + ("; charset=utf-8" if ctype.startswith("text/") else ""))
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        if cors:    # the TV app is a local file, so its requests are cross-origin
            self.send_header("Access-Control-Allow-Origin", "*")
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def allowed(self):
        """Home network only, and only when addressed by IP (blocks DNS rebinding)."""
        try:
            host = urlsplit("//" + self.headers.get("Host", "")).hostname or ""
            if host != "localhost":
                ipaddress.ip_address(host)
            ok = ipaddress.ip_address(self.client_address[0]).is_private
        except ValueError:
            ok = False
        if not ok:
            self.reply(403, {"error": "Open CastLink by its home network address."})
        return ok

    def do_GET(self):
        if not self.allowed():
            return
        url = urlsplit(self.path)
        if url.path == "/api/poll":
            self.poll(parse_qs(url.query))
        elif url.path == "/api/tvs":
            with changed:
                found = [dict(tv["status"], id=i, name=tv["name"], online=is_online(tv), errors=tv["errors"])
                         for i, tv in tvs.items()]
            self.reply(200, {"tvs": found})
        elif url.path == "/api/hello":
            self.reply(200, {"app": "castlink"}, cors=True)     # how a TV finds this PC
        elif url.path == "/api/favourites":
            self.reply(200, {"items": load_favourites()})
        elif url.path == "/":
            self.send_file("phone", "index.html")
        elif url.path == "/apple-touch-icon.png":
            self.send_file("platform", "icon180.png")
        elif url.path == "/manifest.json":
            self.reply(200, {"name": "CastLink", "short_name": "CastLink", "start_url": "/", "display": "standalone",
                             "background_color": "#0a1424", "theme_color": "#0a1424",
                             "icons": [{"src": "/apple-touch-icon.png", "sizes": "180x180", "type": "image/png"}]})
        elif url.path == "/mark.svg":
            self.send_file("platform", "mark.svg")
        elif url.path == "/icon.png":
            self.send_file("platform", "icon130.png")
        elif url.path.startswith("/mix/"):
            self.send_mix(url.path)
        elif url.path == "/tv":
            self.send_response(302)
            self.send_header("Location", "/tv/")
            self.send_header("Content-Length", "0")
            self.end_headers()
        elif url.path.startswith("/tv/"):
            if url.path == "/tv/config.js":
                self.reply(200, ("var CASTLINK_CONFIG = %s;" % json.dumps({"server": self.headers["Host"], "site": site()})).encode(),
                           "text/javascript")
            elif url.path in ("/tv/hls.min.js", "/tv/qrcode.js"):
                self.send_file("vendor", url.path[4:])
            else:
                self.send_file("tv", url.path[4:] or "index.html")
        else:
            self.reply(404, {"error": "Not found"})

    do_HEAD = do_GET

    def send_mix(self, path):
        parts = path.split("/")
        mix = next((tv["mix"] for tv in list(tvs.values()) if tv["mix"] and tv["mix"].token == parts[2]), None)
        if not mix or len(parts) != 4 or not re.fullmatch(r"index\.m3u8|s\d+\.ts", parts[3]):
            self.reply(404, {"error": "Not found"}, cors=True)
            return
        try:
            with open(os.path.join(mix.folder, parts[3]), "rb") as f:
                body = f.read()
        except OSError:
            self.reply(404, {"error": "Not found"}, cors=True)
            return
        self.reply(200, body, TYPES[os.path.splitext(parts[3])[1]], cors=True)

    def send_file(self, folder, name):
        full = os.path.join(ROOT, folder, name)
        ext = os.path.splitext(name)[1]
        if not re.fullmatch(r"[\w.-]+\.\w+", name) or ext not in TYPES or not os.path.isfile(full):
            self.reply(404, {"error": "Not found"})
            return
        with open(full, "rb") as f:
            self.reply(200, f.read(), TYPES[ext])

    def poll(self, q):
        tv_id = q.get("tv", [""])[0]
        if not re.fullmatch(r"\w{3,40}", tv_id):
            self.reply(400, {"error": "Bad TV id"}, cors=True)
            return
        try:
            ack = int(q.get("ack", ["0"])[0])
        except ValueError:
            ack = 0
        with changed:
            tv = get_tv(tv_id, q.get("name", [""])[0])
            if not is_online(tv):
                print("TV connected:", tv["name"])
            tv["seen"] = time.time()
            tv["uhd"] = q.get("uhd") == ["1"]
            tv["marker"] = q.get("marker") == ["1"]
            tv["waiting"] += 1
            tv["queue"] = [c for c in tv["queue"] if c["id"] > ack]
            if "hello" not in q:    # a TV that just opened wants an answer straight away
                changed.wait_for(lambda: tv["queue"], POLL_SECONDS)
            tv["waiting"] -= 1
            tv["seen"] = time.time()
            fresh = time.time() - KEEP_SECONDS
            commands = [c for c in tv["queue"] if c["sent"] > fresh]
        try:
            mix = tv["mix"]
            self.reply(200, {"commands": commands, "mix": mix.token if mix and mix.alive() else ""}, cors=True)
        except OSError:
            pass    # TV went away: the queue keeps the link until it is acknowledged

    def do_POST(self):
        if not self.allowed():
            return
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
        if self.path == "/api/status":
            with changed:
                tv = tvs.get(data.get("tv"))
                if tv:
                    tv["status"] = {k: data.get(k) for k in ("state", "time", "duration", "boxes", "audio", "full", "seek", "error")}
            self.reply(200, {}, cors=True)
        elif self.path == "/api/tv":
            tv = tvs.get(data.get("tv"))
            self.reply(200 if tv else 404, from_tv(tv, data) if tv else {}, cors=True)
        elif self.path in ("/api/send", "/api/favourites"):
            # Only the link page itself may do these, not other websites you have open.
            origin = self.headers.get("Origin")
            if origin and origin != "http://" + self.headers.get("Host", ""):
                self.reply(403, {"error": "Not allowed"})
                return
            if self.path == "/api/send":
                self.send(data)
            elif isinstance(data.get("items"), list):
                save_favourites(data["items"])
                self.reply(200, {})
            else:
                self.reply(400, {"error": "Bad request"})
        else:
            self.reply(404, {"error": "Not found"})

    def send(self, data):
        tv = tvs.get(data.get("tv"))
        if not tv:
            self.reply(404, {"error": "That TV is not connected. Open CastLink on it."})
            return
        online = is_online(tv)
        kind = data.get("type")
        if kind == "play":
            try:
                items = clean_items(data.get("items"))
            except ValueError as e:
                self.reply(400, {"error": str(e)})
                return
            error = start(tv, items)
            if error:
                self.reply(500, {"error": error})
            else:
                self.reply(200, {"online": online})
        elif kind in CONTROLS:
            if not online:
                self.reply(409, {"error": "CastLink is closed on that TV."})
                return
            value = data.get("value")
            push(tv, {"type": kind, "value": value if isinstance(value, int) else 0})
            self.reply(200, {"online": True})
        else:
            self.reply(400, {"error": "Unknown command"})


def push(tv, cmd):
    """Hands a command to a TV: queued for the CastLink app, or carried out by casting."""
    if tv["cast"]:
        cast_command(tv, cmd)
        return
    global last_id
    with changed:
        last_id = max(last_id + 1, int(time.time() * 1000))  # keeps rising after a restart
        cmd.update(id=last_id, sent=time.time())
        if cmd["type"] in ("play", "wait"):
            tv["queue"] = []    # a new pick replaces anything still waiting
        tv["queue"].append(cmd)
        changed.notify_all()


def clean_items(items):
    """1, 2 or 4 links, '' for an empty box."""
    if not isinstance(items, list) or len(items) not in (1, 2, 4):
        raise ValueError("Pick 1, 2 or 4 boxes.")
    out = []
    for n, url in enumerate(items, 1):
        url = str(url or "").strip()
        if url and "://" not in url:
            url = "https://" + url
        if url and (not re.match(r"https?://[^/\s]+", url, re.I) or re.search(r"\s", url)):
            raise ValueError("Box %d needs one full link that starts with http:// or https://" % n)
        out.append(url)
    if not any(out):
        raise ValueError("Paste at least one link.")
    return out


def cast_status(tv, **values):
    tv["status"] = dict(tv["status"], **values)


def cast_command(tv, cmd):
    kind, value = cmd["type"], cmd.get("value", 0)
    mix, session = tv["mix"], tv["session"]
    if kind == "wait":
        tv["session"] = None    # its stream is about to go away: ignore the TV's complaint
        if session:
            session.finish()
        cast_status(tv, state="waiting", boxes=len(cmd["items"]), audio=0, full=-1, error="")
    elif kind == "play":
        cast_status(tv, state="loading", boxes=len(tv["all"] or cmd["items"]), audio=cmd["audio"], error="",
                    full=tv["all"].index(cmd["items"][0]) if tv["all"] else -1)
        cast_play(tv, "http://%s:%d%s" % (lan_ip(), PORT, cmd["mix"]))
    elif kind == "fail":
        cast_stop(tv, cmd["text"])
    elif kind == "stop":
        end_mix(tv)
        cast_stop(tv)
    elif kind == "audio" and mix and not tv["all"] and value in range(-1, len(mix.boxes)):
        mix.audio_box = value
        cast_status(tv, audio=value)
    elif kind == "full" and mix:
        # The TV only takes one stream, so the PC sends that box alone and later all of them.
        items = tv["all"] or tv["items"]
        if value < 0 and tv["all"]:
            start(tv, items)
        elif value in range(len(items)) and items[value] and len(items) > 1:
            start(tv, [items[value]], everything=items)
    elif kind in ("pause", "resume") and session:
        session.control("PAUSE" if kind == "pause" else "PLAY")


def cast_play(tv, url):
    old = tv["session"]
    if old:
        old.finish()        # the TV keeps its player open, which makes changes quicker
    address, port = tv["cast"]

    def changed_state(state, text):
        if tv["session"] is not session:
            return
        if state == "playing":
            tv["tries"] = 0
        if state in ("stopped", "error"):
            tv["session"] = None
            if state == "error" and tv["mix"] and tv["tries"] < 3:
                tv["tries"] += 1
                cast_status(tv, state="loading")
                threading.Timer(2 * tv["tries"], lambda: tv["mix"] and not tv["session"] and cast_play(tv, url)).start()
                return
            end_mix(tv)
            cast_status(tv, state="idle", error=text)
        else:
            cast_status(tv, state=state)
    session = cast.Session(address, port, url, changed_state, wait=True)
    tv["session"] = session
    session.begin()


def cast_stop(tv, error=""):
    session, tv["session"], tv["all"] = tv["session"], None, None
    cast_status(tv, state="idle", error=error)
    if session:
        session.stop()


# ---- the website, for TVs that cannot reach it themselves (cast TVs and Roku) ----

def ask_site(path, body):
    req = urllib.request.Request(site() + path, json.dumps(body).encode(),
                                 {"Content-Type": "text/plain", "User-Agent": "CastLink"})
    with urllib.request.urlopen(req, timeout=70) as r:      # a free host can be slow to wake
        return json.loads(r.read())


def tv_key(tv_id):
    """This TV's secret for the website, made once and kept in tv-keys.json."""
    path = os.path.join(ROOT, "tv-keys.json")
    with changed:
        try:
            with open(path) as f:
                keys = json.load(f)
        except (OSError, ValueError):
            keys = {}
        if tv_id not in keys:
            keys[tv_id] = secrets.token_hex(24)
            with open(path, "w") as f:
                json.dump(keys, f, indent=1)
        return keys[tv_id]


def speak_for(tv_id, tv):
    key, ack, code, hello, paired = tv_key(tv_id), 0, "", True, False

    def report():
        sent = None
        while True:
            now = dict(tv["status"], errors=tv["errors"])
            if now != sent and is_online(tv):
                try:
                    ask_site("/api/status", dict(now, key=key))
                    sent = now
                except (OSError, ValueError):
                    pass
            time.sleep(2)
    threading.Thread(target=report, daemon=True).start()
    while True:
        if not is_online(tv):
            time.sleep(3)
            continue
        try:
            reply = ask_site("/api/poll", {"key": key, "name": tv["name"], "ack": ack, "hello": hello})
            hello = False
            for c in reply["commands"]:
                if c["id"] <= ack:
                    continue
                ack = c["id"]
                if c["type"] == "paired":
                    paired = True
                    print(tv["name"], "is paired with the website.")
                elif c["type"] == "play":
                    error = start(tv, clean_items(c["items"]))
                    if error:
                        push(tv, {"type": "fail", "text": error})
                else:
                    push(tv, {"type": c["type"], "value": c.get("value", 0)})
            if reply["code"] != code and not paired:
                code = reply["code"]
                print("Pairing code for %s:  %s %s   (skip this if it is already paired)" % (tv["name"], code[:3], code[3:]))
            sys.stdout.flush()
        except (OSError, ValueError, KeyError, TypeError):
            hello = True
            time.sleep(5)


def watch_for_quiet_tvs():
    speaking = set()
    while site():
        for tv_id, tv in list(tvs.items()):
            if tv_id not in speaking and (tv["cast"] or tv.get("marker")):
                speaking.add(tv_id)
                threading.Thread(target=speak_for, args=(tv_id, tv), daemon=True).start()
        time.sleep(2)


def look_for_cast_tvs():
    while True:
        for key, (name, address, port) in cast.find(local_ip=lan_ip()).items():
            with changed:
                new = "cast" + re.sub(r"\W", "", key) not in tvs
                tv = get_tv("cast" + re.sub(r"\W", "", key), name)
                tv.update(cast=(address, port), seen=time.time())
            if new:
                print("Found a TV to cast to:", name)
                sys.stdout.flush()
        time.sleep(30)


def end_mix(tv):
    with changed:
        mix, tv["mix"] = tv["mix"], None
        tv["job"] += 1
    if mix:
        mix.close()


def start(tv, items, convert=False, everything=None):
    """Begin playing on a TV. Returns an error message or None."""
    tv["all"] = everything      # casting only: all the boxes, while one is full screen
    convert = convert or bool(tv["cast"])
    if len(items) == 1 and not convert:
        end_mix(tv)
        tv.update(items=items, errors=[""])
        push(tv, {"type": "play", "items": items, "kind": mixer.kind_from_name(items[0]) or mixer.probe(items[0])})
        return None
    ffmpeg = mixer.find_ffmpeg()
    if not ffmpeg:
        return "2 and 4 boxes need ffmpeg on your PC. See the README."
    mix = tv["mix"]
    if mix and mix.alive() and mix.any_playing() and len(items) > 1 and len(items) == len(tv["items"]):
        # Same layout: only touch boxes that changed or are not playing.
        for i, url in enumerate(items):
            if url != tv["items"][i] or (url and mix.boxes[i].state != "playing"):
                mix.replace(i, url)
        tv["items"] = items
        push(tv, {"type": "items", "items": items, "states": states(tv)})
        return None
    end_mix(tv)
    tv.update(items=items, errors=[""] * len(items))
    push(tv, {"type": "wait", "items": items})
    threading.Thread(target=combine, args=(tv, items, ffmpeg, tv["job"]), daemon=True).start()
    return None


def states(tv):
    boxes = tv["mix"].boxes if tv["mix"] else []
    tv["errors"] = [b.text for b in boxes]
    return [b.state for b in boxes]


def combine(tv, items, ffmpeg, job):
    def cancelled():
        return tv["job"] != job

    def box_changed():
        mix = tv["mix"]
        if mix and not cancelled():
            now = states(tv)
            if mix.shown:
                push(tv, {"type": "states", "states": now})
    mix = mixer.Mix(ffmpeg, items, box_changed, tv.get("uhd") and not tv.get("simple"),
                    marker=bool(tv["cast"] or tv.get("marker")))
    mix.shown = False
    with changed:
        stale = cancelled()
        if not stale:
            tv["mix"] = mix
    if stale:
        mix.close()
        return
    ready = mix.wait_ready(cancelled)
    if cancelled():
        return
    now = states(tv)
    if not ready:
        problems = [e for e in tv["errors"] if e]
        if not problems:
            print("Combining failed for", tv["name"], "\n", mix.last_log())
        end_mix(tv)
        push(tv, {"type": "fail", "text": "This link %s." % problems[0].replace(", still trying", "")
                  if len(items) == 1 and problems else "None of the links could be opened." if problems
                  else "Your PC could not combine these links."})
        return
    push(tv, {"type": "play", "items": items, "mix": "/mix/%s/index.m3u8" % mix.token,
              "audio": mix.audio_box, "states": now})
    mix.shown = True
    push(tv, {"type": "states", "states": states(tv)})


def from_tv(tv, data):
    """Things the TV asks the PC to do. Returns the reply."""
    action, mix, box = data.get("action"), tv["mix"], data.get("box")
    if action == "stop":
        end_mix(tv)
    elif action == "audio" and mix and box in range(-1, len(mix.boxes)):
        mix.audio_box = box
    elif action == "where" and mix and box in range(len(mix.boxes)):
        b = mix.boxes[box]      # so full screen carries on from the same spot
        return {"position": max(0, int(b.position) - 4) if b.duration else 0}   # the TV runs ~4s behind
    elif action == "play":      # sent through the website, which the TV passes on
        try:
            error = start(tv, clean_items(data.get("items")))
        except ValueError as e:
            error = str(e)
        if error:
            push(tv, {"type": "fail", "text": error})
    elif action in ("again", "convert"):
        try:
            items = clean_items(data.get("items"))
            if data.get("simple"):
                tv["simple"] = True     # this TV could not play the 1440p picture
            end_mix(tv)     # always a fresh start: the TV asks when something is wrong
            start(tv, items, action == "convert")
        except ValueError:
            pass
    return {}


# ---- favourites, kept on the PC so every phone sees the same list ----

def load_favourites():
    try:
        with open(FAVOURITES, encoding="utf-8") as f:
            return [x for x in json.load(f) if x.get("url")]
    except (OSError, ValueError, AttributeError, TypeError):
        return []


def save_favourites(items):
    clean = [{"name": str(x.get("name", ""))[:60], "url": str(x["url"])[:4000]}
             for x in items if isinstance(x, dict) and x.get("url")][:100]
    with open(FAVOURITES + ".new", "w", encoding="utf-8") as f:
        json.dump(clean, f, indent=1)
    os.replace(FAVOURITES + ".new", FAVOURITES)


def keep_awake(on):
    """Stops Windows sleeping while boxes are being combined."""
    if os.name == "nt":
        import ctypes
        ctypes.windll.kernel32.SetThreadExecutionState(0x80000001 if on else 0x80000000)


def start_again(tv):
    items = tv["items"]
    end_mix(tv)
    start(tv, items)


def sweep():
    """Stop combining for TVs that were switched off or left the app."""
    while True:
        time.sleep(10)
        keep_awake(any(tv["mix"] for tv in list(tvs.values())))
        for tv in list(tvs.values()):
            mix = tv["mix"]
            if mix and mix.slips > 3 and mix.size[1] == 720 and mix.shown:
                tv["simple"] = True     # too much for this PC: carry on at 1080p
                start_again(tv)
            elif tv["mix"] and not tv["cast"] and not tv["waiting"] and time.time() - tv["seen"] > 90:
                end_mix(tv)


def end_all():
    for tv in list(tvs.values()):
        if tv["session"]:
            tv["session"].stop()
        end_mix(tv)


class Server(ThreadingHTTPServer):
    daemon_threads = True
    # On Windows, address reuse would let two copies share the port silently.
    allow_reuse_address = os.name != "nt"

    def handle_error(self, request, client_address):
        if not isinstance(sys.exc_info()[1], OSError):
            super().handle_error(request, client_address)


def main():
    try:
        httpd = Server(("0.0.0.0", PORT), Handler)
    except OSError:
        sys.exit("Port %d is busy. CastLink may already be running in another window." % PORT)
    mixer.clean_up()    # closing the window skips the normal tidy-up
    atexit.register(end_all)
    threading.Thread(target=sweep, daemon=True).start()
    threading.Thread(target=look_for_cast_tvs, daemon=True).start()
    threading.Thread(target=watch_for_quiet_tvs, daemon=True).start()
    ip = lan_ip()
    print("CastLink is running. Keep this window open.\n")
    print("  Paste links here:    http://%s:%d" % (ip, PORT))
    print("  PC address for TVs:  %s\n" % ip)
    if site():
        print("  Website:             %s\n" % site())
    if not mixer.find_ffmpeg():
        print("  ffmpeg was not found, so only 1 box will work. See the README.\n")
    sys.stdout.flush()
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
