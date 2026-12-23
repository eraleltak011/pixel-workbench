/* furnish — 空部屋(背景)と切り出し家具(透明PNG)を、ネイティブ解像度 480x270 の 1 枚のキャンバスで合成する実験。
 *
 * - 素材は sprite-lab/tools/furnish_extract.py / char_extract.py が作った統一グリッド・統一パレットの PNG
 * - 配置はすべて furnish/layouts/*.json（pos=アンカーの床上位置, anchor=素材内の接地点, z=描画順の補正,
 *   hit=当たり矩形(タップ), block=床の当たり判定(歩行), shadow=接地影, seat=座れる位置, actor=キャラ）。
 *   コードを変えずに JSON だけで別配置を再現できる
 * - 影・明るさの補正・ランプの光は「背景の画素 × 係数 → 共通パレットへ再量子化」で行うので、
 *   合成後も全画素が同じパレットに収まり、ピクセルサイズも 1 種類のまま
 * - キャラ: クリック/タップ=経路探索で歩く、矢印キー=連続移動(壁沿いに滑る)、家具の床菱形で衝突、
 *   アイソメの前後関係で家具と遮蔽しあう。家具をタップ=歩いて行って干渉（状態で結果が変わる）
 */
(() => {
  'use strict';
  const BASE = 'furnish/';
  const $ = (s) => document.querySelector(s);
  const canvas = $('#scene');
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingEnabled = false;
  const svg = $('#overlay');
  const SVGNS = 'http://www.w3.org/2000/svg';
  const DIRS = ['down', 'up', 'left', 'right'];
  const WALK = [0, 1, 2, 1];

  const S = {
    W: 480, H: 270,
    palette: [], nearCache: new Map(), assets: null,
    layouts: [], layoutFile: null, original: null, layout: null,
    images: {}, roomData: null, floorRef: 1,
    edit: false, selected: null, lampOn: false,
    drag: null, dirty: true, scale: 1,
    actor: null, grid: null, keys: new Set(), lastVis: '',
  };

  // ---------- パレット ----------
  const hex = (h) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
  function nearest(r, g, b) {
    r = r < 0 ? 0 : r > 255 ? 255 : r | 0; g = g < 0 ? 0 : g > 255 ? 255 : g | 0; b = b < 0 ? 0 : b > 255 ? 255 : b | 0;
    const key = (r << 16) | (g << 8) | b;
    let v = S.nearCache.get(key);
    if (v) return v;
    let best = null, bd = Infinity;
    for (const p of S.palette) {
      const d = 3 * (p[0] - r) ** 2 + 4 * (p[1] - g) ** 2 + 2 * (p[2] - b) ** 2;
      if (d < bd) { bd = d; best = p; }
    }
    S.nearCache.set(key, best);
    return best;
  }
  const lum = (r, g, b) => 0.3 * r + 0.59 * g + 0.11 * b;
  const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5].map((v) => (v + 0.5) / 16 - 0.5);
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

  // ---------- 読み込み ----------
  const loadImg = (src) => new Promise((ok, ng) => {
    const im = new Image();
    im.onload = () => ok(im); im.onerror = () => ng(new Error('画像を読めません: ' + src));
    im.src = BASE + src;
  });
  const getJSON = async (p) => { const r = await fetch(BASE + p, { cache: 'no-cache' }); if (!r.ok) throw new Error(p + ' ' + r.status); return r.json(); };

  async function boot() {
    const assets = await getJSON('assets.json');
    S.assets = assets;
    S.palette = assets.palette.map(hex);
    const idx = await getJSON('layouts/index.json');
    S.layouts = idx.layouts;
    const sel = $('#layoutSel');
    for (const l of S.layouts) { const o = document.createElement('option'); o.value = l.file; o.textContent = l.title; sel.append(o); }
    const q = new URLSearchParams(location.search);
    const want = S.layouts.find((l) => l.id === q.get('layout')) || S.layouts[0];
    sel.value = want.file;
    sel.onchange = () => loadLayoutFile(sel.value);
    await loadLayoutFile(want.file);
    if (q.get('actor')) { const [x, y] = q.get('actor').split(',').map(Number); placeActor(x, y); }
    if (q.get('dir')) S.actor.dir = q.get('dir');
    if (q.get('edit') === '1') setEdit(true);
    if (q.get('lamp') === '1') setLamp(true);
    if (q.get('lamp') === '0') setLamp(false);
    if (q.get('select')) select(q.get('select'));
    if (q.get('overlay') === '0') svg.style.display = 'none';
    render();
    requestAnimationFrame(tick);
  }

  async function loadLayoutFile(file) {
    const json = await getJSON('layouts/' + file);
    S.layoutFile = file;
    await applyLayout(json, true);
  }

  async function applyLayout(json, isOriginal) {
    validate(json);
    if (isOriginal) S.original = JSON.stringify(json);
    actorDefaults(json);
    const srcs = new Set([json.room.src, json.actor.src]);
    if (json.actor.sit) srcs.add(json.actor.sit.file);
    for (const it of json.items) { if (it.src) srcs.add(it.src); for (const f of Object.values(it.frames || {})) srcs.add(f); }
    for (const s of srcs) if (!S.images[s]) S.images[s] = await loadImg(s);
    S.layout = json;
    // 背景のピクセルを保持（影・光の計算の元）
    const room = S.images[json.room.src];
    S.W = canvas.width = room.width; S.H = canvas.height = room.height;
    svg.setAttribute('viewBox', `0 0 ${S.W} ${S.H}`);
    const c = document.createElement('canvas'); c.width = S.W; c.height = S.H;
    const cx = c.getContext('2d'); cx.drawImage(room, 0, 0);
    S.roomData = cx.getImageData(0, 0, S.W, S.H);
    S.floorRef = floorReference();
    buildSunMap();
    S.lampOn = !!json.items.find((i) => i.frames && i.frame === 'on');
    $('#lampBtn').setAttribute('aria-pressed', S.lampOn);
    if (!json.items.find((i) => i.id === S.selected)) S.selected = null;
    S.grid = null; actorRawCache.clear();
    const a = json.actor;
    S.actor = { x: a.pos[0], y: a.pos[1], dir: a.dir || 'down', t: 0, moving: false, path: null, onArrive: null, seat: null, target: null };
    if (a.seat && byId(a.seat)) sit(byId(a.seat), true);
    else if (!freeAt(S.actor.x, S.actor.y)) nudgeActor();
    fit(); render(); buildInspector();
    status(`${json.title}：床をタップ/クリック=歩く・矢印キー=移動・家具をタップ=近づいて使う（ドラッグ=家具を動かす）`);
  }

  function validate(j) {
    if (!j || !j.room || !j.room.src || !Array.isArray(j.items)) throw new Error('JSON に room.src と items[] が必要です');
    for (const it of j.items) {
      for (const k of ['id', 'anchor', 'pos']) if (it[k] == null) throw new Error(`items の ${it.id || '?'} に ${k} がありません`);
      if (!it.src && !it.frames) throw new Error(`${it.id}: src か frames が必要です`);
      it.z = it.z || 0;
    }
  }

  // キャラの既定値（assets.json の character を土台に、layout.actor で上書き）
  function actorDefaults(json) {
    const c = (S.assets && S.assets.character) || {};
    const a = Object.assign({
      src: c.file || 'char.png', frame: c.frame || [29, 51], anchor: c.anchor || [14, 51], rows: c.rows || DIRS,
      pos: null, dir: 'down', speed: 46, fps: 8, radius: [6, 3], hip: 40, reach: 14,
    }, json.actor || {});
    a.shadow = Object.assign({ shape: 'ellipse', foot: [3, 3], h: 44, top: [2, 2], link: 'hull', contact: 0.9 }, (json.actor || {}).shadow || {});
    // 着席専用コマ（assets.json character.sit）。?sit=legacy で従来の立ちコマ合成に戻して比較できる
    if (new URLSearchParams(location.search).get('sit') === 'legacy') a.sit = null;
    else if (a.sit === undefined && c.sit) a.sit = c.sit;
    if (!a.pos) {
      const f = json.room.floor || [[0, 0], [S.W, S.H]];
      a.pos = [Math.round(f.reduce((s, p) => s + p[0], 0) / f.length), Math.round(f.reduce((s, p) => s + p[1], 0) / f.length)];
    }
    json.actor = a;
  }

  // ---------- 幾何 ----------
  // アイソメ 2:1 の床の 2 軸。R=(1, 1/2) 右下へ、L=(1, -1/2) 右上へ
  function footPoly(cx, cy, r, l) {
    return [[cx + r - l, cy + r / 2 + l / 2], [cx + r + l, cy + r / 2 - l / 2], [cx - r + l, cy - r / 2 - l / 2], [cx - r - l, cy - r / 2 + l / 2]];
  }
  function ellipsePoly(cx, cy, r, l) {
    const rx = r + l, ry = (r + l) / 2, pts = [];
    for (let i = 0; i < 20; i++) { const a = (i / 20) * Math.PI * 2; pts.push([cx + Math.cos(a) * rx, cy + Math.sin(a) * ry]); }
    return pts;
  }
  function shapePoly(shape, cx, cy, r, l) { return shape === 'ellipse' ? ellipsePoly(cx, cy, r, l) : footPoly(cx, cy, r, l); }
  function inPoly(x, y, poly) {
    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const [xi, yi] = poly[i], [xj, yj] = poly[j];
      if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  }
  function hull(pts) {
    const p = pts.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
    const lo = [], up = [];
    for (const q of p) { while (lo.length >= 2 && cross(lo[lo.length - 2], lo[lo.length - 1], q) <= 0) lo.pop(); lo.push(q); }
    for (const q of p.reverse()) { while (up.length >= 2 && cross(up[up.length - 2], up[up.length - 1], q) <= 0) up.pop(); up.push(q); }
    return lo.slice(0, -1).concat(up.slice(0, -1));
  }
  const imgOf = (it) => S.images[it.frames ? it.frames[it.frame] : it.src];
  // flip（左右反転）を解決した幾何
  function geo(it) {
    const im = imgOf(it), w = im.width, h = im.height;
    let [ax, ay] = it.anchor;
    let hit = it.hit || [0, 0, w, h];
    const sh = Object.assign({ shape: 'diamond', foot: [8, 8], h: 0, top: null, link: 'hull' }, it.shadow || {});
    let foot = sh.foot.slice(), top = (sh.top || sh.foot).slice();
    if (it.flip) {
      ax = w - ax; hit = [w - hit[0] - hit[2], hit[1], hit[2], hit[3]];
      foot = [foot[1], foot[0]]; top = [top[1], top[0]];
    }
    const x = Math.round(it.pos[0] - ax), y = Math.round(it.pos[1] - ay);
    return { w, h, x, y, ax, ay, hit: [x + hit[0], y + hit[1], hit[2], hit[3]], sh, foot, top };
  }
  // 歩行の当たり判定（床の上の菱形/楕円）。block が無ければ接地影の足元形状を使う
  function blockOf(it) {
    const g = geo(it), b = it.block || {};
    let foot = b.foot ? b.foot.slice() : g.foot.slice();
    if (b.foot && it.flip) foot = [foot[1], foot[0]];
    const off = b.offset || [0, 0];
    const cx = it.pos[0] + (it.flip ? -off[0] : off[0]), cy = it.pos[1] + off[1];
    const shape = b.shape || g.sh.shape;
    return { it, cx, cy, r: foot[0], l: foot[1], shape, poly: shapePoly(shape, cx, cy, foot[0], foot[1]) };
  }
  const blocks = () => S.layout.items.filter((it) => it.block !== false).map(blockOf);
  // 椅子の座面（画面座標）と、座る前に立つ床の位置・向き
  function seatOf(it) {
    if (!it.seat) return null;
    const g = geo(it), s = it.seat, b = blockOf(it), fx = it.flip ? -1 : 1;
    const sx = g.x + (it.flip ? g.w - 1 - s.at[0] : s.at[0]), sy = g.y + s.at[1];
    const face = it.flip ? ({ left: 'right', right: 'left' }[s.face] || s.face) : (s.face || 'down');
    // 座る前に立つ位置の候補: 正面（approach）→ 正面が塞がっていれば左右の横（素材の向きで、アイソメ軸の垂直側）
    const ra = S.layout.actor.radius[0] + 2, it0 = it.block && it.block.foot ? it.block.foot : (it.shadow || {}).foot || [8, 8];
    const [r0, l0] = it0; // 反転前の値
    const front = s.approach || [-(l0 + ra), (l0 + ra) / 2];
    const cands = [front, [(r0 + ra), (r0 + ra) / 2], [-(r0 + ra), -(r0 + ra) / 2]].map(([dx, dy]) => [b.cx + dx * fx, b.cy + dy]);
    return { x: sx, y: sy, ax: cands[0][0], ay: cands[0][1], cands, face };
  }

  // ---------- 日だまりマップ（背景の床の明るさ / 床の基準明るさ） ----------
  // 床の絵に描き込まれた窓の光を読み取り、家具の各画素にも同じ光を当てる（高さ分だけ光源方向へずらして参照）
  function floorReference() {
    const f = S.layout.room.floor; if (!f) return 120;
    const d = S.roomData.data, vals = [];
    for (let y = 0; y < S.H; y += 2) for (let x = 0; x < S.W; x += 2) if (inPoly(x, y, f)) { const i = (y * S.W + x) * 4; vals.push(lum(d[i], d[i + 1], d[i + 2])); }
    vals.sort((a, b) => a - b);
    return vals[vals.length >> 1] || 120;
  }
  function buildSunMap() {
    const W = S.W, H = S.H, d = S.roomData.data, f = S.layout.room.floor;
    const L = new Float32Array(W * H), out = new Float32Array(W * H), inside = new Uint8Array(W * H);
    for (let i = 0; i < W * H; i++) L[i] = lum(d[i * 4], d[i * 4 + 1], d[i * 4 + 2]);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) inside[y * W + x] = !f || inPoly(x + 0.5, y + 0.5, f) ? 1 : 0;
    const R = 2; // 板の目地を均すため 5x5 平均（床の内側だけ）
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      let s = 0, n = 0;
      for (let yy = Math.max(0, y - R); yy <= Math.min(H - 1, y + R); yy++)
        for (let xx = Math.max(0, x - R); xx <= Math.min(W - 1, x + R); xx++) if (inside[yy * W + xx]) { s += L[yy * W + xx]; n++; }
      out[y * W + x] = n ? s / n / S.floorRef : 1;
    }
    S.sun = out; S.inside = inside;
  }
  function sunAt(x, y) {
    x = Math.round(x); y = Math.round(y);
    if (x < 0 || y < 0 || x >= S.W || y >= S.H || !S.inside[y * S.W + x]) return 1;
    return S.sun[y * S.W + x];
  }

  // 反転済みの素材画素（キャッシュ）
  const rawCache = new Map();
  function rawOf(it) {
    const im = imgOf(it), key = im.src + '|' + (it.flip ? 1 : 0);
    let r = rawCache.get(key);
    if (r) return r;
    const c = document.createElement('canvas'); c.width = im.width; c.height = im.height;
    const cx = c.getContext('2d');
    if (it.flip) { cx.translate(im.width, 0); cx.scale(-1, 1); }
    cx.drawImage(im, 0, 0);
    r = cx.getImageData(0, 0, im.width, im.height);
    rawCache.set(key, r);
    return r;
  }
  // キャラの 1 コマ。座りは着席専用コマ（actor.sit: 腿を水平・膝下を垂らした手描きの下半身）があればそれを使い、
  // 無い向きだけ立ちコマから合成（腰より下を向いている側へ 3px 出す）
  const actorRawCache = new Map();
  function actorRaw(dir, col, sitting) {
    const key = dir + col + (sitting ? 's' : '');
    let r = actorRawCache.get(key);
    if (r) return r;
    const a = S.layout.actor, im = S.images[a.src], [fw, fh] = a.frame;
    const c = document.createElement('canvas'); c.width = fw; c.height = fh;
    const cx = c.getContext('2d');
    const sr = sitting ? sitRow(dir) : -1;
    if (sr >= 0) {
      cx.drawImage(S.images[a.sit.file], 0, sr * fh, fw, fh, 0, 0, fw, fh);
      r = cx.getImageData(0, 0, fw, fh);
      actorRawCache.set(key, r);
      return r;
    }
    const row = Math.max(0, (a.rows || DIRS).indexOf(dir));
    cx.drawImage(im, col * fw, row * fh, fw, fh, 0, 0, fw, fh);
    r = cx.getImageData(0, 0, fw, fh);
    if (sitting) {
      const out = new ImageData(fw, fh), s = r.data, o = out.data;
      const sgn = dir === 'right' ? 1 : dir === 'left' ? -1 : 0, hip = a.hip;
      for (let y = 0; y < fh; y++) for (let x = 0; x < fw; x++) {
        const sx = y > hip + 1 ? x - sgn * 3 : x;
        if (sx < 0 || sx >= fw) continue;
        const i = (y * fw + sx) * 4, j = (y * fw + x) * 4;
        if (s[i + 3] < 128) continue;
        o[j] = s[i]; o[j + 1] = s[i + 1]; o[j + 2] = s[i + 2]; o[j + 3] = 255;
      }
      r = out;
    }
    actorRawCache.set(key, r);
    return r;
  }

  const sitRow = (dir) => { const t = S.layout.actor.sit; return t ? t.rows.indexOf(dir) : -1; };
  // 座面に乗せる行（専用コマは座面に接する行、合成コマは腰）
  const sitHip = (dir) => (sitRow(dir) >= 0 ? S.layout.actor.sit.hip : S.layout.actor.hip);

  // ---------- キャラクター: 衝突・経路・移動 ----------
  const footPts = (x, y) => {
    const [rx, ry] = S.layout.actor.radius;
    return [[x, y], [x + rx, y], [x - rx, y], [x, y + ry], [x, y - ry], [x + rx * 0.7, y + ry * 0.7], [x - rx * 0.7, y + ry * 0.7], [x + rx * 0.7, y - ry * 0.7], [x - rx * 0.7, y - ry * 0.7]];
  };
  function freeAt(x, y, bl) {
    const f = S.layout.room.floor, pts = footPts(x, y);
    if (x < 1 || y < 1 || x > S.W - 1 || y > S.H - 1) return false;
    if (f) for (const [px, py] of pts) if (!inPoly(px, py, f)) return false;
    for (const b of bl || blocks()) for (const [px, py] of pts) if (inPoly(px, py, b.poly)) return false;
    return true;
  }
  const GS = 3; // 経路探索の格子(ネイティブ px)
  function grid() {
    const bl = blocks();
    const key = JSON.stringify([bl.map((b) => [b.cx, b.cy, b.r, b.l, b.shape]), S.layout.room.floor, S.layout.actor.radius]);
    if (S.grid && S.grid.key === key) return S.grid;
    const gw = Math.ceil(S.W / GS), gh = Math.ceil(S.H / GS), ok = new Uint8Array(gw * gh);
    for (let j = 0; j < gh; j++) for (let i = 0; i < gw; i++) ok[j * gw + i] = freeAt(i * GS + GS / 2, j * GS + GS / 2, bl) ? 1 : 0;
    return (S.grid = { key, gw, gh, ok, bl });
  }
  // 直線移動の検査（厳密）: 終点が歩けて、足元 9 点それぞれの軌跡の線分が床・家具のどの辺とも交差しなければ、
  // 途中の全点で freeAt が成り立つ。点を間引いて調べる方式（旧 1.5px 刻み）は家具の尖った角を最大 1px 削って通った
  const cross2 = (ax, ay, bx, by, cx, cy) => (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
  function segHitsPoly(ax, ay, bx, by, poly) {
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const [cx, cy] = poly[j], [dx, dy] = poly[i];
      const d1 = cross2(cx, cy, dx, dy, ax, ay), d2 = cross2(cx, cy, dx, dy, bx, by);
      const d3 = cross2(ax, ay, bx, by, cx, cy), d4 = cross2(ax, ay, bx, by, dx, dy);
      if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) return true;
    }
    return false;
  }
  const bboxOf = (poly) => poly._bb || (poly._bb = poly.reduce((b, [x, y]) => [Math.min(b[0], x), Math.min(b[1], y), Math.max(b[2], x), Math.max(b[3], y)], [Infinity, Infinity, -Infinity, -Infinity]));
  function lineFree(x0, y0, x1, y1, bl, endKnownFree) {
    bl = bl || blocks();
    if (!endKnownFree && !freeAt(x1, y1, bl)) return false;
    // 足元の範囲を含む線分の外接矩形にかかる家具だけ調べる（床は辺ごとに同じ矩形で間引く）
    const [rx, ry] = S.layout.actor.radius;
    const sx0 = Math.min(x0, x1) - rx, sy0 = Math.min(y0, y1) - ry, sx1 = Math.max(x0, x1) + rx, sy1 = Math.max(y0, y1) + ry;
    const hit = (bb) => bb[0] <= sx1 && bb[2] >= sx0 && bb[1] <= sy1 && bb[3] >= sy0;
    const polys = [];
    for (const b of bl) if (hit(bboxOf(b.poly))) polys.push(b.poly);
    const f = S.layout.room.floor;
    if (f) for (let i = 0, j = f.length - 1; i < f.length; j = i++) {
      const [ax, ay] = f[j], [bx, by] = f[i];
      if (hit([Math.min(ax, bx), Math.min(ay, by), Math.max(ax, bx), Math.max(ay, by)])) polys.push([f[j], f[i]]);
    }
    if (!polys.length) return true;
    for (const [ox, oy] of footPts(0, 0)) for (const poly of polys) if (segHitsPoly(x0 + ox, y0 + oy, x1 + ox, y1 + oy, poly)) return false;
    return true;
  }
  // 目標に最も近い歩ける格子（bias>0 なら今いる場所に近い側を優先）
  function nearestOpen(G, tx, ty, bias, sx, sy) {
    let best = null, bd = Infinity;
    for (let j = 0; j < G.gh; j++) for (let i = 0; i < G.gw; i++) if (G.ok[j * G.gw + i]) {
      const cx = i * GS + GS / 2, cy = j * GS + GS / 2;
      const d = Math.hypot(cx - tx, (cy - ty) * 2) + bias * Math.hypot(cx - sx, cy - sy);
      if (d < bd) { bd = d; best = [i, j]; }
    }
    return best;
  }
  // goalFn(x, y) を渡すと「その条件を満たす最寄りの格子」まで（家具のそばへ寄るとき。中心に近い点を目指すと長い家具では裏側へ回り込む）
  function findPath(sx, sy, tx, ty, bias = 0, goalFn = null) {
    const G = grid(), { gw, gh, ok } = G;
    const ci = (x) => clamp(Math.floor(x / GS), 0, gw - 1), cj = (y) => clamp(Math.floor(y / GS), 0, gh - 1);
    let exact = !goalFn && freeAt(tx, ty, G.bl);
    let goal = goalFn ? [ci(tx), cj(ty)] : exact && ok[cj(ty) * gw + ci(tx)] ? [ci(tx), cj(ty)] : nearestOpen(G, tx, ty, bias, sx, sy);
    if (!goal) return null;
    let start = [ci(sx), cj(sy)];
    if (!ok[start[1] * gw + start[0]]) { start = nearestOpen(G, sx, sy, 0, sx, sy); if (!start) return null; }
    const N = gw * gh, gs = new Float32Array(N).fill(Infinity), from = new Int32Array(N).fill(-1), closed = new Uint8Array(N);
    // 隣の格子へ移る直線そのものも検査（中心どうしは歩けても、間を家具の尖った角が横切ることがある。結果は格子ごとに保持）
    const edges = G.edges || (G.edges = new Map());
    const edgeOk = (a, b) => {
      const key = a < b ? a * N + b : b * N + a;
      let v = edges.get(key);
      if (v === undefined) { v = lineFree(a % gw * GS + GS / 2, ((a / gw) | 0) * GS + GS / 2, b % gw * GS + GS / 2, ((b / gw) | 0) * GS + GS / 2, G.bl, true); edges.set(key, v); }
      return v;
    };
    const s0 = start[1] * gw + start[0];
    let g0 = goal[1] * gw + goal[0];
    // 行けない目的地（閉じた隙間など）用: 探索で届いた格子のうち目的地に最も近いもの
    let near = s0, nearD = Infinity;
    const toGoal = (k) => Math.hypot(k % gw * GS + GS / 2 - tx, (((k / gw) | 0) * GS + GS / 2 - ty) * 2);
    const heap = [];
    const push = (k, f) => { heap.push([f, k]); let i = heap.length - 1; while (i) { const p = (i - 1) >> 1; if (heap[p][0] <= heap[i][0]) break; [heap[p], heap[i]] = [heap[i], heap[p]]; i = p; } };
    const pop = () => { const top = heap[0], last = heap.pop(); if (heap.length) { heap[0] = last; let i = 0; for (;;) { const l = i * 2 + 1, r = l + 1; let m = i; if (l < heap.length && heap[l][0] < heap[m][0]) m = l; if (r < heap.length && heap[r][0] < heap[m][0]) m = r; if (m === i) break; [heap[m], heap[i]] = [heap[i], heap[m]]; i = m; } } return top; };
    const hfun = (k) => { if (goalFn) return 0; const dx = Math.abs(k % gw - goal[0]), dy = Math.abs(((k / gw) | 0) - goal[1]); return Math.max(dx, dy) + 0.414 * Math.min(dx, dy); };
    gs[s0] = 0; push(s0, hfun(s0));
    while (heap.length) {
      const [, k] = pop(); if (closed[k]) continue; closed[k] = 1;
      if (goalFn && goalFn(k % gw * GS + GS / 2, ((k / gw) | 0) * GS + GS / 2)) { g0 = k; break; }
      if (k === g0) break;
      const dk = toGoal(k); if (dk < nearD) { nearD = dk; near = k; }
      const x = k % gw, y = (k / gw) | 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        if (!dx && !dy) continue;
        const nx = x + dx, ny = y + dy; if (nx < 0 || ny < 0 || nx >= gw || ny >= gh) continue;
        const n = ny * gw + nx; if (!ok[n] || closed[n]) continue;
        if (dx && dy && (!ok[y * gw + nx] || !ok[ny * gw + x])) continue; // 角の擦り抜け禁止
        if (!edgeOk(k, n)) continue;
        const c = gs[k] + (dx && dy ? 1.414 : 1);
        if (c < gs[n]) { gs[n] = c; from[n] = k; push(n, c + hfun(n)); }
      }
    }
    if (!closed[g0]) {
      // 目的地へつながっていない: 届く範囲で最も近い所まで歩いて止まる（自分の格子から動けないなら行けない扱い）
      if (near === s0) return null;
      g0 = near; exact = false;
    }
    const cells = [];
    for (let k = g0; k !== -1 && k !== s0; k = from[k]) cells.push([k % gw * GS + GS / 2, ((k / gw) | 0) * GS + GS / 2]);
    cells.reverse();
    // 出発点が格子の中心からずれていて、最初の格子へ真っすぐ行けないときは、まず自分の格子の中心へ寄る
    if (cells.length && !lineFree(sx, sy, cells[0][0], cells[0][1], G.bl)) cells.unshift([start[0] * GS + GS / 2, start[1] * GS + GS / 2]);
    // 目的地そのものが歩けて、最後の格子から真っすぐ行けるなら格子の中心ではなく目的地で止まる
    if (exact) { const last = cells.length ? cells[cells.length - 1] : [sx, sy]; if (lineFree(last[0], last[1], tx, ty, G.bl)) cells.push([tx, ty]); }
    // 糸引き（見通せる点まで直線でつなぐ）
    const out = []; let cur = [sx, sy], i = 0;
    while (i < cells.length) {
      let j = cells.length - 1;
      while (j > i && !lineFree(cur[0], cur[1], cells[j][0], cells[j][1], G.bl)) j--;
      out.push(cells[j]); cur = cells[j]; i = j + 1;
    }
    return out;
  }
  const dirOf = (dx, dy) => (Math.abs(dx) >= Math.abs(dy) * 1.2 ? (dx < 0 ? 'left' : 'right') : (dy < 0 ? 'up' : 'down'));

  function placeActor(x, y) { const A = S.actor; A.seat = null; A.path = null; A.x = x; A.y = y; if (!freeAt(x, y)) nudgeActor(); render(); }
  function nudgeActor() {
    const A = S.actor, G = grid(), c = nearestOpen(G, A.x, A.y, 0, A.x, A.y);
    if (c) { A.x = c[0] * GS + GS / 2; A.y = c[1] * GS + GS / 2; }
  }
  function walkTo(x, y, onArrive, opts = {}) {
    const A = S.actor;
    if (A.seat) standUp(true);
    const path = findPath(A.x, A.y, x, y, opts.bias || 0, opts.goal || null);
    if (!path) { A.path = null; status('そこへは行けない（家具か壁にふさがれている）'); return false; }
    A.path = path; A.onArrive = onArrive || null; A.target = opts.marker === false ? null : path[path.length - 1] || [A.x, A.y];
    if (!path.length) arrive();
    drawOverlay();
    return true;
  }
  function arrive() {
    const A = S.actor, f = A.onArrive;
    A.path = null; A.onArrive = null; A.target = null; drawOverlay();
    if (f) f();
  }
  function tryMove(dx, dy) {
    const A = S.actor, bl = blocks();
    const cand = [[dx, dy], [dx, 0], [0, dy]];
    // 斜めの壁・家具の縁に沿って滑る（アイソメの 2 軸へ射影）
    for (const [ux, uy] of [[0.894, 0.447], [0.894, -0.447]]) { const p = dx * ux + dy * uy; cand.push([ux * p, uy * p]); }
    for (const [mx, my] of cand) {
      if (Math.hypot(mx, my) < 0.05) continue;
      if (lineFree(A.x, A.y, A.x + mx, A.y + my, bl)) { A.x += mx; A.y += my; return true; }
    }
    return false;
  }
  function faceTo(x, y) { const A = S.actor; A.dir = dirOf(x - A.x, (y - A.y) * 2); }

  // ---------- 家具への干渉（状態で結果が変わる） ----------
  const lampItem = () => S.layout.items.find((i) => i.frames && i.light);
  function interact(it) {
    const A = S.actor;
    if (it.seat) {
      if (A.seat === it.id) { standUp(); status('椅子から立ち上がった'); return; }
      const s = seatOf(it);
      // 空いていて歩いて行ける候補のうち、近い順（正面は少し優先）
      const options = s.cands.map((c, i) => ({ c, i, p: freeAt(c[0], c[1]) && findPath(A.x, A.y, c[0], c[1]) }))
        .filter((o) => o.p && o.p.length >= 0 && (!o.p.length || Math.hypot(o.p[o.p.length - 1][0] - o.c[0], o.p[o.p.length - 1][1] - o.c[1]) < 2))
        .map((o) => ({ ...o, len: pathLen(o.p) + (o.i ? 12 : 0) })).sort((a, b) => a.len - b.len);
      if (!options.length) { faceTo(it.pos[0], it.pos[1]); render(); status(`${it.label || it.id}のまわりがふさがっていて座れない（家具をずらすと座れる）`); return; }
      const [tx, ty] = options[0].c, side = options[0].i > 0;
      walkTo(tx, ty, () => {
        if (Math.hypot(A.x - tx, A.y - ty) > 3) { status('椅子まで行けなかった'); return; }
        sit(it, false, side);
      });
      return;
    }
    if (it.light) {
      const lamp = it, reachSeated = lamp.light.reachSeated ?? 56;
      if (A.seat) {
        const ch = byId(A.seat);
        if (Math.hypot(lamp.pos[0] - ch.pos[0], (lamp.pos[1] - ch.pos[1]) * 2) <= reachSeated) {
          setLamp(!S.lampOn, true);
          status(S.lampOn ? '座ったまま手を伸ばしてランプを点けた' : '座ったまま手を伸ばしてランプを消した');
          return;
        }
      }
      const wasSeated = !!A.seat;
      walkTo(lamp.pos[0], lamp.pos[1], () => {
        const b = blockOf(lamp);
        if (Math.hypot(A.x - b.cx, (A.y - b.cy) * 2) > b.r + b.l + S.layout.actor.reach + 6) { status('ランプに手が届かない'); return; }
        faceTo(lamp.pos[0], lamp.pos[1]);
        setLamp(!S.lampOn, true);
        status((wasSeated ? '椅子からは届かないので立って歩き、' : '') + (S.lampOn ? 'ランプを点けた（部屋が明るくなり、影がランプから伸びる）' : 'ランプを消した（夕日だけの部屋に戻る）'));
      }, { bias: 0.35 });
      return;
    }
    // それ以外（テーブル）: 今いる側の縁のそば（足元楕円の外側 6px 以内）へ最短で寄って向く
    const b = blockOf(it), near = S.layout.actor.radius[0] + 6;
    walkTo(it.pos[0], it.pos[1], () => {
      faceTo(it.pos[0], it.pos[1]); render();
      status(`${it.label || it.id}のそばに来た`);
    }, { goal: (x, y) => polyDist(x, y, b.poly) <= near });
  }
  function polyDist(x, y, poly) {
    if (inPoly(x, y, poly)) return 0;
    let best = Infinity;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const [ax, ay] = poly[j], [bx, by] = poly[i], vx = bx - ax, vy = by - ay;
      const t = clamp(((x - ax) * vx + (y - ay) * vy) / (vx * vx + vy * vy), 0, 1);
      best = Math.min(best, Math.hypot(x - ax - vx * t, y - ay - vy * t));
    }
    return best;
  }
  const pathLen = (p) => { let L = 0, x = S.actor.x, y = S.actor.y; for (const [a, b] of p) { L += Math.hypot(a - x, b - y); x = a; y = b; } return L; };
  function sit(it, quiet, side) {
    const A = S.actor, s = seatOf(it);
    A.seat = it.id; A.path = null; A.dir = s.face; A.moving = false;
    render();
    if (quiet) return;
    // 座ったときの一言は状態で変わる（ランプ・座面の日だまり）
    const sun = sunAt(s.x, it.pos[1]);
    const pre = side ? '正面がふさがっているので横から' : '';
    if (S.lampOn) status(`${pre}${it.label || '椅子'}に座った。ランプの灯りが手元まで届いている`);
    else if (sun > 1.15) status(`${pre}${it.label || '椅子'}に座った。座面に夕日が当たってあたたかい`);
    else status(`${pre}${it.label || '椅子'}に座った。少し薄暗い（ランプを点けると明るくなる）`);
  }
  function standUp(quiet) {
    const A = S.actor; if (!A.seat) return;
    const it = byId(A.seat); A.seat = null;
    if (it) { const s = seatOf(it), c = s.cands.find(([x, y]) => freeAt(x, y)) || s.cands[0]; A.x = c[0]; A.y = c[1]; }
    if (!freeAt(A.x, A.y)) nudgeActor();
    if (!quiet) render();
  }

  // ---------- 毎フレーム: キャラ更新 → 見た目が変わったときだけ再描画 ----------
  let lastT = 0;
  function tick(now) {
    const dt = Math.min(0.05, lastT ? (now - lastT) / 1000 : 0); lastT = now;
    const A = S.actor;
    if (A && S.layout) {
      const a = S.layout.actor, step = a.speed * dt;
      let kx = 0, ky = 0;
      if (S.keys.has('ArrowLeft')) kx -= 1; if (S.keys.has('ArrowRight')) kx += 1;
      if (S.keys.has('ArrowUp')) ky -= 1; if (S.keys.has('ArrowDown')) ky += 1;
      let moved = false;
      if (kx || ky) {
        if (A.seat) standUp(true);
        if (A.path) { A.path = null; A.onArrive = null; A.target = null; drawOverlay(); }
        const n = Math.hypot(kx, ky);
        A.dir = dirOf(kx, ky);
        moved = tryMove(kx / n * step, ky / n * step * 0.75);
      } else if (A.path) {
        let rest = step;
        while (rest > 0 && A.path && A.path.length) {
          const [tx, ty] = A.path[0], dx = tx - A.x, dy = ty - A.y, d = Math.hypot(dx, dy);
          if (d > 0.01) A.dir = dirOf(dx, dy);
          if (d <= rest) { A.x = tx; A.y = ty; rest -= d; A.path.shift(); moved = true; }
          else { A.x += dx / d * rest; A.y += dy / d * rest; rest = 0; moved = true; }
        }
        if (A.path && !A.path.length) arrive();
      }
      A.moving = moved;
      A.t = moved ? A.t + dt : 0;
      const vis = visKey();
      if (vis !== S.lastVis) render();
    }
    requestAnimationFrame(tick);
  }
  const frameCol = () => (S.actor.moving ? WALK[Math.floor(S.actor.t * S.layout.actor.fps) % 4] : 1);
  const visKey = () => { const A = S.actor; return [Math.round(A.x), Math.round(A.y), A.dir, frameCol(), A.seat].join(); };

  // ---------- 描画 ----------
  const sorted = () => S.layout.items.slice().sort((a, b) => (a.pos[1] + a.z) - (b.pos[1] + b.z) || a.pos[0] - b.pos[0]);
  // キャラが家具より手前か（床の菱形をアイソメ 2 軸で比較。重なる場合は足元の y）
  function actorInFront(it) {
    const A = S.actor, b = blockOf(it), dx = A.x - b.cx, dy = A.y - b.cy;
    const r = (dx + 2 * dy) / 2, l = (dx - 2 * dy) / 2, c = S.layout.actor.radius[0] * 0.5;
    if (r - c >= b.r || l + c <= -b.l) return true;
    if (r + c <= -b.r || l - c >= b.l) return false;
    return A.y >= b.cy + it.z;
  }
  function drawList() {
    const list = sorted(), A = S.actor;
    if (!A) return list;
    let idx = 0;
    if (A.seat) idx = list.findIndex((i) => i.id === A.seat) + 1;
    else {
      // 絵が重なる家具だけで前後を決める（重ならない遠くの家具の手前にいるだけで、全家具の手前に差し込まれないように）
      const a = S.layout.actor, ax = Math.round(A.x) - a.anchor[0], ay = Math.round(A.y) - a.anchor[1];
      const front = [], back = [];
      list.forEach((it, i) => {
        const g = geo(it);
        if (ax >= g.x + g.w || ax + a.frame[0] <= g.x || ay >= g.y + g.h || ay + a.frame[1] <= g.y) return;
        if (actorInFront(it)) { idx = Math.max(idx, i + 1); front.push(i); } else back.push(i);
      });
      // 奥の家具が手前の家具より前に並ぶ（例: ランプ y199 < テーブル y200 で、キャラはテーブルの手前かつランプの奥）
      // ときは 1 か所への差し込みでは両立しない → 絵が重なる組だけ順序を保つトポロジカル順に並べ直す
      if (back.some((i) => i < idx)) return orderWithActor(list, front, back, idx);
    }
    list.splice(idx, 0, { _actor: true });
    return list;
  }
  function orderWithActor(list, front, back, idx) {
    const n = list.length, K = n, gs = list.map(geo), bs = list.map(blockOf), succ = Array.from({ length: n + 1 }, () => []), indeg = new Array(n + 1).fill(0);
    const edge = (u, v) => { succ[u].push(v); indeg[v]++; };
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
      const p = gs[i], q = gs[j];
      if (!(p.x < q.x + q.w && p.x + p.w > q.x && p.y < q.y + q.h && p.y + p.h > q.y)) continue;
      // 床の形が等角の軸で離れていればその向き（y だけの並びは横に離れた家具の前後を取り違える）。
      // 2 軸で逆向きに離れている（斜めに離れた）組は前後が決まらないので縛らない（キャラとの前後で決める）。離れていなければ元の並び
      const a = bs[i], b = bs[j], dx = b.cx - a.cx, dy = b.cy - a.cy, r = (dx + 2 * dy) / 2, l = (dx - 2 * dy) / 2;
      const jFront = r >= a.r + b.r || l <= -(a.l + b.l), jBack = r <= -(a.r + b.r) || l >= a.l + b.l;
      if (jFront && jBack) continue;
      if (jBack) edge(j, i); else edge(i, j);
    }
    front.forEach((i) => edge(i, K)); back.forEach((i) => edge(K, i));
    // 優先度: 家具は元の並び、キャラは本来の差し込み位置（idx の直前の家具の後ろ）
    const pri = (u) => (u === K ? idx - 0.5 : u), ready = [], out = [];
    for (let u = 0; u <= n; u++) if (!indeg[u]) ready.push(u);
    while (ready.length) {
      ready.sort((u, v) => pri(u) - pri(v));
      const u = ready.shift(); out.push(u);
      for (const v of succ[u]) if (!--indeg[v]) ready.push(v);
    }
    if (out.length !== n + 1) { list.splice(idx, 0, { _actor: true }); return list; } // 循環（重なる家具同士の矛盾）は従来どおり手前優先
    return out.map((u) => (u === K ? { _actor: true } : list[u]));
  }
  // キャラの描画位置（立ち: 足元=アンカー / 座り: 腰=座面）
  function actorGeo() {
    const A = S.actor, a = S.layout.actor, [ax, ay] = a.anchor;
    if (A.seat) {
      const it = byId(A.seat), s = seatOf(it);
      const x = Math.round(s.x - ax), y = Math.round(s.y - sitHip(A.dir));
      return { x, y, ay: it.pos[1] - y, raw: actorRaw(A.dir, 1, true) };
    }
    const x = Math.round(A.x) - ax, y = Math.round(A.y) - ay;
    return { x, y, ay, raw: actorRaw(A.dir, frameCol(), false) };
  }

  function render() {
    if (!S.layout) return;
    const W = S.W, H = S.H, L = S.layout.light || {};
    // ランプ点灯時は部屋全体を少し明るく（背景は事前計算した「明るい部屋」を使う。家具・キャラは描画時に同じ倍率）
    const lampOnItem = S.lampOn && lampItem();
    const gain = lampOnItem ? lampOnItem.light.roomGain ?? 0 : 0;
    const GA = [1 + gain, 1 + gain * 0.92, 1 + gain * 0.7];
    const frame = new ImageData(new Uint8ClampedArray(gain ? litRoom(GA).data : S.roomData.data), W, H);
    const d = frame.data;
    const A = S.actor, act = S.layout.actor;
    // 1) 影マスク: 0=なし 1=落ち影(縁は網点) 3=細い落ち影(網点なし) 2=接地の濃い影 4=脚の接地点
    const dir = L.dir || [0.7, 0.3];
    const fillBox = (poly, cb) => {
      let x0 = W, y0 = H, x1 = 0, y1 = 0;
      for (const [x, y] of poly) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
      for (let y = Math.max(0, Math.floor(y0)); y <= Math.min(H - 1, Math.ceil(y1)); y++)
        for (let x = Math.max(0, Math.floor(x0)); x <= Math.min(W - 1, Math.ceil(x1)); x++)
          if (inPoly(x + 0.5, y + 0.5, poly)) cb(y * W + x);
    };
    // ランプ（点灯時のみ）
    const lamp = lampItem();
    let lampInfo = null;
    if (lamp && S.lampOn) {
      const g = geo(lamp), lc = lamp.light;
      lampInfo = { g, lc, lx: g.x + (lamp.flip ? g.w - lc.at[0] : lc.at[0]), ly: g.y + lc.at[1], Hl: lc.height ?? (g.ay - lc.at[1]), R: lc.radius || 90 };
    }
    // 影を落とす 1 つ分: 太陽の影(mask) と ランプの影(lampMask)
    const castOne = (c, mask, lampMask) => {
      const fill = (poly, v) => fillBox(poly, (k) => { if (mask[k] < v || mask[k] === 3) mask[k] = v; });
      const dot = (x, y) => { x = Math.round(x); y = Math.round(y); if (x >= 0 && y >= 0 && x < W && y < H) mask[y * W + x] = 4; };
      const sh = c.sh, px = c.px, py = c.py;
      const base = shapePoly(sh.shape, px, py, c.foot[0], c.foot[1]);
      if (sh.h > 0) {
        const tx = px + dir[0] * sh.h, ty = py + dir[1] * sh.h;
        const topP = shapePoly(sh.topShape || sh.shape, tx, ty, c.top[0], c.top[1]);
        if (sh.link === 'hull') fill(hull(base.concat(topP)), 1);
        else if (sh.link === 'line') {
          const w = sh.lineWidth || 1.5, nx = -dir[1], ny = dir[0], n = Math.hypot(nx, ny);
          fill([[px + nx / n * w, py + ny / n * w], [tx + nx / n * w, ty + ny / n * w], [tx - nx / n * w, ty - ny / n * w], [px - nx / n * w, py - ny / n * w]], 3);
          fill(topP, 3); // 小さい影は網点にすると歯車状に見えるので網点なし
        } else fill(topP, 1);
        fill(base, 1);
      }
      fill(shapePoly(sh.shape, px, py, c.foot[0] * (sh.contact ?? 0.8), c.foot[1] * (sh.contact ?? 0.8)), 2);
      if (c.it) for (const [cx, cy] of c.it.contacts || []) {
        const lx = c.it.flip ? c.g.w - 1 - cx : cx;
        // 脚の真下 3px と、光の進行方向（右下）へ 1px だけ濃くする
        for (const ox of [-1, 0, 1, 2]) dot(c.g.x + lx + ox, c.g.y + cy + 1);
      }
      // ランプ点灯時: ランプから放射状に伸びる影（距離で薄くなる）
      if (!lampInfo || c.it === lamp) return;
      const lc = lampInfo.lc, vx = px - lamp.pos[0], vy = py - lamp.pos[1], dist = Math.hypot(vx, vy * 2);
      const s = clamp(1 - dist / (lampInfo.R * (lc.shadowReach ?? 1.6)), 0, 1);
      if (s <= 0 || dist < 1) return;
      const h = sh.h || 0, k = Math.min(lc.shadowMaxLen ?? 1.1, h / Math.max(8, lampInfo.Hl - h));
      const topL = shapePoly(sh.shape, px + vx * k, py + vy * k, c.top[0], c.top[1]);
      const v = Math.round(s * 255);
      fillBox(hull(base.concat(topL)), (q) => { if (lampMask[q] < v) lampMask[q] = v; });
    };
    // 家具の影は配置・ランプが変わったときだけ計算（キャッシュ）。キャラの影は毎回
    const fkey = JSON.stringify([S.layout.items.map((it) => [it.pos, it.flip, it.anchor, it.shadow, it.contacts, it.frame]), dir, S.lampOn && lamp && lamp.light, W, H]);
    if (!S.shadowCache || S.shadowCache.key !== fkey) {
      const m0 = new Uint8Array(W * H), l0 = new Uint8Array(W * H);
      for (const it of S.layout.items) { const g = geo(it); castOne({ it, px: it.pos[0], py: it.pos[1], sh: g.sh, foot: g.foot, top: g.top, g }, m0, l0); }
      S.shadowCache = { key: fkey, mask: m0, lampMask: l0 };
    }
    // 0=なし 1=落ち影(縁は網点) 3=細い落ち影(網点なし) 2=接地の濃い影 4=脚の接地点 / lampMask: ランプの影 0..255
    const mask = S.shadowCache.mask.slice(), lampMask = S.shadowCache.lampMask.slice();
    if (A && !A.seat) castOne({ actor: true, px: Math.round(A.x), py: Math.round(A.y), sh: act.shadow, foot: act.shadow.foot, top: act.shadow.top }, mask, lampMask);
    const cast = L.shadow ?? 0.7, contact = L.contact ?? 0.5, sunCut = L.sunCut ?? 0.95;
    const lampShadow = lampInfo ? lampInfo.lc.shadow ?? 0.78 : 1;
    const st = L.shadowTint ? hex(L.shadowTint) : [255, 236, 222];
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const m = mask[y * W + x], lm = lampMask[y * W + x]; if (!m && !lm) continue;
      let f = !m ? 1 : m === 2 ? contact : m === 4 ? contact * 0.8 : cast, sunBlock = !!m;
      if (m === 1) {
        // 落ち影の縁 1px は網点（シート素材の影と同じ処理）
        const edge = (x > 0 && !mask[y * W + x - 1]) || (x < W - 1 && !mask[y * W + x + 1]) || (y > 0 && !mask[(y - 1) * W + x]) || (y < H - 1 && !mask[(y + 1) * W + x]);
        if (edge) { if ((x + y) & 1) { f = 1; sunBlock = false; } else f = (1 + cast) / 2; }
      } else if (m === 2) {
        const nb = (v) => v === 2 || v === 4;
        const edge = !nb(mask[y * W + x - 1]) || !nb(mask[y * W + x + 1]) || (y > 0 && !nb(mask[(y - 1) * W + x])) || (y < H - 1 && !nb(mask[(y + 1) * W + x]));
        if (edge) f = (contact + cast) / 2;
      }
      if (lm) {
        // ランプの影の縁は網点で柔らかく
        const s = lm / 255, edge = !lampMask[y * W + x - 1] || !lampMask[y * W + x + 1] || !lampMask[(y - 1) * W + x] || !lampMask[(y + 1) * W + x];
        if (!edge || !((x + y) & 1)) f *= 1 - (1 - lampShadow) * s * (edge ? 0.5 : 1);
      }
      if (f >= 1) continue;
      const i = (y * W + x) * 4;
      // 影の中では窓からの日だまりが消える: 明るさを「日の当たらない床」の水準まで落としてから影を掛ける
      const s = sunAt(x, y);
      const k = (sunBlock && s > sunCut ? sunCut / s : 1) * f;
      const p = nearest(d[i] * k * st[0] / 255, d[i + 1] * k * st[1] / 255, d[i + 2] * k * st[2] / 255);
      d[i] = p[0]; d[i + 1] = p[1]; d[i + 2] = p[2];
    }
    // 2) 家具とキャラ（奥→手前）: 日だまり・環境光・色味・輪郭のなじませ(selout)を画素単位で計算し、共通パレットへ再量子化
    const tint = L.tint ? hex(L.tint) : [255, 255, 255], ta = L.tintAmount ?? 0;
    const amb = L.ambient ?? 0.92, sunK = L.sunOnFurniture ?? 0.7, selout = L.selout ?? 0.3;
    const cover = new Uint8Array(W * H); // 家具/キャラの画素（ランプの影で暗くしない）
    const drawRaw = (raw, gx, gy, gay, H0, bright, so) => {
      const rd = raw.data, sw = raw.width, shh = raw.height;
      for (let yy = 0; yy < shh; yy++) {
        const Y = gy + yy; if (Y < 0 || Y >= H) continue;
        // この行の画素の床からの高さ（アンカー行より上ほど高い。素材の高さ h で頭打ち）
        const hgt = Math.max(0, Math.min(H0, gay - yy));
        for (let xx = 0; xx < sw; xx++) {
          const X = gx + xx; if (X < 0 || X >= W) continue;
          const j = (yy * sw + xx) * 4; if (rd[j + 3] < 128) continue;
          // 高さ hgt の点に当たる光は、床では光の進行方向へ hgt*dir ずれた位置に落ちる
          const s = sunAt(X + dir[0] * hgt, Y + hgt + dir[1] * hgt);
          const k = amb * (1 + (Math.min(L.sunMax ?? 1.5, Math.max(0.6, s)) - 1) * sunK) * bright;
          let r = rd[j] * k * GA[0], gg = rd[j + 1] * k * GA[1], b = rd[j + 2] * k * GA[2];
          if (ta) { r *= 1 - ta + tint[0] / 255 * ta; gg *= 1 - ta + tint[1] / 255 * ta; b *= 1 - ta + tint[2] / 255 * ta; }
          const i = (Y * W + X) * 4;
          if (so) {
            const edge = xx === 0 || yy === 0 || xx === sw - 1 || yy === shh - 1 || rd[j - 1] < 128 || rd[j + 7] < 128 || rd[j - sw * 4 + 3] < 128 || rd[j + sw * 4 + 3] < 128;
            if (edge) { r = r * (1 - so) + d[i] * so; gg = gg * (1 - so) + d[i + 1] * so; b = b * (1 - so) + d[i + 2] * so; }
          }
          const p = nearest(r, gg, b); d[i] = p[0]; d[i + 1] = p[1]; d[i + 2] = p[2];
          cover[Y * W + X] = 1;
        }
      }
    };
    for (const it of drawList()) {
      if (it._actor) {
        const g = actorGeo();
        drawRaw(g.raw, g.x, g.y, g.ay, act.shadow.h, act.brightness ?? 1, act.selout ?? 0);
      } else {
        const g = geo(it);
        drawRaw(rawOf(it), g.x, g.y, g.ay, (it.shadow && it.shadow.h) || 0, it.brightness ?? 1, selout);
      }
    }
    // 3) ランプの光: 部屋全体の明るさ + 灯りの円（加算 + ベイヤー網点 + 再量子化）。ランプの影の中は光が届かない
    if (lampInfo) {
      const { lx: cx, ly: cy, R, lc } = lampInfo;
      const warm = hex(lc.color || '#ffc070'), amt = lc.strength ?? 0.55;
      const x0 = Math.max(0, Math.floor(cx - R * 1.4)), x1 = Math.min(W, Math.ceil(cx + R * 1.4));
      for (let y = Math.max(0, Math.floor(cy - R)); y < Math.min(H, cy + R); y++) for (let x = x0; x < x1; x++) {
        const dx = (x - cx) / 1.4, dy = y - cy, dist = Math.sqrt(dx * dx + dy * dy) / R;
        if (dist >= 1) continue;
        let f = (1 - dist) ** 2 * amt + BAYER[(y & 3) * 4 + (x & 3)] * 0.06;
        const k = y * W + x;
        if (lampMask[k] && !cover[k]) f *= 1 - 0.85 * lampMask[k] / 255;
        if (f <= 0.01) continue;
        const i = k * 4;
        const p = nearest(d[i] + warm[0] * f * 0.9, d[i + 1] + warm[1] * f * 0.8, d[i + 2] + warm[2] * f * 0.5);
        d[i] = p[0]; d[i + 1] = p[1]; d[i + 2] = p[2];
      }
    }
    ctx.putImageData(frame, 0, 0);
    if (A) S.lastVis = visKey();
    drawOverlay();
  }

  // 部屋全体を明るくした背景（共通パレットへ再量子化。倍率ごとにキャッシュ）
  function litRoom(GA) {
    const key = GA.join();
    if (S.lit && S.lit.key === key && S.lit.src === S.roomData) return S.lit.img;
    const src = S.roomData.data, img = new ImageData(S.W, S.H), o = img.data;
    for (let i = 0; i < src.length; i += 4) {
      const p = nearest(src[i] * GA[0], src[i + 1] * GA[1], src[i + 2] * GA[2]);
      o[i] = p[0]; o[i + 1] = p[1]; o[i + 2] = p[2]; o[i + 3] = 255;
    }
    S.lit = { key, src: S.roomData, img };
    return img;
  }

  // ---------- 編集用オーバーレイ ----------
  function el(tag, attrs, parent) {
    const n = document.createElementNS(SVGNS, tag);
    for (const k in attrs) n.setAttribute(k, attrs[k]);
    if (parent) parent.append(n);
    return n;
  }
  const pts = (poly) => poly.map((p) => p.map((v) => Math.round(v * 10) / 10).join(',')).join(' ');
  function drawOverlay() {
    svg.replaceChildren();
    const A = S.actor;
    if (!S.edit) {
      // 遊びモードではタップ先の印だけ
      if (A && A.target) el('polygon', { class: 'target', points: pts(footPoly(A.target[0], A.target[1], 3, 3)) }, svg);
      return;
    }
    const f = S.layout.room.floor;
    if (f) el('polygon', { class: 'floor', points: pts(f) }, svg);
    sorted().forEach((it, order) => {
      const g = geo(it), b = blockOf(it);
      const gr = el('g', { class: it.id === S.selected ? 'sel' : '' }, svg);
      el('polygon', { class: 'foot', points: pts(shapePoly(g.sh.shape, it.pos[0], it.pos[1], g.foot[0], g.foot[1])) }, gr);
      el('polygon', { class: 'block', points: pts(b.poly) }, gr);
      el('rect', { class: 'hit', x: g.hit[0], y: g.hit[1], width: g.hit[2], height: g.hit[3] }, gr);
      el('circle', { class: 'anchor', cx: it.pos[0], cy: it.pos[1], r: 2.2 }, gr);
      const s = seatOf(it);
      if (s) { el('circle', { class: 'seat', cx: s.x, cy: s.y, r: 1.8 }, gr); for (const [ax, ay] of s.cands) el('circle', { class: 'approach', cx: ax, cy: ay, r: 1.8 }, gr); }
      const t = el('text', { x: g.hit[0] + 1, y: g.hit[1] + 7 }, gr);
      t.textContent = `${order + 1}:${it.id} z${it.z}`;
      if (it.id === S.selected) el('rect', { class: 'handle', x: g.hit[0] + g.hit[2] - 2.5, y: g.hit[1] + g.hit[3] - 2.5, width: 5, height: 5 }, gr);
    });
    if (A) {
      const [rx, ry] = S.layout.actor.radius, ag = actorGeo();
      el('ellipse', { class: 'actor', cx: A.x, cy: A.y, rx, ry }, svg);
      const t = el('text', { x: A.x - 14, y: (A.seat ? ag.y + 58 : A.y + 10) }, svg);
      t.textContent = `キャラ 描画順 ${drawList().findIndex((i) => i._actor) + 1}`;
    }
  }

  // ---------- 入力 ----------
  function toNative(ev) {
    const r = canvas.getBoundingClientRect();
    return [(ev.clientX - r.left) * S.W / r.width, (ev.clientY - r.top) * S.H / r.height];
  }
  function pick(x, y) {
    const list = sorted().reverse();
    for (const it of list) { const h = geo(it).hit; if (x >= h[0] && x < h[0] + h[2] && y >= h[1] && y < h[1] + h[3]) return it; }
    return null;
  }
  // 遊びモードのタップ: 当たり矩形の中で、絵の不透明な画素（±1px）に触れたものだけ
  function pickOpaque(x, y) {
    for (const it of drawList().reverse()) {
      if (it._actor) continue;
      const g = geo(it), h = g.hit;
      if (!(x >= h[0] && x < h[0] + h[2] && y >= h[1] && y < h[1] + h[3])) continue;
      const raw = rawOf(it), lx = Math.floor(x) - g.x, ly = Math.floor(y) - g.y;
      for (let oy = -1; oy <= 1; oy++) for (let ox = -1; ox <= 1; ox++) {
        const xx = lx + ox, yy = ly + oy;
        if (xx >= 0 && yy >= 0 && xx < raw.width && yy < raw.height && raw.data[(yy * raw.width + xx) * 4 + 3] >= 128) return it;
      }
    }
    return null;
  }
  const byId = (id) => S.layout.items.find((i) => i.id === id);
  function footInside(it, px, py) {
    const f = S.layout.room.floor; if (!f) return true;
    const g = geo(it);
    return footPoly(px, py, g.foot[0], g.foot[1]).every(([x, y]) => inPoly(x, y, f));
  }

  canvas.addEventListener('pointerdown', (ev) => {
    const [x, y] = toNative(ev);
    let mode = 'move', it = null;
    if (S.edit && S.selected) {
      const s = byId(S.selected), g = geo(s);
      const hx = g.hit[0] + g.hit[2], hy = g.hit[1] + g.hit[3];
      if (Math.abs(x - hx) < 4 && Math.abs(y - hy) < 4) { it = s; mode = 'hit'; }
      else if (Math.hypot(x - s.pos[0], y - s.pos[1]) < 4) { it = s; mode = 'anchor'; }
    }
    if (!it) it = S.edit ? pick(x, y) : pickOpaque(x, y);
    if (!it) {
      if (S.edit) select(null);
      else walkTo(x, y, () => status('着いた'));
      return;
    }
    canvas.setPointerCapture(ev.pointerId);
    if (S.edit) select(it.id);
    S.drag = { it, mode, sx: x, sy: y, pos: it.pos.slice(), anchor: it.anchor.slice(), hit: (it.hit || [0, 0, imgOf(it).width, imgOf(it).height]).slice(), moved: false };
    canvas.classList.add('grabbing');
    ev.preventDefault();
  });
  canvas.addEventListener('pointermove', (ev) => {
    const [x, y] = toNative(ev);
    if (!S.drag) { canvas.classList.toggle('grab', !!(S.edit ? pick(x, y) : pickOpaque(x, y))); return; }
    const D = S.drag, it = D.it;
    const dx = Math.round(x - D.sx), dy = Math.round(y - D.sy);
    if (!D.moved && Math.abs(x - D.sx) + Math.abs(y - D.sy) < 2) return;
    if (!D.moved && S.actor.seat === it.id) standUp(true); // 座っている椅子を動かすときは先に立つ
    D.moved = true;
    if (D.mode === 'move') {
      const nx = D.pos[0] + dx, ny = D.pos[1] + dy;
      if (footInside(it, nx, ny)) it.pos = [nx, ny];
      else if (footInside(it, nx, it.pos[1])) it.pos = [nx, it.pos[1]];
      else if (footInside(it, it.pos[0], ny)) it.pos = [it.pos[0], ny];
    } else if (D.mode === 'hit') {
      const sx = it.flip ? -1 : 1;
      it.hit = [D.hit[0], D.hit[1], Math.max(4, D.hit[2] + dx * sx), Math.max(4, D.hit[3] + dy)];
    } else if (D.mode === 'anchor') {
      // アンカーを動かしても絵は動かさない（pos と anchor を同じだけずらす）
      it.anchor = [D.anchor[0] + dx * (it.flip ? -1 : 1), D.anchor[1] + dy];
      it.pos = [D.pos[0] + dx, D.pos[1] + dy];
    }
    render(); updateFields(); if (S.edit) showSel();
  });
  const endDrag = () => {
    if (!S.drag) return;
    const D = S.drag; S.drag = null;
    canvas.classList.remove('grabbing');
    if (D.moved) { afterFurnitureMoved(); return; }
    if (S.edit) { if (D.it.frames && D.it.light) setLamp(!S.lampOn); }
    else interact(D.it);
  };
  canvas.addEventListener('pointerup', endDrag);
  canvas.addEventListener('pointercancel', endDrag);
  // 家具を動かした後、キャラが家具に埋まっていたら近くの空いた床へ出す・歩行中なら経路を引き直す
  function afterFurnitureMoved() {
    const A = S.actor;
    if (!A.seat && !freeAt(A.x, A.y)) nudgeActor();
    if (A.path) { const t = A.path[A.path.length - 1], f = A.onArrive; if (!walkTo(t[0], t[1], f)) A.path = null; }
    render();
  }

  const ARROWS = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'];
  window.addEventListener('keydown', (ev) => {
    if (!$('#modal').hidden || /INPUT|SELECT|TEXTAREA/.test(ev.target.tagName)) return;
    if (ev.key === 'e' || ev.key === 'E') { setEdit(!S.edit); return; }
    const it = S.edit && S.selected && byId(S.selected);
    if (!it) {
      // 家具を選んでいないときは矢印キー=キャラの移動（押している間）
      if (ARROWS.includes(ev.key)) { S.keys.add(ev.key); ev.preventDefault(); }
      return;
    }
    const step = ev.shiftKey ? 8 : 1;
    const mv = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[ev.key];
    if (mv) { it.pos = [it.pos[0] + mv[0], it.pos[1] + mv[1]]; ev.preventDefault(); }
    else if (ev.key === '[') it.z -= 1;
    else if (ev.key === ']') it.z += 1;
    else return;
    afterFurnitureMoved(); updateFields(); showSel();
  });
  window.addEventListener('keyup', (ev) => { S.keys.delete(ev.key); });
  window.addEventListener('blur', () => S.keys.clear());

  // ---------- UI ----------
  function setEdit(on) {
    S.edit = on; $('#editBtn').setAttribute('aria-pressed', on); $('#inspector').hidden = !on;
    if (!on) S.selected = null;
    fit(); render(); buildInspector();
  }
  function setLamp(on, quiet) {
    S.lampOn = on; $('#lampBtn').setAttribute('aria-pressed', on);
    for (const it of S.layout.items) if (it.frames && it.light) it.frame = on ? 'on' : 'off';
    render(); if (!quiet) status(on ? 'ランプを点けた' : 'ランプを消した');
  }
  function select(id) { S.selected = id; render(); buildInspector(); showSel(); }
  function showSel() {
    const it = S.selected && byId(S.selected); if (!it) return;
    status(`${it.label || it.id}  pos(${it.pos.join(', ')})  z ${it.z}  描画順 ${sorted().indexOf(it) + 1}/${S.layout.items.length}`);
  }
  const status = (t) => { $('#status').textContent = t; };

  const FIELDS = [
    ['位置 (アンカーの床上座標)', [['pos', 0, 'x'], ['pos', 1, 'y'], ['z', null, 'z']]],
    ['アンカー (素材内の接地点)', [['anchor', 0, 'x'], ['anchor', 1, 'y']]],
    ['当たり矩形 (素材内・タップ)', [['hit', 0, 'x'], ['hit', 1, 'y'], ['hit', 2, 'w'], ['hit', 3, 'h']]],
    ['歩行の当たり判定 (床の菱形・赤)', [['block.foot', 0, '右下軸'], ['block.foot', 1, '右上軸']]],
    ['接地影', [['shadow.foot', 0, '右下軸'], ['shadow.foot', 1, '右上軸'], ['shadow.h', null, '高さ'], ['shadow.top', 0, '上面R'], ['shadow.top', 1, '上面L']]],
    ['見え方', [['brightness', null, '明るさ', 0.02]]],
  ];
  function getPath(it, path) { return path.split('.').reduce((o, k) => (o == null ? undefined : o[k]), it); }
  function setPath(it, path, v) {
    const ks = path.split('.'); let o = it;
    for (const k of ks.slice(0, -1)) { o[k] = o[k] || {}; o = o[k]; }
    o[ks[ks.length - 1]] = v;
  }
  function buildInspector() {
    const list = $('#itemList'), form = $('#fields');
    list.replaceChildren(); form.replaceChildren();
    if (!S.edit) return;
    for (const it of S.layout.items) {
      const b = document.createElement('button'); b.type = 'button'; b.textContent = it.label || it.id;
      b.setAttribute('aria-selected', it.id === S.selected); b.onclick = () => select(it.id); list.append(b);
    }
    const it = S.selected && byId(S.selected);
    if (!it) { form.textContent = '家具をクリックまたは上のボタンで選択（未選択のときは矢印キーでキャラが動く）'; return; }
    if (!it.hit) it.hit = [0, 0, imgOf(it).width, imgOf(it).height];
    if (!it.shadow) it.shadow = { foot: [8, 8], h: 0 };
    if (!it.shadow.top) it.shadow.top = it.shadow.foot.slice();
    if (!it.block) it.block = { foot: it.shadow.foot.slice() };
    for (const [legend, fs] of FIELDS) {
      const set = document.createElement('fieldset'); const lg = document.createElement('legend'); lg.textContent = legend; set.append(lg);
      for (const [path, idx, name, step] of fs) {
        const lab = document.createElement('label'); lab.textContent = name;
        const inp = document.createElement('input'); inp.type = 'number'; inp.step = step || 1;
        inp.dataset.path = path; if (idx != null) inp.dataset.idx = idx;
        inp.oninput = () => {
          const v = parseFloat(inp.value); if (!Number.isFinite(v)) return;
          if (idx != null) { const arr = (getPath(it, path) || []).slice(); arr[idx] = v; setPath(it, path, arr); } else setPath(it, path, v);
          afterFurnitureMoved(); showSel();
        };
        lab.append(inp); set.append(lab);
      }
      form.append(set);
    }
    const extra = document.createElement('fieldset'); extra.innerHTML = '<legend>その他</legend>';
    const flip = document.createElement('label'); flip.innerHTML = '<input type="checkbox"> 左右反転';
    flip.querySelector('input').checked = !!it.flip;
    flip.querySelector('input').onchange = (e) => { it.flip = e.target.checked; afterFurnitureMoved(); };
    const shape = document.createElement('label'); shape.textContent = '影の形 ';
    const ss = document.createElement('select'); for (const v of ['diamond', 'ellipse']) { const o = document.createElement('option'); o.value = o.textContent = v; ss.append(o); }
    ss.value = it.shadow.shape || 'diamond'; ss.onchange = () => { it.shadow.shape = ss.value; render(); }; shape.append(ss);
    const link = document.createElement('label'); link.textContent = '落ち影 ';
    const ls = document.createElement('select'); for (const v of ['hull', 'line', 'none']) { const o = document.createElement('option'); o.value = o.textContent = v; ls.append(o); }
    ls.value = it.shadow.link || 'hull'; ls.onchange = () => { it.shadow.link = ls.value; render(); }; link.append(ls);
    extra.append(flip, shape, link); form.append(extra);
    updateFields();
  }
  function updateFields() {
    const it = S.selected && byId(S.selected); if (!it) return;
    for (const inp of document.querySelectorAll('#fields input[type=number]')) {
      if (document.activeElement === inp) continue;
      const v = getPath(it, inp.dataset.path);
      const val = inp.dataset.idx != null ? (v || [])[+inp.dataset.idx] : v;
      inp.value = val ?? (inp.dataset.path === 'brightness' ? 1 : 0);
    }
  }

  // ---------- JSON 書き出し / 読み込み ----------
  function exportJSON() {
    // キャラの今の位置・向き・座っている椅子も書き出す（読み込むと同じ場面を再現）
    const A = S.actor, a = S.layout.actor;
    a.pos = [Math.round(A.x), Math.round(A.y)]; a.dir = A.dir;
    if (A.seat) a.seat = A.seat; else delete a.seat;
    const clean = JSON.parse(JSON.stringify(S.layout, (k, v) => (k.startsWith('_') ? undefined : v)));
    return JSON.stringify(clean, null, 1).replace(/\[\s+([-\d.]+),\s+([-\d.]+)(?:,\s+([-\d.]+))?(?:,\s+([-\d.]+))?\s+\]/g, (m, ...g) => '[' + g.slice(0, 4).filter((x) => x !== undefined).join(', ') + ']');
  }
  function openModal(mode) {
    $('#modalTitle').textContent = mode === 'export' ? 'JSON 書き出し（このまま layouts/ に置けば同じ配置を再現）' : 'JSON 読み込み（貼り付けて「適用」）';
    $('#json').value = mode === 'export' ? exportJSON() : '';
    $('#modal').hidden = false; $('#json').focus();
  }
  $('#exportBtn').onclick = () => openModal('export');
  $('#importBtn').onclick = () => openModal('import');
  $('#closeBtn').onclick = () => { $('#modal').hidden = true; };
  $('#copyBtn').onclick = async () => { try { await navigator.clipboard.writeText($('#json').value); status('コピーしました'); } catch { $('#json').select(); document.execCommand('copy'); } };
  $('#dlBtn').onclick = () => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([$('#json').value], { type: 'application/json' }));
    a.download = (S.layout.id || 'layout') + '-edited.json'; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };
  $('#fileBtn').onclick = () => $('#file').click();
  $('#file').onchange = async (e) => { const f = e.target.files[0]; if (f) $('#json').value = await f.text(); };
  $('#applyBtn').onclick = async () => {
    try { await applyLayout(JSON.parse($('#json').value), false); $('#modal').hidden = true; status('JSON を適用しました（' + S.layout.title + '）'); }
    catch (err) { alert('読み込めません: ' + err.message); }
  };
  $('#editBtn').onclick = () => setEdit(!S.edit);
  $('#lampBtn').onclick = () => setLamp(!S.lampOn);
  $('#resetBtn').onclick = () => applyLayout(JSON.parse(S.original), false);

  // ---------- 拡大（整数倍優先） ----------
  function fit() {
    const wrap = $('#wrap'), insp = $('#inspector');
    const side = !insp.hidden && getComputedStyle(wrap).flexDirection === 'row' ? insp.offsetWidth + 8 : 0;
    const below = !insp.hidden && getComputedStyle(wrap).flexDirection === 'column' ? insp.offsetHeight + 8 : 0;
    const aw = wrap.clientWidth - 16 - side, ah = wrap.clientHeight - below;
    let s = Math.min(aw / S.W, ah / S.H);
    if (s >= 1) s = Math.floor(s * 2) / 2; // 0.5 刻み（2 倍以上ならほぼ整数倍に見える）
    if (s >= 3) s = Math.floor(s);
    S.scale = s;
    const st = $('#stage'); st.style.width = S.W * s + 'px'; st.style.height = S.H * s + 'px';
  }
  window.addEventListener('resize', () => { if (S.layout) fit(); });

  // 自動確認用フック（スクリーンショットスクリプトから使う）
  window.__furnish = { S, render, select, setEdit, setLamp, exportJSON, applyLayout, geo, walkTo, interact, placeActor, byId, findPath, freeAt, drawList, standUp };

  boot().catch((e) => { status('エラー: ' + e.message); console.error(e); });
})();
