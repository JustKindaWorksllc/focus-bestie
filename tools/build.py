"""Build the iPhone web version of Focus Buddy (owner 2026-12-10) from the Android apps' www folders.

Output: (local path) (the tablet app) and ...\\web\\parent (the parent app), served by the
Master at /api/focus/web/<friend key>/ and /api/focus/web/<friend key>/parent/.
The apps' own files are only read, never changed. Run again after every tablet or parent app change:
    python tools\\focus_web\\build.py
"""
import os
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))  # the repo folder
import re
import shutil
import sys
import time

APPS = [  # (www folder, sub folder in the web build, shim, manifest)
    (os.path.join(ROOT, "apps", "tablet", "www"), "", "ios-web.js", "manifest.webmanifest", "kid"),
    (os.path.join(ROOT, "apps", "parent", "www"), "parent", "parent-web.js", "manifest-parent.webmanifest", "parent"),
]
# Home-screen icons: the word "Focus" with a clock for the o (owner 2026-12-14 15:24, Kid B + Parent B).
# icon-192/512 fill the square (maskable, and the iPhone icon); icon-any-192/512 have rounded corners.
ICONS = os.path.join(os.path.dirname(os.path.abspath(__file__)), "icons")
ICON_FILES = ("icon-192.png", "icon-512.png", "icon-any-192.png", "icon-any-512.png")
HERE = os.path.dirname(os.path.abspath(__file__))
DST = os.path.join(ROOT, "data", "focus_buddy", "web")
# Cloudflare tells phones to keep .js/.css for 4 hours (owner 2026-12-14 16:30 did not see the new Settings card), so every
# build stamps its script/style links and the home-screen icon link (iPad kept an old icon, owner 16:54) with ?v=<build time>; index.html itself is no-cache, so phones load the new files at once.
VER = time.strftime("%Y%m%d%H%M%S")
KEEP = (".html", ".js", ".css", ".png", ".webp", ".jpg", ".svg", ".mp3", ".wav", ".json")

HEAD = """<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-title" content="{title}">
<meta name="apple-mobile-web-app-status-bar-style" content="default">
<link rel="apple-touch-icon" href="icon-192.png">
<link rel="manifest" href="manifest.webmanifest">
"""
SCRIPTS = """<script src="profile.js"></script>
<script src="{shim}"></script>
"""


def copy_www(src, dst):
    n = 0
    for root, dirs, files in os.walk(src):
        dirs[:] = [d for d in dirs if ".bak" not in d and not d.startswith("_")]
        rel = os.path.relpath(root, src)
        for name in files:
            if ".bak" in name or not name.lower().endswith(KEEP):
                continue
            out = os.path.join(dst, rel, name) if rel != "." else os.path.join(dst, name)
            os.makedirs(os.path.dirname(out), exist_ok=True)
            shutil.copy2(os.path.join(root, name), out)
            n += 1
    return n


def build_one(src, dst, shim, manifest, title, icon):
    cfg = open(os.path.join(src, "sync-config.js"), encoding="utf-8").read()
    if "appKey" in cfg or "clientSecret" in cfg:
        sys.exit(src + "\\sync-config.js has a baked key in it (an app build is running?) - not copying. Try again later.")
    n = copy_www(src, dst)
    index = os.path.join(dst, "index.html")
    html = open(index, encoding="utf-8").read()
    for anchor in ("</title>\n", '<script src="data.js"></script>'):
        if html.count(anchor) != 1:
            sys.exit(src + "\\index.html changed shape (" + anchor.strip() + ") - update tools\\focus_web\\build.py")
    html = html.replace("</title>\n", "</title>\n" + HEAD.format(title=title), 1)
    html = html.replace('<script src="data.js"></script>', SCRIPTS.format(shim=shim) + '<script src="data.js"></script>', 1)
    html = re.sub(r'((?:src|href)=")([A-Za-z0-9_-]+\.(?:js|css|png))"', lambda m: m.group(1) + m.group(2) + "?v=" + VER + '"', html)
    open(index, "w", encoding="utf-8", newline="\n").write(html)
    shutil.copy2(os.path.join(HERE, shim), os.path.join(dst, shim))
    shutil.copy2(os.path.join(HERE, manifest), os.path.join(dst, "manifest.webmanifest"))
    for f in ICON_FILES:
        shutil.copy2(os.path.join(ICONS, icon + "-" + f), os.path.join(dst, f))
    if icon == "parent":  # QR codes on the parent page's Share card (owner 2026-12-14 16:06): qrcode-generator, MIT license
        shutil.copy2(os.path.join(os.path.dirname(os.path.abspath(__file__)), "qrcode.js"), os.path.join(dst, "qrcode.js"))
    return n + 2 + len(ICON_FILES)


def main():
    tmp = DST + ".new"
    if os.path.exists(tmp):
        shutil.rmtree(tmp)
    total = 0
    for src, sub, shim, manifest, icon in APPS:
        dst = os.path.join(tmp, sub) if sub else tmp
        os.makedirs(dst, exist_ok=True)
        try:
            total += build_one(src, dst, shim, manifest, "Focus Buddy Parent" if sub else "Focus Buddy", icon)
        except SystemExit:
            shutil.rmtree(tmp, ignore_errors=True)
            raise
    if os.path.exists(DST):
        old = os.path.join(os.path.dirname(DST), "_to_delete", "web-" + time.strftime("%Y%m%d-%H%M%S"))
        os.makedirs(os.path.dirname(old), exist_ok=True)
        shutil.move(DST, old)
    os.replace(tmp, DST)
    print("built", DST, "-", total, "files")


if __name__ == "__main__":
    main()
