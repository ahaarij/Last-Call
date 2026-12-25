#!/usr/bin/env python3
"""Build the deployable site into dist/ — this is what Cloudflare Pages runs on every push.

  Cloudflare Pages settings:  Build command = python3 scripts/build-site.py   Output directory = dist

Copies only the files the app needs (not scripts/, README…) and stamps sw.js with a
fingerprint of them, so installed apps always notice a new version — and only when
something actually changed.
"""
import hashlib, re, shutil
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DIST = ROOT / "dist"
SITE = ["index.html", "styles.css", "app.js", "sw.js", "manifest.webmanifest", "data", "icons", "vendor"]

shutil.rmtree(DIST, ignore_errors=True)
DIST.mkdir()
h = hashlib.sha1()
for name in SITE:
    src = ROOT / name
    if src.is_dir():
        shutil.copytree(src, DIST / name)
    else:
        shutil.copy2(src, DIST / name)
    for f in sorted([src] if src.is_file() else src.rglob("*")):
        if f.is_file() and f.name != "sw.js":
            h.update(f.relative_to(ROOT).as_posix().encode())
            h.update(f.read_bytes())
h.update((ROOT / "sw.js").read_bytes())
version = "lastcall-" + h.hexdigest()[:10]
sw = DIST / "sw.js"
sw.write_text(re.sub(r"^const VERSION = '[^']*';", f"const VERSION = '{version}';", sw.read_text(), count=1, flags=re.M))
files = sum(1 for f in DIST.rglob("*") if f.is_file())
print(f"built dist/ — {files} files, service worker version {version}")
