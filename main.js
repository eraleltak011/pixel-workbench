// Pixel Workbench — いじれる机（試作）
// 座標: ホットスポットは画面(ステージ)に対する % 。エフェクトは元画像 2688x1512 px 座標。
'use strict';

const IW = 2688, IH = 1512;
const $ = id => document.getElementById(id);
const body = document.body, stage = $('stage');

// ---------------------------------------------------------------- 反応リスト
const REACTIONS = [
  ['lamp', 'ランプが灯った'],
  ['radioNoise', 'ラジオの砂嵐'],
  ['station', '放送をつかまえた'],
  ['allStations', '3つの局を全部見つけた'],
  ['scrub', 'ラジオをゴシゴシ'],
  ['clean', 'ラジオがピカピカ'],
  ['record', 'レコードが回った'],
  ['drawer', '引き出しを開けた'],
  ['battery', '電池を見つけた'],
  ['coffee', 'コーヒーの湯気'],
  ['clock', '時計をつついた'],
  ['books', '本がぽふっ'],
  ['plant', '葉っぱがさわさわ'],
  ['note', 'メモに落書き'],
  ['cBattery', '電池で時計が動き出した', true],
  ['cDance', '音楽で時計が踊る', true],
  ['cShadow', 'ランプの光で影も揺れる', true],
  ['cSteam', '灯りに湯気が浮かぶ', true],
  ['cClear', '掃除したラジオは音が澄む', true],
];
const LABEL = Object.fromEntries(REACTIONS.map(r => [r[0], r]));
const STORE = 'pixel-workbench-found-v1';
let found;
try { found = new Set(JSON.parse(localStorage.getItem(STORE) || '[]')); } catch { found = new Set(); }
$('nTotal').textContent = REACTIONS.length;

let toastTimer;
function discover(key) {
  if (found.has(key) || !LABEL[key]) return;
  found.add(key);
  try { localStorage.setItem(STORE, JSON.stringify([...found])); } catch { /* private mode */ }
  updateCounter();
  const [, label, chain] = LABEL[key];
  toast(`${chain ? '連鎖！ ' : '✦ '}${label}  (${found.size}/${REACTIONS.length})`, chain);
}
function toast(msg, chain = false) {
  const t = $('toast');
  t.textContent = msg; t.classList.toggle('chain', !!chain); t.classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), 2600);
}
function updateCounter() {
  $('nFound').textContent = found.size;
  if (!$('list').hidden) renderList();
}
function renderList() {
  $('list').innerHTML = REACTIONS.map(([k, label, chain]) =>
    found.has(k) ? `<div>✓ ${chain ? '[連鎖] ' : ''}${label}</div>` : `<div class="no">・ ${chain ? '[連鎖] ' : ''}？？？</div>`).join('');
}
updateCounter();

// ---------------------------------------------------------------- 状態
const S = {
  lamp: false,
  radioPower: false, freq: 0.04, dirt: 1, clean: false, stations: new Set(), tuned: 0,
  record: false,
  drawerOpen: false, drawerD: 0,
  battery: 'drawer', // 'drawer' | 'hand' | 'clock'
  steamTimer: null,
  scribbles: 0,
};

// ---------------------------------------------------------------- スプライト
function placeBox(el, x, y, w, h) {
  el.style.left = (x / IW * 100) + '%'; el.style.top = (y / IH * 100) + '%';
  el.style.width = (w / IW * 100) + '%'; el.style.height = (h / IH * 100) + '%';
}
function placeSprite(el, x, y, w, h) {
  placeBox(el, x, y, w, h);
  el.style.backgroundSize = `${IW / w * 100}% ${IH / h * 100}%`;
  el.style.backgroundPosition = `${x / (IW - w) * 100}% ${y / (IH - h) * 100}%`;
}
const SPR = {
  plant: [1638, 470, 262, 198],
  clock: [1118, 485, 122, 160],
  book: [1598, 652, 144, 86],
};
placeSprite($('plant'), ...SPR.plant);
placeSprite($('plantShadow'), ...SPR.plant);
placeSprite($('clock'), ...SPR.clock);
placeSprite($('book'), ...SPR.book);
placeBox($('disc'), 1137 - 99, 772 - 57, 198, 114);

