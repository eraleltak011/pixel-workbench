"""char_sit — 歩行シート char.png から着席専用コマ char-sit.png（行: left, right）を作る。標準ライブラリのみ。

  python3 sprite-lab/tools/char_sit.py

- 上半身（頭・胴・セーター裾 = 立ちコマ row 0..37）は char.png の立ち姿(col 1)をそのまま使い、UP 行だけ上へ詰める
- 下半身は下の LOWER（右向き・手描き）で置き換え、左向きは左右反転 + LEFT_SHIFT で胴の位置に合わせる
- ポーズは nb3-pixel-character-craft の着席骨格（uni_toast_tea / uni_eat_bowl の SE 向き）を静的に参照:
  腿はアイソメの奥行き分だけ前下がり(2px)、膝で直角、脛は垂直に垂らす。奥の脚は 2px 後ろに暗く見せる
- 座面に接する行（assets.json character.sit.hip）= スカート後ろ下端の行 = 39
- 正面(down)/背面(up)の着席は未作成（今の椅子は左右向きのみ）。furnish.js は無い向きだけ従来の立ちコマ合成に戻る
"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from pximg import read_png, write_png  # noqa: E402

HERE = os.path.dirname(os.path.abspath(__file__))
SRC = os.path.join(HERE, '..', 'furnish', 'char.png')
OUT = os.path.join(HERE, '..', 'furnish', 'char-sit.png')
FW, FH = 29, 51
CUT, UP, LEFT_SHIFT = 37, 2, -1
SRC_ROWS = {'left': 2, 'right': 3}  # char.png の行（down, up, left, right）
C = {'o': '#281f18', 'y': '#38251d', 'n': '#4c2e24', 'a': '#533928', 'w': '#61402d', 'q': '#6b4930', 'd': '#734d32',
     'x': '#765234', 'h': '#835d3c', 'l': '#8f6039', '4': '#906943', 't': '#9f6d43', 'k': '#b6745d', 'B': '#e38c69',
     'J': '#f1dbaa', 'P': '#e5b681'}
# 右向きの下半身（行 = 36..50）。a..t=スカート、B/k=膝・脛、J/P=靴下、o/q/x/w=ブーツ（暗い縁取りで座面の木と分ける）
LOWER = """
......ydddhhl4tlttt4tn
......yaddhhllllll4ttln
......yaadddhhhhhllll4tn
.......nyaaddddddhhhhlhn
........nnyyaaaaadddddhdn
................nykkyBBBkn
.................nkknBBBkn
.................nkknBBBkn
.................nPPnJJJPn
.................nPPnJJJPn
.................nPPnJJJPn
.................oqqowqqxwo
.................oxqowqxxxwo
.................oooowqqqqwo
.....................ooooooo
""".strip('\n').split('\n')


def main():
    assert len(LOWER) == FH - CUT - 1 + UP
    w, _, px = read_png(SRC)
    rgb = {k: [int(v[1:3], 16), int(v[3:5], 16), int(v[5:7], 16), 255] for k, v in C.items()}
    out = [[0, 0, 0, 0] for _ in range(FW * FH * 2)]
    for oi, d in enumerate(['left', 'right']):
        sr, mirror = SRC_ROWS[d], d == 'left'
        for y in range(FH):
            for x in range(FW):
                if y <= CUT - UP:
                    p = list(px[(sr * FH + y + UP) * w + FW + x])  # col 1 = 立ち
                else:
                    line = LOWER[y - (CUT - UP) - 1].ljust(FW, '.')
                    sx = FW - 1 - (x - LEFT_SHIFT) if mirror else x
                    ch = line[sx] if 0 <= sx < FW else '.'
                    p = rgb[ch] if ch != '.' else [0, 0, 0, 0]
                out[(oi * FH + y) * FW + x] = p
    write_png(OUT, FW, FH * 2, out)
    print('wrote', OUT)


if __name__ == '__main__':
    main()
