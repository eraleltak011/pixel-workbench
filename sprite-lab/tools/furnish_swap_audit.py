"""furnish_swap_audit — 家具差し替えゲート（標準ライブラリのみ）。

nb3-pixel-scene-craft の Mode C（クリーンプレートを読み取り専用に固定し、家具は二値アルファの別レイヤー）と
グレーボックス受け入れ検査（2:1 パースの確認）を、furnish の素材・配置 JSON 向けに静的検査として移植したもの。
スキルのスクリプトは使っていない（考え方だけ参照）。

  python3 sprite-lab/tools/furnish_swap_audit.py [--dir sprite-lab/furnish] [--lock] [--shot out.png]

ゲート:
  G1 clean-plate  room-empty.png の SHA-256 が clean-plate.lock.json と一致（--lock で記録）
  G2 alpha        家具・キャラ PNG のアルファが {0,255} のみ
  G3 palette      不透明画素がすべて assets.json の共通パレット内
  G4 projection   家具の輪郭の斜辺の傾きが 2:1（0.5±0.04）。部屋の床際の傾きも実測して報告
  G5 frames       差し替えコマ（on/off 等）が同寸・同シルエット（IoU≥0.9）
  G6 placement    各配置で アンカー・接地点・当たり菱形が床の中 / 壁際の家具は壁との平行ずれ≤2px
終了コード: 全ゲート合格で 0、不合格があれば 1。
"""
import hashlib
import json
import math
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from pximg import read_png, write_png  # noqa: E402

SLOPE_TOL = 0.04
MIN_SUPPORT = 24    # 斜辺として判定する最短の直線長（px）。丸いランプ・細い椅子は短くて判定不能 → n/a
WALL_NEAR = 14      # 当たり菱形の辺が壁から何 px 以内なら「壁際」とみなすか
PARALLEL_TOL = 2.0  # 壁際の辺の両端での壁までの距離の差（px）


# ---------- 幾何（furnish.js と同じ定義） ----------
def foot_poly(cx, cy, r, l):
    return [(cx + r - l, cy + r / 2 + l / 2), (cx + r + l, cy + r / 2 - l / 2),
            (cx - r + l, cy - r / 2 - l / 2), (cx - r - l, cy - r / 2 + l / 2)]


def ellipse_poly(cx, cy, r, l, n=20):
    rx, ry = r + l, (r + l) / 2
    return [(cx + math.cos(i / n * 2 * math.pi) * rx, cy + math.sin(i / n * 2 * math.pi) * ry) for i in range(n)]


def in_poly(x, y, poly):
    inside = False
    j = len(poly) - 1
    for i in range(len(poly)):
        xi, yi = poly[i]; xj, yj = poly[j]
        if (yi > y) != (yj > y) and x < (xj - xi) * (y - yi) / (yj - yi) + xi:
            inside = not inside
        j = i
    return inside


def seg_dist(p, a, b):
    ax, ay = a; bx, by = b; px, py = p
    dx, dy = bx - ax, by - ay
    t = max(0, min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)))
    return math.hypot(px - ax - t * dx, py - ay - t * dy)


def line_dist(p, a, b):
    ax, ay = a; bx, by = b
    return abs((bx - ax) * (ay - p[1]) - (ax - p[0]) * (by - ay)) / math.hypot(bx - ax, by - ay)


# ---------- 傾きの実測（傾きごとに切片をヒストグラム化し、最も長い直線の支持数を取る） ----------
def best_slope(points, sign, lo=0.25, hi=0.75, step=0.005):
    best = (0, None)
    s = lo
    while s <= hi + 1e-9:
        hist = {}
        for x, y in points:
            b = round(y - sign * s * x)
            hist[b] = hist.get(b, 0) + 1
        n = max(hist.values()) if hist else 0
        if n > best[0]:
            best = (n, round(s, 3))
        s += step
    return best[1], best[0]


def profile_points(img):
    """各列の最上端・最下端の不透明画素（家具の天板の奥の縁と、手前の縁が斜辺になる）。"""
    w, h, px = img
    pts = []
    for x in range(w):
        ys = [y for y in range(h) if px[y * w + x][3] > 0]
        if ys:
            pts.append((x, ys[0]))
            pts.append((x, ys[-1]))
    return pts


