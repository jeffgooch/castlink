"""The website's /get pages: install files made for this website's own address, and the guides in docs/.

The LG, Samsung and Roku files are put together here when first asked for. The Android one has to be
signed with a private key, so build.py makes it and it is only offered if it was made for this address.
"""
import html
import json
import os
import re
import tempfile
import threading
import zipfile

import build

ROOT = os.path.dirname(os.path.abspath(__file__))
ANDROID = os.path.join(ROOT, "downloads", "CastLink-Android.apk")
APPS = {"lg": ("CastLink-LG.ipk", build.build_lg, "application/octet-stream"),
        "samsung": ("CastLink-Samsung.wgt", build.build_samsung, "application/octet-stream"),
        "roku": ("CastLink-Roku.zip", build.build_roku, "application/zip"),
        "android": ("CastLink-Android.apk", None, "application/vnd.android.package-archive")}
# The desktop apps are built elsewhere (desktop/github-build.yml), so they are files in downloads/ too.
DESKTOP = {"windows": ("CastLink-Windows.exe", "Windows", "application/vnd.microsoft.portable-executable"),
           "mac": ("CastLink-Mac.zip", "Mac", "application/zip"),
           "linux": ("CastLink-Linux.deb", "Linux (.deb)", "application/vnd.debian.binary-package"),
           "linux-other": ("CastLink-Linux.tar.gz", "Linux (.tar.gz)", "application/gzip")}
ARROW = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4v10.5M7.5 10.5L12 15l4.5-4.5M5 19.5h14"/></svg>'
# page -> (guide, name on the list, note on the list)
GUIDES = {"browser": ("docs/tv-browser.md", "Any TV with a web browser", "Works too, no install. The app is better"),
          "lg": ("docs/lg.md", "LG", "Needs a computer. Renew monthly"),
          "samsung": ("docs/samsung.md", "Samsung", "Needs a computer once"),
          "android": ("docs/android-firetv.md", "Fire TV, Google TV, Android TV", "Uses the free Downloader app"),
          "roku": ("docs/roku.md", "Roku", "Needs a computer once. 1 box only"),
          "vizio": ("docs/vizio.md", "Vizio", "Add a Fire TV Stick or a Roku"),
          "desktop": ("docs/desktop.md", "Windows, Mac and Linux", "Optional. For links a browser refuses"),
          "how-to-use": ("docs/how-to-use.md", "How to use CastLink", "Pairing, links, boxes, sound and the remote"),
          "fixing-problems": ("docs/troubleshooting.md", "Fixing problems", "What each message means"),
          "open-source": ("THIRD-PARTY.md", "", "")}
PICTURES = {"/img/" + n: n for n in os.listdir(os.path.join(ROOT, "docs", "images")) if n.endswith((".svg", ".jpg", ".gif", ".webp"))}
PAGE_OF = {os.path.basename(guide[0]): page for page, guide in GUIDES.items()}
made = {}
making = threading.Lock()


def android_ready(address):
    """Only offer the Android file if the app inside it talks to this website."""
    try:
        with zipfile.ZipFile(ANDROID) as z:
            config = z.read("assets/config.js").decode()
        return json.loads(config[config.index("{"):config.rindex("}") + 1])["site"] == address
    except (OSError, KeyError, ValueError, zipfile.BadZipFile):
        return False


def desktop_file(name, address):
    """The path of a desktop app, or None if it is not there or was made for another website."""
    path = os.path.join(ROOT, "downloads", DESKTOP[name][0])
    try:
        with open(os.path.join(ROOT, "downloads", "desktop.json")) as f:
            return path if json.load(f)["site"] == address and os.path.exists(path) else None
    except (OSError, KeyError, ValueError):
        return None


def desktop_version(address):
    """{"build": 2, "name": "0.1.0"} for the desktop apps on offer, so the app can say when it is out of date."""
    try:
        with open(os.path.join(ROOT, "downloads", "desktop.json")) as f:
            about = json.load(f)
        return {"build": about["build"], "name": about["name"]} if desktop_file("windows", address) else None
    except (OSError, KeyError, ValueError):
        return None


def android_version(address):
    """{"code": 7, "name": "1.6"} for the Android file on offer, so the app can say when it is out of date."""
    try:
        with zipfile.ZipFile(ANDROID) as z:
            return json.loads(z.read("assets/version.json")) if android_ready(address) else None
    except (OSError, KeyError, ValueError, zipfile.BadZipFile):
        return None


def app(name, address):
    """(file name, type, bytes), or None if that file is not available."""
    if name in DESKTOP:
        path = desktop_file(name, address)
        if not path:
            return None
        with open(path, "rb") as f:
            return DESKTOP[name][0], DESKTOP[name][2], f.read()
    filename, make, ctype = APPS[name]
    with making:
        if name not in made:
            if make:
                with tempfile.TemporaryDirectory() as folder:
                    out = os.path.join(folder, filename)
                    make("", address, out)
                    with open(out, "rb") as f:
                        made[name] = f.read()
            elif android_ready(address):
                with open(ANDROID, "rb") as f:
                    made[name] = f.read()
            else:
                return None
        return filename, ctype, made[name]


