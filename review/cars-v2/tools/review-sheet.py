#!/usr/bin/env python3
"""Review sheet compositor for the cars-v2 models (review/cars-v2/).

Renders each review model in every scheme via the skap CLI, keys out the
render background and segments the car exactly like tools/bake-car-sprites.mjs
(same background test, largest-component + satellite rule, box-filter down to
SCALE x the game grid with coverage alpha, vertical flip so the nose points
up), composites a soft ground shadow (light from the upper left), and lays
three panels -- the ORIGINAL production colourway first, then two multi-tone
schemes -- into one labelled sheet per car per scale.

Scheme disposition (review verdict 2026-12-19): panel 1, the ORIGINAL restyle,
is the player car; panels 2 and 3 become the AI-traffic colourways; the dark
fourth scheme each car carried in v1 is dropped.

Scales: 8 and 16 are the game-bake inspection rungs; 64 is the detail rung
("what would a model depth of 64 look like") -- same geometry, 4x the pixels
per grid cell, rendered from 4096 px sources.

Production assets and js/car-sprites.js are never touched by this tool.

Usage:  review-sheet.py [--scale 8|16|64|both|all] [--car comet ...] [--force]
Env:    NODE_BIN (node binary), REVIEW_RENDER_SIZE (render px override;
        defaults 512 / 1024 / 4096 for scales 8 / 16 / 64)
"""
import argparse
import os
import subprocess
import sys

import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, '..', '..', '..'))
NODE = os.environ.get('NODE_BIN', '/nix/store/5a8ysg1jnj8jmzzyfcfw7rvpvnp5rfpa-nodejs-24.15.0/bin/node')
SKAP = os.path.expanduser('~/Documents/git/skap/bin/skap.js')
RENDER = os.environ.get('REVIEW_RENDER_SIZE')  # optional override for every scale
RENDER_SIZES = {'8': 512, '16': 1024, '64': 4096}  # per-scale source px
OUT_DIR = os.path.join(HERE, '..', 'renders')
RAW_DIR = os.path.join(HERE, '..', 'renders', 'raw')
SHEET_DIR = os.path.join(HERE, '..', 'sheets')

# (scheme label, body, trim, accent). The ORIGINAL panel re-renders the review
# model in the production colours with a neutral steel accent for the new
# depth details -- that is the player car; the two schemes below become the
# AI-traffic colourways (review verdict 2026-12-19; v1's dark fourth scheme
# is dropped).
#
# BACKDROP-FAMILY RULE: the bake's key (b-r>=3 & g-r<=6 & r<90, see
# background_mask) cannot tell a cool dark body from the blue-grey backdrop,
# and tint()-derived strips inherit the body's balance -- a cool albedo loses
# whole panels to the key (measured: cool gunmetal -33 % of the car, blue-tinged
# noir -50 %). Every colour below therefore stays out of the family: warm or
# strictly neutral (b-r <= 0), or saturated (g-r >= 14, the teal/green family
# the production palette has always used), or light (r >= 160, so even shade
# faces clear r>=90). audit_schemes() enforces the albedo half of this.
SCHEMES = {
    'comet': [
        ('ORIGINAL', '#d43f2f', '#e8e2d4', '#8a8a8a'),
        ('Gunmetal', '#55524c', '#d8d8d8', '#b8b4ac'),
        ('Soot', '#2a2a2c', '#8a8a8a', '#6b6259'),
    ],
    'boulder': [
        ('ORIGINAL', '#c8a878', '#5d4030', '#8a8a8a'),
        ('Rust', '#8a4a2a', '#3d2a1e', '#b8b0a4'),
        ('Dust', '#b8a888', '#6b5a44', '#8a8a8a'),
    ],
    'mosey': [
        ('ORIGINAL', '#3d5d6b', '#e8e2d4', '#8a8a8a'),
        ('Steel', '#72706a', '#d8d8d8', '#a29e96'),
        ('Moss', '#5d6b4a', '#c8c0a8', '#8a7a5a'),
    ],
    'ridge': [
        ('ORIGINAL', '#3d7a3d', '#5d4030', '#8a8a8a'),
        ('Pine', '#2a4a30', '#5d4030', '#8a8a8a'),
        ('Scout', '#6b6250', '#4a3a2a', '#b0a894'),
    ],
    'sparkle': [
        ('ORIGINAL', '#a05ce8', '#e8e2d4', '#8a8a8a'),
        ('Dusk', '#a88ac4', '#e8e0ee', '#9a8aa6'),
        ('Lilac dust', '#b8a8c8', '#e8e2d4', '#a89aae'),
    ],
    'blaze': [
        ('ORIGINAL', '#e8641f', '#e8e2d4', '#8a8a8a'),
        ('Flare', '#f07828', '#e8e2d4', '#8a8a8a'),
        ('Soot', '#2a2a2c', '#8a8a8a', '#b8b0a4'),
    ],
}
GRIDS = {'blaze': (11, 36)}  # half-width hot rod, same as the production bake