// 背景画像から物だけを切り抜いてスプライト化し、下には簡易クリーンプレート（上の画素で埋める）を敷く。
// file:// で開くと canvas が汚染され getImageData できないため、その場合は矩形スプライトのまま。
const CUTS = {
  plant: { box: SPR.plant, dilate: 2, mask: (r, g, b) => g > r + 6 && g > b + 6 },
  clock: { box: SPR.clock, dilate: 1, mask: (r, g, b, x, y) =>
    ((x - 1179) ** 2 / 62 ** 2 + (y - 572) ** 2 / 60 ** 2 < 1) || ((x - 1177) ** 2 + (y - 497) ** 2 < 15 ** 2) || (x > 1128 && x < 1232 && y > 612) },
  book: { box: SPR.book, dilate: 2, mask: (r, g, b, x) => x < 1712 && r > g * 1.45 && r > b * 1.45 && r > 60 },
};
async function makeCutouts() {
  const img = $('bg');
  try { await img.decode(); } catch { return; }
  const cv = document.createElement('canvas'); cv.width = IW; cv.height = IH;
  const c = cv.getContext('2d', { willReadFrequently: true });
  c.drawImage(img, 0, 0, IW, IH);
  for (const [id, def] of Object.entries(CUTS)) {
    const [x0, y0, w, h] = def.box;
    let src;
    try { src = c.getImageData(x0, y0, w, h); } catch { return; } // tainted canvas (file://)
    const d = src.data;
    let m = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      m[y * w + x] = def.mask(d[i], d[i + 1], d[i + 2], x + x0, y + y0) ? 1 : 0;
    }
    for (let k = 0; k < def.dilate; k++) {
      const n = m.slice();
      for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
        const i = y * w + x;
        if (!m[i] && (m[i - 1] || m[i + 1] || m[i - w] || m[i + w])) n[i] = 1;
      }
      m = n;
    }
    const spr = new ImageData(w, h), plate = new ImageData(new Uint8ClampedArray(d), w, h);
    for (let x = 0; x < w; x++) {
      let above = -1;
      for (let y = 0; y < h; y++) {
        const i = y * w + x, p = i * 4;
        if (m[i]) {
          spr.data.set(d.subarray(p, p + 4), p);
          if (above >= 0) plate.data.set(d.subarray(above, above + 4), p);
        } else above = p;
      }
    }
    const toURL = im => { const k = document.createElement('canvas'); k.width = w; k.height = h; k.getContext('2d').putImageData(im, 0, 0); return k; };
    const plateCv = toURL(plate); plateCv.className = 'plate';
    placeBox(plateCv, x0, y0, w, h);
    const sprURL = toURL(spr).toDataURL();
    const targets = id === 'plant' ? [$('plant'), $('plantShadow')] : [$(id)];
    targets[0].before(plateCv);
    for (const el of targets) Object.assign(el.style, { backgroundImage: `url(${sprURL})`, backgroundSize: '100% 100%', backgroundPosition: '0 0' });
  }
  $('plantShadow').before($('plant').previousElementSibling); // plate を影より下へ
}
makeCutouts();

function replay(el, cls) { el.classList.remove(cls); void el.offsetWidth; el.classList.add(cls); }
['plant', 'plantShadow', 'clock', 'book'].forEach(id =>
  $(id).addEventListener('animationend', e => e.target.classList.remove('rustle', 'wobble', 'hop')));

// ---------------------------------------------------------------- ホットスポット（%）
// [id, left, top, width, height, ラベル, 種類]
const HOTSPOTS = [
  ['radio', 30.7, 34.3, 9.9, 17.8, 'ラジオ（横ドラッグで選局・こすって掃除・タップで電源）', 'drag'],
  ['record', 36.3, 44.5, 13.4, 15.3, 'レコードプレーヤー'],
  ['clock', 41.6, 32.1, 4.5, 10.6, '置き時計'],
  ['lamp', 45.8, 20.7, 6.6, 17.9, 'デスクランプ'],
  ['drawer', 53.9, 26.8, 7.8, 17.9, '引き出し'],
  ['plant', 60.9, 31.1, 9.8, 11.6, '植物'],
  ['books', 58.8, 43.5, 6.4, 9.7, '本'],
  ['coffee', 54.2, 42.1, 4.5, 11.0, 'コーヒー'],
  ['note', 47.0, 52.9, 11.2, 10.6, 'メモ帳'],
  ['battery', 53.0, 31.8, 3.4, 4.2, '電池'],
];
const hsLayer = $('hotspots');
const HS = {};
for (const [id, l, t, w, h, label, kind] of HOTSPOTS) {
  const d = document.createElement('div');
  d.className = 'hs' + (kind === 'drag' ? ' drag' : '');
  d.id = 'hs-' + id; d.title = label;
  d.setAttribute('role', 'button'); d.setAttribute('aria-label', label); d.tabIndex = 0;
  Object.assign(d.style, { left: l + '%', top: t + '%', width: w + '%', height: h + '%' });
  hsLayer.appendChild(d); HS[id] = d;
}
HS.battery.hidden = true;

