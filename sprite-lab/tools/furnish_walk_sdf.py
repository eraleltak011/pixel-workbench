"""furnish_walk_sdf — 歩行 SDF ゲート G7（標準ライブラリのみ）。

pixel-water-and-25d-layers / nb3-pixel-scene-craft の「Walk Nav PNG」（R=符号付き距離場, G=高さ, B=床材）と
「05_walk_nav 監査」の考え方を、furnish の配置 JSON 向けに静的検査として移植したもの。
スキルのスクリプト（water_25d_utils.py 等）は実行していない。読んだ設計を自前で書き直した。

  python3 sprite-lab/tools/furnish_walk_sdf.py [--dir sprite-lab/furnish] [--layout ID] [--shot out.png] [--nav out.png]

歩ける画素の定義は furnish.js の freeAt と同じ（足元楕円の 9 点が床ポリゴン内 かつ 家具の当たり形状の外）。
  SDF   歩ける画素: 歩けない画素までの距離(+) / 歩けない画素: 歩ける画素までの距離(-)。Felzenszwalb の厳密 EDT
  G7    キャラの初期位置から各家具に手が届く位置（furnish.js のランプ操作と同じ式）へ到達できる
        かつ 最も広い経路のくびれ（経路上の SDF 最小値）が MIN_SLACK px 以上
  nav   R = 128 + 2*sdf（128 以上が歩ける）/ G = 高さ px*4（この部屋は段差なし → 0）/ B = 床材 ID（40 = 木）
終了コード: 全配置で G7 合格なら 0。
"""
import heapq
import json
import math
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from pximg import read_png, write_png  # noqa: E402
from furnish_swap_audit import foot_poly, ellipse_poly, in_poly  # noqa: E402

ACTOR_RADIUS = (6, 3)   # furnish.js の既定値（layout.actor.radius が無いとき）
ACTOR_REACH = 14        # furnish.js の actor.reach 既定値（手の届く距離）
MIN_SLACK = 1.0         # 経路のくびれでの余裕（px）。0 だと足元楕円がちょうど擦れる幅
SURFACE_WOOD = 40       # スキルの床材 ID 表に合わせる（40 wood, 120 stairs, 200 stone ...）
INF = 1e12


def edt_1d(f):
    """Felzenszwalb & Huttenlocher の 1 次元二乗距離変換。"""
    n = len(f)
    v = [0] * n
    z = [0.0] * (n + 1)
    k = 0
    z[0], z[1] = -INF, INF
    for q in range(1, n):
        r = v[k]
        s = ((f[q] + q * q) - (f[r] + r * r)) / (2.0 * (q - r))
        while s <= z[k]:  # z[0] = -INF なので k は 0 未満にならない
            k -= 1
            r = v[k]
            s = ((f[q] + q * q) - (f[r] + r * r)) / (2.0 * (q - r))
        k += 1
        v[k] = q; z[k] = s; z[k + 1] = INF
    d = [0.0] * n
    k = 0
    for q in range(n):
        while z[k + 1] < q:
            k += 1
        r = v[k]
        d[q] = (q - r) * (q - r) + f[r]
    return d


def edt_2d(target, w, h):
    """target[i] が True の画素までのユークリッド距離。"""
    g = []
    for y in range(h):
        g.append(edt_1d([0.0 if target[y * w + x] else INF for x in range(w)]))
    out = [0.0] * (w * h)
    for x in range(w):
        col = edt_1d([g[y][x] for y in range(h)])
        for y in range(h):
            out[y * w + x] = math.sqrt(max(col[y], 0.0)) if col[y] < INF / 2 else INF
    return out


def shape_poly(shape, cx, cy, r, l):
    return (ellipse_poly if shape == 'ellipse' else foot_poly)(cx, cy, r, l)


