"""Renders the settled snow in static/assets/winter. Needs numpy, scipy and pillow.

Usage: python3 tools/snow.py static/assets/winter
Sizes are in board rem (16 px at 1080p), drawn at 2x for 4K panels.
"""
import math
import sys
from concurrent.futures import ProcessPoolExecutor

import numpy as np
from PIL import Image
from scipy.ndimage import gaussian_filter, gaussian_filter1d

PX = 32


def noise1(rng, n, scale):
    v = gaussian_filter1d(rng.standard_normal(n + int(scale * 8)), scale)[int(scale * 4):][:n]
    return v / (np.abs(v).max() + 1e-9)


def ledge(name, width, depth, above, below, seed, round_ends=True):
    """Snow resting on an edge: `above` rem of room over it, `below` rem of overhang."""
    rng = np.random.default_rng(seed)
    w, h, edge = int(width * PX), int((above + below) * PX), int(above * PX)
    x, y = np.arange(w), np.arange(h)[:, None]
    # Wind leaves long drifts, with smaller lumps on top.
    height = .62 + .30 * noise1(rng, w, 5.5 * PX) + .13 * noise1(rng, w, 1.6 * PX) + .035 * noise1(rng, w, .35 * PX)
    lip = .22 + .16 * noise1(rng, w, 1.3 * PX) + .07 * noise1(rng, w, .3 * PX)
    if round_ends:
        d = np.minimum(x, w - 1 - x) / PX
        fall = np.sqrt(np.clip(1 - (1 - np.clip(d / 1.5, 0, 1)) ** 2, 0, 1))
        height, lip = height * fall, lip * np.clip(d / .8, 0, 1)
    top = edge - np.clip(height, .02, None) * depth * PX
    bottom = edge + np.clip(lip, 0, None) * below * PX * (1.4 if round_ends else 0) + (0 if round_ends else h)
    # Loose grains break up both outlines.
    grain = gaussian_filter(rng.standard_normal((h, w)), .9); grain /= grain.std()
    alpha = np.clip((y - top) / 2.2 + .5 + grain * .45, 0, 1) * np.clip((bottom - y) / 2.2 + .5 + grain * .35, 0, 1)
    alpha = gaussian_filter(alpha, .6)
    # Light from the upper left: slopes, crevices and the underside fall into blue shade.
    slope = gaussian_filter1d(np.gradient(top), 5)
    thick = np.maximum(bottom - top, 1) if round_ends else np.full(w, (above + below) * PX * .55)
    t = np.clip((y - top) / thick, 0, 1)
    lumps = gaussian_filter(rng.standard_normal((h, w)), (3, 9)); lumps /= lumps.std()
    light = 1 - .30 * t ** 1.7 - np.clip(slope, -.35, .35) * .35 * (1 - t) + lumps * .018 + grain * .014
    light = np.clip(light, 0, 1)[..., None]
    rgb = np.array([134, 156, 192]) * (1 - light) + np.array([252, 253, 255]) * light
    # Contact shadow on whatever the snow rests on.
    shadow = np.zeros_like(alpha)
    if round_ends:
        s = gaussian_filter(np.roll(alpha, 5, axis=0), 5); s[:edge] = 0
        shadow = s * .38 * (1 - alpha) * np.clip((h - 1 - y) / 12, 0, 1)
    out = alpha + shadow
    rgb = np.where(out[..., None] > 0, (rgb * alpha[..., None] + np.array([8, 14, 30]) * shadow[..., None]) / np.maximum(out, 1e-6)[..., None], 0)
    Image.fromarray(np.dstack([rgb, out * 255]).clip(0, 255).astype('uint8'), 'RGBA').save(f'{sys.argv[1]}/{name}.webp', quality=86, method=4)


def crystal(x, y, r, turn, kind, opacity):
    """One six-armed crystal: a needle star, a branched dendrite or a fern."""
    twigs = [[(.62, .26)], [(.42, .34), (.68, .24)], [(.3, .2), (.5, .32), (.7, .22), (.86, .12)]][kind]
    path = ''
    for k in range(6):
        a = math.radians(turn + 60 * k)
        at = lambda t, b=0, n=0: f'{x + r * (t * math.cos(a) + n * math.cos(a + b)):.1f} {y + r * (t * math.sin(a) + n * math.sin(a + b)):.1f}'
        path += f'M{x} {y}L{at(1)}' + ''.join(f'M{at(t, 1.05, n)}L{at(t)}L{at(t, -1.05, n)}' for t, n in twigs)
    return f'<path d="{path}" stroke-width="{max(.55, r / 11):.2f}" opacity="{opacity:.2f}"/>'


def flakes(name, count, small, large, seed):
    """A tile as wide as the board, so no flake is seen twice side by side."""
    rng = np.random.default_rng(seed)
    placed = []
    while len(placed) < count:
        x, y = int(rng.integers(12, 1188)), int(rng.integers(12, 388))
        if all(math.hypot(x - a, y - b) > 75 for a, b in placed):
            placed.append((x, y))
    body = ''.join(crystal(x, y, small + (large - small) * rng.random() ** 1.6, rng.random() * 60, int(rng.integers(3)), .5 + .4 * rng.random()) for x, y in placed)
    with open(f'{sys.argv[1]}/{name}.svg', 'w') as f:
        f.write(f'<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="400" viewBox="0 0 1200 400" fill="none" stroke="#fff" stroke-linecap="round">{body}</svg>\n')


LEDGES = [
    ('ledge-41a', 41, 1.7, 2.5, 1.25, 11), ('ledge-41b', 41, 1.7, 2.5, 1.25, 29),
    ('ledge-57', 57, 1.7, 2.5, 1.25, 5), ('ledge-35', 35, 1.7, 2.5, 1.25, 17),
    ('ledge-9', 9, 1.0, 1.75, .75, 3), ('ground', 120, 2.6, 3, 0.5, 8, False),
]

if __name__ == '__main__':
    flakes('flakes', 14, 4, 8.5, 4)
    flakes('flakes-far', 16, 2.5, 4.5, 9)
    with ProcessPoolExecutor(4) as pool:
        list(pool.map(ledge, *zip(*[(*l, True)[:7] for l in LEDGES])))
