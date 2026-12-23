"""furnish_extract — 空部屋と家具シート(Gemini 生成 JPEG)から、統一ピクセルグリッド・統一パレットの
透明 PNG 素材を切り出す。標準ライブラリ + macOS 標準の sips のみ使用。

  python3 sprite-lab/tools/furnish_extract.py [inbox_dir]

手順:
 1. sips で JPEG -> BMP（作業用 tmp）
 2. ピクセル粒度の検出（横/縦の色差エネルギーの周期解析）→ 両画像とも 5.6px = 480x270 ネイティブ
 3. ネイティブ解像度へ再サンプリング（各セルの内側 3x3 前後の中央値。JPEG のにじみ・境界を避ける）
 4. 家具シート上の矩形で家具を切り出し、背景(紺)・シート上の影(紺の網点)・ランプの光の円錐を透過
    「背景らしさ」= 最大チャンネル < 78 かつ 赤-緑 < 12（木の暗部・輪郭は赤みが強いので残る）
    + 4近傍で孤立した 1px ゴミの除去
 5. 部屋 + 家具の全ピクセルからメディアンカットで共通パレット(64色)を作り、全素材をそのパレットへ写像
 6. 書き出し: sprite-lab/furnish/{room-empty,table,chair,lamp,lamp-off,palette}.png と assets.json
"""
import json
import math
import os
import subprocess
import sys
import tempfile
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from pximg import read_bmp, write_png  # noqa: E402

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, 'furnish')
INBOX = sys.argv[1] if len(sys.argv) > 1 else os.path.expanduser('~/workspace/shiro-work/inbox')

ROOM_JPG = 'empty-room-gemini-01.jpg'
SHEET_JPG = 'furniture-sheet-gemini-01.jpg'

# 家具シート上の切り出し矩形（ネイティブ 480x270 座標, x0,y0,x1,y1）
CUTS = {
    'table': (42, 36, 152, 130),
    'chair': (211, 37, 269, 127),
    'lamp': (76, 148, 120, 250),
}
# 光の円錐が描き込まれている素材: 低彩度(赤-緑 < 22)で発光シェードほど明るくない(最大 < 170)色も背景扱い
GLOW_CUTS = {'lamp'}
PALETTE_SIZE = 64


def log(*a):
    print('[furnish_extract]', *a, flush=True)


def to_bmp(src, tmp):
    dst = os.path.join(tmp, os.path.basename(src) + '.bmp')
    subprocess.run(['sips', '-s', 'format', 'bmp', src, '--out', dst], check=True,
                   stdout=subprocess.DEVNULL)
    return read_bmp(dst)


