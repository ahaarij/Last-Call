#!/usr/bin/env python3
"""Render the PWA icons (dark dial, amber needle) into icons/."""
import math
from pathlib import Path
from PIL import Image, ImageDraw

OUT = Path(__file__).resolve().parent.parent / "icons"
BG, RING, AMBER, AMBER_DARK, TICK = (14, 11, 9), (58, 50, 44), (242, 169, 59), (166, 104, 26), (120, 108, 96)

def render(size, safe=1.0, rounded=True):
    S = size * 4  # supersample
    im = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    if rounded:
        d.rounded_rectangle([0, 0, S - 1, S - 1], radius=int(S * 0.22), fill=BG)
    else:
        d.rectangle([0, 0, S, S], fill=BG)
    c, R = S / 2, S * 0.36 * safe
    d.ellipse([c - R, c - R, c + R, c + R], outline=RING, width=int(S * 0.035 * safe))
    for i in range(0, 360, 30):
        a = math.radians(i)
        r1, r2 = R * 0.80, R * 0.92
        d.line([c + r1 * math.sin(a), c - r1 * math.cos(a), c + r2 * math.sin(a), c - r2 * math.cos(a)],
               fill=TICK, width=max(2, int(S * 0.012 * safe)))
    ang = math.radians(40)
    def pt(r, off=0.0):
        return (c + r * math.sin(ang + off), c - r * math.cos(ang + off))
    tip, w = R * 0.78, R * 0.16
    left = (c + w * math.sin(ang - math.pi / 2), c - w * math.cos(ang - math.pi / 2))
    right = (c + w * math.sin(ang + math.pi / 2), c - w * math.cos(ang + math.pi / 2))
    d.polygon([pt(tip), right, pt(-tip * 0.62), left], fill=AMBER_DARK)
    d.polygon([pt(tip), right, (c, c), left], fill=AMBER)
    hub = R * 0.09
    d.ellipse([c - hub, c - hub, c + hub, c + hub], fill=BG, outline=AMBER, width=int(S * 0.012))
    return im.resize((size, size), Image.LANCZOS)

OUT.mkdir(exist_ok=True)
render(192).save(OUT / "icon-192.png")
render(512).save(OUT / "icon-512.png")
render(512, safe=0.78, rounded=False).save(OUT / "maskable-512.png")
render(180, rounded=False).convert("RGB").save(OUT / "apple-touch-icon.png")
render(64).save(OUT / "favicon.png")
print("icons written")
