"""Builds dist/CastLink-Android.apk with Google's own tools and no Gradle.

build.py calls this when it finds a JDK (JAVA_HOME or android/tools/jdk) and the Android
SDK (ANDROID_HOME or android/tools/sdk). The first build makes android/castlink.keystore.
Keep that file: TVs only accept an update signed with the same one.
"""
import glob
import json
import os
import re
import shutil
import subprocess
import tempfile
import zipfile

HERE = os.path.dirname(os.path.abspath(__file__))
EXE = ".exe" if os.name == "nt" else ""
BAT = ".bat" if os.name == "nt" else ""
PASSWORD = "castlink"       # protects nothing by itself: the keystore file is the secret


def newest(pattern):
    found = glob.glob(pattern)
    return max(found, key=lambda p: [int(n) for n in "".join(c if c.isdigit() else " " for c in os.path.basename(p)).split()] or [0]) \
        if found else None


def tools():
    """(jdk, build tools, android.jar) or None if anything is missing."""
    sdk = os.environ.get("ANDROID_HOME") or os.path.join(HERE, "tools", "sdk")
    jdk = os.environ.get("JAVA_HOME") or os.path.join(HERE, "tools", "jdk")
    build = newest(os.path.join(sdk, "build-tools", "*"))
    platform = newest(os.path.join(sdk, "platforms", "android-*"))
    if build and platform and os.path.exists(os.path.join(jdk, "bin", "javac" + EXE)):
        return jdk, build, os.path.join(platform, "android.jar")
    return None


def build(files, out):
    """files: {name: bytes} for the app's own page."""
    jdk, bt, jar = tools()
    env = dict(os.environ, JAVA_HOME=jdk)

    def run(*cmd):
        subprocess.run(cmd, check=True, env=env)

    def java(name):
        return os.path.join(jdk, "bin", name + EXE)
    keystore = os.path.join(HERE, "castlink.keystore")
    if not os.path.exists(keystore):
        run(java("keytool"), "-genkeypair", "-keystore", keystore, "-storepass", PASSWORD, "-keypass", PASSWORD,
            "-alias", "castlink", "-keyalg", "RSA", "-keysize", "2048", "-validity", "10000", "-dname", "CN=CastLink")
    work = tempfile.mkdtemp(prefix="apk-", dir=HERE)
    try:
        assets, classes = os.path.join(work, "assets"), os.path.join(work, "classes")
        os.makedirs(assets)
        os.makedirs(classes)
        for name, data in files.items():
            with open(os.path.join(assets, name), "wb") as f:
                f.write(data)
        # The website reads this to tell older apps that there is an update. Raise both for every release.
        with open(os.path.join(HERE, "AndroidManifest.xml"), encoding="utf-8") as f:
            code, name = re.search(r'versionCode="(\d+)" android:versionName="([^"]+)"', f.read()).groups()
        with open(os.path.join(assets, "version.json"), "w") as f:
            json.dump({"code": int(code), "name": name}, f)
        res, base, aligned = (os.path.join(work, n) for n in ("res.zip", "base.apk", "aligned.apk"))
        run(os.path.join(bt, "aapt2" + EXE), "compile", "--dir", os.path.join(HERE, "res"), "-o", res)
        # Fire TV kept showing the first tile it ever saw. New picture names and numbers, never used before,
        # are meant to make it load them again.
        ids = os.path.join(work, "ids.txt")
        with open(ids, "w") as f:
            f.write("app.castlink:drawable/app_tile = 0x7f030000\napp.castlink:drawable/app_icon = 0x7f030001\n")
        run(os.path.join(bt, "aapt2" + EXE), "link", "-o", base, "-I", jar, "-A", assets, "--stable-ids", ids,
            "--manifest", os.path.join(HERE, "AndroidManifest.xml"), res)
        sources = glob.glob(os.path.join(HERE, "src", "**", "*.java"), recursive=True)
        run(java("javac"), "-nowarn", "-source", "8", "-target", "8", "-bootclasspath", jar, "-d", classes, *sources)
        run(os.path.join(bt, "d8" + BAT), "--release", "--min-api", "22", "--lib", jar, "--output", work,
            *glob.glob(os.path.join(classes, "**", "*.class"), recursive=True))
        with zipfile.ZipFile(base, "a", zipfile.ZIP_DEFLATED) as z:
            z.write(os.path.join(work, "classes.dex"), "classes.dex")
        run(os.path.join(bt, "zipalign" + EXE), "-f", "4", base, aligned)
        run(os.path.join(bt, "apksigner" + BAT), "sign", "--ks", keystore, "--ks-pass", "pass:" + PASSWORD,
            "--v4-signing-enabled", "false", "--out", out, aligned)
        run(os.path.join(bt, "apksigner" + BAT), "verify", "--min-sdk-version", "22", out)
    finally:
        shutil.rmtree(work, ignore_errors=True)
