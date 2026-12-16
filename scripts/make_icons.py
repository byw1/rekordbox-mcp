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
    print("icons written")


# ── Stream Deck SVG icons (action list glyphs + default key images) ──────────
# Action list icons: white, monochrome, transparent (Elgato guideline).
GLYPHS = {
    "now": '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="2.5" fill="#fff"/>',
    "next": '<path d="M5 6l6 6-6 6M12 6l6 6-6 6"/>',
    "prev": '<path d="M19 6l-6 6 6 6M12 6l-6 6 6 6"/>',
    "set": '<path d="M9 6h11M9 12h11M9 18h11"/><circle cx="4.5" cy="6" r="1" fill="#fff"/><circle cx="4.5" cy="12" r="1" fill="#fff"/><circle cx="4.5" cy="18" r="1" fill="#fff"/>',
    "mix": '<path d="M3 7h4c4 0 6 10 10 10h4M3 17h4c1.6 0 2.8-1.6 3.9-3.5M13.1 9.5C14.2 8.6 15.4 7 17 7h4M18 4l3 3-3 3M18 14l3 3-3 3"/>',
    "wheel": '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="4.5"/><path d="M12 3v4.5M12 16.5V21M3 12h4.5M16.5 12H21"/>',
    "timer": '<circle cx="12" cy="13" r="8"/><path d="M12 13V9M9.5 2.5h5M19 6l1.5-1.5"/>',
    "session": '<path d="M4 20V12M9.3 20V6M14.6 20V10M20 20V4"/>',
    "sets": '<rect x="3" y="7" width="18" height="13" rx="2"/><path d="M6 4h12"/><path d="M8 12h8M8 16h5"/>',
    "dial-mix": '<circle cx="12" cy="12" r="8"/><path d="M12 12l4-4"/><path d="M2 12h2M20 12h2"/>',
    "dial-set": '<circle cx="12" cy="12" r="8"/><path d="M12 12V6"/><path d="M8 16h8"/>',
    "dial-bpm": '<path d="M8 21h8l-3-18h-2z"/><path d="M12 15l5-8"/>',
    "clock": '<path d="M12 3a9 9 0 1 0 9 9"/><path d="M12 7v5l3 2"/><path d="M17 3l4 4M21 3l-4 4"/>',
    "ask": '<path d="M4 5h16v11H9l-5 4z"/><path d="M12 8v2M12 12.5v.5M10.5 7.8c.4-.9 2.6-1.3 3 .2.3 1.1-1.5 1.4-1.5 2"/>',
    "dial-timeline": '<path d="M3 20V14M7 20V10M11 20V7M15 20V9M19 20V12"/><path d="M13 3v18" stroke-dasharray="2 2"/>',
}
KEY_LABEL = {
    "now": "LAST PLAYED", "next": "NEXT UP", "prev": "STEP BACK", "set": "SET",
    "mix": "MIX PICK", "wheel": "KEY WHEEL", "timer": "SET TIMER", "session": "SESSION",
    "sets": "SETS", "dial-mix": "MIX DIAL", "dial-set": "SET DIAL", "dial-bpm": "BPM FINDER",
    "clock": "TRACK CLOCK", "ask": "ASK CLAUDE", "dial-timeline": "TIMELINE",
}


def glyph_svg(kind, color="#fff", width=1.8):
    return (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="{color}" '
            f'stroke-width="{width}" stroke-linecap="round" stroke-linejoin="round">{GLYPHS[kind]}</svg>')


def key_svg(kind):
    inner = GLYPHS[kind].replace('fill="#fff"', 'fill="#ff5a36"')
    return (
        '<svg xmlns="http://www.w3.org/2000/svg" width="144" height="144" viewBox="0 0 144 144">'
        '<rect width="144" height="144" fill="#121216"/>'
        f'<g transform="translate(40 22) scale(2.67)" fill="none" stroke="#ff5a36" stroke-width="1.6" '
        f'stroke-linecap="round" stroke-linejoin="round">{inner}</g>'
        '<text x="72" y="128" font-family="-apple-system, Segoe UI, Helvetica, Arial, sans-serif" font-size="13" '
        f'font-weight="700" letter-spacing="1" text-anchor="middle" fill="#8a8f98">{KEY_LABEL[kind]}</text></svg>'
    )


def write_svgs():
    base = os.path.join(ROOT, "packages", "streamdeck", "com.byw1.rekordbox-companion.sdPlugin", "imgs")
    for kind in GLYPHS:
        d = os.path.join(base, "actions", kind)
        os.makedirs(d, exist_ok=True)
        for f in os.listdir(d):
            if f.endswith(".png"):
                os.remove(os.path.join(d, f))
        open(os.path.join(d, "icon.svg"), "w").write(glyph_svg(kind))
        open(os.path.join(d, "key.svg"), "w").write(key_svg(kind))
    for f in ("category-icon.png", "category-icon@2x.png"):
        p = os.path.join(base, "plugin", f)
        if os.path.exists(p):
            os.remove(p)
    open(os.path.join(base, "plugin", "category-icon.svg"), "w").write(glyph_svg("now"))
    print("stream deck svgs written")


if __name__ == "__main__":
    write_svgs()