def audit_schemes():
    """Fail fast if a scheme albedo sits inside the backdrop hue family.

    The key cannot separate a cool dark albedo from the blue-grey backdrop
    (see background_mask), and the failure is catastrophic: whole faces and
    tint()-derived strips key out with the backdrop. Shade-face-only clips
    (a cool albedo whose lit faces clear r>=90) are tolerable -- the
    production sparkle purple has them too -- so the guard tests the albedo.
    """
    bad = []
    for car, schemes in SCHEMES.items():
        for name, body, trim, accent in schemes:
            for role, hexv in (('body', body), ('trim', trim), ('accent', accent)):
                r, g, b = (int(hexv.lstrip('#')[i:i + 2], 16) for i in (0, 2, 4))
                if (b - r >= 3) and (g - r <= 6) and (r < 90):
                    bad.append(f'{car} {name} {role} {hexv}')
    if bad:
        raise SystemExit('scheme colour(s) clash with the backdrop key '
                         '(b-r>=3 & g-r<=6 & r<90): ' + ', '.join(bad))
FONT_BOLD = '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf'
FONT_REG = '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf'
FONT_MONO = '/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf'


def render(car, scheme, body, trim, accent, out_png, size):
    if os.path.exists(out_png):
        return
    cmd = [NODE, SKAP, 'render', f'review/cars-v2/{car}.asset.js',
           '--views', 'top', '--size', str(size), '--out', out_png,
           '--set', f'body={body}', '--set', f'trim={trim}', '--set', f'accent={accent}']
    p = subprocess.run(cmd, cwd=ROOT, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
    if p.returncode != 0:
        sys.stderr.write(p.stderr.decode())
        raise SystemExit(f'skap render failed for {car} {scheme}')


def components(mask):
    """4-way connected components over a bool mask: lab ids, sizes, bounds."""
    H, W = mask.shape
    flat = mask.ravel()
    lab = np.full(H * W, -1, np.int32)
    sizes, bounds = [], []
    for s in range(H * W):
        if not flat[s] or lab[s] >= 0:
            continue
        cid = len(sizes)
        lab[s] = cid
        size, bx0, bx1, by0, by1 = 0, W, -1, H, -1
        stack = [s]
        while stack:
            cur = stack.pop()
            size += 1
            x = cur % W
            y = cur // W
            if x < bx0: bx0 = x
            if x > bx1: bx1 = x
            if y < by0: by0 = y
            if y > by1: by1 = y
            if x > 0 and flat[cur - 1] and lab[cur - 1] < 0:
                lab[cur - 1] = cid; stack.append(cur - 1)
            if x < W - 1 and flat[cur + 1] and lab[cur + 1] < 0:
                lab[cur + 1] = cid; stack.append(cur + 1)
            if y > 0 and flat[cur - W] and lab[cur - W] < 0:
                lab[cur - W] = cid; stack.append(cur - W)
            if y < H - 1 and flat[cur + W] and lab[cur + W] < 0:
                lab[cur + W] = cid; stack.append(cur + W)
        sizes.append(size)
        bounds.append((bx0, bx1, by0, by1))
    return lab, sizes, bounds


def background_mask(rgb):
    """Key out the render's backdrop family, exactly like the production bake.

    The bake's hue test (b-r>=3 & g-r<=6 & r<90) matches the whole blue-grey
    backdrop family -- field, every grid-line shade and their AA, the cast
    shadow and the label furniture -- so sprite_from_png keeps only the
    largest subject component plus small satellites near it (the bake's rule),
    which drops the furniture islands and any leftover background pockets.

    Caveat: the test cannot separate a blue-tinged near-black body from the
    backdrop -- Noir #17181a lit to (42,43,45) vs field (43,45,49) differ by
    1-4 per channel -- so review schemes must stay out of the family: dark
    colours must be neutral/warm (b-r <= 2), pushed saturated (g-r >= 8) or
    light (r >= 90), as the production palette always has been (see
    tools/bake-car-sprites.mjs). The audit below enforces this.
    """
    r = rgb[..., 0].astype(np.int16)
    g = rgb[..., 1].astype(np.int16)
    b = rgb[..., 2].astype(np.int16)
    return (b - r >= 3) & (g - r <= 6) & (r < 90)


def sprite_from_png(png, gw, gh):
    """Key, segment, flip and box-filter a skap render to a gw x gh sprite."""
    rgb = np.asarray(Image.open(png).convert('RGB'), np.uint8)
    H, W, _ = rgb.shape
    bg = background_mask(rgb)
    lab, sizes, bounds = components(~bg)
    lab = lab.reshape(H, W)
    big = int(np.argmax(sizes))
    bx0, bx1, by0, by1 = bounds[big]
    keep = lab == big
    for i, (sz, (x0, x1, y0, y1)) in enumerate(zip(sizes, bounds)):
        if i != big and sz >= 30 and x0 >= bx0 - 8 and x1 <= bx1 + 8 and y0 >= by0 - 8 and y1 <= by1 + 8:
            keep |= lab == i
    crop = keep[by0:by1 + 1, bx0:bx1 + 1]
    colc = rgb[by0:by1 + 1, bx0:bx1 + 1]
    flip = crop[::-1]          # nose-down render -> nose-up sprite
    colf = colc[::-1]
    # Box-filter both the premultiplied channels and a 0/1 coverage mask; the
    # mean/mean ratio is the coverage-weighted colour of the box.
    a_img = np.where(flip[..., None], colf, 0).astype(np.float32)
    b_img = flip.astype(np.float32)
    chans = [np.asarray(Image.fromarray(a_img[..., c], 'F').resize((gw, gh), Image.BOX), np.float32)
             for c in range(3)]
    cov = np.asarray(Image.fromarray(b_img, 'F').resize((gw, gh), Image.BOX), np.float32)
    out = np.zeros((gh, gw, 4), np.uint8)
    for c in range(3):
        out[..., c] = np.where(cov > 0, chans[c] / np.maximum(cov, 1e-6), 0).astype(np.uint8)
    out[..., 3] = np.round(cov * 255.0).astype(np.uint8)
    return out





def make_sheet(car, scale, force=False):
    os.makedirs(RAW_DIR, exist_ok=True)
    os.makedirs(SHEET_DIR, exist_ok=True)
    gw, gh = GRIDS.get(car, (22, 36))
    gw, gh = gw * scale, gh * scale
    size = int(RENDER) if RENDER else RENDER_SIZES[str(scale)]
    sprites = []
    for (name, body, trim, accent) in SCHEMES[car]:
        slug = name.lower().replace(' ', '')
        # 1024 px raws keep their v1 filename; any other source size gets a
        # suffix so the cache never mixes resolutions.
        raw = os.path.join(RAW_DIR, f'{car}-{slug}.png' if size == 1024 else f'{car}-{slug}-r{size}.png')
        png = os.path.join(OUT_DIR, f'{car}-{slug.lower().replace(" ", "")}-s{scale}.png')
        if not os.path.exists(raw) or force:
            render(car, name, body, trim, accent, raw, size)
        if os.path.exists(png) and not force:
            sprites.append(np.asarray(Image.open(png), np.uint8))
        else:
            spr = sprite_from_png(raw, gw, gh)
            Image.fromarray(spr, 'RGBA').save(png)
            sprites.append(spr)
    n = len(sprites)
    maxW = max(s.shape[1] for s in sprites)
    maxH = max(s.shape[0] for s in sprites)
    # Shadow room: the ground shadow is offset down-right and blurred, so the
    # panels get at least that much inner padding or the shadow clips at the
    # panel borders.
    sdx = max(2, int(maxW * 0.06))
    sdy = max(2, int(maxH * 0.05))
    sblur = max(1.0, maxW * 0.045)
    shadowPad = sdx + int(2.5 * sblur) + 2
    pad, gap, labelH, titleH = 28, 20, 64, 74
    inner = max(14, shadowPad)
    panelW, panelH = maxW + 2 * inner, maxH + 2 * inner + labelH
    # One row: the player car first, then the two AI-traffic colourways.
    sheetW = pad * 2 + panelW * n + gap * (n - 1)
    sheetH = pad + titleH + panelH + pad
    sheet = Image.new('RGB', (sheetW, sheetH), (232, 228, 218))
    d = ImageDraw.Draw(sheet)
    titleFont = ImageFont.truetype(FONT_BOLD, 30)
    title = f'{car.upper()} — REVIEW v2'
    tw = d.textlength(title, font=titleFont)
    d.text((pad, pad + 8), title, font=titleFont, fill=(26, 26, 26))
    # Header note: right of the title if it fits (shrinking the font), else on
    # its own line under the title — it overflowed the narrow scale-8 sheets.
    note = f'scale {scale} · skap top-down bake · shadow composited · production untouched'
    room = sheetW - 2 * pad - tw - 16
    placed = False
    for size in (16, 13, 12):
        noteFont = ImageFont.truetype(FONT_REG, size)
        nw = d.textlength(note, font=noteFont)
        if nw <= room:
            d.text((sheetW - pad - nw, pad + 22), note, font=noteFont, fill=(90, 88, 82))
            placed = True
            break
    if not placed:
        d.text((pad, pad + 46), note, font=ImageFont.truetype(FONT_REG, 13), fill=(90, 88, 82))
    d.line((pad, titleH + pad - 12, sheetW - pad, titleH + pad - 12), fill=(180, 176, 166), width=2)

    for idx, (spr, (name, body, trim, accent)) in enumerate(zip(sprites, SCHEMES[car])):
        px = pad + idx * (panelW + gap)
        py = pad + titleH
        d.rectangle((px, py, px + panelW - 1, py + panelH - 1), fill=(240, 236, 228), outline=(198, 194, 184))
        H, W = spr.shape[0], spr.shape[1]
        # Composite tile = sprite + shadow room down/right (light from the
        # upper left puts the shadow lower-right); the tile is centred in the
        # panel and alpha-overed in numpy so the shadow reaches the sheet.
        tileW, tileH = W + shadowPad, H + shadowPad
        sh = np.zeros((tileH, tileW), np.uint8)
        sh[sdy:sdy + H, sdx:sdx + W] = spr[..., 3]
        shA = (np.asarray(Image.fromarray(sh, 'L').filter(ImageFilter.GaussianBlur(sblur)), np.float32) * 0.34
               + np.asarray(Image.fromarray(sh, 'L').filter(ImageFilter.GaussianBlur(max(1.0, W * 0.015))), np.float32) * 0.22) / 255.0
        a2 = np.zeros((tileH, tileW), np.float32)
        rgb2 = np.zeros((tileH, tileW, 3), np.float32)
        a2[:H, :W] = spr[..., 3].astype(np.float32) / 255.0
        rgb2[:H, :W] = spr[..., :3].astype(np.float32)
        shRGB = np.array([30, 28, 24], np.float32)
        ao = shA + a2 * (1 - shA)
        co = np.where(ao[..., None] > 1e-6,
                      (shRGB * shA[..., None] + rgb2 * a2[..., None] * (1 - shA[..., None]))
                      / np.maximum(ao[..., None], 1e-6), 0)
        tile = np.dstack([np.round(co).astype(np.uint8), np.round(ao * 255).astype(np.uint8)])
        ox = px + (panelW - tileW) // 2
        oy = py + (panelH - labelH - tileH) // 2
        sheet.paste(Image.fromarray(tile, 'RGBA').convert('RGB'), (ox, oy),
                    Image.fromarray(np.round(ao * 255).astype(np.uint8), 'L'))
        # caption: scheme name + the three scheme colours as chips with hexes;
        # both shrink to fit the panel width (they overflowed at scale 8)
        avail = panelW - 12
        cy = py + panelH - labelH + 8
        tag = (f'1 · {name} — player car' if idx == 0
               else f'{idx + 1} · {name.upper()} — AI car')
        for tagSize in (20, 17, 14, 12, 11):
            tagFont = ImageFont.truetype(FONT_BOLD, tagSize)
            tw = d.textlength(tag, font=tagFont)
            if tw <= avail:
                break
        d.text((px + (panelW - tw) // 2, cy), tag, font=tagFont, fill=(26, 26, 26))
        hexes = [body, trim, accent]
        for chipSize in (13, 12, 11, 10, 9):
            chip = ImageFont.truetype(FONT_MONO, chipSize)
            cw = [d.textlength(h, font=chip) for h in hexes]
            total = sum(cw) + 3 * 22 + 2 * 10
            if total <= avail:
                break
        cx = px + (panelW - total) // 2
        for h, wdt, col in zip(hexes, cw, hexes):
            d.rectangle((cx, cy + 26, cx + 16, cy + 26 + chipSize + 4), fill=col, outline=(120, 116, 108))
            d.text((cx + 22, cy + 25), h, font=chip, fill=(60, 58, 52))
            cx += wdt + 32
    out = os.path.join(SHEET_DIR, f'{car}-s{scale}.png')
    sheet.save(out)
    print(f'{car} s{scale}: {sheetW}x{sheetH} -> {out}')


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--scale', default='both', choices=['8', '16', '64', 'both', 'all'])
    ap.add_argument('--car', action='append', choices=sorted(SCHEMES))
    ap.add_argument('--force', action='store_true', help='re-render even if sprites exist')
    a = ap.parse_args()
    audit_schemes()
    cars = a.car or sorted(SCHEMES)
    scales = {'8': [8], '16': [16], '64': [64],
              'both': [8, 16], 'all': [8, 16, 64]}[a.scale]
    for car in cars:
        for scale in scales:
            make_sheet(car, scale, force=a.force)


if __name__ == '__main__':
    main()