function onTap(id, fn) {
  HS[id].addEventListener('click', fn);
  HS[id].addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fn(e); } });
}

// 最初の操作で AudioContext 開始（自動再生しない）
function wake() { SND.init(); $('intro').classList.add('gone'); }
document.addEventListener('pointerdown', wake, true);
document.addEventListener('keydown', wake, true);

function setStatus() {
  const parts = [];
  if (S.radioPower) parts.push(`RADIO ${(76 + S.freq * 32).toFixed(1)}MHz ${S.tuned > 0.7 ? '♪ ' + SND.STATIONS[nearestStation()].name : '…ザー'}`);
  if (S.battery === 'hand') parts.push('電池を持っている → 時計へ');
  $('status').textContent = parts.join('  /  ');
}
function nearestStation() {
  let b = 0; SND.STATION_POS.forEach((p, i) => { if (Math.abs(S.freq - p) < Math.abs(S.freq - SND.STATION_POS[b])) b = i; }); return b;
}

// ---------------------------------------------------------------- 1. ランプ
onTap('lamp', () => {
  S.lamp = !S.lamp;
  body.classList.toggle('lamp', S.lamp);
  SND.sfx.switchClick(S.lamp);
  if (S.lamp) { replay(body, 'flicker'); discover('lamp'); checkSteamChain(); }
});
body.addEventListener('animationend', e => { if (e.target === $('glow')) body.classList.remove('flicker'); });

// ---------------------------------------------------------------- 2/3. ラジオ（選局＋掃除）
const RB = { x: 820, y: 515, w: 275, h: 275 };
const RADIO_POLY = [[830, 605], [1015, 525], [1083, 560], [1090, 705], [905, 785], [830, 745]];
const FRONT_POLY = [[895, 635], [1083, 560], [1090, 710], [905, 785]];
const dirtCv = $('dirt'), dctx = dirtCv.getContext('2d', { willReadFrequently: true });
placeBox(dirtCv, RB.x, RB.y, RB.w, RB.h);
dirtCv.width = RB.w; dirtCv.height = RB.h;
let dirtTotal = 1;

function polyPath(ctx, poly, ox, oy) {
  ctx.beginPath(); poly.forEach(([x, y], i) => i ? ctx.lineTo(x - ox, y - oy) : ctx.moveTo(x - ox, y - oy)); ctx.closePath();
}
function inPoly([px, py], poly) {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if ((yi > py) !== (yj > py) && px < (xj - xi) * (py - yi) / (yj - yi) + xi) c = !c;
  }
  return c;
}
function drawDirt() {
  dctx.save(); polyPath(dctx, RADIO_POLY, RB.x, RB.y); dctx.clip();
  dctx.fillStyle = 'rgba(150,138,110,0.22)'; dctx.fillRect(0, 0, RB.w, RB.h);
  let seed = 7; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let y = 0; y < RB.h; y += 6) for (let x = 0; x < RB.w; x += 6) {
    const r = rnd();
    if (r < 0.16) dctx.fillStyle = `rgba(190,180,155,${0.2 + rnd() * 0.3})`;
    else if (r < 0.24) dctx.fillStyle = `rgba(45,32,20,${0.25 + rnd() * 0.3})`;
    else continue;
    dctx.fillRect(x, y, 6, 6);
  }
  dctx.strokeStyle = 'rgba(230,225,210,0.45)'; dctx.lineWidth = 1.5; // 蜘蛛の巣
  for (let i = 0; i < 5; i++) { dctx.beginPath(); dctx.moveTo(12, 92); dctx.lineTo(12 + 60 * Math.cos(i * 0.3 - 1.2), 92 + 60 * Math.sin(i * 0.3 - 1.2)); dctx.stroke(); }
  dctx.restore();
  dirtTotal = countDirt() || 1;
}
function countDirt() {
  const a = dctx.getImageData(0, 0, RB.w, RB.h).data; let n = 0;
  for (let i = 3; i < a.length; i += 16) if (a[i] > 25) n++;
  return n;
}
drawDirt();