def inline(text):
    def link(m):
        label, to = m.group(1), m.group(2)
        page = PAGE_OF.get(to.split("/")[-1])
        if to.startswith("https://"):
            return '<a href="%s" target="_blank" rel="noopener">%s</a>' % (to, label)
        return '<a href="/get/%s">%s</a>' % (page, label) if page else label
    parts = re.split(r"(`[^`]+`)", html.escape(text))
    for i, part in enumerate(parts):
        if part.startswith("`") and len(part) > 2:
            parts[i] = "<code>%s</code>" % part[1:-1]
    text = "".join(parts)
    text = re.sub(r"\[([^\]]+)\]\(([^)]+)\)", link, text)
    return re.sub(r"\*\*(.+?)\*\*", r"<b>\1</b>", text)


def render(markdown):
    """The small part of Markdown that the guides use."""
    out, kind = [], None
    for line in markdown.splitlines() + [""]:
        item = re.match(r"(?:(\d+)\.|-) (.*)", line)
        want = "table" if line.startswith("|") else ("ol" if item.group(1) else "ul") if item else None
        if kind in ("ol", "ul") and line.startswith("   "):     # a second line under a step
            out[-1] = out[-1][:-5] + "<br>" + inline(line.strip()) + "</li>"
            continue
        if want != kind:
            if kind:
                out.append("</table></div>" if kind == "table" else "</%s>" % kind)
            if want:
                out.append('<div class="wide"><table>' if want == "table" else "<%s>" % want)
            row = "th"
            kind = want
        if item:
            out.append("<li>%s</li>" % inline(item.group(2)))
        elif want:
            if not re.match(r"^[|\-: ]+$", line):
                out.append("<tr>%s</tr>" % "".join(
                    "<%s>%s</%s>" % (row, inline(c.strip()), row) for c in line.strip()[1:-1].split("|")))
                row = "td"
        elif line.startswith("#"):
            level = len(line) - len(line.lstrip("#"))
            out.append("<h%d>%s</h%d>" % (level, inline(line.lstrip("# ")), level))
        elif line.startswith("!["):
            alt, name = re.match(r"!\[(.*?)\]\((?:.*/)?(.+?)\)", line).groups()
            out.append('<img src="/img/%s" alt="%s" loading="lazy">' % (name, html.escape(alt)))
        elif line:
            out.append("<p>%s</p>" % inline(line))
    return "\n".join(out)


def page(name, address):
    """The HTML for /get (name is "") or /get/<name>, or None."""
    host = address.split("://")[-1]
    if not name:
        def cards(names):
            return "".join('<a class="pick" href="/get/%s"><span><b>%s</b><small>%s</small></span><i></i></a>'
                           % (n, GUIDES[n][1], GUIDES[n][2]) for n in names)
        title = "Get CastLink"
        body = ("<h1>Paste a link. Watch it on your TV.</h1>"
                "<p>CastLink plays video links on your TV, one at a time or up to four at once. "
                "You paste them here from any phone or computer. It is free, with no account.</p>"
                + render("![1. Pair your TV. 2. Paste a link. 3. It plays on the TV.](how-it-works.svg)")
                + render("1. **Pair:** open CastLink on your TV and scan the QR code, or type its code on this site. You do this once.\n"
                         "2. **Paste:** choose 1, 2 or 4 boxes, paste your links and press **Play on TV**.\n"
                         "3. **Watch:** the TV plays the video itself, so you can lock your phone or leave the Wi-Fi.")
                + cards(["how-to-use"]) + "<h2>Get it on your TV</h2>"
                + cards(["android", "samsung", "lg", "roku", "vizio", "browser"])
                + '<p class="foot">On a computer, your web browser is enough. There is also '
                  '<a href="/get/desktop">an app for Windows, Mac and Linux</a>.</p>'
                + "<h2>Need a hand?</h2>" + cards(["fixing-problems"])
                + '<p class="foot"><a href="/get/open-source">Open source used in CastLink</a></p>')
    elif name in GUIDES:
        source, title, _ = GUIDES[name]
        title = title or "Open source"
        with open(os.path.join(ROOT, source), encoding="utf-8") as f:
            text = f.read().replace("YOUR-CASTLINK-ADDRESS", host)
        first, _, rest = text.partition("\n")
        button = lower = ""
        if name in APPS:
            if name != "android" or android_ready(address):      # beside the steps that need it
                lower = '<p><a class="go small" href="/%s" download>%sDownload %s</a></p>' % (name, ARROW, APPS[name][0])
                if name == "android":      # most people never need the file: the TV fetches it itself
                    button = "<p>In Downloader on the TV, enter <b>%s/android</b> without https:// in front.</p>" % html.escape(host)
            else:
                button = '<p class="note">The Android file is not ready yet. Use the TV\'s web browser for now.</p>'
        if name == "desktop":
            ready = [n for n in DESKTOP if desktop_file(n, address)]
            button = '<p class="files"><a class="go" href="/tv/">Open in browser</a>%s</p>' % "".join(
                '<a class="go" href="/%s" download>%s%s</a>' % (n, ARROW, DESKTOP[n][1]) for n in ready)
            if not ready:
                button += '<p class="note">The apps are not ready yet. Your web browser works for now.</p>'
        body = '<p class="back"><a href="/get">All TVs</a></p>' + render(first) + button + lower.join(render(part) for part in rest.split("<!-- download -->"))
    else:
        return None
    with open(os.path.join(ROOT, "phone", "get.html"), encoding="utf-8") as f:
        return f.read().replace("{{title}}", html.escape(title)).replace("{{body}}", body).encode()
