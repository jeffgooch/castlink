"""Works out what a pasted link is, and combines 2 or 4 of them into one picture.

TVs reliably play only one video at a time, so the PC tiles the boxes into a single
HLS stream. Each box has its own ffmpeg that decodes into a small buffer. A steady
clock takes one picture from every buffer and hands them to one
encoder. A box that freezes, drops or ends therefore never holds up the others: it
shows its last picture while it reconnects by itself.

Quality is chosen to suit the material: 50 or 60 pictures a second if any box has
them, and 1440p on a 4K TV when this PC can keep up, which gives each box full 720p.
"""
import array
import os
import re
import shutil
import socket
import subprocess
import tempfile
import threading
import time
import urllib.request
from collections import deque
from urllib.parse import urljoin, urlsplit

AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36"
ROOT = os.path.dirname(os.path.abspath(__file__))
START_TIMEOUT = 45
TEMP = os.path.join(ROOT, "temp")     # stays beside CastLink, not on the system drive
STALL_SECONDS = 12
gpu = {}            # ffmpeg path -> whether it can encode on the graphics card


def find_ffmpeg():
    here = os.path.join(ROOT, "ffmpeg.exe")
    if os.path.isfile(here):
        return here
    found = shutil.which("ffmpeg")
    if found:
        return found
    try:
        import imageio_ffmpeg
        return imageio_ffmpeg.get_ffmpeg_exe()
    except Exception:
        return None


def can_use_gpu(ffmpeg):
    if ffmpeg not in gpu:
        try:
            gpu[ffmpeg] = subprocess.run(
                [ffmpeg, "-loglevel", "quiet", "-nostdin", "-f", "lavfi", "-i", "color=s=640x360:r=30:d=0.2",
                 "-pix_fmt", "yuv420p", "-c:v", "h264_nvenc", "-preset", "p5", "-f", "null", "-"], timeout=15).returncode == 0
        except (OSError, subprocess.TimeoutExpired):
            gpu[ffmpeg] = False
    return gpu[ffmpeg]


# ---- looking at links ----

def kind_from_name(url):
    path = urlsplit(url).path.lower()
    if path.endswith((".m3u8", ".m3u")) or re.search(r"[?&=.]m3u8\b", url, re.I):
        return "hls"
    if path.endswith(".mpd"):
        return "dash"
    m = re.search(r"\.(mp4|m4v|mov|webm|mkv|ts)$", path)
    if not m:
        return ""
    return "mp4" if m.group(1) in ("m4v", "mov") else m.group(1)


def fetch(url, size):
    req = urllib.request.Request(url, headers={"User-Agent": AGENT})
    with urllib.request.urlopen(req, timeout=8) as r:
        ctype = r.headers.get("Content-Type", "").split(";")[0].strip().lower()
        return r.geturl(), ctype, r.read(size)


def probe(url):
    """Kind of a link whose name does not say, from its first bytes. '' if unknown."""
    try:
        _, ctype, head = fetch(url, 1024)
    except Exception:
        return ""
    if head.lstrip(b"\xef\xbb\xbf \r\n").startswith(b"#EXTM3U") or "mpegurl" in ctype:
        return "hls"
    if ctype == "application/dash+xml" or b"<MPD" in head:
        return "dash"
    if ctype in ("text/html", "application/xhtml+xml"):
        return "page"
    return {"video/mp4": "mp4", "video/quicktime": "mp4", "video/webm": "webm",
            "video/x-matroska": "mkv", "video/mp2t": "ts"}.get(ctype, "")


def attributes(line):
    return {k: v.strip('"') for k, v in re.findall(r'([A-Z0-9-]+)=("[^"]*"|[^,]*)', line)}


