"""Generate the Darkroom logo (SVG) and app icons (PNG).

Design: an aperture (six blades around a hexagon) drawn with an
indigo -> sky-blue gradient on a deep navy tile. Run: python scripts/make_icons.py
"""
import math
from pathlib import Path

from PIL import Image, ImageDraw

OUT = Path(__file__).resolve().parent.parent / "static" / "icons"
NAVY = (13, 22, 40)
# size of the aperture inside the app icon tile (1.0 = original; the symbol
# now fills ~82 % of the tile so it reads well on home screens)
ICON_SCALE = 1.2
# maskable icons (Android adaptive icons) are cropped to a circle/squircle:
# keep the symbol inside the 80 % safe zone (~72 % diameter)
MASKABLE_SCALE = 1.05
C1, C2 = (139, 108, 255), (40, 190, 255)  # indigo -> sky blue


def geometry(cx=16.0, cy=16.0, R=10.0, rh=4.2, scale=1.0):
    """Circle radius R and the six blade lines (hexagon vertex -> circle)."""
    R, rh = R * scale, rh * scale
    verts = [(cx + rh * math.cos(math.radians(60 * i - 90)), cy + rh * math.sin(math.radians(60 * i - 90))) for i in range(6)]
    lines = []
    for i in range(6):
        (px, py), (vx, vy) = verts[i - 1], verts[i]
        dx, dy = vx - px, vy - py
        n = math.hypot(dx, dy)
        dx, dy = dx / n, dy / n
        ox, oy = vx - cx, vy - cy
        b = ox * dx + oy * dy
        t = -b + math.sqrt(b * b - (ox * ox + oy * oy - R * R)) + 1.5 * scale
        lines.append(((px, py), (vx + t * dx, vy + t * dy)))
    return R, verts, lines


def svg(tile=True, scale=1.0):
    R, verts, lines = geometry(scale=scale)
    hexagon = " ".join(f"{x:.2f},{y:.2f}" for x, y in verts)
    segs = "".join(f'<line x1="{a[0]:.2f}" y1="{a[1]:.2f}" x2="{b[0]:.2f}" y2="{b[1]:.2f}"/>' for a, b in lines)
    bg = f'<rect width="32" height="32" rx="7.5" fill="rgb{NAVY}"/>' if tile else ""
    return (
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">'
        f'<defs><linearGradient id="g" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="32" y2="32"><stop offset="0" stop-color="rgb{C1}"/><stop offset="1" stop-color="rgb{C2}"/></linearGradient>'
        # blades are clipped to the ring's centre line, so nothing pokes out of the ring
        f'<clipPath id="c"><circle cx="16" cy="16" r="{R:.2f}"/></clipPath></defs>'
        f'{bg}<g fill="none" stroke="url(#g)" stroke-width="{1.9 * scale:.2f}" stroke-linecap="round" stroke-linejoin="round">'
        f'<g clip-path="url(#c)"><polygon points="{hexagon}"/>{segs}</g><circle cx="16" cy="16" r="{R:.2f}"/></g></svg>\n'
    )


def png(size, path, pad=0.0, radius=True, scale=ICON_SCALE):
    """pad shrinks the artwork (maskable icons need a safe zone)."""
    S = size * 4
    k = S / 32 * (1 - pad)
    off = S * pad / 2
    tr = lambda p: (off + p[0] * k, off + p[1] * k)  # noqa: E731
    mask = Image.new("L", (S, S), 0)
    d = ImageDraw.Draw(mask)
    R, verts, lines = geometry(scale=scale)
    w = round(1.9 * scale * k)
    c = tr((16, 16))
    pts = [tr(v) for v in verts]
    d.line(pts + [pts[0]], fill=255, width=w, joint="curve")
    for a, b in lines:
        d.line([tr(a), tr(b)], fill=255, width=w)
        for p in (tr(a),):
            d.ellipse([p[0] - w / 2, p[1] - w / 2, p[0] + w / 2, p[1] + w / 2], fill=255)
    # blades clipped to the ring's centre line, then the ring (centred on R) on top:
    # no blade end can stick out of the ring
    disk = Image.new("L", (S, S), 0)
    ri = R * k
    ImageDraw.Draw(disk).ellipse([c[0] - ri, c[1] - ri, c[0] + ri, c[1] + ri], fill=255)
    from PIL import ImageChops
    mask = ImageChops.multiply(mask, disk)
    ring = Image.new("L", (S, S), 0)
    ro = R * k + w / 2  # PIL draws the outline inside the box: centre it on R
    ImageDraw.Draw(ring).ellipse([c[0] - ro, c[1] - ro, c[0] + ro, c[1] + ro], outline=255, width=w)
    mask = ImageChops.lighter(mask, ring)
    grad = Image.new("RGB", (S, S))
    gp = grad.load()
    for y in range(S):
        for x in range(S):
            t = (x + y) / (2 * S)
            gp[x, y] = tuple(round(C1[i] + (C2[i] - C1[i]) * t) for i in range(3))
    img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    tile = Image.new("L", (S, S), 0)
    ImageDraw.Draw(tile).rounded_rectangle([0, 0, S - 1, S - 1], radius=S * 7.5 / 32 if radius else 0, fill=255)
    img.paste(Image.new("RGB", (S, S), NAVY), (0, 0), tile)
    img.paste(grad, (0, 0), mask)
    img = img.resize((size, size), Image.LANCZOS)
    if not radius:
        img = img.convert("RGB")
    img.save(path, optimize=True)


if __name__ == "__main__":
    OUT.mkdir(parents=True, exist_ok=True)
    (OUT / "logo.svg").write_text(svg(scale=ICON_SCALE))
    (OUT / "mark.svg").write_text(svg(tile=False))
    png(180, OUT / "apple-touch-icon.png", radius=False)  # iOS rounds itself
    png(192, OUT / "icon-192.png")
    png(512, OUT / "icon-512.png")
    png(512, OUT / "icon-maskable-512.png", radius=False, scale=MASKABLE_SCALE)
    png(256, OUT / "unraid.png")
    print("ok")
