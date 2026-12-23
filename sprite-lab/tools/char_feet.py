"""char_feet — 歩行シート char.png（行=向き, 列=コマ）の各コマから足の位置を自動検出する。標準ライブラリのみ。

  python3 sprite-lab/tools/char_feet.py [--shot=screenshots/81-char-feet.png]

検出:
 1. コマの不透明画素（alpha>=128）の最下段 = 足裏の最下段 sole
 2. 列ごとの最下段を取り、sole から LIFT_MAX 段以内の列が隣り合って続く範囲（隣との段差 1 以下）= 足
    （2 列未満は除く）。脚が上でつながっていても（正面・後ろ姿の立ち）床際の列で分かれる。
    つながったまま 1 本に見えるコマは 1 本として扱う
 3. 足ごとに: 浮き量 lift = sole - その足の最下段、接地点 x = 最下段から 1 段以内の列の中心
 4. lift <= 1 の足を接地とみなす。接地足の x 平均 = コマの接地点
監査（furnish の anchor との突き合わせ）:
 A 全コマの sole+1 が anchor y と一致（浮き・沈みがない）
 B 立ちコマ（列 1）の接地点 x が anchor x から ±1.5px 以内（立ち位置と足元が合う）
 C 全コマで接地足が 1 本以上
結果は furnish/char-feet.json（終了コード: 全監査合格で 0）。図は 6 倍、水色十字=anchor、赤=接地足、黄=浮いた足。
"""
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from pximg import read_png, write_png  # noqa: E402

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
FUR = os.path.join(ROOT, 'furnish')
LIFT_MAX = 3
MIN_COLS = 2


def frame_mask(px, w, fx, fy, fw, fh):
    return [[px[(fy + y) * w + fx + x][3] >= 128 for x in range(fw)] for y in range(fh)]


def detect(mask):
    fh, fw = len(mask), len(mask[0])
    rows = [y for y in range(fh) if any(mask[y])]
    if not rows:
        return None
    sole = rows[-1]
    # 列ごとの最下段（その列の一番下の不透明画素）。sole から LIFT_MAX 段以内の列だけが足の候補
    bot = [max((y for y in range(fh) if mask[y][x]), default=-99) for x in range(fw)]
    runs, cur = [], []
    for x in range(fw):
        ok = sole - bot[x] <= LIFT_MAX
        if ok and cur and abs(bot[x] - bot[cur[-1]]) <= 1:
            cur.append(x)
        else:
            if cur: runs.append(cur)
            cur = [x] if ok else []
    if cur: runs.append(cur)
    feet = []
    for r in runs:
        lift = min(sole - bot[x] for x in r)
        cols = [x for x in r if sole - bot[x] <= lift + 1]
        if len(r) < MIN_COLS:
            continue
        feet.append({'x': round(sum(cols) / len(cols) + 0.5, 2), 'y': sole - lift + 1, 'lift': lift, 'span': [r[0], r[-1] + 1]})
    ground = [f for f in feet if f['lift'] <= 1]
    gx = round(sum(f['x'] for f in ground) / len(ground), 2) if ground else None
    return {'sole': sole + 1, 'feet': feet, 'ground': [gx, sole + 1] if ground else None}


def main():
    opt = lambda k, d: next((a.split('=', 1)[1] for a in sys.argv if a.startswith(k + '=')), d)
    assets = json.load(open(os.path.join(FUR, 'assets.json'), encoding='utf-8'))
    ch = assets['character']
    fw, fh = ch['frame']
    ax, ay = ch['anchor']
    rows, cols = ch['rows'], ch.get('cols', 3)
    w, h, px = read_png(os.path.join(FUR, ch['file']))
    frames, checks = [], []
    for r, d in enumerate(rows):
        for c in range(cols):
            res = detect(frame_mask(px, w, c * fw, r * fh, fw, fh))
            res.update(dir=d, col=c)
            frames.append(res)
    A = [f for f in frames if f['sole'] != ay]
    checks.append({'id': 'A', 'ok': not A, 'msg': f"足裏の最下段 = anchor y {ay}: 外れ {len(A)}/{len(frames)}"
                   + ''.join(f" {f['dir']}{f['col']}={f['sole']}" for f in A)})
    idle = [f for f in frames if f['col'] == 1]
    B = [(f['dir'], round(f['ground'][0] - ax, 2)) for f in idle if f['ground'] and abs(f['ground'][0] - ax) > 1.5]
    checks.append({'id': 'B', 'ok': not B, 'msg': f"立ちコマの接地点 x と anchor x {ax} の差 "
                   + ', '.join(f"{f['dir']} {round(f['ground'][0] - ax, 2):+}" for f in idle) + (f" / 1.5px 超え {B}" if B else '')})
    C = [f"{f['dir']}{f['col']}" for f in frames if not f['ground']]
    checks.append({'id': 'C', 'ok': not C, 'msg': f"接地足なし {C or 0}"})
    for f in frames:
        print(f"{f['dir']:5s} {f['col']}  sole {f['sole']}  feet " + '  '.join(
            f"x{ft['x']:.1f} y{ft['y']} lift{ft['lift']}" for ft in f['feet']) + f"  ground {f['ground']}")
    for c in checks:
        print(('ok  ' if c['ok'] else 'NG  ') + c['id'] + ' ' + c['msg'])
    out = {'frame': [fw, fh], 'anchor': [ax, ay], 'liftMax': LIFT_MAX, 'frames': frames, 'checks': checks,
           'pass': all(c['ok'] for c in checks)}
    json.dump(out, open(os.path.join(FUR, 'char-feet.json'), 'w', encoding='utf-8'), ensure_ascii=False, indent=1)
    shot = opt('--shot', '')
    if shot:
        S = 6
        W, H = w * S, h * S
        img = [[0x1b, 0x16, 0x12, 255] for _ in range(W * H)]
        for y in range(h):
            for x in range(w):
                p = px[y * w + x]
                if p[3] >= 128:
                    for yy in range(S):
                        for xx in range(S):
                            img[(y * S + yy) * W + x * S + xx] = [p[0], p[1], p[2], 255]

        def dot(x, y, col, r):
            for yy in range(int(y - r), int(y + r) + 1):
                for xx in range(int(x - r), int(x + r) + 1):
                    if 0 <= xx < W and 0 <= yy < H:
                        img[yy * W + xx] = col
        for i, f in enumerate(frames):
            ox, oy = f['col'] * fw, rows.index(f['dir']) * fh
            for yy in range(-S, S + 1):  # anchor = 水色の十字
                dot((ox + ax) * S, (oy + ay) * S + yy, [80, 220, 255, 255], 0)
                dot((ox + ax) * S + yy, (oy + ay) * S, [80, 220, 255, 255], 0)
            for ft in f['feet']:  # 接地足 = 赤、浮いた足 = 黄
                dot((ox + ft['x']) * S, (oy + ft['y']) * S - 1, [255, 60, 60, 255] if ft['lift'] <= 1 else [255, 220, 40, 255], 2)
        write_png(shot, W, H, img)
        print('図', shot)
    return 0 if out['pass'] else 1


if __name__ == '__main__':
    sys.exit(main())