def pick_variant(text, base, limit):
    """From an HLS master playlist: (video url, separate audio url or None).

    Takes the best version up to `limit` lines: a small box does not need more.
    """
    lines = [l.strip() for l in text.splitlines() if l.strip()]
    choices, audio, hdr = [], {}, []
    for i, line in enumerate(lines):
        if line.startswith("#EXT-X-MEDIA:"):
            a = attributes(line)
            if a.get("TYPE") == "AUDIO" and a.get("URI"):
                if a.get("DEFAULT") == "YES" or a.get("GROUP-ID") not in audio:
                    audio[a.get("GROUP-ID")] = urljoin(base, a["URI"])
        elif line.startswith("#EXT-X-STREAM-INF:"):
            a = attributes(line)
            uri = next((l for l in lines[i + 1:] if not l.startswith("#")), None)
            size = re.match(r"\d+x(\d+)", a.get("RESOLUTION", ""))
            codecs = a.get("CODECS", "")
            if uri and not (codecs and not size and re.fullmatch(r"\s*mp4a[^,]*", codecs)):
                rate = a.get("BANDWIDTH", "0")
                kind = hdr if a.get("VIDEO-RANGE", "SDR") != "SDR" else choices
                kind.append((int(size.group(1)) if size else 0, int(rate) if rate.isdigit() else 0,
                             urljoin(base, uri), a.get("AUDIO")))
    choices = choices or hdr
    if not choices:
        return base, None
    fits = [c for c in choices if c[0] <= limit]
    best = max(fits, key=lambda c: c[:2]) if fits else min(choices, key=lambda c: c[:2])
    return best[2], audio.get(best[3])


class Source:
    """One box, checked and ready for ffmpeg."""

    def __init__(self, url, ffmpeg, limit=720):
        self.error = ""
        self.hopeless = False   # trying again will not help
        self.duration = 0
        self.stream = "0:v:0"   # which video track
        self.rate = 30
        self.height = 0
        self.interlaced = self.hdr = False
        self.matrix = "bt709"
        self.choices = False    # a lower quality version exists
        self.video = url
        self.audio = None       # separate audio playlist, if the stream has one
        self.has_audio = False
        self.live = False
        try:
            self.inspect(url, ffmpeg, limit)
        except Exception as e:
            self.error = "could not be opened (%s)" % (getattr(e, "reason", None) or e or type(e).__name__)

    def inspect(self, url, ffmpeg, limit):
        kind = kind_from_name(url) or probe(url)
        if kind == "page":
            self.error = "is a web page, not a direct video link"
            self.hopeless = True
            return
        if kind == "hls":
            final, _, body = fetch(url, 2000000)
            text = body.decode("utf-8", "replace")
            self.video = final
            if "#EXT-X-STREAM-INF" in text:
                self.choices = text.count("#EXT-X-STREAM-INF") > 1
                self.video, self.audio = pick_variant(text, final, limit)
                text = fetch(self.video, 2000000)[2].decode("utf-8", "replace")
            self.live = "#EXT-X-ENDLIST" not in text
        out = subprocess.run([ffmpeg, "-hide_banner", "-nostdin", "-user_agent", AGENT, "-i", self.video],
                             stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, timeout=25).stderr
        out = out.decode("utf-8", "replace")
        if not re.search(r"Stream #.*Video:", out):
            last = [l for l in out.strip().splitlines() if "At least one output" not in l]
            self.error = "has no video the PC can read"
            if last and not re.search(r"Stream #", out):
                self.error = "could not be opened (%s)" % last[-1].split(": ")[-1].strip()[:120]
            return
        self.look_at_video(out, limit)
        length = re.search(r"Duration: (\d+):(\d+):(\d+)", out)
        if length and not self.live:
            h, m, sec = map(int, length.groups())
            self.duration = h * 3600 + m * 60 + sec
        self.has_audio = bool(self.audio or re.search(r"Stream #.*Audio:", out))


    def look_at_video(self, out, limit):
        """Picks the best track and notes how it must be treated to look right."""
        best = None
        for index, line in re.findall(r"Stream #0:(\d+)[^\n]*?Video: ([^\n]*)", out):
            size = re.search(r"\b(\d{2,5})x(\d{2,5})\b", line)
            if not size or "attached pic" in line:
                continue
            height = int(size.group(2))
            score = (height <= limit, height if height <= limit else -height)
            if best is None or score > best[0]:
                best = (score, index, line, height)
        if not best:
            return
        _, index, line, self.height = best
        self.stream = "0:" + index
        rate = re.search(r"([\d.]+) fps", line) or re.search(r"([\d.]+) tbr", line)
        self.rate = float(rate.group(1)) if rate else 30
        self.interlaced = bool(re.search(r"(top|bottom) (coded )?first", line))
        if self.interlaced and self.rate < 31:
            self.rate *= 2      # each half-picture becomes a full one, as a TV does it
        self.hdr = bool(re.search(r"smpte2084|arib-std-b67", line))
        old = re.search(r"smpte170m|bt470bg|bt601", line)
        # Untagged video follows the usual rule: standard definition uses the old colours.
        self.matrix = "bt601" if old or ("bt709" not in line and self.height < 720) else "bt709"

    def filters(self, w, h, fps):
        """Turns the source into exactly w x h, fps, normal TV colours."""
        chain = ["yadif=mode=1:deint=1"] if self.interlaced else []
        chain.append("fps=%d:start_time=0" % fps)
        fit = "scale=%d:%d:force_original_aspect_ratio=decrease:flags=lanczos+accurate_rnd+full_chroma_int" % (w, h)
        if self.hdr:
            chain += [fit, "zscale=t=linear:npl=203,format=gbrpf32le,zscale=p=bt709,tonemap=mobius:param=0.8:peak=5:desat=0,"
                           "zscale=t=bt709:m=bt709:r=tv"]
        else:
            chain.append(fit + ":in_color_matrix=%s:out_color_matrix=bt709:out_range=tv" % self.matrix)
        return ",".join(chain + ["format=yuv420p", "pad=%d:%d:(ow-iw)/2:(oh-ih)/2" % (w, h), "setsar=1"])


