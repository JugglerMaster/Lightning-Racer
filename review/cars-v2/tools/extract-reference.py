#!/usr/bin/env python3
"""Extract the production baked car sprites from js/car-sprites.js into PNGs
for the review README's before/after comparison.

js/car-sprites.js holds raw RGBA base64 at CAR_SPRITE_SCALE x the game grid
(22 x 36 for the cars, 11 x 36 for Blaze). This decodes each car sprite and
upscales it by the same nearest-neighbour factor the bake previews use
(8 / SCALE px per world pixel) so it sits next to the review renders at a
comparable size. Read-only: the generated table is never modified.
"""
import base64
import os
import re

from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, '..', '..', '..'))
SRC = os.path.join(ROOT, 'js', 'car-sprites.js')
OUT = os.path.join(HERE, '..', 'reference')

GRIDS = {'car_comet': (22, 36), 'car_boulder': (22, 36), 'car_mosey': (22, 36),
         'car_ridge': (22, 36), 'car_sparkle': (22, 36), 'car_blaze': (11, 36)}


def main():
    os.makedirs(OUT, exist_ok=True)
    text = open(SRC).read()
    scale = int(re.search(r'CAR_SPRITE_SCALE = (\d+)', text).group(1))
    pf = max(1, round(8 / scale))
    for key, (bw, bh) in GRIDS.items():
        m = re.search(rf"^  {key}: '([A-Za-z0-9+/=]+)'", text, re.M)
        if not m:
            raise SystemExit(f'{key} not found in {SRC}')
        raw = base64.b64decode(m.group(1))
        gw, gh = bw * scale, bh * scale
        img = Image.frombytes('RGBA', (gw, gh), raw)
        img = img.resize((gw * pf, gh * pf), Image.NEAREST)
        out = os.path.join(OUT, f'{key}.png')
        img.save(out)
        print(f'{key}: {gw}x{gh} -> {out} ({pf}x nearest)')


if __name__ == '__main__':
    main()