def detect_grain(img):
    """横/縦の隣接色差エネルギーを周期 4.0〜9.0 で調べ、両軸の集中度の和が最大の周期と横位相を返す。"""
    w, h, px = img
    Ex, Ey = [0.0] * w, [0.0] * h
    for y in range(h // 10, h * 9 // 10, 2):
        r, r2 = y * w, (y + 1) * w
        for x in range(w // 10, w * 9 // 10, 2):
            a, b, c = px[r + x], px[r + x + 1], px[r2 + x]
            Ex[x] += abs(a[0] - b[0]) + abs(a[1] - b[1]) + abs(a[2] - b[2])
            Ey[y] += abs(a[0] - c[0]) + abs(a[1] - c[1]) + abs(a[2] - c[2])
    # 偶数列だけ集計したので、横は 2 列ずつずらした二重サンプルで補う
    for y in range(h // 10, h * 9 // 10, 2):
        r = y * w
        for x in range(w // 10 + 1, w * 9 // 10, 2):
            a, b = px[r + x], px[r + x + 1]
            Ex[x] += abs(a[0] - b[0]) + abs(a[1] - b[1]) + abs(a[2] - b[2])

    def conc(E, p):
        c = s = t = 0.0
        for i, e in enumerate(E):
            if e:
                ang = 2 * math.pi * (i + 0.5) / p
                c += e * math.cos(ang); s += e * math.sin(ang); t += e
        return math.hypot(c, s) / t, (math.atan2(s, c) / (2 * math.pi) * p) % p
    best = (0, 0, 0)
    for p100 in range(400, 900, 2):
        p = p100 / 100
        sx, ph = conc(Ex, p)
        sy, _ = conc(Ey, p)
        if sx + sy > best[0]:
            best = (sx + sy, p, ph)
    return best


def to_native(img, period):
    w, h, px = img
    nw, nh = round(w / period), round(h / period)
    out = []
    m = period * 0.22
    for j in range(nh):
        ya, yb = int(j * period + m), int((j + 1) * period - m)
        for i in range(nw):
            xa, xb = int(i * period + m), int((i + 1) * period - m)
            ch = ([], [], [])
            for y in range(ya, min(yb, h - 1) + 1):
                for x in range(xa, min(xb, w - 1) + 1):
                    p = px[y * w + x]
                    ch[0].append(p[0]); ch[1].append(p[1]); ch[2].append(p[2])
            out.append([sorted(c)[len(c) // 2] for c in ch] + [255])
    return nw, nh, out


def is_bg(p):
    r, g, b = p[0], p[1], p[2]
    return max(r, g, b) < 78 and (r - g) < 12


def is_glow(p):
    r, g, b = p[0], p[1], p[2]
    return (r - g) < 22 and max(r, g, b) < 170


def cut(img, box, glow=False):
    w, h, px = img
    x0, y0, x1, y1 = box
    cw, chh = x1 - x0, y1 - y0
    out = [px[(y0 + y) * w + x0 + x][:] for y in range(chh) for x in range(cw)]
    for p in out:
        if is_bg(p) or (glow and is_glow(p)):
            p[3] = 0
    # 孤立ピクセル除去（4近傍に不透明が 1 個以下）
    for _ in range(2):
        kill = []
        for y in range(chh):
            for x in range(cw):
                if out[y * cw + x][3] == 0:
                    continue
                n = 0
                for dx, dy in ((1, 0), (-1, 0), (0, 1), (0, -1)):
                    xx, yy = x + dx, y + dy
                    if 0 <= xx < cw and 0 <= yy < chh and out[yy * cw + xx][3]:
                        n += 1
                if n <= 1:
                    kill.append(y * cw + x)
        for i in kill:
            out[i][3] = 0
    # 不透明部分でトリミング
    xs = [i % cw for i, p in enumerate(out) if p[3]]
    ys = [i // cw for i, p in enumerate(out) if p[3]]
    tx0, tx1, ty0, ty1 = min(xs), max(xs) + 1, min(ys), max(ys) + 1
    tw, th = tx1 - tx0, ty1 - ty0
    trimmed = [out[(ty0 + y) * cw + tx0 + x] for y in range(th) for x in range(tw)]
    for p in trimmed:
        if not p[3]:
            p[0] = p[1] = p[2] = 0
    return (tw, th, trimmed), (x0 + tx0, y0 + ty0)


def median_cut(colors, n):
    boxes = [colors]
    while len(boxes) < n:
        boxes.sort(key=lambda b: max(max(c[k] for c in b) - min(c[k] for c in b) for k in range(3)) * math.log(len(b) + 1), reverse=True)
        b = boxes.pop(0)
        if len(b) < 2:
            boxes.append(b); break
        k = max(range(3), key=lambda k: max(c[k] for c in b) - min(c[k] for c in b))
        b.sort(key=lambda c: c[k])
        mid = len(b) // 2
        boxes += [b[:mid], b[mid:]]
    pal = []
    for b in boxes:
        pal.append(tuple(sorted(c[k] for c in b)[len(b) // 2] for k in range(3)))
    return sorted(set(pal), key=lambda c: 0.3 * c[0] + 0.59 * c[1] + 0.11 * c[2])


def nearest(pal, cache, p):
    key = (p[0], p[1], p[2])
    if key not in cache:
        # 知覚寄りの重み付き距離
        cache[key] = min(pal, key=lambda q: 3 * (q[0] - p[0]) ** 2 + 4 * (q[1] - p[1]) ** 2 + 2 * (q[2] - p[2]) ** 2)
    return cache[key]


def apply_pal(img, pal, cache):
    w, h, px = img
    for p in px:
        if p[3]:
            q = nearest(pal, cache, p)
            p[0], p[1], p[2] = q
    return img


def lamp_off(img):
    """シェードの明部（発光）を落として消灯フレームを作る。"""
    w, h, px = img
    out = []
    for p in px:
        q = p[:]
        if q[3]:
            lum = 0.3 * q[0] + 0.59 * q[1] + 0.11 * q[2]
            if lum > 150:
                f = 0.70
                q = [int(q[0] * f), int(q[1] * f * 0.97), int(q[2] * f * 0.92), 255]
        out.append(q)
    return w, h, out


def main():
    t0 = time.time()
    os.makedirs(OUT, exist_ok=True)
    tmp = tempfile.mkdtemp(prefix='furnish-')
    room = to_bmp(os.path.join(INBOX, ROOM_JPG), tmp)
    sheet = to_bmp(os.path.join(INBOX, SHEET_JPG), tmp)
    report = {}
    for name, img in (('room', room), ('sheet', sheet)):
        sc, p, ph = detect_grain(img)
        report[name] = {'period': p, 'phase': round(ph, 2), 'score': round(sc, 3)}
        log(f'grain {name}: period={p} phase={ph:.2f} score={sc:.3f}')
    period = report['sheet']['period']
    # 部屋の絵は筆致が柔らかく周期検出が弱い(score~0.1)。家具シートは明確(score~0.5)で、
    # 2688/5.6=480, 1512/5.6=270 と画像寸法を割り切るため、家具シートの周期で両方を揃える。
    if abs(report['room']['period'] - period) > 0.1:
        log(f"room の検出周期 {report['room']['period']} は弱い信号なので sheet の {period} に統一")
    room_n = to_native(room, period)
    sheet_n = to_native(sheet, period)
    log('native', room_n[0], 'x', room_n[1])

    sprites = {}
    for name, box in CUTS.items():
        sprites[name], origin = cut(sheet_n, box, name in GLOW_CUTS)
        log(f'cut {name}: {sprites[name][0]}x{sprites[name][1]} at sheet {origin}')

    sample = [tuple(p[:3]) for p in room_n[2][::2]]
    for s in sprites.values():
        sample += [tuple(p[:3]) for p in s[2] if p[3]] * 2  # 家具の色域を十分に確保
    pal = median_cut([list(c) for c in sample], PALETTE_SIZE)
    cache = {}
    apply_pal(room_n, pal, cache)
    for s in sprites.values():
        apply_pal(s, pal, cache)
    sprites['lamp-off'] = apply_pal(lamp_off(sprites['lamp']), pal, cache)

    write_png(os.path.join(OUT, 'room-empty.png'), *room_n)
    meta = {'grid': {'native': [room_n[0], room_n[1]], 'sourcePixel': period, 'grain': report},
            'palette': ['#%02x%02x%02x' % c for c in pal], 'sprites': {}}
    for name, s in sprites.items():
        write_png(os.path.join(OUT, name + '.png'), *s)
        w, h, px = s
        # 既定アンカー: 最下段の不透明ピクセル群の中央（接地点）
        bottom = max(i // w for i, p in enumerate(px) if p[3])
        xs = [i % w for i, p in enumerate(px) if p[3] and i // w >= bottom - 2]
        meta['sprites'][name] = {'file': name + '.png', 'size': [w, h],
                                 'anchorGuess': [round((min(xs) + max(xs)) / 2), bottom + 1]}
    pw = 16
    pimg = []
    for y in range(math.ceil(len(pal) / pw) * 4):
        for x in range(pw * 4):
            i = (y // 4) * pw + x // 4
            pimg.append(list(pal[i]) + [255] if i < len(pal) else [0, 0, 0, 0])
    write_png(os.path.join(OUT, 'palette.png'), pw * 4, math.ceil(len(pal) / pw) * 4, pimg)
    meta['elapsedSec'] = round(time.time() - t0, 1)
    json.dump(meta, open(os.path.join(OUT, 'assets.json'), 'w'), ensure_ascii=False, indent=1)
    log(f'palette {len(pal)} colors, done in {meta["elapsedSec"]}s ->', OUT)


if __name__ == '__main__':
    main()
