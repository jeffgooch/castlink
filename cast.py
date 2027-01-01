"""Plays CastLink on TVs that only accept casting: Vizio, Chromecast, Google TV and
others with Google Cast built in. The PC does the casting; phones only send links.

Speaks the Cast protocol directly (mDNS to find TVs, TLS + small messages to control
them), so there is nothing extra to install.
"""
import json
import socket
import ssl
import struct
import threading
import time

PLAYER = "CC1AD845"             # Google's standard video player, present on every Cast TV
NS = "urn:x-cast:com.google.cast."


# ---- finding TVs (mDNS) ----

def read_name(data, at):
    labels, end, hops = [], None, 0
    while True:
        n = data[at]
        if n >= 0xC0:
            end = at + 2 if end is None else end
            at = (n & 0x3F) << 8 | data[at + 1]
            hops += 1
            if hops > 20:
                raise ValueError("name loop")
        elif n:
            labels.append(data[at + 1:at + 1 + n].decode("utf-8", "replace"))
            at += n + 1
        else:
            return ".".join(labels), at + 1 if end is None else end


def read_reply(data):
    """Returns (id, name, port) of the Cast TV described in one mDNS reply, or None."""
    questions, *counts = struct.unpack(">4H", data[4:12])
    at, port, info = 12, 8009, {}
    for _ in range(questions):
        at = read_name(data, at)[1] + 4
    for _ in range(sum(counts)):
        name, at = read_name(data, at)
        kind, _, _, size = struct.unpack(">HHIH", data[at:at + 10])
        at += 10
        if "_googlecast" in name and kind == 33:
            port = struct.unpack(">H", data[at + 4:at + 6])[0]
        elif "_googlecast" in name and kind == 16:
            i = at
            while i < at + size:
                key, _, value = data[i + 1:i + 1 + data[i]].decode("utf-8", "replace").partition("=")
                info[key] = value
                i += data[i] + 1
        at += size
    if not info.get("id") or port != 8009:              # other ports are speaker groups
        return None
    if info.get("ca", "").isdigit() and not int(info["ca"]) & 1:
        return None                                     # speakers have no screen
    return info["id"], info.get("fn") or info.get("md") or "Cast TV", port


def find(seconds=3, local_ip=""):
    """{id: (name, address, port)} for each Cast TV that answers."""
    ask = struct.pack(">6H", 0, 0, 1, 0, 0, 0) + b"\x0b_googlecast\x04_tcp\x05local\x00" + struct.pack(">HH", 12, 0x8001)
    found = {}
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        s.setsockopt(socket.IPPROTO_IP, socket.IP_MULTICAST_TTL, 2)
        if local_ip:
            s.setsockopt(socket.IPPROTO_IP, socket.IP_MULTICAST_IF, socket.inet_aton(local_ip))
        s.settimeout(0.5)
        end, again = time.time() + seconds, 0
        while time.time() < end:
            if time.time() >= again:
                s.sendto(ask, ("224.0.0.251", 5353))
                again = time.time() + 1
            try:
                data, (address, _) = s.recvfrom(9000)
                tv = read_reply(data)
                if tv:
                    found[tv[0]] = (tv[1], address, tv[2])
            except socket.timeout:
                pass
            except (ValueError, IndexError, struct.error):
                pass
    except OSError:
        pass
    finally:
        s.close()
    return found


# ---- messages ----

def varint(n):
    out = b""
    while n > 127:
        out += bytes([n & 127 | 128])
        n >>= 7
    return out + bytes([n])


def pack(source, target, namespace, body):
    out = b"\x08\x00"
    for field, text in ((2, source), (3, target), (4, namespace)):
        raw = text.encode()
        out += bytes([field << 3 | 2]) + varint(len(raw)) + raw
    raw = json.dumps(body).encode()
    out += b"\x28\x00" + b"\x32" + varint(len(raw)) + raw
    return struct.pack(">I", len(out)) + out


def unpack(data):
    fields, at = {}, 0

    def number():
        nonlocal at
        n = shift = 0
        while True:
            b = data[at]
            at += 1
            n |= (b & 127) << shift
            shift += 7
            if b < 128:
                return n
    while at < len(data):
        key = number()
        if key & 7 == 0:
            fields[key >> 3] = number()
        else:
            size = number()
            fields[key >> 3] = data[at:at + size]
            at += size
    return fields.get(2, b"").decode(), fields.get(4, b"").decode(), json.loads(fields.get(6) or b"{}")