def sprite_slopes(img):
    pts = profile_points(img)
    down, nd = best_slope(pts, +1)   # 右下がり（＼）
    up, nu = best_slope(pts, -1)     # 右上がり（／）
    return {'down': down, 'downSupport': nd, 'up': up, 'upSupport': nu}


def room_edge_slope(img, a, b, band=6):
    """床ポリゴンの辺 a→b の周り ±band px で縦方向の明暗差が強い画素を集め、その辺の実際の傾きを測る。"""
    w, h, px = img
    lum = lambda p: 0.3 * p[0] + 0.59 * p[1] + 0.11 * p[2]
    (ax, ay), (bx, by) = a, b
    k = (by - ay) / (bx - ax)
    cand = []
    for x in range(int(min(ax, bx)) + 4, int(max(ax, bx)) - 4):
        y0 = ay + k * (x - ax)
        col = []
        for y in range(int(y0 - band), int(y0 + band) + 1):
            if 1 <= y < h - 1:
                col.append((abs(lum(px[(y + 1) * w + x]) - lum(px[(y - 1) * w + x])), y))
        if col:
            g, y = max(col)
            if g > 18:
                cand.append((x, y))
    sign = 1 if k > 0 else -1
    s, n = best_slope(cand, sign, abs(k) - 0.15, abs(k) + 0.15, 0.005)
    # polygon = 手で合わせた床際（壁の幅木）の傾き / floorLines = その近くで最も長い明暗の線（床板の継ぎ目）の傾き
    return {'polygon': round(abs(k), 3), 'floorLines': s, 'support': n, 'samples': len(cand)}


def sha256(path):
    return hashlib.sha256(open(path, 'rb').read()).hexdigest()


