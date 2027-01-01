"""Packages the TV app:  python build.py [PC address]

Put your website address in site.txt (for example https://castlink-abc.onrender.com)
to have the TVs use it.

Writes dist/CastLink-LG.ipk, dist/CastLink-Samsung.wgt, dist/CastLink-Roku.zip and,
if the Android tools are there, dist/CastLink-Android.apk with this PC's address
filled in, so the TV finds it without typing. The .wgt is unsigned: the installer
signs it for your TV.
"""
import gzip
import io
import json
import os
import shutil
import sys
import tarfile
import time
import zipfile

ROOT = os.path.dirname(os.path.abspath(__file__))
SOURCES = ["index.html", "style.css", "logo.png", "mark.png", "stream.js", "player.js", "grid.js", "app.js"]
LIBRARIES = ["hls.min.js", "qrcode.js"]     # open source, see THIRD-PARTY.md


def read(*parts):
    with open(os.path.join(ROOT, *parts), "rb") as f:
        return f.read()


def app_files(server, address, scripts=b""):
    files = {name: read("tv", name) for name in SOURCES}
    files.update({name: read("vendor", name) for name in LIBRARIES})
    files["index.html"] = files["index.html"].replace(b"<!--PLATFORM_SCRIPTS-->", scripts)
    files["config.js"] = ("var CASTLINK_CONFIG = %s;\n" % json.dumps({"server": server, "site": address, "version": json.loads(read("platform", "appinfo.json").decode())["version"]})).encode()
    files["THIRD-PARTY.txt"] = read("THIRD-PARTY.md") + b"\n\n## hls.js\n\n" + read("vendor", "LICENSE-hls.js.txt")
    return files


def tar_gz(files):
    """tar.gz with root-owned entries and every parent folder listed."""
    raw, now, made = io.BytesIO(), int(time.time()), set()
    with tarfile.open(fileobj=raw, mode="w", format=tarfile.GNU_FORMAT) as tar:
        for name, data in files.items():
            parts = name.split("/")[:-1]
            for i in range(1, len(parts) + 1):
                folder = "/".join(parts[:i])
                if folder not in made:
                    made.add(folder)
                    d = tarfile.TarInfo(folder)
                    d.type, d.mode, d.mtime = tarfile.DIRTYPE, 0o755, now
                    tar.addfile(d)
            t = tarfile.TarInfo(name)
            t.size, t.mode, t.mtime = len(data), 0o644, now
            tar.addfile(t, io.BytesIO(data))
    return gzip.compress(raw.getvalue())


def build_lg(server, address, out):
    info = json.loads(read("platform", "appinfo.json").decode())
    app, version = info["id"], info["version"]
    files = app_files(server, address)
    files["appinfo.json"] = read("platform", "appinfo.json")
    files["icon.png"] = read("platform", "icon80.png")
    files["largeIcon.png"] = read("platform", "icon130.png")
    data = {"usr/palm/applications/%s/%s" % (app, n): d for n, d in files.items()}
    data["usr/palm/packages/%s/packageinfo.json" % app] = json.dumps(
        {"id": app, "version": version, "app": app}, indent=2).encode()
    control = ("Package: %s\nVersion: %s\nSection: misc\nPriority: optional\nArchitecture: all\n"
               "Installed-Size: %d\nMaintainer: N/A <nobody@example.com>\nDescription: This is a webOS application.\n"
               "webOS-Package-Format-Version: 2\nwebOS-Packager-Version: x.y.x\n"
               % (app, version, sum(map(len, files.values())))).encode()
    with open(out, "wb") as f:      # an .ipk is a Debian-style ar archive
        f.write(b"!<arch>\n")
        for name, body in (("debian-binary", b"2.0\n"), ("control.tar.gz", tar_gz({"control": control})),
                           ("data.tar.gz", tar_gz(data))):
            f.write(("%-16s%-12d%-6d%-6d%-8s%-10d`\n" % (name, time.time(), 0, 0, "100644", len(body))).encode())
            f.write(body + (b"\n" if len(body) % 2 else b""))


def build_samsung(server, address, out):
    files = app_files(server, address, b'<script src="$WEBAPIS/webapis/webapis.js"></script>')
    files["config.xml"] = read("platform", "config.xml")
    files["icon.png"] = read("platform", "icon512.png")
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:
        for name, data in files.items():
            z.writestr(name, data)


def build_roku(server, address, out):
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:
        for folder, _, names in os.walk(os.path.join(ROOT, "roku")):
            for name in names:
                full = os.path.join(folder, name)
                with open(full, "rb") as f:
                    data = f.read().replace(
                        b"PC_ADDRESS", server.encode()).replace(b"SITE_ADDRESS", address.encode()) if name.endswith(".brs") else f.read()
                z.writestr(os.path.relpath(full, os.path.join(ROOT, "roku")).replace(os.sep, "/"), data)


if __name__ == "__main__":
    from castlink import PORT, lan_ip, site
    # With a website the TVs need no PC, so none is built in unless you name one.
    ip = sys.argv[1] if len(sys.argv) > 1 else "" if site() else lan_ip()
    server = ip if not ip or ":" in ip else "%s:%d" % (ip, PORT)
    os.makedirs(os.path.join(ROOT, "dist"), exist_ok=True)
    for build, name in ((build_lg, "CastLink-LG.ipk"), (build_samsung, "CastLink-Samsung.wgt"),
                        (build_roku, "CastLink-Roku.zip")):
        build(server, site(), os.path.join(ROOT, "dist", name))
        print("dist/" + name)
    sys.path.insert(0, os.path.join(ROOT, "android"))
    import build_apk
    if build_apk.tools():
        build_apk.build(app_files(server, site()), os.path.join(ROOT, "dist", "CastLink-Android.apk"))
        print("dist/CastLink-Android.apk")
        if site() and not server:       # the website offers this copy, so it goes to GitHub
            os.makedirs(os.path.join(ROOT, "downloads"), exist_ok=True)
            shutil.copy(os.path.join(ROOT, "dist", "CastLink-Android.apk"), os.path.join(ROOT, "downloads"))
            print("downloads/CastLink-Android.apk")
    else:
        print("Android skipped: its build tools are not installed (see android/build_apk.py)")
    print("PC address inside:", server or "none")
    print("Website inside:", site() or "none (no site.txt)")