const needle = $('needle');
function updateRadio() {
  const r = SND.setRadio(S.radioPower, S.freq, S.dirt);
  S.tuned = r.tuned;
  body.classList.toggle('radioOn', S.radioPower);
  const x = 1000 + S.freq * 62, y1 = 600 - 0.42 * (x - 1000);
  needle.setAttribute('x1', x); needle.setAttribute('x2', x);
  needle.setAttribute('y1', y1); needle.setAttribute('y2', y1 + 40);
  if (S.radioPower) {
    discover('radioNoise');
    if (r.tuned > 0.7) {
      discover('station'); S.stations.add(r.station);
      if (S.stations.size === 3) discover('allStations');
      if (S.clean) discover('cClear');
    }
  }
  updateMusicLinks(); setStatus();
}

function toImg(e) {
  const b = stage.getBoundingClientRect();
  return [(e.clientX - b.left) / b.width * IW, (e.clientY - b.top) / b.height * IH];
}
let drag = null, moveCount = 0;
const radioHS = HS.radio;
radioHS.addEventListener('pointerdown', e => {
  try { radioHS.setPointerCapture(e.pointerId); } catch { /* 合成イベント等 */ }
  const p = toImg(e);
  drag = { lx: e.clientX, ly: e.clientY, lt: performance.now(), lp: p, moved: 0, tune: inPoly(p, FRONT_POLY), dir: 0, revs: 0 };
});
radioHS.addEventListener('pointermove', e => {
  if (!drag) return;
  const now = performance.now(), dx = e.clientX - drag.lx, dy = e.clientY - drag.ly;
  const dist = Math.hypot(dx, dy), dt = Math.max(8, now - drag.lt);
  const sw = stage.getBoundingClientRect().width;
  const speed = (dist / sw) / (dt / 1000); // ステージ幅/秒
  drag.moved += dist;
  const p = toImg(e);

  // こすり: 汚れを少しずつ消す + 摩擦音
  if (!S.clean) {
    dctx.save(); dctx.globalCompositeOperation = 'destination-out';
    dctx.strokeStyle = 'rgba(0,0,0,0.28)'; dctx.lineWidth = 36; dctx.lineCap = 'round';
    dctx.beginPath(); dctx.moveTo(drag.lp[0] - RB.x, drag.lp[1] - RB.y); dctx.lineTo(p[0] - RB.x, p[1] - RB.y); dctx.stroke();
    dctx.restore();
    if (++moveCount % 8 === 0) {
      S.dirt = countDirt() / dirtTotal;
      if (S.dirt < 0.1) cleanDone();
      else SND.setRadio(S.radioPower, S.freq, S.dirt);
    }
  }
  SND.setScrub(drag.tune && speed < 0.6 ? speed * 0.3 : speed);
  if (Math.abs(dx) > 1.5) {
    const sgn = Math.sign(dx);
    if (drag.dir && sgn !== drag.dir) { drag.revs++; if (drag.revs >= 4) discover('scrub'); }
    drag.dir = sgn;
  }
  // 選局（前面パネルから始めたドラッグのみ）
  if (drag.tune && drag.moved > 4) {
    S.freq = Math.min(1, Math.max(0, S.freq + dx / (sw * 0.15)));
    if (!S.radioPower) S.radioPower = true;
    updateRadio();
  }
  drag.lx = e.clientX; drag.ly = e.clientY; drag.lt = now; drag.lp = p;
});
function endDrag() {
  if (!drag) return;
  SND.setScrub(0);
  if (drag.moved < 6) {
    if (drag.tune) { S.radioPower = !S.radioPower; SND.sfx.switchClick(S.radioPower); updateRadio(); }
    else SND.sfx.knock();
  }
  drag = null;
}
radioHS.addEventListener('pointerup', endDrag);
radioHS.addEventListener('pointercancel', endDrag);
radioHS.addEventListener('keydown', e => {
  if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
    S.freq = Math.min(1, Math.max(0, S.freq + (e.key === 'ArrowRight' ? 0.01 : -0.01)));
    S.radioPower = true; updateRadio(); e.preventDefault();
  } else if (e.key === 'Enter' || e.key === ' ') {
    S.radioPower = !S.radioPower; SND.sfx.switchClick(S.radioPower); updateRadio(); e.preventDefault();
  }
});
function cleanDone() {
  S.clean = true; S.dirt = 0;
  dirtCv.style.opacity = 0;
  SND.sfx.sparkle(); discover('clean');
  const g = $('sparkles');
  [[880, 590], [1040, 560], [960, 700], [1070, 660], [860, 700]].forEach(([x, y], i) => {
    const s = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    s.setAttribute('d', `M${x} ${y - 18}v12M${x} ${y + 6}v12M${x - 18} ${y}h12M${x + 6} ${y}h12`);
    s.setAttribute('stroke', '#fff6c8'); s.setAttribute('stroke-width', '5');
    s.setAttribute('class', 'spark'); s.style.transformOrigin = `${x}px ${y}px`; s.style.animationDelay = (i * 0.12) + 's';
    g.appendChild(s);
  });
  updateRadio();
}
updateRadio();