def blocks_of(lay):
    """furnish.js の blockOf と同じ（block.foot / shadow.foot、反転で軸入れ替え、offset）。"""
    out = []
    for it in lay['items']:
        if it.get('block') is False: continue
        b = it.get('block') or {}
        sh = it.get('shadow') or {}
        foot = list(b.get('foot') or sh.get('foot') or [8, 8])
        if it.get('flip'): foot = foot[::-1]  # block.foot も shadow.foot も反転で入れ替わる
        off = b.get('offset') or [0, 0]
        cx = it['pos'][0] + (-off[0] if it.get('flip') else off[0]); cy = it['pos'][1] + off[1]
        shape = b.get('shape') or sh.get('shape') or 'diamond'
        out.append({'id': it['id'], 'cx': cx, 'cy': cy, 'r': foot[0], 'l': foot[1], 'shape': shape,
                    'poly': shape_poly(shape, cx, cy, foot[0], foot[1])})
    return out


def foot_pts(x, y, rx, ry):
    return [(x, y), (x + rx, y), (x - rx, y), (x, y + ry), (x, y - ry), (x + rx * .7, y + ry * .7),
            (x - rx * .7, y + ry * .7), (x + rx * .7, y - ry * .7), (x - rx * .7, y - ry * .7)]


def bbox(poly, pad=0):
    xs = [p[0] for p in poly]; ys = [p[1] for p in poly]
    return min(xs) - pad, min(ys) - pad, max(xs) + pad, max(ys) + pad


def walk_mask(lay, w, h, radius):
    rx, ry = radius
    fl = lay['room']['floor']
    bl = blocks_of(lay)
    boxes = [(b, bbox(b['poly'], 1)) for b in bl]
    ok = bytearray(w * h)
    for y in range(h):
        for x in range(w):
            X, Y = x + 0.5, y + 0.5
            if X < 1 or Y < 1 or X > w - 1 or Y > h - 1: continue
            pts = foot_pts(X, Y, rx, ry)
            if not all(in_poly(px, py, fl) for px, py in pts): continue
            hit = False
            for b, (x0, y0, x1, y1) in boxes:
                if X + rx < x0 or X - rx > x1 or Y + ry < y0 or Y - ry > y1: continue
                if any(in_poly(px, py, b['poly']) for px, py in pts): hit = True; break
            if not hit: ok[y * w + x] = 1
    return ok, bl


def sdf_of(ok, w, h):
    din = edt_2d([not v for v in ok], w, h)   # 歩ける画素 → 歩けない画素まで
    dout = edt_2d([bool(v) for v in ok], w, h)  # 歩けない画素 → 歩ける画素まで
    return [din[i] if ok[i] else -dout[i] for i in range(w * h)]


def widest(sdf, ok, w, h, start):
    """最も広い経路（maximin）。各画素への「経路上の SDF 最小値」の最大を返す。到達不能は None。"""
    best = [None] * (w * h)
    s = start[1] * w + start[0]
    best[s] = sdf[s]
    pq = [(-sdf[s], s)]
    while pq:
        nb, i = heapq.heappop(pq); nb = -nb
        if nb < best[i]: continue
        x, y = i % w, i // w
        for j in ((i - 1) if x else -1, (i + 1) if x < w - 1 else -1, i - w, i + w):
            if j < 0 or j >= w * h or not ok[j]: continue
            v = min(nb, sdf[j])
            if best[j] is None or v > best[j]:
                best[j] = v; heapq.heappush(pq, (-v, j))
    return best