# ---------- 本体 ----------
def audit(d, do_lock=False):
    A = json.load(open(os.path.join(d, 'assets.json')))
    pal = {tuple(int(c[i:i + 2], 16) for i in (1, 3, 5)) for c in A['palette']}
    res = {'gates': {}, 'details': {}}
    fail = []

    # G1
    room_path = os.path.join(d, 'room-empty.png')
    lock_path = os.path.join(d, 'clean-plate.lock.json')
    h = sha256(room_path)
    if do_lock:
        json.dump({'file': 'room-empty.png', 'sha256': h, 'note': '空部屋（クリーンプレート）は読み取り専用。家具の差し替えでこのファイルを書き換えない'},
                  open(lock_path, 'w'), ensure_ascii=False, indent=1)
    locked = json.load(open(lock_path))['sha256'] if os.path.exists(lock_path) else None
    res['gates']['G1-clean-plate'] = ok = locked == h
    res['details']['G1'] = {'sha256': h, 'locked': locked}
    if not ok: fail.append('G1 クリーンプレートが lock と不一致（または lock 未作成）')

    # G2/G3/G4 素材ごと
    sprites = {k: v['file'] for k, v in A['sprites'].items()}
    ch = A.get('character', {})
    others = [ch.get('file'), (ch.get('sit') or {}).get('file')]
    imgs = {}
    g2 = g3 = g4 = True
    det = {}
    for name, f in list(sprites.items()) + [(o, o) for o in others if o]:
        img = read_png(os.path.join(d, f)); imgs[f] = img
        w, hh, px = img
        semi = sum(1 for p in px if 0 < p[3] < 255)
        offpal = sum(1 for p in px if p[3] and tuple(p[:3]) not in pal and '#%02x%02x%02x' % tuple(p[:3]) not in ch.get('charColors', []))
        e = {'size': [w, hh], 'semiAlpha': semi, 'offPalette': offpal}
        if semi: g2 = False; fail.append(f'G2 {f}: 半透明 {semi} 画素')
        if offpal: g3 = False; fail.append(f'G3 {f}: パレット外 {offpal} 画素')
        if name in sprites:  # 家具だけ 2:1 を確認（キャラは正面図なので対象外）
            sl = sprite_slopes(img); e['slopes'] = sl
            for k in ('down', 'up'):
                if sl[k + 'Support'] < MIN_SUPPORT:
                    sl[k] = None  # 直線が短すぎて判定しない
                elif abs(sl[k] - 0.5) > SLOPE_TOL:
                    g4 = False; fail.append(f'G4 {f}: 斜辺 {k} の傾き {sl[k]}（2:1 は 0.5）')
        det[f] = e
    res['gates']['G2-alpha'] = g2
    res['gates']['G3-palette'] = g3
    res['details']['sprites'] = det

    # 部屋の床際（報告のみ。部屋は描かれた絵なので不合格にはしないが、G6 の壁際判定に使う）
    room = read_png(room_path)
    index = json.load(open(os.path.join(d, 'layouts', 'index.json')))['layouts']
    lays = {l['id']: json.load(open(os.path.join(d, 'layouts', l['file']))) for l in index}
    floor = next(iter(lays.values()))['room']['floor']
    walls = [(floor[0], floor[1]), (floor[1], floor[2])]  # 左壁・右壁の床際
    res['details']['room'] = {n: room_edge_slope(room, a, b) for n, (a, b) in zip(('leftWall', 'rightWall'), walls)}
    res['gates']['G4-projection'] = g4

    # G5 差し替えコマ
    g5 = True
    fr = {}
    for lay in lays.values():
        for it in lay['items']:
            if 'frames' in it and it['id'] not in fr:
                fs = list(it['frames'].values())
                a, b = imgs[fs[0]], imgs[fs[1]]
                same = a[:2] == b[:2]
                inter = uni = 0
                if same:
                    for p, q in zip(a[2], b[2]):
                        inter += bool(p[3]) and bool(q[3]); uni += bool(p[3]) or bool(q[3])
                iou = round(inter / uni, 3) if uni else 0
                fr[it['id']] = {'frames': fs, 'sameSize': same, 'iou': iou}
                if not same or iou < 0.9: g5 = False; fail.append(f'G5 {it["id"]}: コマ差し替えで寸法/シルエットがずれる（IoU {iou}）')
    res['gates']['G5-frames'] = g5
    res['details']['frames'] = fr

    # G6 配置
    g6 = True
    place = {}
    for lid, lay in lays.items():
        fl = lay['room']['floor']
        out = {}
        for it in lay['items']:
            f = it['frames'][it['frame']] if 'frames' in it else it['src']
            w = imgs[f][0]
            flip = it.get('flip')
            ax, ay = it['anchor']
            if flip: ax = w - ax
            ox, oy = it['pos'][0] - ax, it['pos'][1] - ay
            probs = []
            if not in_poly(*it['pos'], fl): probs.append('アンカーが床の外')
            for cx, cy in it.get('contacts', []):
                sx = ox + (w - 1 - cx if flip else cx)
                if not in_poly(sx + 0.5, oy + cy + 0.5, fl): probs.append(f'接地点 ({sx},{oy + cy}) が床の外')
            b = it.get('block') or {}
            foot = list(b.get('foot') or it.get('shadow', {}).get('foot') or [8, 8])
            if b.get('foot') and flip: foot = foot[::-1]
            shape = b.get('shape') or it.get('shadow', {}).get('shape', 'diamond')
            poly = (ellipse_poly if shape == 'ellipse' else foot_poly)(it['pos'][0], it['pos'][1], *foot)
            outside = [p for p in poly if not in_poly(p[0], p[1], fl)]
            warns = []
            if outside: warns.append(f'当たり{"楕円" if shape == "ellipse" else "菱形"}が壁にかかる（{len(outside)} 点。歩行には無害）')
            par = []
            if shape != 'ellipse':
                # 菱形の奥側 2 辺: 左上辺 = p3→p2（左壁と平行のはず）、右上辺 = p2→p1（右壁と平行のはず）
                for wn, (wa, wb), (e0, e1) in (('左壁', walls[0], (poly[3], poly[2])), ('右壁', walls[1], (poly[2], poly[1]))):
                    d0, d1 = line_dist(e0, wa, wb), line_dist(e1, wa, wb)
                    if min(d0, d1) <= WALL_NEAR:
                        dev = round(abs(d0 - d1), 1)
                        par.append({'wall': wn, 'gap': [round(d0, 1), round(d1, 1)], 'parallelError': dev})
                        if dev > PARALLEL_TOL: probs.append(f'{wn}際で壁と平行にならない（両端の隙間 {d0:.1f} / {d1:.1f}px）')
            out[it['id']] = {'problems': probs, 'warnings': warns, 'wallParallel': par, 'poly': [[round(x, 1), round(y, 1)] for x, y in poly], 'shape': shape}
            if probs:
                g6 = False; fail.extend(f'G6 {lid}/{it["id"]}: {p}' for p in probs)
        place[lid] = out
    res['gates']['G6-placement'] = g6
    res['details']['placement'] = place
    res['fail'] = fail
    res['pass'] = not fail
    return res, room, imgs, lays