class Session:
    """One video playing on one Cast TV. Calls changed(state, text) as things happen:
    loading, playing, paused, stopped (someone ended it on the TV) or error."""

    def __init__(self, address, port, url, changed, wait=False):
        self.address, self.port, self.url, self.changed = address, port, url, changed
        self.sock = None
        self.app = self.app_session = self.media = None
        self.closed = False
        self.request = 0
        self.lock = threading.Lock()
        if not wait:
            self.begin()

    def begin(self):
        threading.Thread(target=self.run, daemon=True).start()

    def send(self, target, namespace, body):
        if "type" in body and namespace in (NS + "receiver", NS + "media"):
            self.request += 1
            body = dict(body, requestId=self.request)
        with self.lock:
            self.sock.sendall(pack("sender-castlink", target, namespace, body))

    def tell(self, state, text=""):
        if not self.closed:
            self.changed(state, text)

    def read(self, count):
        data = b""
        while len(data) < count:
            piece = self.sock.recv(count - len(data))
            if not piece:
                raise OSError("closed by the TV")
            data += piece
        return data

    def run(self):
        try:
            # Cast TVs use certificates signed by Google for the device, not for an address.
            context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
            context.check_hostname = False
            context.verify_mode = ssl.CERT_NONE
            self.sock = context.wrap_socket(socket.create_connection((self.address, self.port), 8))
            self.sock.settimeout(15)        # the TV answers our ping every 5 seconds
            self.send("receiver-0", NS + "tp.connection", {"type": "CONNECT"})
            self.send("receiver-0", NS + "receiver", {"type": "LAUNCH", "appId": PLAYER})
            threading.Thread(target=self.ping, daemon=True).start()
            while not self.closed:
                size = struct.unpack(">I", self.read(4))[0]
                if size > 1 << 20:
                    raise OSError("unexpected reply")
                self.handle(*unpack(self.read(size)))
        except (OSError, ValueError, IndexError) as e:
            if not self.closed:
                self.tell("error", "Lost the connection to the TV." if self.app else "Could not connect to the TV (%s)." % e)
        self.finish()

    def ping(self):
        while not self.closed:
            try:
                self.send("receiver-0", NS + "tp.heartbeat", {"type": "PING"})
            except (OSError, ValueError):
                return
            time.sleep(5)

    def handle(self, source, namespace, body):
        kind = body.get("type")
        if kind == "PING":
            self.send(source, NS + "tp.heartbeat", {"type": "PONG"})
        elif kind == "RECEIVER_STATUS":
            apps = [a for a in body.get("status", {}).get("applications", []) if a.get("appId") == PLAYER]
            if apps and not self.app:
                self.app, self.app_session = apps[0]["transportId"], apps[0]["sessionId"]
                self.send(self.app, NS + "tp.connection", {"type": "CONNECT"})
                self.send(self.app, NS + "media", {
                    "type": "LOAD", "autoplay": True, "sessionId": self.app_session,
                    "media": {"contentId": self.url, "contentType": "application/x-mpegURL", "streamType": "LIVE",
                              "hlsSegmentFormat": "ts", "hlsVideoSegmentFormat": "mpeg2_ts",
                              "metadata": {"metadataType": 0, "title": "CastLink"}}})
            elif self.app and not any(a["sessionId"] == self.app_session for a in apps):
                self.tell("stopped")
                self.closed = True
        elif kind == "LAUNCH_ERROR":
            self.tell("error", "The TV would not start its player.")
            self.closed = True
        elif kind in ("LOAD_FAILED", "LOAD_CANCELLED"):
            self.tell("error", "The TV could not play the stream.")
            self.closed = True
        elif kind == "MEDIA_STATUS":
            for status in body.get("status", []):
                self.media = status.get("mediaSessionId", self.media)
                state = status.get("playerState")
                if state == "IDLE" and status.get("idleReason"):
                    ended = status["idleReason"] in ("CANCELLED", "INTERRUPTED")
                    self.tell("stopped" if ended else "error", "" if ended else "The TV could not play the stream.")
                    self.closed = True
                elif state in ("PLAYING", "PAUSED", "BUFFERING", "LOADING"):
                    self.tell({"PLAYING": "playing", "PAUSED": "paused"}.get(state, "loading"))
        elif kind == "CLOSE" and source == self.app:
            self.tell("stopped")
            self.closed = True

    def control(self, kind):
        """PLAY or PAUSE"""
        try:
            if self.app and self.media is not None:
                self.send(self.app, NS + "media", {"type": kind, "mediaSessionId": self.media})
        except (OSError, ValueError):
            pass

    def stop(self):
        """Ends playback and returns the TV to its own screen."""
        self.closed = True
        try:
            if self.app_session:
                self.send("receiver-0", NS + "receiver", {"type": "STOP", "sessionId": self.app_session})
        except (OSError, ValueError):
            pass
        self.finish()

    def finish(self):
        self.closed = True
        if self.sock:
            try:
                self.sock.close()
            except OSError:
                pass
