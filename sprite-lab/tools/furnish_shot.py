"""furnish_shot — ヘッドレス Chrome を DevTools Protocol で操作して furnish.html を撮影・操作確認する。
標準ライブラリのみ（最小 WebSocket クライアント）。事前に `python3 -m http.server 8765 --bind 127.0.0.1` を起動。

  python3 sprite-lab/tools/furnish_shot.py out.png "furnish.html?layout=default" [steps.json] [--size 1280x800] [--mobile]

steps.json: [{"drag": [[x0,y0],[x1,y1]]}, {"click": [x,y]}, {"eval": "js"}, {"wait": ms}, {"key": "E"},
            {"keydown": "ArrowLeft"}, {"keyup": "ArrowLeft"}, {"tap": [x,y]}, {"savecanvas": "path.png"}]
座標はキャンバスのネイティブ座標(480x270)。console のエラーと eval の結果を標準出力へ出す。
"""
import base64
import json
import os
import socket
import struct
import subprocess
import sys
import tempfile
import time
import urllib.request

CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
BASE = 'http://127.0.0.1:8765/sprite-lab/'


class WS:
    def __init__(self, url):
        host_port, path = url[len('ws://'):].split('/', 1)
        host, port = host_port.split(':')
        self.s = socket.create_connection((host, int(port)))
        key = base64.b64encode(os.urandom(16)).decode()
        self.s.sendall((f'GET /{path} HTTP/1.1\r\nHost: {host_port}\r\nUpgrade: websocket\r\n'
                        f'Connection: Upgrade\r\nSec-WebSocket-Key: {key}\r\nSec-WebSocket-Version: 13\r\n\r\n').encode())
        buf = b''
        while b'\r\n\r\n' not in buf:
            buf += self.s.recv(1)
        self.n = 0
        self.events = []

    def send(self, obj):
        data = json.dumps(obj).encode()
        hdr = bytearray([0x81])
        ln = len(data)
        if ln < 126:
            hdr.append(0x80 | ln)
        elif ln < 65536:
            hdr.append(0x80 | 126); hdr += struct.pack('>H', ln)
        else:
            hdr.append(0x80 | 127); hdr += struct.pack('>Q', ln)
        mask = os.urandom(4)
        hdr += mask
        self.s.sendall(bytes(hdr) + bytes(b ^ mask[i % 4] for i, b in enumerate(data)))

    def _recv_exact(self, n):
        b = b''
        while len(b) < n:
            c = self.s.recv(n - len(b))
            if not c:
                raise EOFError
            b += c
        return b

    def recv(self):
        msg = b''
        while True:
            h = self._recv_exact(2)
            fin, op, ln = h[0] & 0x80, h[0] & 0x0f, h[1] & 0x7f
            if ln == 126:
                ln = struct.unpack('>H', self._recv_exact(2))[0]
            elif ln == 127:
                ln = struct.unpack('>Q', self._recv_exact(8))[0]
            msg += self._recv_exact(ln)
            if fin:
                break
        return json.loads(msg)

    def call(self, method, **params):
        self.n += 1
        my = self.n
        self.send({'id': my, 'method': method, 'params': params})
        while True:
            m = self.recv()
            if m.get('id') == my:
                if 'error' in m:
                    raise RuntimeError(m['error'])
                return m.get('result', {})
            self.events.append(m)