def pick_rate(rates):
    """One rate that suits every box: smooth for sport, exact for film and European TV."""
    top = max(rates or [30])
    if top > 31:
        return 50 if 49 < top < 51 else 60
    if len(set(round(r) for r in rates)) == 1 and round(top) in (24, 25):
        return round(top)
    return 30


def listen():
    """A one-time local socket for ffmpeg to connect to, and its address."""
    s = socket.socket()
    s.setsockopt(socket.SOL_SOCKET, socket.SO_RCVBUF, 1 << 20)
    s.bind(("127.0.0.1", 0))
    s.listen(1)
    s.settimeout(0.5)
    return s, "tcp://127.0.0.1:%d" % s.getsockname()[1]


def accept(listener, proc, seconds=30):
    end = time.time() + seconds
    while time.time() < end:
        try:
            conn = listener.accept()[0]
            conn.settimeout(STALL_SECONDS)
            return conn
        except socket.timeout:
            if proc.poll() is not None:
                break
    raise OSError("ffmpeg did not start")


def clean_up():
    """Removes video pieces left behind if CastLink was closed while playing."""
    shutil.rmtree(TEMP, ignore_errors=True)


def end_process(proc):
    if proc.poll() is None:
        proc.kill()
    proc.wait()


class Box:
    """One link, kept playing: decodes, buffers, reconnects, and loops when it ends."""

    def __init__(self, url, mix):
        self.url, self.mix, self.ffmpeg = url, mix, mix.ffmpeg
        self.size, self.changed = mix.size, mix.changed
        self.limit = 1080           # best version of the stream to use, in lines
        self.starved = []           # when the picture last ran dry
        self.step_down = False
        self.source = None          # set once the link has been looked at
        self.state = "loading" if url else "empty"   # loading, playing, reconnecting, error, empty
        self.text = ""
        self.has_audio = False
        self.duration = 0
        self.position = 0           # seconds into a recording, as shown
        self.last = self.black = None
        self.video, self.audio = deque(), bytearray()
        self.owed = 0               # sound to drop because its picture already went out
        self.filling = True
        self.closed = False
        self.proc = None
        self.cond = threading.Condition()
        if url:
            threading.Thread(target=self.run, daemon=True).start()

    def set_state(self, state, text=""):
        if self.closed or (state, text) == (self.state, self.text):
            return
        self.state, self.text = state, text
        self.changed()

    # -- filling the buffer --
    def run(self):
        failures, start = 0, 0
        while not self.closed:
            source = self.source = Source(self.url, self.ffmpeg, self.limit)
            self.mix.agreed.wait()      # every box runs at the same size and rate
            if self.closed:
                return
            fps, self.step_down = self.mix.fps, False
            self.size = self.mix.size
            if source.hopeless:
                self.set_state("error", source.error)
                return
            shown = 0
            if not source.error:
                self.has_audio, self.duration = source.has_audio, source.duration
                shown = self.decode(source, start)
            if self.closed:
                return
            if shown > 10:
                failures = 0
            if self.step_down:
                start = start + shown if source.duration else 0
                continue
            reached = start + shown
            if source.duration and shown and reached >= source.duration - 5:
                start = 0           # finished: loop
                continue
            start = reached if source.duration else 0
            failures += 1
            if self.last is None:
                self.set_state("error", (source.error or "stopped responding") + ", still trying")
            else:
                self.set_state("reconnecting", "dropped out, reconnecting")
            with self.cond:
                self.cond.wait_for(lambda: self.closed, min(2 ** (failures - 1), 15))

    def decode(self, source, start):
        """Runs ffmpeg until it ends or stalls. Returns seconds of video received."""
        w, h = self.size
        fps = self.mix.fps
        with self.cond:     # let the previous run play out, so sound and picture restart together
            self.cond.wait_for(lambda: self.closed or not self.video, 3)
            self.video.clear()
            del self.audio[:]
            self.owed, self.filling, self.position = 0, True, start
        cmd = [self.ffmpeg, "-hide_banner", "-loglevel", "error", "-nostdin"]
        for url in filter(None, (source.video, source.audio)):
            if start:
                cmd += ["-ss", str(int(start))]
            cmd += ["-user_agent", AGENT, "-rw_timeout", "15000000", "-reconnect", "1",
                    "-reconnect_streamed", "1", "-reconnect_delay_max", "4", "-i", url]
        video_in, video_at = listen()
        audio_in, audio_at = listen()
        cmd += ["-map", source.stream, "-vf", source.filters(w, h, fps), "-f", "rawvideo", video_at]
        if source.has_audio:
            cmd += ["-map", "%d:a:0" % (1 if source.audio else 0), "-af", "aresample=48000:async=1000:first_pts=0",
                    "-ac", "2", "-f", "s16le", audio_at]
        frames, conns = 0, []
        self.proc = proc = subprocess.Popen(cmd, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                                            stderr=subprocess.DEVNULL)
        try:
            conns.append(accept(video_in, proc))
            if source.has_audio:
                conns.append(accept(audio_in, proc))
                threading.Thread(target=self.read_audio, args=(conns[1],), daemon=True).start()
            size = w * h * 3 // 2
            while not self.closed and not self.step_down:
                frame = bytearray(size)
                view, got = memoryview(frame), 0
                while got < size:
                    n = conns[0].recv_into(view[got:])
                    if not n:
                        return frames / fps
                    got += n
                frames += 1
                with self.cond:
                    self.cond.wait_for(lambda: self.closed or len(self.video) < fps)
                    self.video.append(frame)
                if frames == 1:
                    self.set_state("playing")
        except OSError:
            pass            # stalled, refused, or closed
        finally:
            end_process(proc)
            for c in conns + [video_in, audio_in]:
                c.close()
        return frames / fps

    def read_audio(self, conn):
        conn.settimeout(None)
        try:
            while not self.closed:
                data = conn.recv(65536)
                if not data:
                    return
                with self.cond:
                    self.cond.wait_for(lambda: self.closed or len(self.audio) < 48000 * 4 * 20)
                    self.audio += data
        except OSError:
            pass

    # -- emptying it, once per tick --
    def take(self):
        """The next picture and its sound. Repeats the last picture if none is ready."""
        fps, silence, need = self.mix.fps, self.mix.silence, len(self.mix.silence)
        with self.cond:
            ready = len(self.video)
            if self.filling and ready >= fps // 2:
                self.filling = False
            if not ready and not self.filling:
                self.filling = True
                self.ran_dry()
            if self.filling and (ready == 0 or self.state == "playing"):
                return self.last or self.mix.black, silence
            if self.owed:
                drop = min(self.owed, len(self.audio))
                del self.audio[:drop]
                self.owed -= drop
            sound = silence
            if self.has_audio:
                if len(self.audio) >= need:
                    sound = bytes(self.audio[:need])
                    del self.audio[:need]
                elif ready < fps - 2:
                    return self.last or self.mix.black, silence     # sound is a moment late: wait for it
                else:
                    self.owed += need         # no sound coming: carry on without it
            self.last = self.video.popleft()
            self.position += 1 / fps
            self.cond.notify_all()
            return self.last, sound

    def ran_dry(self):
        """Internet too slow for this version: after three gaps in a minute use a lighter one."""
        if self.state != "playing" or not self.source.choices or self.limit <= 360:
            return
        now = time.time()
        self.starved = [t for t in self.starved if now - t < 60] + [now]
        if len(self.starved) >= 3:
            self.starved = []
            self.limit = max(t for t in (360, 480, 720) if t < self.limit)
            self.step_down = True

    def close(self):
        with self.cond:
            self.closed = True
            self.cond.notify_all()
        if self.proc and self.proc.poll() is None:
            self.proc.kill()


