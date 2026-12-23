"""furnish_move_test — 移動共通テスト 9 項目をヘッドレス Chrome で自動実行し、結果 JSON と検査図を書き出す。
標準ライブラリのみ（furnish_shot の最小 WebSocket クライアントを再利用）。事前に
`python3 -m http.server 8765 --bind 127.0.0.1`（リポジトリ直下）を起動。

  python3 sprite-lab/tools/furnish_move_test.py [--shots screenshots] [--out sprite-lab/furnish/move-test.json]

1 家具回り込み / 2 テーブル裏通過 / 3 斜め貫通なし / 4 遮蔽切替 / 5 家具移動後の当たり更新 /
6 JSON 再読込 / 7 スマホ移動 / 8 到達不能停止 / 9 接近停止位置
ページ内の検査は furnish_move_test.js（window.__mt）。ドラッグ・タッチは CDP の実入力で行う。
"""
import base64
import json
import os
import signal
import subprocess
import sys
import tempfile
import time
import urllib.request

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from furnish_shot import WS, CHROME, BASE  # noqa: E402

HERE = os.path.dirname(os.path.abspath(__file__))


class Page:
    def __init__(self, W, H, mobile, port):
        self.prof = tempfile.mkdtemp(prefix='furnish-mt-')
        self.proc = subprocess.Popen([CHROME, '--headless=new', f'--remote-debugging-port={port}', f'--user-data-dir={self.prof}',
                                      '--no-first-run', '--hide-scrollbars', f'--window-size={W},{H}', 'about:blank'],
                                     stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        for _ in range(50):
            try:
                tabs = json.load(urllib.request.urlopen(f'http://127.0.0.1:{port}/json'))
                break
            except Exception:
                time.sleep(0.2)
        tab = next(t for t in tabs if t['type'] == 'page')
        self.ws = WS(tab['webSocketDebuggerUrl'])
        self.ws.call('Runtime.enable'); self.ws.call('Page.enable')
        self.ws.call('Emulation.setDeviceMetricsOverride', width=W, height=H, deviceScaleFactor=2 if mobile else 1, mobile=mobile)
        if mobile:
            self.ws.call('Emulation.setTouchEmulationEnabled', enabled=True, maxTouchPoints=5)
        self.ws.call('Page.navigate', url=BASE + 'furnish.html?layout=default')
        for _ in range(60):
            time.sleep(0.25)
            if self.ev('!!(window.__furnish && window.__furnish.S.layout && document.querySelector("#status").textContent.includes("床をタップ"))'):
                break
        self.ev(open(os.path.join(HERE, 'furnish_move_test.js'), encoding='utf-8').read())

    def ev(self, js):
        r = self.ws.call('Runtime.evaluate', expression=js, returnByValue=True, awaitPromise=True)
        if 'exceptionDetails' in r:
            raise RuntimeError(json.dumps(r['exceptionDetails'], ensure_ascii=False)[:800])
        return r.get('result', {}).get('value')

    def mt(self, call):
        return self.ev(f'window.__mt.{call}')

    def to_client(self, x, y):
        r = self.ev('(()=>{const r=document.querySelector("#scene").getBoundingClientRect();return [r.left,r.top,r.width,r.height]})()')
        return r[0] + x * r[2] / 480, r[1] + y * r[3] / 270

    def drag(self, a, b, n=16):
        (cx0, cy0), (cx1, cy1) = self.to_client(*a), self.to_client(*b)
        m = lambda t, x, y: self.ws.call('Input.dispatchMouseEvent', type=t, x=x, y=y, button='left',
                                         buttons=0 if t == 'mouseReleased' else 1, clickCount=1)
        m('mousePressed', cx0, cy0)
        for i in range(1, n + 1):
            m('mouseMoved', cx0 + (cx1 - cx0) * i / n, cy0 + (cy1 - cy0) * i / n)
            time.sleep(0.02)
        m('mouseReleased', cx1, cy1)

    def tap(self, x, y):
        cx, cy = self.to_client(x, y)
        self.ws.call('Input.dispatchTouchEvent', type='touchStart', touchPoints=[{'x': cx, 'y': cy}])
        time.sleep(0.05)
        self.ws.call('Input.dispatchTouchEvent', type='touchEnd', touchPoints=[])

    def shot(self, path):
        time.sleep(0.2)
        open(path, 'wb').write(base64.b64decode(self.ws.call('Page.captureScreenshot', format='png')['data']))

    def errors(self):
        return [e for e in self.ws.events if e.get('method') == 'Runtime.exceptionThrown' or
                (e.get('method') == 'Runtime.consoleAPICalled' and e['params']['type'] == 'error')]

    def close(self):
        self.proc.terminate()


def main():
    # kill されても finally で Chrome を閉じる（残ったヘッドレス Chrome がポートを握ると次回が古いページにつながる）
    signal.signal(signal.SIGTERM, lambda *a: sys.exit(143))
    opt = lambda k, d: next((a.split('=', 1)[1] for a in sys.argv if a.startswith(k + '=')), d)
    shots = opt('--shots', 'screenshots')
    out = opt('--out', 'sprite-lab/furnish/move-test.json')
    only = opt('--only', '')
    os.makedirs(shots, exist_ok=True)
    results, shotlist = [], []

    def rec(r, shot=None, page=None):
        results.append(r)
        mark = 'PASS' if r['pass'] else 'FAIL'
        print(f"[{mark}] {r['name']}")
        for c in r['checks']:
            print(('   ok  ' if c['ok'] else '   NG  ') + c['msg'])
        if shot and page:
            p = os.path.join(shots, shot); page.shot(p); shotlist.append(p)

    want = lambda k: not only or k in only.split(',')
    t0 = time.time()
    # ---- デスクトップ ----
    P = Page(1280, 800, False, 9341)
    try:
        if want('counter'):  # モフ反例 3 件（描画順の回帰）。正解は等角の軸で手で決めた値
            rec(P.mt('counter("default",[279,147],{},{table:false,lamp:false})'), '80-counter-default.png', P)
            rec(P.mt('counter("alt",[297,190],{},{table:false})'), '80-counter-alt.png', P)
            rec(P.mt('counter("default",[274,191],{lamp:[280,199]},{table:true,lamp:false})'), '80-counter-free-lamp.png', P)
        for lay in ['default', 'alt']:
            if want('around'): rec(P.mt(f'around("{lay}")'), f'72-move-around-{lay}.png', P)
            if want('behind'): rec(P.mt(f'behind("{lay}")'), f'73-move-behind-{lay}.png', P)
            if want('diagonal'): rec(P.mt(f'diagonal("{lay}")'), f'74-move-diagonal-{lay}.png', P)
            if want('occlusion'): rec(P.mt(f'occlusion("{lay}")'), f'75-move-occlusion-{lay}.png', P)
        if want('move'):
            P.mt('moveSetup()')
            P.drag((215, 165), (270, 172))          # テーブル天板をつかんで右へ
            rec(P.mt('moveCheck()'), '76-move-after-drag.png', P)
            s = P.mt('moveOnto()')
            P.drag(s['from'], s['to'])               # ランプをキャラの足元へ
            rec(P.mt(f'moveOntoCheck({json.dumps(s["actor"])})'), '76-move-onto-actor.png', P)
            P.mt('moveWalkSetup()')
            time.sleep(1.2)
            P.drag((215, 165), (200, 195))           # 歩いている途中でテーブルを手前へ
            rec(P.mt('moveWalkCheck()'), '76-move-during-walk.png', P)
        if want('json'): rec(P.mt('jsonReload()'), None, P)
        for lay in ['default', 'alt']:
            if want('unreachable'): rec(P.mt(f'unreachable("{lay}")'), f'77-move-unreachable-{lay}.png', P)
            if want('approach'): rec(P.mt(f'approach("{lay}")'), f'78-move-approach-{lay}.png', P)
        errs = P.errors()
    finally:
        P.close()
    # ---- スマホ（390x844 タッチ） ----
    if want('mobile'):
        M = Page(390, 844, True, 9342)
        try:
            info = M.mt('mobileSetup()')
            print('mobile scene', info['scene'], 'viewport', info['viewport'])
            M.tap(100, 236); rec(M.mt('mobileCheck([100,236],"floor-tap-left")'), None, M)
            M.tap(400, 240); rec(M.mt('mobileCheck([400,240],"floor-tap-right")'), '79-mobile-move-floor.png', M)
            M.tap(292, 120); rec(M.mt('mobileLamp()'), '79-mobile-move-lamp.png', M)
            M.tap(172, 160); rec(M.mt('mobileSit()'), '79-mobile-move-sit.png', M)
            errs += M.errors()
        finally:
            M.close()
    summary = {'pass': sum(r['pass'] for r in results), 'total': len(results), 'jsErrors': len(errs),
               'seconds': round(time.time() - t0, 1), 'results': results, 'shots': shotlist}
    if not only:
        json.dump(summary, open(out, 'w'), ensure_ascii=False, indent=1)
    print(f"\n{summary['pass']}/{summary['total']} pass, js errors {len(errs)}, {summary['seconds']}s")
    for e in errs[:5]:
        print('  ', json.dumps(e['params'], ensure_ascii=False)[:400])


if __name__ == '__main__':
    main()
