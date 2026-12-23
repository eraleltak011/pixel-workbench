/* furnish — 空部屋(背景)と切り出し家具(透明PNG)を、ネイティブ解像度 480x270 の 1 枚のキャンバスで合成する実験。
 *
 * - 素材は sprite-lab/tools/furnish_extract.py が作った統一グリッド・統一パレット(64色)の PNG
 * - 配置はすべて furnish/layouts/*.json（pos=アンカーの床上位置, anchor=素材内の接地点, z=描画順の補正,
 *   hit=当たり矩形, shadow=接地影の足元形状と高さ）。コードを変えずに JSON だけで別配置を再現できる
 * - 影・明るさの補正・ランプの光は「背景の画素 × 係数 → 共通パレットへ再量子化」で行うので、
 *   合成後も全画素が同じ 64 色に収まり、ピクセルサイズも 1 種類のまま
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

  const S = {
    W: 480, H: 270,
    palette: [], nearCache: new Map(),
    layouts: [], layoutFile: null, original: null, layout: null,
    images: {}, roomData: null, floorRef: 1,
    edit: false, selected: null, lampOn: false,
    drag: null, dirty: true, scale: 1,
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

  // ---------- 読み込み ----------
  const loadImg = (src) => new Promise((ok, ng) => {
    const im = new Image();
    im.onload = () => ok(im); im.onerror = () => ng(new Error('画像を読めません: ' + src));
    im.src = BASE + src;
  });
  const getJSON = async (p) => { const r = await fetch(BASE + p, { cache: 'no-cache' }); if (!r.ok) throw new Error(p + ' ' + r.status); return r.json(); };

  async function boot() {
    const assets = await getJSON('assets.json');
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
    if (q.get('edit') === '1') setEdit(true);
    if (q.get('lamp') === '1') setLamp(true);
    if (q.get('select')) select(q.get('select'));
    if (q.get('overlay') === '0') svg.style.display = 'none';
  }

  async function loadLayoutFile(file) {
    const json = await getJSON('layouts/' + file);
    S.layoutFile = file;
    await applyLayout(json, true);
  }

  async function applyLayout(json, isOriginal) {
    validate(json);
    const srcs = new Set([json.room.src]);
    for (const it of json.items) { if (it.src) srcs.add(it.src); for (const f of Object.values(it.frames || {})) srcs.add(f); }
    for (const s of srcs) if (!S.images[s]) S.images[s] = await loadImg(s);
    if (isOriginal) S.original = JSON.stringify(json);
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
    fit(); render(); buildInspector();
    status(`${json.title}：家具 ${json.items.length} 個。家具はドラッグで移動、ランプはタップで点灯。`);
  }

  function validate(j) {
    if (!j || !j.room || !j.room.src || !Array.isArray(j.items)) throw new Error('JSON に room.src と items[] が必要です');
    for (const it of j.items) {
      for (const k of ['id', 'anchor', 'pos']) if (it[k] == null) throw new Error(`items の ${it.id || '?'} に ${k} がありません`);
      if (!it.src && !it.frames) throw new Error(`${it.id}: src か frames が必要です`);
      it.z = it.z || 0;
    }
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

  // ---------- 描画 ----------
  const sorted = () => S.layout.items.slice().sort((a, b) => (a.pos[1] + a.z) - (b.pos[1] + b.z) || a.pos[0] - b.pos[0]);

  function render() {
    const W = S.W, H = S.H, L = S.layout.light || {};
    const frame = new ImageData(new Uint8ClampedArray(S.roomData.data), W, H);
    const d = frame.data;
    // 1) 影マスク: 0=なし 1=落ち影(縁は網点) 3=細い落ち影(網点なし) 2=接地の濃い影 4=脚の接地点
    const mask = new Uint8Array(W * H);
    const dir = L.dir || [0.7, 0.3];
    const fill = (poly, v) => {
      let x0 = W, y0 = H, x1 = 0, y1 = 0;
      for (const [x, y] of poly) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
      for (let y = Math.max(0, Math.floor(y0)); y <= Math.min(H - 1, Math.ceil(y1)); y++)
        for (let x = Math.max(0, Math.floor(x0)); x <= Math.min(W - 1, Math.ceil(x1)); x++)
          if (inPoly(x + 0.5, y + 0.5, poly) && (mask[y * W + x] < v || mask[y * W + x] === 3)) mask[y * W + x] = v;
    };
    const dot = (x, y) => { x = Math.round(x); y = Math.round(y); if (x >= 0 && y >= 0 && x < W && y < H) mask[y * W + x] = 4; };
    for (const it of S.layout.items) {
      const g = geo(it), sh = g.sh;
      const [px, py] = it.pos;
      const base = shapePoly(sh.shape, px, py, g.foot[0], g.foot[1]);
      if (sh.h > 0) {
        const tx = px + dir[0] * sh.h, ty = py + dir[1] * sh.h;
        const topP = shapePoly(sh.topShape || sh.shape, tx, ty, g.top[0], g.top[1]);
        if (sh.link === 'hull') fill(hull(base.concat(topP)), 1);
        else if (sh.link === 'line') {
          const w = sh.lineWidth || 1.5, nx = -dir[1], ny = dir[0], n = Math.hypot(nx, ny);
          fill([[px + nx / n * w, py + ny / n * w], [tx + nx / n * w, ty + ny / n * w], [tx - nx / n * w, ty - ny / n * w], [px - nx / n * w, py - ny / n * w]], 3);
          fill(topP, 3); // 小さい影は網点にすると歯車状に見えるので網点なし
        } else fill(topP, 1);
        fill(base, 1);
      }
      fill(shapePoly(sh.shape, px, py, g.foot[0] * (sh.contact ?? 0.8), g.foot[1] * (sh.contact ?? 0.8)), 2);
      for (const [cx, cy] of it.contacts || []) {
        const lx = it.flip ? g.w - 1 - cx : cx;
        // 脚の真下 3px と、光の進行方向（右下）へ 1px だけ濃くする
        for (const ox of [-1, 0, 1, 2]) dot(g.x + lx + ox, g.y + cy + 1);
      }
    }
    const cast = L.shadow ?? 0.7, contact = L.contact ?? 0.5, sunCut = L.sunCut ?? 0.95;
    const st = L.shadowTint ? hex(L.shadowTint) : [255, 236, 222];
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const m = mask[y * W + x]; if (!m) continue;
      let f = m === 2 ? contact : m === 4 ? contact * 0.8 : cast;
      if (m === 1) {
        // 落ち影の縁 1px は網点（シート素材の影と同じ処理）
        const edge = (x > 0 && !mask[y * W + x - 1]) || (x < W - 1 && !mask[y * W + x + 1]) || (y > 0 && !mask[(y - 1) * W + x]) || (y < H - 1 && !mask[(y + 1) * W + x]);
        if (edge) { if ((x + y) & 1) continue; f = (1 + cast) / 2; }
      } else if (m === 2) {
        const nb = (v) => v === 2 || v === 4;
        const edge = !nb(mask[y * W + x - 1]) || !nb(mask[y * W + x + 1]) || (y > 0 && !nb(mask[(y - 1) * W + x])) || (y < H - 1 && !nb(mask[(y + 1) * W + x]));
        if (edge) f = (contact + cast) / 2;
      }
      const i = (y * W + x) * 4;
      // 影の中では窓からの日だまりが消える: 明るさを「日の当たらない床」の水準まで落としてから影を掛ける
      const s = sunAt(x, y);
      const k = (s > sunCut ? sunCut / s : 1) * f;
      const p = nearest(d[i] * k * st[0] / 255, d[i + 1] * k * st[1] / 255, d[i + 2] * k * st[2] / 255);
      d[i] = p[0]; d[i + 1] = p[1]; d[i + 2] = p[2];
    }
    // 2) 家具（奥→手前）: 日だまり・環境光・色味・輪郭のなじませ(selout)を画素単位で計算し、共通パレットへ再量子化
    const tint = L.tint ? hex(L.tint) : [255, 255, 255], ta = L.tintAmount ?? 0;
    const amb = L.ambient ?? 0.92, sunK = L.sunOnFurniture ?? 0.7, selout = L.selout ?? 0.3;
    for (const it of sorted()) {
      const g = geo(it), raw = rawOf(it), rd = raw.data, sw = raw.width, sh = raw.height;
      const H0 = (it.shadow && it.shadow.h) || 0, bright = it.brightness ?? 1;
      for (let yy = 0; yy < sh; yy++) {
        const Y = g.y + yy; if (Y < 0 || Y >= H) continue;
        // この行の画素の床からの高さ（アンカー行より上ほど高い。素材の高さ h で頭打ち）
        const hgt = Math.max(0, Math.min(H0, g.ay - yy));
        for (let xx = 0; xx < sw; xx++) {
          const X = g.x + xx; if (X < 0 || X >= W) continue;
          const j = (yy * sw + xx) * 4; if (rd[j + 3] < 128) continue;
          // 高さ hgt の点に当たる光は、床では光の進行方向へ hgt*dir ずれた位置に落ちる
          const s = sunAt(X + dir[0] * hgt, Y + hgt + dir[1] * hgt); // 真下の床 (X, Y+hgt) から光の方向へ
          let k = amb * (1 + (Math.min(L.sunMax ?? 1.5, Math.max(0.6, s)) - 1) * sunK) * bright;
          let r = rd[j] * k, gg = rd[j + 1] * k, b = rd[j + 2] * k;
          if (ta) { r *= 1 - ta + tint[0] / 255 * ta; gg *= 1 - ta + tint[1] / 255 * ta; b *= 1 - ta + tint[2] / 255 * ta; }
          const i = (Y * W + X) * 4;
          if (selout) {
            const edge = xx === 0 || yy === 0 || xx === sw - 1 || yy === sh - 1 || rd[j - 1] < 128 || rd[j + 7] < 128 || rd[j - sw * 4 + 3] < 128 || rd[j + sw * 4 + 3] < 128;
            if (edge) { r = r * (1 - selout) + d[i] * selout; gg = gg * (1 - selout) + d[i + 1] * selout; b = b * (1 - selout) + d[i + 2] * selout; }
          }
          const p = nearest(r, gg, b); d[i] = p[0]; d[i + 1] = p[1]; d[i + 2] = p[2];
        }
      }
    }
    ctx.putImageData(frame, 0, 0);
    // 3) ランプの光（加算 + ベイヤー網点 + 再量子化）
    const lamp = S.layout.items.find((i) => i.frames && i.light);
    if (lamp && S.lampOn) {
      const g = geo(lamp), lc = lamp.light;
      const cx = g.x + (lamp.flip ? g.w - lc.at[0] : lc.at[0]), cy = g.y + lc.at[1];
      const R = lc.radius || 90, warm = hex(lc.color || '#ffc070'), amt = lc.strength ?? 0.55;
      const id = ctx.getImageData(0, 0, W, H), e = id.data;
      for (let y = Math.max(0, cy - R); y < Math.min(H, cy + R); y++) for (let x = Math.max(0, cx - R * 1.4); x < Math.min(W, cx + R * 1.4); x++) {
        const dx = (x - cx) / 1.4, dy = y - cy, dist = Math.hypot(dx, dy) / R;
        if (dist >= 1) continue;
        let f = (1 - dist) ** 2 * amt + BAYER[(y & 3) * 4 + (x & 3)] * 0.06;
        if (f <= 0.01) continue;
        const i = (y * W + x) * 4;
        const p = nearest(e[i] + warm[0] * f * 0.9, e[i + 1] + warm[1] * f * 0.8, e[i + 2] + warm[2] * f * 0.5);
        e[i] = p[0]; e[i + 1] = p[1]; e[i + 2] = p[2];
      }
      ctx.putImageData(id, 0, 0);
    }
    drawOverlay();
  }

  // ---------- 編集用オーバーレイ ----------
  function el(tag, attrs, parent) {
    const n = document.createElementNS(SVGNS, tag);
    for (const k in attrs) n.setAttribute(k, attrs[k]);
    if (parent) parent.append(n);
    return n;
  }
  function drawOverlay() {
    svg.replaceChildren();
    if (!S.edit) return;
    const f = S.layout.room.floor;
    if (f) el('polygon', { class: 'floor', points: f.map((p) => p.join(',')).join(' ') }, svg);
    sorted().forEach((it, order) => {
      const g = geo(it);
      const gr = el('g', { class: it.id === S.selected ? 'sel' : '' }, svg);
      el('polygon', { class: 'foot', points: shapePoly(g.sh.shape, it.pos[0], it.pos[1], g.foot[0], g.foot[1]).map((p) => p.join(',')).join(' ') }, gr);
      el('rect', { class: 'hit', x: g.hit[0], y: g.hit[1], width: g.hit[2], height: g.hit[3] }, gr);
      el('circle', { class: 'anchor', cx: it.pos[0], cy: it.pos[1], r: 2.2 }, gr);
      const t = el('text', { x: g.hit[0] + 1, y: g.hit[1] + 7 }, gr);
      t.textContent = `${order + 1}:${it.id} z${it.z}`;
      if (it.id === S.selected) el('rect', { class: 'handle', x: g.hit[0] + g.hit[2] - 2.5, y: g.hit[1] + g.hit[3] - 2.5, width: 5, height: 5 }, gr);
    });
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
    if (!it) it = pick(x, y);
    if (!it) { if (S.edit) select(null); return; }
    canvas.setPointerCapture(ev.pointerId);
    select(it.id);
    S.drag = { it, mode, sx: x, sy: y, pos: it.pos.slice(), anchor: it.anchor.slice(), hit: (it.hit || [0, 0, imgOf(it).width, imgOf(it).height]).slice(), moved: false };
    canvas.classList.add('grabbing');
    ev.preventDefault();
  });
  canvas.addEventListener('pointermove', (ev) => {
    const [x, y] = toNative(ev);
    if (!S.drag) { canvas.classList.toggle('grab', !!pick(x, y)); return; }
    const D = S.drag, it = D.it;
    const dx = Math.round(x - D.sx), dy = Math.round(y - D.sy);
    if (!D.moved && Math.abs(x - D.sx) + Math.abs(y - D.sy) < 2) return;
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
    render(); updateFields(); showSel();
  });
  const endDrag = () => {
    if (!S.drag) return;
    const D = S.drag; S.drag = null;
    canvas.classList.remove('grabbing');
    if (!D.moved && D.it.frames && D.it.light) setLamp(!S.lampOn);
  };
  canvas.addEventListener('pointerup', endDrag);
  canvas.addEventListener('pointercancel', endDrag);

  window.addEventListener('keydown', (ev) => {
    if (!$('#modal').hidden || /INPUT|SELECT|TEXTAREA/.test(ev.target.tagName)) return;
    if (ev.key === 'e' || ev.key === 'E') { setEdit(!S.edit); return; }
    const it = S.selected && byId(S.selected); if (!it) return;
    const step = ev.shiftKey ? 8 : 1;
    const mv = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[ev.key];
    if (mv) { it.pos = [it.pos[0] + mv[0], it.pos[1] + mv[1]]; ev.preventDefault(); }
    else if (ev.key === '[') it.z -= 1;
    else if (ev.key === ']') it.z += 1;
    else return;
    render(); updateFields(); showSel();
  });

  // ---------- UI ----------
  function setEdit(on) {
    S.edit = on; $('#editBtn').setAttribute('aria-pressed', on); $('#inspector').hidden = !on;
    fit(); render(); buildInspector();
  }
  function setLamp(on) {
    S.lampOn = on; $('#lampBtn').setAttribute('aria-pressed', on);
    for (const it of S.layout.items) if (it.frames && it.light) it.frame = on ? 'on' : 'off';
    render(); status(on ? 'ランプを点けた' : 'ランプを消した');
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
    ['当たり矩形 (素材内)', [['hit', 0, 'x'], ['hit', 1, 'y'], ['hit', 2, 'w'], ['hit', 3, 'h']]],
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
    if (!it) { form.textContent = '家具をクリックまたは上のボタンで選択'; return; }
    if (!it.hit) it.hit = [0, 0, imgOf(it).width, imgOf(it).height];
    if (!it.shadow) it.shadow = { foot: [8, 8], h: 0 };
    if (!it.shadow.top) it.shadow.top = it.shadow.foot.slice();
    for (const [legend, fs] of FIELDS) {
      const set = document.createElement('fieldset'); const lg = document.createElement('legend'); lg.textContent = legend; set.append(lg);
      for (const [path, idx, name, step] of fs) {
        const lab = document.createElement('label'); lab.textContent = name;
        const inp = document.createElement('input'); inp.type = 'number'; inp.step = step || 1;
        inp.dataset.path = path; if (idx != null) inp.dataset.idx = idx;
        inp.oninput = () => {
          const v = parseFloat(inp.value); if (!Number.isFinite(v)) return;
          if (idx != null) { const arr = (getPath(it, path) || []).slice(); arr[idx] = v; setPath(it, path, arr); } else setPath(it, path, v);
          render(); showSel();
        };
        lab.append(inp); set.append(lab);
      }
      form.append(set);
    }
    const extra = document.createElement('fieldset'); extra.innerHTML = '<legend>その他</legend>';
    const flip = document.createElement('label'); flip.innerHTML = '<input type="checkbox"> 左右反転';
    flip.querySelector('input').checked = !!it.flip;
    flip.querySelector('input').onchange = (e) => { it.flip = e.target.checked; render(); };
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
    const clean = JSON.parse(JSON.stringify(S.layout, (k, v) => (k.startsWith('_') ? undefined : v)));
    return JSON.stringify(clean, null, 1).replace(/\[\s+([-\d.]+),\s+([-\d.]+)(?:,\s+([-\d.]+))?(?:,\s+([-\d.]+))?\s+\]/g, (m, ...a) => '[' + a.slice(0, 4).filter((x) => x !== undefined).join(', ') + ']');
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
  window.__furnish = { S, render, select, setEdit, setLamp, exportJSON, applyLayout, geo };

  boot().catch((e) => { status('エラー: ' + e.message); console.error(e); });
})();