// ---------------------------------------------------------------- 4. レコード
onTap('record', () => {
  S.record = !S.record;
  body.classList.toggle('recordOn', S.record);
  if (S.record) { SND.sfx.needle(); discover('record'); } else SND.sfx.windDown();
  SND.setRecord(S.record);
  updateMusicLinks();
});

// ---------------------------------------------------------------- 5. 引き出し
const drawerG = $('drawerG');
const TL = [1462, 465], TR = [1588, 518], BR = [1588, 560], BL = [1462, 510];
function drawDrawer(d) {
  if (d < 1) { drawerG.innerHTML = ''; return; }
  const o = [-d, d * 0.45];
  const add = (p) => [p[0] + o[0], p[1] + o[1]];
  const pts = arr => arr.map(p => p.join(',')).join(' ');
  const fTL = add(TL), fTR = add(TR), fBR = add(BR), fBL = add(BL);
  const lerp = (a, b, k) => [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k];
  let items = '';
  if (d > 60) {
    // 中身（引き出しの内側の帯に配置）
    const at = (u, v) => { const top = lerp(TL, TR, u), front = lerp(fTL, fTR, u); return lerp(top, front, v); };
    if (S.battery === 'drawer') {
      const [bx, by] = at(0.12, 0.5);
      items += `<g transform="translate(${bx},${by}) rotate(24)"><rect x="-24" y="-9" width="40" height="18" fill="#2f7a3a"/><rect x="-24" y="-9" width="40" height="5" fill="#57b062"/><rect x="16" y="-9" width="8" height="18" fill="#d8c27a"/><rect x="24" y="-4" width="4" height="8" fill="#e9e2c8"/></g>`;
    }
    const [kx, ky] = at(0.5, 0.55);
    items += `<g transform="translate(${kx},${ky}) rotate(24)"><rect x="-18" y="-8" width="14" height="14" fill="none" stroke="#e0b44c" stroke-width="5"/><rect x="-4" y="-3" width="26" height="5" fill="#e0b44c"/><rect x="14" y="2" width="4" height="6" fill="#e0b44c"/></g>`;
    const [lx, ly] = at(0.8, 0.45);
    items += `<g transform="translate(${lx},${ly}) rotate(24)"><rect x="-22" y="-12" width="40" height="24" fill="#efe4c8"/><path d="M-22 -12 L-2 2 L18 -12" fill="none" stroke="#b9a37c" stroke-width="3"/></g>`;
  }
  drawerG.innerHTML =
    `<g shape-rendering="crispEdges">` +
    `<polygon points="${pts([TL, TR, BR, BL])}" fill="#140a05"/>` +
    `<polygon points="${pts([TL, TR, fTR, fTL])}" fill="#4b2d16" stroke="#2a170a" stroke-width="3"/>` +
    items +
    `<polygon points="${pts([TR, BR, fBR, fTR])}" fill="#5e3818"/>` +
    `<polygon points="${pts([fTL, fTR, fBR, fBL])}" fill="#9a6532" stroke="#3a2210" stroke-width="4"/>` +
    `<line x1="${fTL[0] + 4}" y1="${fTL[1] + 5}" x2="${fTR[0] - 4}" y2="${fTR[1] + 3}" stroke="#c48a4c" stroke-width="3"/>` +
    `<polygon points="${pts([add([1512, 500]), add([1538, 511]), add([1538, 519]), add([1512, 508])])}" fill="#e2bb62" stroke="#6b4a1a" stroke-width="2"/>` +
    `</g>`;
}
let drawerAnim = null;
function animateDrawer(to) {
  cancelAnimationFrame(drawerAnim);
  const from = S.drawerD, t0 = performance.now(), dur = 320;
  const step = now => {
    const k = Math.min(1, (now - t0) / dur), e = 1 - Math.pow(1 - k, 3);
    S.drawerD = from + (to - from) * e; drawDrawer(S.drawerD);
    if (k < 1) drawerAnim = requestAnimationFrame(step);
  };
  drawerAnim = requestAnimationFrame(step);
}
onTap('drawer', () => {
  S.drawerOpen = !S.drawerOpen;
  SND.sfx.drawer(S.drawerOpen);
  animateDrawer(S.drawerOpen ? 92 : 0);
  HS.battery.hidden = !(S.drawerOpen && S.battery === 'drawer');
  if (S.drawerOpen) discover('drawer');
});
onTap('battery', () => {
  S.battery = 'hand'; body.classList.add('holding');
  HS.battery.hidden = true; drawDrawer(S.drawerD);
  SND.sfx.pickup(); discover('battery'); setStatus();
});

