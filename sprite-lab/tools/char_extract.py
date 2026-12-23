"""char_extract — キャラクターシート(4 方向 × 3 コマ, Gemini 生成 JPEG)から、furnish と同じ
ピクセルグリッド(5.6px → ネイティブ)・同じ共通パレットの透明 PNG 歩行コマを切り出す。
標準ライブラリ + macOS 標準の sips のみ。

  python3 sprite-lab/tools/char_extract.py [inbox_dir]

手順:
 1. sips で JPEG -> BMP
 2. 粒度は家具シートと同じ 5.6px（2688/5.6=480, 1512/5.6=270）。背景が大半で全体の周期検出は弱いので、
    キャラ部分だけで「セル内の色のばらつきが最小になる位相」を探して格子を合わせる
 3. ネイティブ化（セル内側の中央値）→ 枠内を切り出し → 背景(紺)を透過 → 孤立画素除去
 4. 足元(最下段)と頭の中心で 12 コマの基準点をそろえ、同じ大きさの 1 枚のシート char.png に並べる
    行 = down / up / left / right、列 = 0..2
 5. 色は furnish の共通パレットへ写像。肌・髪留め・瞳など家具に無い色だけパレットへ追記（assets.json の
    palette 末尾に charColors として追加。家具・部屋の画素は変わらない）
"""
import json
import math
import os
import sys
import tempfile

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from pximg import read_bmp, write_png  # noqa: E402
from furnish_extract import to_bmp, median_cut  # noqa: E402

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, 'furnish')
INBOX = sys.argv[1] if len(sys.argv) > 1 else os.path.expanduser('~/workspace/shiro-work/inbox')
SHEET = 'character-sheet-gemini-01.jpg'
PERIOD = 5.6
# 枠（元画像座標, x0,y0,x1,y1）: 3 列 × 4 行。枠線を避けるため内側に余白をとる
COLS = [(352, 1000), (1016, 1664), (1680, 2328)]
ROWS = [(56, 392), (410, 744), (762, 1096), (1116, 1450)]
DIRS = ['down', 'up', 'left', 'right']
EXTRA_COLORS = 6  # パレットに追記する最大色数


def log(*a):
    print('[char_extract]', *a, flush=True)


def is_bg(p):
    r, g, b = p[0], p[1], p[2]
    # 紺の背景と枠線: 暗く、青が赤以上
    return max(r, g, b) < 70 and b >= r - 4


def find_phase(img, box):
    """キャラのいる範囲で、5.6px セル内の分散合計が最小となる (px, py) 位相を探す。"""
    w, h, px = img
    x0, y0, x1, y1 = box
    best = None
    for py10 in range(0, 56, 4):
        for px10 in range(0, 56, 4):
            ox, oy = px10 / 10, py10 / 10
            tot = 0.0
            j = 0
            while True:
                ya, yb = int(y0 + oy + j * PERIOD), int(y0 + oy + (j + 1) * PERIOD)
                if yb > y1:
                    break
                i = 0
                while True:
                    xa, xb = int(x0 + ox + i * PERIOD), int(x0 + ox + (i + 1) * PERIOD)
                    if xb > x1:
                        break
                    s = s2 = n = 0
                    for y in range(ya + 1, yb - 1):
                        for x in range(xa + 1, xb - 1):
                            v = sum(px[y * w + x][:3])
                            s += v; s2 += v * v; n += 1
                    if n:
                        tot += s2 - s * s / n
                    i += 1
                j += 1
            if best is None or tot < best[0]:
                best = (tot, ox, oy)
    return best[1], best[2]