def blend(old, new):
    a, b = array.array("h", old), array.array("h", new)
    n = len(a)
    return array.array("h", [int(a[i] + (b[i] - a[i]) * (i & ~1) / n) for i in range(n)]).tobytes()


class Mix:
    """1, 2 or 4 boxes as one HLS stream. One box is for links the TV cannot play itself."""

    def __init__(self, ffmpeg, urls, changed, uhd=False, marker=False):
        self.marker = marker and len(urls) > 1      # draw the sound border into the picture
        self.marked, self.marked_at = None, 0
        self.ffmpeg, self.changed, self.uhd = ffmpeg, changed, uhd
        self.fps, self.size = 30, (960, 540)
        self.agreed = threading.Event()     # set once size and rate are decided
        self.slips = 0                      # times this PC fell a second behind
        os.makedirs(TEMP, exist_ok=True)
        self.folder = tempfile.mkdtemp(prefix="castlink-", dir=TEMP)
        self.token = os.path.basename(self.folder)
        self.audio_box = 0          # -1 is muted
        self.closed = False
        self.proc = None
        self.log = open(os.path.join(self.folder, "ffmpeg.log"), "w+b")
        self.boxes = []
        self.boxes = [Box(u, self) for u in urls]
        threading.Thread(target=self.run, daemon=True).start()

    def replace(self, i, url):
        old = self.boxes[i]
        self.boxes[i] = Box(url, self)
        old.close()

    def settled(self):
        """Every box has either a picture or an answer."""
        return all(b.state != "loading" for b in self.boxes)

    def any_playing(self):
        return any(b.state == "playing" for b in self.boxes)

    def agree(self):
        """Looks at every link first, then settles on a picture size and rate."""
        end, soon = time.time() + START_TIMEOUT, None
        while not self.closed and time.time() < end:
            looked = [b.source for b in self.boxes if b.url]
            if all(looked) and all(s.error or s.height for s in looked):
                break
            if any(s and s.height for s in looked):
                soon = soon or time.time() + 4
                if time.time() > soon:
                    break
            time.sleep(0.03)
        good = [b.source for b in self.boxes if b.source and b.source.height and not b.source.error]
        self.fps = pick_rate([s.rate for s in good])
        self.gpu = can_use_gpu(self.ffmpeg)
        if len(self.boxes) == 1:
            w, h = 1920, 1080
        elif self.uhd and (self.gpu or self.fps <= 30) and any(s.height > 540 for s in good):
            w, h = 1280, 720
        else:
            w, h = 960, 540
        self.size = (w, h)
        self.silence = bytes(48000 // self.fps * 4)     # 16-bit stereo, one picture long
        self.black = b"\x10" * (w * h) + b"\x80" * (w * h // 2)
        self.agreed.set()

    def encoder(self):
        big = self.size[1] == 720
        most = (24 if big else 16) + (8 if self.fps > 30 else 0)
        if self.gpu:
            how = ["-c:v", "h264_nvenc", "-preset", "p5", "-tune", "hq", "-rc", "vbr", "-cq", "19", "-b:v", "0",
                   "-spatial-aq", "1", "-bf", "2", "-no-scenecut", "1"]
        else:
            how = ["-c:v", "libx264", "-preset", "veryfast", "-crf", "18", "-bf", "2", "-sc_threshold", "0"]
        return how + ["-profile:v", "high", "-maxrate", "%dM" % most, "-bufsize", "%dM" % most,
                      "-g", str(self.fps), "-keyint_min", str(self.fps), "-pix_fmt", "yuv420p",
                      "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-color_range", "tv"]

    def run(self):
        self.agree()
        end = time.time() + START_TIMEOUT
        soon = None
        while not self.closed and time.time() < end:    # give slower boxes a moment to join in
            if self.any_playing():
                soon = soon or time.time() + 4
                if self.settled() or time.time() > soon:
                    break
            time.sleep(0.05)
        if self.closed or not self.any_playing():
            return
        self.audio_box = next((i for i, b in enumerate(self.boxes) if b.state == "playing" and b.has_audio), 0)
        count = len(self.boxes)
        video_in, video_at = listen()
        audio_in, audio_at = listen()
        layout = {1: "null", 2: "tile=2x1,pad=iw:iw*9/16:0:(oh-ih)/2", 4: "tile=2x2"}[count]
        cmd = [self.ffmpeg, "-hide_banner", "-loglevel", "error", "-nostdin",
               "-probesize", "32", "-analyzeduration", "0", "-thread_queue_size", "512", "-f", "s16le", "-ar", "48000", "-ac", "2", "-i", audio_at,
               "-probesize", "32", "-analyzeduration", "0", "-thread_queue_size", "16", "-f", "rawvideo", "-pix_fmt", "yuv420p", "-s", "%dx%d" % self.size,
               "-r", str(self.fps * count), "-i", video_at,
               "-filter_complex", "[1:v]%s,setsar=1[v]" % layout, "-map", "[v]", "-map", "0:a",
               "-r", str(self.fps)] + self.encoder() + ["-c:a", "aac", "-b:a", "256k",
               "-f", "hls", "-hls_time", "1", "-hls_list_size", "10", "-hls_delete_threshold", "10",
               "-hls_flags", "delete_segments+independent_segments+temp_file",
               "-hls_segment_filename", os.path.join(self.folder, "s%d.ts"),
               os.path.join(self.folder, "index.m3u8")]
        self.proc = subprocess.Popen(cmd, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=self.log)
        conns = []
        try:
            conns.append(accept(audio_in, self.proc))
            audio_out = conns[0]
            early = self.fps // 2        # ffmpeg wants some sound before it opens the pictures
            audio_out.sendall(self.silence * early)
            conns.append(accept(video_in, self.proc))
            video_out = conns[1]
            due, heard = time.time(), self.audio_box
            while not self.closed:
                taken = [b.take() for b in list(self.boxes)]
                k = self.audio_box
                if early:
                    early -= 1      # already sent, as silence
                else:
                    sound = taken[k][1] if 0 <= k < count else self.silence
                    if k != heard:      # blend over one picture, so switching does not click
                        sound = blend(taken[heard][1] if 0 <= heard < count else self.silence, sound)
                        heard = k
                    audio_out.sendall(sound)
                for i, (picture, _) in enumerate(taken):
                    video_out.sendall(self.with_border(picture) if self.marker and i == k else picture)
                due += 1 / self.fps
                wait = due - time.time()
                if wait > 0:
                    time.sleep(wait)
                elif wait < -1:
                    self.slips += 1
                    due = time.time()           # the PC was busy: do not race to catch up
        except OSError:
            pass
        finally:
            end_process(self.proc)
            for c in conns + [video_in, audio_in]:
                c.close()

    def with_border(self, picture):
        """Gold frame round the box with the sound, for TVs where CastLink cannot draw on
        top of the video. Thick for five seconds after a change, then thin."""
        if self.marked != self.audio_box:
            self.marked, self.marked_at = self.audio_box, time.time()
        t = 12 if time.time() - self.marked_at < 5 else 4
        w, h = self.size
        out = bytearray(picture)
        # (start of plane, width, height, thickness, value) for brightness and two colours
        for at, pw, ph, n, v in ((0, w, h, t, 197), (w * h, w // 2, h // 2, t // 2, 75),
                                 (w * h * 5 // 4, w // 2, h // 2, t // 2, 150)):
            band, side = bytes([v]) * (pw * n), bytes([v]) * n
            out[at:at + pw * n] = band
            out[at + pw * (ph - n):at + pw * ph] = band
            for row in range(at + pw * n, at + pw * (ph - n), pw):
                out[row:row + n] = side
                out[row + pw - n:row + pw] = side
        return out

    def segments(self):
        try:
            with open(os.path.join(self.folder, "index.m3u8")) as f:
                return f.read().count("#EXTINF")
        except OSError:
            return 0

    def alive(self):
        return not self.closed and (self.proc is None or self.proc.poll() is None)

    def wait_ready(self, cancelled):
        end = time.time() + START_TIMEOUT + 15
        while time.time() < end and not cancelled() and self.alive():
            if self.segments() >= 3:
                return True
            if self.settled() and not self.any_playing():
                return False
            time.sleep(0.1)
        return False

    def last_log(self):
        self.log.flush()
        with open(self.log.name, "rb") as f:
            return f.read()[-1500:].decode("utf-8", "replace")

    def close(self):
        self.closed = True
        self.agreed.set()
        for b in self.boxes:
            b.close()
        if self.proc:
            end_process(self.proc)
        self.log.close()
        shutil.rmtree(self.folder, ignore_errors=True)