// ---------------------------------------------------------------- 6. コーヒー
function checkSteamChain() { if (S.lamp && body.classList.contains('steam')) discover('cSteam'); }
onTap('coffee', () => {
  body.classList.add('steam');
  clearTimeout(S.steamTimer);
  S.steamTimer = setTimeout(() => body.classList.remove('steam'), 8000);
  SND.sfx.clink(); SND.sfx.steam();
  discover('coffee'); checkSteamChain();
});

// ---------------------------------------------------------------- 時計（電池の連鎖・音楽の連鎖）
const hand = document.querySelector('#clockHand line');
onTap('clock', () => {
  const c = $('clock');
  if (S.battery === 'hand') {
    S.battery = 'clock'; body.classList.remove('holding'); body.classList.add('clockRun');
    SND.setClock(true); SND.sfx.chime(); discover('cBattery'); discover('clock');
  } else if (S.battery === 'clock') {
    SND.sfx.chime(); discover('clock');
  } else {
    SND.sfx.dullClick(); discover('clock');
    toast('…止まっている。電池が切れているみたい');
  }
  replay(c, 'wobble'); setStatus();
});
(function tickHand() {
  if (S.battery === 'clock') hand.setAttribute('transform', `rotate(${(Math.floor(Date.now() / 1000) % 60) * 6} 1190 572)`);
  requestAnimationFrame(tickHand);
})();

function updateMusicLinks() {
  const music = (S.radioPower && S.tuned > 0.6) || S.record;
  $('clock').classList.toggle('dance', music);
  $('plant').classList.toggle('groove', music);
  $('plantShadow').classList.toggle('groove', music);
  if (music) discover('cDance');
}

// ---------------------------------------------------------------- 本・植物・メモ
onTap('books', () => { replay($('book'), 'hop'); SND.sfx.thump(); SND.sfx.pages(); discover('books'); });
onTap('plant', () => {
  replay($('plant'), 'rustle'); replay($('plantShadow'), 'rustle');
  SND.sfx.rustle(); discover('plant');
  if (S.lamp) discover('cShadow');
});
const scribG = $('scribbles');
onTap('note', () => {
  if (S.scribbles >= 4) { scribG.innerHTML = ''; S.scribbles = 0; SND.sfx.pages(); return; }
  const k = S.scribbles++;
  // メモ帳の罫線方向 u と行送り w（元画像座標）
  const u = [1, 0.5], w = [9, -10];
  let x = 1398 + w[0] * k, y = 832 + w[1] * k + 16;
  let d = `M${x} ${y}`;
  for (let i = 1; i <= 8; i++) {
    const j = (Math.random() - 0.5) * 7;
    d += ` L${x + u[0] * 9 * i} ${y + u[1] * 9 * i + j}`;
  }
  const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  p.setAttribute('d', d); p.setAttribute('class', 'scrib');
  scribG.appendChild(p);
  SND.sfx.scribble(); discover('note');
});

// ---------------------------------------------------------------- HUD
$('hintBtn').addEventListener('click', () => {
  const on = body.classList.toggle('showHints'); $('hintBtn').setAttribute('aria-pressed', on);
});
$('listBtn').addEventListener('click', () => {
  const l = $('list'); l.hidden = !l.hidden; if (!l.hidden) renderList();
  $('listBtn').setAttribute('aria-pressed', !l.hidden);
});
$('resetBtn').addEventListener('click', () => {
  if (confirm('見つけた反応の記録を消して最初からにしますか？')) {
    try { localStorage.removeItem(STORE); } catch { /* ignore */ }
    location.reload();
  }
});
if (new URLSearchParams(location.search).has('hints')) body.classList.add('showHints');

// スマホ縦: 最初は机の中央を表示
function centerView() {
  const v = $('viewport');
  v.scrollLeft = (stage.offsetWidth - v.clientWidth) / 2;
}
window.addEventListener('resize', centerView);
centerView();
