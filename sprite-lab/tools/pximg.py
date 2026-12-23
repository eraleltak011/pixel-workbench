"""pximg — 標準ライブラリだけで使う最小画像ユーティリティ（furnish 用）。

- BMP(24/32bit) 読み込み: JPEG は事前に macOS 標準の `sips -s format bmp` で BMP にしておく
- PNG(RGBA) 読み書き: zlib + struct のみ
画像は (w, h, px) で表し、px は長さ w*h の [r,g,b,a] リスト。
"""
import struct
import zlib


def read_bmp(path):
    data = open(path, 'rb').read()
    off = struct.unpack_from('<I', data, 10)[0]
    w, h = struct.unpack_from('<ii', data, 18)
    bpp = struct.unpack_from('<H', data, 28)[0]
    top_down = h < 0
    h = abs(h)
    bypp = bpp // 8
    stride = (w * bypp + 3) & ~3
    px = [None] * (w * h)
    for y in range(h):
        sy = y if top_down else h - 1 - y
        row = off + sy * stride
        for x in range(w):
            i = row + x * bypp
            b, g, r = data[i], data[i + 1], data[i + 2]
            px[y * w + x] = [r, g, b, 255]
    return w, h, px


def write_png(path, w, h, px):
    raw = bytearray()
    for y in range(h):
        raw.append(0)
        for x in range(w):
            raw.extend(px[y * w + x])
    def chunk(t, d):
        c = struct.pack('>I', len(d)) + t + d
        return c + struct.pack('>I', zlib.crc32(t + d) & 0xffffffff)
    out = b'\x89PNG\r\n\x1a\n'
    out += chunk(b'IHDR', struct.pack('>IIBBBBB', w, h, 8, 6, 0, 0, 0))
    out += chunk(b'IDAT', zlib.compress(bytes(raw), 9))
    out += chunk(b'IEND', b'')
    open(path, 'wb').write(out)


def read_png(path):
    """8bit RGB / RGBA の非インターレース PNG のみ対応。"""
    data = open(path, 'rb').read()
    pos = 8
    idat = b''
    w = h = ct = None
    while pos < len(data):
        ln = struct.unpack_from('>I', data, pos)[0]
        t = data[pos + 4:pos + 8]
        d = data[pos + 8:pos + 8 + ln]
        if t == b'IHDR':
            w, h, bd, ct = struct.unpack_from('>IIBB', d)
            assert bd == 8 and ct in (2, 6), 'unsupported png'
        elif t == b'IDAT':
            idat += d
        pos += 12 + ln
    bpp = 4 if ct == 6 else 3
    raw = zlib.decompress(idat)
    stride = w * bpp
    prev = bytearray(stride)
    px = []
    i = 0
    for y in range(h):
        f = raw[i]; i += 1
        line = bytearray(raw[i:i + stride]); i += stride
        for x in range(stride):
            a = line[x - bpp] if x >= bpp else 0
            b = prev[x]
            c = prev[x - bpp] if x >= bpp else 0
            if f == 1: line[x] = (line[x] + a) & 255
            elif f == 2: line[x] = (line[x] + b) & 255
            elif f == 3: line[x] = (line[x] + (a + b) // 2) & 255
            elif f == 4:
                p = a + b - c
                pa, pb, pc = abs(p - a), abs(p - b), abs(p - c)
                pr = a if pa <= pb and pa <= pc else (b if pb <= pc else c)
                line[x] = (line[x] + pr) & 255
        for x in range(w):
            o = x * bpp
            px.append([line[o], line[o + 1], line[o + 2], line[o + 3] if bpp == 4 else 255])
        prev = line
    return w, h, px


def crop(img, x0, y0, x1, y1):
    w, h, px = img
    return x1 - x0, y1 - y0, [px[y * w + x][:] for y in range(y0, y1) for x in range(x0, x1)]


def resize_nearest(img, nw, nh):
    w, h, px = img
    return nw, nh, [px[(y * h // nh) * w + (x * w // nw)][:] for y in range(nh) for x in range(nw)]


def resize_box(img, nw, nh):
    """面積平均の縮小（参考比較用）。"""
    w, h, px = img
    out = []
    for y in range(nh):
        y0, y1 = y * h // nh, max(y * h // nh + 1, (y + 1) * h // nh)
        for x in range(nw):
            x0, x1 = x * w // nw, max(x * w // nw + 1, (x + 1) * w // nw)
            s = [0, 0, 0, 0]; n = 0
            for yy in range(y0, y1):
                for xx in range(x0, x1):
                    p = px[yy * w + xx]
                    s[0] += p[0]; s[1] += p[1]; s[2] += p[2]; s[3] += p[3]; n += 1
            out.append([v // n for v in s])
    return nw, nh, out
