"""Makes the desktop app for the system it runs on:  python desktop/build_desktop.py

Needs Rust (https://rustup.rs) and Pillow. Linux also needs libwebkit2gtk-4.1-dev. The website's address
comes from site.txt. Writes dist/CastLink-Windows.exe, dist/CastLink-Mac.zip, or dist/CastLink-Linux.deb
and dist/CastLink-Linux.tar.gz.
"""
import gzip
import io
import json
import os
import plistlib
import re
import shutil
import struct
import subprocess
import sys
import tarfile
import time

from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, ROOT)
import build
from castlink import site

DIST = os.path.join(ROOT, "dist")


def version():
    return json.loads(build.read("platform", "appinfo.json").decode())["version"]


def compile(target=None):
    """Builds the program and returns where it is."""
    command = ["cargo", "build", "--release", "--locked"] + (["--target", target] if target else [])
    subprocess.run(command, cwd=HERE, check=True, env=dict(os.environ, CASTLINK_SITE=site()))
    return os.path.join(HERE, "target", target or "", "release", "castlink" + (".exe" if os.name == "nt" else ""))


def picture(kind, sizes=None):
    out = io.BytesIO()
    with Image.open(os.path.join(ROOT, "platform", "icon512.png")) as im:
        im.convert("RGBA").save(out, kind, **({"sizes": sizes} if sizes else {}))
    return out.getvalue()