# ---------- 検査図（部屋 + 家具の素の合成に、床ポリゴン・2:1 参照線・当たり菱形を重ねる） ----------
def draw_shot(path, res, room, imgs, lays, lid, scale=3):
    w, h, rpx = room
    lay = lays[lid]
    px = [p[:] for p in rpx]
    items = sorted(lay['items'], key=lambda it: (it['pos'][1] + it.get('z', 0), it['pos'][0]))
    for it in items:
        f = it['frames'][it['frame']] if 'frames' in it else it['src']
        sw, sh, spx = imgs[f]
        ax, ay = it['anchor']
        if it.get('flip'): ax = sw - ax
        ox, oy = it['pos'][0] - ax, it['pos'][1] - ay
        for y in range(sh):
            for x in range(sw):
                p = spx[y * sw + (sw - 1 - x if it.get('flip') else x)]
                X, Y = ox + x, oy + y
                if p[3] and 0 <= X < w and 0 <= Y < h:
                    px[Y * w + X] = [p[0], p[1], p[2], 255]
    W, H = w * scale, h * scale
    big = [None] * (W * H)
    for y in range(H):
        for x in range(W):
            p = px[(y // scale) * w + x // scale]
            big[y * W + x] = [p[0] * 3 // 5, p[1] * 3 // 5, p[2] * 3 // 5, 255]  # 線が見えるよう暗く

    def line(a, b, col, dash=0):
        x0, y0 = a[0] * scale, a[1] * scale; x1, y1 = b[0] * scale, b[1] * scale
        n = int(max(abs(x1 - x0), abs(y1 - y0))) + 1
        for i in range(n):
            if dash and (i // dash) % 2: continue
            x = round(x0 + (x1 - x0) * i / n); y = round(y0 + (y1 - y0) * i / n)
            for dx in (0, 1):
                if 0 <= x + dx < W and 0 <= y < H: big[y * W + x + dx] = col + [255]

    fl = lay['room']['floor']
    for i in range(len(fl)):
        line(fl[i], fl[(i + 1) % len(fl)], [80, 220, 255])
    # 床の奥の角から 2:1 の参照線（部屋が 2:1 ならポリゴンの壁際と重なる）
    cx, cy = fl[1]
    line((cx, cy), (0, cy + cx * 0.5), [255, 80, 255], dash=6)
    line((cx, cy), (w, cy + (w - cx) * 0.5), [255, 80, 255], dash=6)
    for iid, e in res['details']['placement'][lid].items():
        col = [255, 70, 70] if e['problems'] else [255, 210, 60] if e['warnings'] else [90, 255, 120]
        poly = e['poly']
        for i in range(len(poly)):
            line(poly[i], poly[(i + 1) % len(poly)], col)
    write_png(path, W, H, big)


def main():
    args = sys.argv[1:]
    d = args[args.index('--dir') + 1] if '--dir' in args else os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'furnish')
    res, room, imgs, lays = audit(d, '--lock' in args)
    if '--shot' in args:
        lid = args[args.index('--layout') + 1] if '--layout' in args else next(iter(lays))
        draw_shot(args[args.index('--shot') + 1], res, room, imgs, lays, lid)
    if '--json' in args:
        json.dump({k: v for k, v in res.items()}, open(args[args.index('--json') + 1], 'w'), ensure_ascii=False, indent=1)
    for g, v in res['gates'].items():
        print(('PASS ' if v else 'FAIL ') + g)
    rm = res['details']['room']
    print('room slopes (wall base / floor lines):', {k: (v['polygon'], v['floorLines']) for k, v in rm.items()})
    for f, e in res['details']['sprites'].items():
        if 'slopes' in e: print('sprite', f, e['slopes'])
    for lid, p in res['details']['placement'].items():
        for iid, e in p.items():
            if e['wallParallel']: print('wall', lid, iid, e['wallParallel'])
            for w_ in e['warnings']: print('  warn', lid, iid, w_)
    for m in res['fail']:
        print('  -', m)
    sys.exit(0 if res['pass'] else 1)


if __name__ == '__main__':
    main()