def bottleneck_path(best, sdf, w, h, goal, start):
    """goal から best を辿って start へ戻る（描画用。くびれの位置も返す）。"""
    path, i, seen = [goal], goal, {goal}
    pinch = (sdf[goal], goal)
    s = start[1] * w + start[0]
    while i != s and len(path) < w * h:
        x = i % w
        cand = [j for j in ((i - 1) if x else -1, (i + 1) if x < w - 1 else -1, i - w, i + w)
                if 0 <= j < w * h and best[j] is not None and j not in seen and best[j] >= best[goal] - 1e-9]
        if not cand: break
        # start に近づく方向（best が大きい = 広い側）を優先し、同点は start への距離
        j = max(cand, key=lambda j: (best[j], -abs(j % w - s % w) - abs(j // w - s // w)))
        seen.add(j); path.append(j); i = j
        if sdf[j] < pinch[0]: pinch = (sdf[j], j)
    return path, pinch[1]


def nearest_ok(ok, w, h, x, y):
    x, y = int(x), int(y)
    best, bd = None, INF
    for yy in range(max(0, y - 20), min(h, y + 21)):
        for xx in range(max(0, x - 40), min(w, x + 41)):
            if ok[yy * w + xx]:
                d = (xx - x) ** 2 + ((yy - y) * 2) ** 2
                if d < bd: bd, best = d, (xx, yy)
    return best


def audit_layout(lay, w, h):
    radius = tuple((lay.get('actor') or {}).get('radius') or ACTOR_RADIUS)
    reach_px = (lay.get('actor') or {}).get('reach') or ACTOR_REACH
    ok, bl = walk_mask(lay, w, h, radius)
    sdf = sdf_of(ok, w, h)
    apos = lay['actor']['pos']
    start = nearest_ok(ok, w, h, *apos)
    res = {'radius': radius, 'walkablePx': sum(ok), 'start': start, 'items': {}, 'problems': []}
    if not start:
        res['problems'].append(f'キャラの初期位置 {apos} の近くに歩ける画素が無い')
        return res, ok, sdf, None
    best = widest(sdf, ok, w, h, start)
    reach_n = sum(1 for v in best if v is not None)
    res['reachablePx'] = reach_n
    res['isolatedPx'] = res['walkablePx'] - reach_n  # 初期位置から行けない歩行可能画素（閉じ込められた隙間）
    iso = [(i % w, i // w) for i in range(w * h) if ok[i] and best[i] is None]
    if iso: res['isolatedBox'] = [min(p[0] for p in iso), min(p[1] for p in iso), max(p[0] for p in iso), max(p[1] for p in iso)]
    for b in bl:
        # そば = 手が届く歩ける画素。furnish.js のランプ操作と同じ判定: hypot(dx, 2dy) <= r + l + reach + 6
        # （初版は「当たり形状から 足元半径+4px の帯」で、実機では届くランプを不合格にした → 実機の式に合わせた）
        lim = b['r'] + b['l'] + reach_px + 6
        x0, y0, x1, y1 = b['cx'] - lim, b['cy'] - lim / 2, b['cx'] + lim, b['cy'] + lim / 2
        cands = [y * w + x for y in range(max(0, int(y0)), min(h, int(y1) + 1)) for x in range(max(0, int(x0)), min(w, int(x1) + 1))
                 if ok[y * w + x] and math.hypot(x + .5 - b['cx'], (y + .5 - b['cy']) * 2) <= lim]
        reach = [i for i in cands if best[i] is not None]
        e2 = {'approachPx': len(cands), 'reachablePx': len(reach)}
        if not reach:
            e2['bottleneck'] = None
            res['problems'].append(f'{b["id"]}: 手の届く位置へ到達できない（届く範囲の歩行可能 {len(cands)} 画素、うち到達 0）')
        else:
            g = max(reach, key=lambda i: best[i])
            path, pinch = bottleneck_path(best, sdf, w, h, g, start)
            e2.update({'bottleneck': round(best[g], 2), 'goal': [g % w, g // w], 'pinch': [pinch % w, pinch // w],
                       'path': [[i % w, i // w] for i in path[::3]]})
            if best[g] < MIN_SLACK:
                res['problems'].append(f'{b["id"]}: 経路のくびれ {best[g]:.2f}px < {MIN_SLACK}（({pinch % w},{pinch // w}) 付近で擦れる）')
        res['items'][b['id']] = e2
    res['pass'] = not res['problems']
    return res, ok, sdf, best


def write_nav(path, sdf, w, h):
    px = []
    for i in range(w * h):
        r = max(0, min(255, round(128 + sdf[i] * 2))) if sdf[i] < INF / 2 else (255 if sdf[i] > 0 else 0)
        px.append([r, 0, SURFACE_WOOD, 255])  # G: 高さ 0（段差なし）
    write_png(path, w, h, px)


def draw_shot(path, room, lay, res, ok, sdf, scale=3):
    w, h, rpx = room
    W, H = w * scale, h * scale
    base = []
    for i in range(w * h):
        r, g, b = rpx[i][:3]
        s = sdf[i]
        if ok[i]:
            t = min(1.0, s / 24.0)  # 余裕が大きいほど緑 → 黄 → 赤（くびれ）
            col = (int(255 * (1 - t)), int(80 + 175 * min(1, t * 1.5)), 60)
            a = 0.55
        else:
            col, a = (20, 20, 40), 0.45
        base.append([int(r * (1 - a) + col[0] * a), int(g * (1 - a) + col[1] * a), int(b * (1 - a) + col[2] * a), 255])
    big = [None] * (W * H)
    for y in range(H):
        for x in range(W):
            big[y * W + x] = base[(y // scale) * w + x // scale]

    def dot(x, y, col, rad=1):
        for dy in range(-rad, rad + 1):
            for dx in range(-rad, rad + 1):
                X, Y = int(x * scale + scale // 2 + dx), int(y * scale + scale // 2 + dy)
                if 0 <= X < W and 0 <= Y < H: big[Y * W + X] = list(col) + [255]

    def line(a, b, col):
        n = int(max(abs(b[0] - a[0]), abs(b[1] - a[1])) * scale) + 1
        for i in range(n):
            dot(a[0] + (b[0] - a[0]) * i / n, a[1] + (b[1] - a[1]) * i / n, col, 0)

    for b in blocks_of(lay):
        p = b['poly']
        for i in range(len(p)): line(p[i], p[(i + 1) % len(p)], (255, 255, 255))
    for iid, e in res['items'].items():
        for q in e.get('path', []): dot(q[0], q[1], (80, 200, 255), 0)
        if e.get('pinch'):
            col = (255, 40, 40) if (e['bottleneck'] or 0) < MIN_SLACK else (255, 140, 255)
            dot(*e['pinch'], col, 3)
    if res.get('start'): dot(*res['start'], (255, 255, 255), 3)
    write_png(path, W, H, big)


def main():
    args = sys.argv[1:]
    d = args[args.index('--dir') + 1] if '--dir' in args else os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'furnish')
    room = read_png(os.path.join(d, 'room-empty.png'))
    w, h = room[0], room[1]
    index = json.load(open(os.path.join(d, 'layouts', 'index.json')))['layouts']
    only = args[args.index('--layout') + 1] if '--layout' in args else None
    allok = True
    report = {}
    for l in index:
        if only and l['id'] != only: continue
        lay = json.load(open(os.path.join(d, 'layouts', l['file'])))
        res, ok, sdf, best = audit_layout(lay, w, h)
        allok &= res.get('pass', False)
        report[l['id']] = {k: v for k, v in res.items() if k != 'items'} | {
            'items': {k: {kk: vv for kk, vv in v.items() if kk != 'path'} for k, v in res['items'].items()}}
        print(('PASS ' if res.get('pass') else 'FAIL ') + f"G7-walk {l['id']}: 歩行可能 {res['walkablePx']}px / 到達 {res.get('reachablePx')}px / 孤立 {res.get('isolatedPx')}px")
        if res.get('isolatedBox'): print('   孤立した隙間の範囲', res['isolatedBox'])
        for iid, e in res['items'].items():
            print(f"   {iid}: くびれ余裕 {e.get('bottleneck')}px at {e.get('pinch')}")
        for p in res['problems']: print('  -', p)
        if '--shot' in args:
            p = args[args.index('--shot') + 1]
            if not only: p = p.replace('.png', f"-{l['id']}.png")
            draw_shot(p, room, lay, res, ok, sdf)
        if '--nav' in args:
            p = args[args.index('--nav') + 1]
            if not only: p = p.replace('.png', f"-{l['id']}.png")
            write_nav(p, sdf, w, h)
    if '--json' in args:
        json.dump(report, open(args[args.index('--json') + 1], 'w'), ensure_ascii=False, indent=1)
    sys.exit(0 if allok else 1)


if __name__ == '__main__':
    main()
