"""Draws the app icons (Claude extension + Stream Deck plugin) with Pillow."""
import math, os
from PIL import Image, ImageDraw, ImageFilter

ROOT = os.path.join(os.path.dirname(__file__), "..")
ORANGE = (255, 90, 54)


def logo(size, bg=True):
    S = 2048
    img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    if bg:
        # vertical gradient rounded square
        grad = Image.new("RGBA", (S, S))
        gd = ImageDraw.Draw(grad)
        for y in range(S):
            t = y / S
            c = tuple(int(a + (b - a) * t) for a, b in zip((38, 36, 44), (12, 12, 16))) + (255,)
            gd.line([(0, y), (S, y)], fill=c)
        mask = Image.new("L", (S, S), 0)
        ImageDraw.Draw(mask).rounded_rectangle([0, 0, S - 1, S - 1], radius=int(S * 0.22), fill=255)
        img.paste(grad, (0, 0), mask)
    cx, cy, r = S * 0.5, S * 0.5, S * 0.36
    # record
    d.ellipse([cx - r, cy - r, cx + r, cy + r], fill=(18, 18, 22, 255) if bg else (255, 255, 255, 255))
    groove = (70, 70, 80, 255) if bg else (0, 0, 0, 0)
    for k in range(6):
        rr = r * (0.92 - k * 0.075)
        d.ellipse([cx - rr, cy - rr, cx + rr, cy + rr], outline=groove, width=int(S * 0.006))
    lr = r * 0.34
    d.ellipse([cx - lr, cy - lr, cx + lr, cy + lr], fill=ORANGE + (255,) if bg else (0, 0, 0, 0))
    hr = r * 0.05
    d.ellipse([cx - hr, cy - hr, cx + hr, cy + hr], fill=(12, 12, 16, 255) if bg else (255, 255, 255, 255))
    # waveform bars across the bottom-right
    bars = [0.30, 0.55, 0.85, 0.62, 1.0, 0.7, 0.45, 0.8, 0.5, 0.28]
    bw = S * 0.03
    gap = S * 0.018
    x0 = S * 0.42
    base = S * 0.83
    for i, h in enumerate(bars):
        x = x0 + i * (bw + gap)
        top = base - h * S * 0.30
        col = (255, 255, 255, 255) if bg else (255, 255, 255, 255)
        d.rounded_rectangle([x, top, x + bw, base], radius=bw / 2, fill=col)
    return img.resize((size, size), Image.LANCZOS)


def glyph(size, kind):
    """White monochrome action glyphs on transparent, for Stream Deck action lists."""
    S = 512
    img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    w = (255, 255, 255, 255)
    if kind == "now":  # record + note
        d.ellipse([56, 56, 456, 456], outline=w, width=40)
        d.ellipse([206, 206, 306, 306], fill=w)
    elif kind == "next":  # double chevron
        for off in (0, 150):
            d.polygon([(110 + off, 110), (260 + off, 256), (110 + off, 402), (170 + off, 402), (320 + off, 256), (170 + off, 110)], fill=w)
    elif kind == "set":  # list
        for i, y in enumerate((120, 236, 352)):
            d.ellipse([70, y, 130, y + 60], fill=w)
            d.rounded_rectangle([170, y + 6, 450, y + 54], radius=24, fill=w)
    elif kind == "prev":
        for off in (0, 150):
            d.polygon([(402 - off, 110), (252 - off, 256), (402 - off, 402), (342 - off, 402), (192 - off, 256), (342 - off, 110)], fill=w)
    elif kind == "stats":
        for i, h in enumerate((180, 300, 240, 380)):
            x = 70 + i * 100
            d.rounded_rectangle([x, 450 - h, x + 70, 450], radius=16, fill=w)
    return img.resize((size, size), Image.LANCZOS)


def save(img, *parts):
    p = os.path.join(ROOT, *parts)
    os.makedirs(os.path.dirname(p), exist_ok=True)
    img.save(p)


if __name__ == "__main__":
    save(logo(512), "packages", "mcp", "assets", "icon.png")
    sd = ("packages", "streamdeck", "com.byw1.rekordbox-companion.sdPlugin", "imgs")
    save(logo(256), *sd, "plugin", "icon.png")
    save(logo(512), *sd, "plugin", "icon@2x.png")
    save(logo(288), *sd, "plugin", "marketplace.png")
    for size, suffix in ((28, ""), (56, "@2x")):
        save(glyph(size, "now"), *sd, "plugin", f"category-icon{suffix}.png")
    for kind in ("now", "next", "set", "prev"):
        save(glyph(20, kind), *sd, "actions", kind, f"icon.png")
        save(glyph(40, kind), *sd, "actions", kind, f"icon@2x.png")
    print("icons written")