def main():
    args = [a for a in sys.argv[1:] if not a.startswith('--')]
    out, page = args[0], args[1]
    steps = json.load(open(args[2])) if len(args) > 2 else []
    size = next((a.split('=')[1] for a in sys.argv if a.startswith('--size=')), '1280x800')
    W, H = map(int, size.split('x'))
    mobile = '--mobile' in sys.argv
    prof = tempfile.mkdtemp(prefix='furnish-chrome-')
    port = 9333
    proc = subprocess.Popen([CHROME, '--headless=new', f'--remote-debugging-port={port}', f'--user-data-dir={prof}',
                             '--no-first-run', '--hide-scrollbars', f'--window-size={W},{H}', 'about:blank'],
                            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    try:
        for _ in range(50):
            try:
                tabs = json.load(urllib.request.urlopen(f'http://127.0.0.1:{port}/json'))
                break
            except Exception:
                time.sleep(0.2)
        tab = next(t for t in tabs if t['type'] == 'page')
        ws = WS(tab['webSocketDebuggerUrl'])
        ws.call('Runtime.enable'); ws.call('Page.enable'); ws.call('Log.enable')
        ws.call('Emulation.setDeviceMetricsOverride', width=W, height=H, deviceScaleFactor=2 if mobile else 1, mobile=mobile)
        if mobile:
            ws.call('Emulation.setTouchEmulationEnabled', enabled=True)
        ws.call('Page.navigate', url=page if page.startswith('http') else BASE + page)
        time.sleep(1.5)

        def ev(js):
            r = ws.call('Runtime.evaluate', expression=js, returnByValue=True, awaitPromise=True)
            return r.get('result', {}).get('value')

        def to_client(x, y):
            r = ev('(()=>{const r=document.querySelector("#scene").getBoundingClientRect();return [r.left,r.top,r.width,r.height]})()')
            return r[0] + x * r[2] / 480, r[1] + y * r[3] / 270

        def mouse(t, x, y):
            ws.call('Input.dispatchMouseEvent', type=t, x=x, y=y, button='left', buttons=1 if t != 'mouseReleased' else 0, clickCount=1)

        for st in steps:
            if 'drag' in st:
                (x0, y0), (x1, y1) = st['drag']
                cx0, cy0 = to_client(x0, y0); cx1, cy1 = to_client(x1, y1)
                mouse('mousePressed', cx0, cy0)
                for i in range(1, 13):
                    mouse('mouseMoved', cx0 + (cx1 - cx0) * i / 12, cy0 + (cy1 - cy0) * i / 12)
                mouse('mouseReleased', cx1, cy1)
            elif 'click' in st:
                cx, cy = to_client(*st['click'])
                mouse('mousePressed', cx, cy); mouse('mouseReleased', cx, cy)
            elif 'keydown' in st or 'keyup' in st:
                # 押しっぱなしの確認用（keydown → wait → keyup）
                k = st.get('keydown') or st.get('keyup')
                code = {'ArrowLeft': 37, 'ArrowUp': 38, 'ArrowRight': 39, 'ArrowDown': 40}.get(k, 0)
                ws.call('Input.dispatchKeyEvent', type='rawKeyDown' if 'keydown' in st else 'keyUp', key=k, code=k,
                        windowsVirtualKeyCode=code)
            elif 'tap' in st:
                # タッチ（モバイル確認用）
                cx, cy = to_client(*st['tap'])
                ws.call('Input.dispatchTouchEvent', type='touchStart', touchPoints=[{'x': cx, 'y': cy}])
                ws.call('Input.dispatchTouchEvent', type='touchEnd', touchPoints=[])
            elif 'key' in st:
                ws.call('Input.dispatchKeyEvent', type='keyDown', key=st['key'], text=st['key'] if len(st['key']) == 1 else '')
                ws.call('Input.dispatchKeyEvent', type='keyUp', key=st['key'])
            elif 'eval' in st:
                print('eval:', json.dumps(ev(st['eval']), ensure_ascii=False)[:2000])
            elif 'savecanvas' in st:
                url = ev('document.querySelector("#scene").toDataURL("image/png")')
                open(st['savecanvas'], 'wb').write(base64.b64decode(url.split(',', 1)[1]))
                print('canvas saved', st['savecanvas'])
            elif 'wait' in st:
                time.sleep(st['wait'] / 1000)
            time.sleep(0.15)
        time.sleep(0.4)
        shot = ws.call('Page.captureScreenshot', format='png')
        open(out, 'wb').write(base64.b64decode(shot['data']))
        errs = [e for e in ws.events if e.get('method') in ('Runtime.exceptionThrown',) or
                (e.get('method') == 'Log.entryAdded' and e['params']['entry']['level'] == 'error') or
                (e.get('method') == 'Runtime.consoleAPICalled' and e['params']['type'] == 'error')]
        print('status:', ev('document.querySelector("#status").textContent'))
        print('errors:', len(errs))
        for e in errs[:5]:
            print('  ', json.dumps(e['params'], ensure_ascii=False)[:400])
        print('saved', out)
    finally:
        proc.terminate()


if __name__ == '__main__':
    main()