def native_cell(img, x0, y0, x1, y1, ox, oy):
    """元画像の矩形をネイティブ化。格子は全体原点 (ox, oy) 基準でそろえる。"""
    w, h, px = img
    i0 = math.ceil((x0 - ox) / PERIOD); i1 = math.floor((x1 - ox) / PERIOD)
    j0 = math.ceil((y0 - oy) / PERIOD); j1 = math.floor((y1 - oy) / PERIOD)
    m = PERIOD * 0.22
    out = []
    for j in range(j0, j1):
        ya, yb = int(oy + j * PERIOD + m), int(oy + (j + 1) * PERIOD - m)
        for i in range(i0, i1):
            xa, xb = int(ox + i * PERIOD + m), int(ox + (i + 1) * PERIOD - m)
            ch = ([], [], [])
            for y in range(ya, yb + 1):
                for x in range(xa, xb + 1):
                    p = px[y * w + x]
                    ch[0].append(p[0]); ch[1].append(p[1]); ch[2].append(p[2])
            out.append([sorted(c)[len(c) // 2] for c in ch] + [255])
    return i1 - i0, j1 - j0, out, (i0, j0)


def clean(cw, chh, out):
    # 背景 = 「背景色」かつ枠の縁から背景色だけで繋がっている画素。瞳など内側の暗い色は残す
    bg = [is_bg(p) for p in out]
    seen = [False] * (cw * chh)
    st = [k for k in range(cw * chh) if bg[k] and (k % cw in (0, cw - 1) or k // cw in (0, chh - 1))]
    for k in st:
        seen[k] = True
    while st:
        k = st.pop()
        out[k][3] = 0
        x, y = k % cw, k // cw
        for dx, dy in ((1, 0), (-1, 0), (0, 1), (0, -1)):
            xx, yy = x + dx, y + dy
            if 0 <= xx < cw and 0 <= yy < chh:
                q = yy * cw + xx
                if bg[q] and not seen[q]:
                    seen[q] = True; st.append(q)
    for _ in range(2):
        kill = []
        for y in range(chh):
            for x in range(cw):
                if not out[y * cw + x][3]:
                    continue
                n = sum(1 for dx, dy in ((1, 0), (-1, 0), (0, 1), (0, -1))
                        if 0 <= x + dx < cw and 0 <= y + dy < chh and out[(y + dy) * cw + x + dx][3])
                if n <= 1:
                    kill.append(y * cw + x)
        for i in kill:
            out[i][3] = 0
    # 最大連結成分だけ残す（枠線の欠片などを落とす）
    seen = [False] * (cw * chh)
    comps = []
    for s in range(cw * chh):
        if out[s][3] and not seen[s]:
            st, comp = [s], []
            seen[s] = True
            while st:
                k = st.pop(); comp.append(k)
                x, y = k % cw, k // cw
                for dx in (-1, 0, 1):
                    for dy in (-1, 0, 1):
                        xx, yy = x + dx, y + dy
                        if 0 <= xx < cw and 0 <= yy < chh:
                            q = yy * cw + xx
                            if out[q][3] and not seen[q]:
                                seen[q] = True; st.append(q)
            comps.append(comp)
    comps.sort(key=len, reverse=True)
    for comp in comps[1:]:
        if len(comp) < 30:
            for k in comp:
                out[k][3] = 0


def nearest(pal, cache, p):
    key = (p[0], p[1], p[2])
    if key not in cache:
        cache[key] = min(pal, key=lambda q: 3 * (q[0] - p[0]) ** 2 + 4 * (q[1] - p[1]) ** 2 + 2 * (q[2] - p[2]) ** 2)
    return cache[key]


def dist(a, b):
    return 3 * (a[0] - b[0]) ** 2 + 4 * (a[1] - b[1]) ** 2 + 2 * (a[2] - b[2]) ** 2


def main():
    tmp = tempfile.mkdtemp(prefix='charx-')
    img = to_bmp(os.path.join(INBOX, SHEET), tmp)
    # 位相はキャラが確実にいる中央付近（1 行目中央の顔〜胴）で求める
    ox, oy = find_phase(img, (1230, 100, 1350, 300))
    log(f'phase ox={ox} oy={oy}')
    frames = {}
    for r, (y0, y1) in enumerate(ROWS):
        for c, (x0, x1) in enumerate(COLS):
            cw, chh, out, org = native_cell(img, x0, y0, x1, y1, ox, oy)
            clean(cw, chh, out)
            ys = [k // cw for k, p in enumerate(out) if p[3]]
            xs = [k % cw for k, p in enumerate(out) if p[3]]
            top, bottom = min(ys), max(ys)
            # 頭の中心: 上から 12 行の不透明画素の横平均
            hx = [k % cw for k, p in enumerate(out) if p[3] and k // cw < top + 12]
            headc = sum(hx) / len(hx)
            frames[(DIRS[r], c)] = dict(w=cw, h=chh, px=out, top=top, bottom=bottom,
                                        left=min(xs), right=max(xs), headc=headc)
            log(f'{DIRS[r]}{c}: bbox x{min(xs)}-{max(xs)} y{top}-{bottom} head {headc:.1f}')
    # 共通の基準: 頭中心 → x=CX, 最下段 → y=FY
    L = max(round(f['headc']) - f['left'] for f in frames.values())
    R = max(f['right'] - round(f['headc']) for f in frames.values())
    T = max(f['bottom'] - f['top'] for f in frames.values())
    FW, FH = L + R + 1 + 2, T + 1 + 1
    CX, FY = L + 1, FH - 1  # FY = 足の最下段の行
    log(f'frame {FW}x{FH} anchor ({CX},{FY + 1})')

    # パレット: 共通 64 色に、キャラ固有で遠い色を最大 EXTRA_COLORS 色だけ追記
    meta = json.load(open(os.path.join(OUT, 'assets.json')))
    prev = set((meta.get('character') or {}).get('charColors', []))  # 再実行時は前回の追記分を外す
    base = [tuple(int(h[i:i + 2], 16) for i in (1, 3, 5)) for h in meta['palette'] if h not in prev]
    cpx = [tuple(p[:3]) for f in frames.values() for p in f['px'] if p[3]]
    far = [list(p) for p in cpx if min(dist(p, q) for q in base) > 1800]
    extra = []
    if far:
        extra = median_cut(far, min(EXTRA_COLORS, max(1, len(far) // 25)))
    pal = base + [e for e in extra if e not in base]
    log(f'far pixels {len(far)} / {len(cpx)} -> extra colors {["#%02x%02x%02x" % e for e in extra]}')
    cache = {}

    sheet_w, sheet_h = FW * 3, FH * 4
    sheet = [[0, 0, 0, 0] for _ in range(sheet_w * sheet_h)]
    for r, d in enumerate(DIRS):
        for c in range(3):
            f = frames[(d, c)]
            dx = c * FW + CX - round(f['headc'])
            dy = r * FH + FY - f['bottom']
            for k, p in enumerate(f['px']):
                if not p[3]:
                    continue
                x, y = k % f['w'] + dx, k // f['w'] + dy
                if c * FW <= x < (c + 1) * FW and r * FH <= y < (r + 1) * FH:
                    q = nearest(pal, cache, p)
                    sheet[y * sheet_w + x] = [q[0], q[1], q[2], 255]
    write_png(os.path.join(OUT, 'char.png'), sheet_w, sheet_h, sheet)
    meta['palette'] = ['#%02x%02x%02x' % c for c in pal]
    meta['character'] = {
        'file': 'char.png', 'source': SHEET, 'sourcePixel': PERIOD, 'phase': [ox, oy],
        'frame': [FW, FH], 'anchor': [CX, FY + 1], 'rows': DIRS, 'cols': 3,
        'charColors': ['#%02x%02x%02x' % e for e in extra],
    }
    json.dump(meta, open(os.path.join(OUT, 'assets.json'), 'w'), ensure_ascii=False, indent=1)
    log('wrote char.png', sheet_w, 'x', sheet_h)


if __name__ == '__main__':
    main()