# ---- Windows ----
def version_block(name):
    """The name and version Windows shows for the program."""
    def node(key, value=b"", text=False, inside=b""):
        head = key.encode("utf-16le") + b"\0\0"
        head += b"\0" * (-(6 + len(head)) % 4)
        body = head + value
        if inside:
            body += b"\0" * (-(6 + len(body)) % 4) + inside
        return struct.pack("<HHH", 6 + len(body), len(value) // 2 if text else len(value), int(text)) + body

    def join(nodes):
        return b"".join(n + b"\0" * (-len(n) % 4) for n in nodes)
    a, b, c = (int(n) for n in name.split("."))
    fixed = struct.pack("<13I", 0xFEEF04BD, 0x10000, a << 16 | b, c << 16, a << 16 | b, c << 16, 0x3F, 0, 0x40004, 1, 0, 0, 0)
    words = {"FileDescription": "CastLink", "ProductName": "CastLink", "InternalName": "CastLink", "OriginalFilename": "CastLink.exe",
             "CompanyName": "CastLink", "FileVersion": name, "ProductVersion": name}
    strings = node("StringFileInfo", text=True, inside=node("040904B0", text=True, inside=join(
        node(k, (v + "\0").encode("utf-16le"), True) for k, v in words.items())))
    return node("VS_VERSION_INFO", fixed, inside=join([strings, node("VarFileInfo", text=True, inside=node(
        "Translation", struct.pack("<HH", 0x409, 1200)))]))


def brand(exe):
    """Gives a Windows program CastLink's icon and name."""
    import ctypes
    from ctypes import wintypes as w
    k = ctypes.WinDLL("kernel32", use_last_error=True)
    k.BeginUpdateResourceW.restype = w.HANDLE
    k.BeginUpdateResourceW.argtypes = [w.LPCWSTR, w.BOOL]
    k.UpdateResourceW.argtypes = [w.HANDLE, ctypes.c_void_p, ctypes.c_void_p, w.WORD, ctypes.c_char_p, w.DWORD]
    k.EndUpdateResourceW.argtypes = [w.HANDLE, w.BOOL]
    ico = picture("ICO", [(n, n) for n in (16, 24, 32, 48, 64, 128, 256)])
    count = struct.unpack("<HHH", ico[:6])[2]
    group, images = struct.pack("<HHH", 0, 1, count), []
    for i in range(count):
        entry = ico[6 + 16 * i:22 + 16 * i]
        size, at = struct.unpack("<II", entry[8:])
        group += entry[:12] + struct.pack("<H", 200 + i)      # past Electron's own pictures
        images.append(ico[at:at + size])
    h = k.BeginUpdateResourceW(exe, False)
    ok = bool(h)
    for kind, name, data in [(3, 200 + i, d) for i, d in enumerate(images)] + [(14, 1, group), (16, 1, version_block(version()))]:
        ok = ok and k.UpdateResourceW(h, kind, name, 0x409, data, len(data))
    if not (ok and k.EndUpdateResourceW(h, False)):
        raise ctypes.WinError(ctypes.get_last_error())


def windows():
    out = os.path.join(DIST, "CastLink-Windows.exe")
    shutil.copy(compile(), out)
    brand(out)
    return [out]


# ---- Mac ----
def mac():
    """One app for both kinds of Mac. Signed by nobody, so macOS asks before it opens the first time."""
    app, out = os.path.join(DIST, "CastLink.app"), os.path.join(DIST, "CastLink-Mac.zip")
    shutil.rmtree(app, ignore_errors=True)
    os.makedirs(os.path.join(app, "Contents", "MacOS"))
    os.makedirs(os.path.join(app, "Contents", "Resources"))
    both = [compile("aarch64-apple-darwin"), compile("x86_64-apple-darwin")]
    subprocess.run(["lipo", "-create", "-output", os.path.join(app, "Contents", "MacOS", "CastLink")] + both, check=True)
    with open(os.path.join(app, "Contents", "Resources", "CastLink.icns"), "wb") as f:
        f.write(picture("ICNS"))
    with open(os.path.join(app, "Contents", "Info.plist"), "wb") as f:
        plistlib.dump({"CFBundleName": "CastLink", "CFBundleDisplayName": "CastLink", "CFBundleIdentifier": "app.castlink.desktop",
                       "CFBundleExecutable": "CastLink", "CFBundleIconFile": "CastLink", "CFBundlePackageType": "APPL",
                       "CFBundleShortVersionString": version(), "CFBundleVersion": version(), "LSMinimumSystemVersion": "11.0",
                       "NSHighResolutionCapable": True, "LSApplicationCategoryType": "public.app-category.video",
                       # "Open With" in the Finder. Alternate: it never becomes the usual player by itself
                       "CFBundleDocumentTypes": [{"CFBundleTypeName": "Video", "CFBundleTypeRole": "Viewer", "LSHandlerRank": "Alternate",
                                                  "LSItemContentTypes": ["public.movie"]}],
                       "NSAppTransportSecurity": {"NSAllowsArbitraryLoads": True}}, f)      # links that start with http://
    subprocess.run(["codesign", "--force", "--sign", "-", app], check=True)      # a seal without a name: Apple chips need one
    subprocess.run(["ditto", "-c", "-k", "--keepParent", app, out], check=True)
    return [out]


# ---- Linux ----
DESKTOP = """[Desktop Entry]
Type=Application
Name=CastLink
Comment=Play video links sent from your phone
Exec=castlink %F
Icon=castlink
Terminal=false
Categories=AudioVideo;Video;Player;
MimeType=video/mp4;video/quicktime;video/webm;video/x-matroska;video/mp2t;video/mpeg;video/ogg;video/x-msvideo;
"""
NEEDS = ("libwebkit2gtk-4.1-0 (>= 2.40), libgtk-3-0 | libgtk-3-0t64, gstreamer1.0-plugins-good, gstreamer1.0-plugins-bad, "
         "gstreamer1.0-libav, xdg-utils")


def tar_gz(entries):
    raw, folders = io.BytesIO(), set()
    with tarfile.open(fileobj=raw, mode="w", format=tarfile.GNU_FORMAT) as tar:
        for name, (data, mode) in entries.items():
            parts = name.split("/")[:-1]
            for i in range(1, len(parts) + 1):
                folder = "/".join(parts[:i])
                if folder not in folders and folder != ".":
                    folders.add(folder)
                    d = tarfile.TarInfo(folder)
                    d.type, d.mode, d.mtime = tarfile.DIRTYPE, 0o755, int(time.time())
                    tar.addfile(d)
            t = tarfile.TarInfo(name)
            t.size, t.mode, t.mtime = len(data), mode, int(time.time())
            tar.addfile(t, io.BytesIO(data))
    return gzip.compress(raw.getvalue(), 6)


def linux():
    with open(compile(), "rb") as f:
        program = f.read()
    icon = build.read("platform", "icon512.png")
    packed = {"./usr/bin/castlink": (program, 0o755),
              "./usr/share/applications/castlink.desktop": (DESKTOP.encode(), 0o644),
              "./usr/share/icons/hicolor/512x512/apps/castlink.png": (icon, 0o644),
              "./usr/share/doc/castlink/copyright": (build.read("LICENSE") + b"\n\n" + build.read("desktop", "LICENSES.txt"), 0o644)}
    control = ("Package: castlink\nVersion: %s\nSection: video\nPriority: optional\nArchitecture: amd64\nInstalled-Size: %d\n"
               "Depends: %s\nMaintainer: CastLink <nobody@example.com>\nDescription: Play video links sent from your phone\n"
               % (version(), len(program) // 1024, NEEDS)).encode()
    deb, loose = os.path.join(DIST, "CastLink-Linux.deb"), os.path.join(DIST, "CastLink-Linux.tar.gz")
    with open(deb, "wb") as f:
        f.write(b"!<arch>\n")
        for name, body in (("debian-binary", b"2.0\n"), ("control.tar.gz", tar_gz({"./control": (control, 0o644)})), ("data.tar.gz", tar_gz(packed))):
            f.write(("%-16s%-12d%-6d%-6d%-8s%-10d`\n" % (name, time.time(), 0, 0, "100644", len(body))).encode())
            f.write(body + (b"\n" if len(body) % 2 else b""))
    with open(loose, "wb") as f:
        f.write(tar_gz({"CastLink/castlink": (program, 0o755), "CastLink/castlink.png": (icon, 0o644)}))
    return [deb, loose]


if __name__ == "__main__":
    if not re.match(r"https?://", site() or ""):
        raise SystemExit("Put your website's address in site.txt first.")
    os.makedirs(DIST, exist_ok=True)
    for path in {"win32": windows, "darwin": mac}.get(sys.platform, linux)():
        print("dist/%s  %.1f MB" % (os.path.basename(path), os.path.getsize(path) / 1048576))
