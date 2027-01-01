"""Makes every icon size from the chosen logo (platform/logo.svg).
Run only if the logo changes:  python platform/icons.py   (uses Edge, needs Pillow)"""
import os
import re
import subprocess
import tempfile

from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
EDGE = r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"
svg = open(os.path.join(HERE, "logo.svg"), encoding="utf-8").read()

# iOS rounds the corners itself and wants no edge line.
square = re.sub(r'<rect x="3" y="3"[^>]*/>', "", svg).replace(' rx="116"', "")
assert square != svg




def draw(markup, w=1024, h=1024):
    with tempfile.TemporaryDirectory(dir=ROOT) as d:
        page, shot = os.path.join(d, "i.html"), os.path.join(d, "i.png")
        with open(page, "w", encoding="utf-8") as f:
            f.write("<meta charset=utf-8><style>*{margin:0}body>svg{display:block;width:%dpx;height:%dpx}</style>" % (w, h) + markup)
        subprocess.run([EDGE, "--headless", "--disable-gpu", "--hide-scrollbars", "--window-size=%d,%d" % (w, h),
                        "--default-background-color=00000000", "--user-data-dir=" + os.path.join(d, "p"),
                        "--screenshot=" + shot, "file:///" + page.replace("\\", "/")],
                       check=True, timeout=60, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        with Image.open(shot) as im:
            return im.convert("RGBA").copy()


def save(im, name, w, h):
    path = os.path.join(ROOT, name)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    im.resize((w, h), Image.LANCZOS).save(path, optimize=True)


full = draw(svg)
for name, size in (("platform/icon80.png", 80), ("platform/icon130.png", 130), ("platform/icon512.png", 512),
                   ("tv/logo.png", 130),
                   # Fire TV stretches this one to the height of a tile in "Recently used apps", so 48 dp looks jagged.
                   ("android/res/drawable-xhdpi/app_icon.png", 208),
                   ("android/res/drawable-xxhdpi/app_icon.png", 312), ("android/res/drawable-xxxhdpi/app_icon.png", 416)):
    save(full, name, size, size)
phone = draw(square).convert("RGB")
save(phone, "ios/CastLink/Assets.xcassets/AppIcon.appiconset/icon.png", 1024, 1024)
save(phone, "platform/icon180.png", 180, 180)    # iPhone Home Screen

# Wide and tall tiles: only the TV, the phone and the name, on a background that reaches every edge. TVs trim
# tiles differently, so what matters stays in the middle (Fire TV: 882x448 of 1280x720).
rings = svg[svg.index('<rect x="3" y="3"'):]
rings = rings[rings.index("/>") + 2:rings.rindex("</svg>")]
with open(os.path.join(HERE, "mark.svg"), "w", encoding="utf-8", newline="") as f:      # the same without its square, for the website
    f.write('<svg xmlns="http://www.w3.org/2000/svg" viewBox="41 74 429 364">%s</svg>' % rings)
with open(os.path.join(HERE, "mark.svg"), encoding="utf-8") as f:       # and as a picture for the TV screen, for old TVs
    save(draw(f.read(), 1287, 1092), "tv/mark.png", 330, 280)
BACK = ('<defs><linearGradient id="tb" x1="0" y1="0" x2=".6" y2="1"><stop offset="0" stop-color="#24446e"/>'
        '<stop offset=".55" stop-color="#12223a"/><stop offset="1" stop-color="#0a1424"/></linearGradient>'
        '<radialGradient id="tg" cx=".95" cy="0" r=".8"><stop offset="0" stop-color="#4f8fe0" stop-opacity=".28"/>'
        '<stop offset="1" stop-color="#4f8fe0" stop-opacity="0"/></radialGradient></defs>'
        '<rect width="100%" height="100%" fill="url(#tb)"/><rect width="100%" height="100%" fill="url(#tg)"/>')


def tile(w, h, ring_x, ring_y, ring_w, text_x, text_y, size, anchor, back=BACK):
    # The TV and phone fill 41 to 470 across and 74 to 438 down in logo.svg.
    return draw('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 %d %d">%s'
                '<svg x="%d" y="%d" width="%d" height="%d" viewBox="41 74 429 364">%s</svg>'
                '<text x="%d" y="%d" font-family="Segoe UI" font-weight="900" font-size="%d" letter-spacing="-.03em" '
                'text-anchor="%s" fill="#eef2f5">Cast<tspan fill="#ffd166">Link</tspan></text></svg>'
                % (w, h, back, ring_x, ring_y, ring_w, ring_w * 364 // 429, rings, text_x, text_y, size, anchor),
                w, h).convert("RGB")


wide = tile(1280, 720, 480, 142, 320, 640, 566, 150, "middle")
# Exactly 160x90 dp. Fire TV shows it at that size without shrinking it, so a larger one is cropped.
for density, k in (("mdpi", 1), ("hdpi", 1.5), ("xhdpi", 2), ("xxhdpi", 3), ("xxxhdpi", 4)):
    save(wide, "android/res/drawable-%s/app_tile.png" % density, int(160 * k), int(90 * k))
roku = tile(1080, 810, 330, 150, 420, 540, 680, 170, "middle")
save(roku, "roku/images/icon.png", 290, 218)
save(roku, "roku/images/icon_fhd.png", 540, 405)
splash = tile(1920, 1080, 637, 456, 200, 863, 577, 106, "start", '<rect width="100%" height="100%" fill="#0a1424"/>')
save(splash, "roku/images/splash.png", 1280, 720)
save(splash, "roku/images/splash_fhd.png", 1920, 1080)
