// Pixel Workbench — いじれる机（試作）
// 座標: ホットスポットは画面(ステージ)に対する % 。エフェクトは元画像 2688x1512 px 座標。
'use strict';

const IW = 2688, IH = 1512;
const $ = id => document.getElementById(id);
const body = document.body, stage = $('stage');
const SVGNS = 'http://www.w3.org/2000/svg';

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
  ['watch', '懐中時計の蓋を開けた'],
  ['cBattery', '電池で時計が動き出した', true],
  ['cDance', '音楽で時計が踊る', true],
  ['cShadow', 'ランプの光で影も揺れる', true],
  ['cSteam', '灯りに湯気が浮かぶ', true],
  ['cClear', '掃除したラジオは音が澄む', true],
  ['cKey', '鍵で本の秘密のページが開いた', true],
  ['cLetter', '手紙に返事を書いた', true],
  ['cSugar', '砂糖を溶かすと湯気が甘く変わる', true],
  ['cWatch', '置き時計と懐中時計の時刻がそろった', true],
];
// キッチン・玄関（rooms.js で実装）。部屋をまたぐ連鎖は「その連鎖が完成する部屋」に数える
const REACTIONS_KITCHEN = [
  ['kLight', '台所の明かりが灯った'],
  ['kWindow', '窓から夜風'],
  ['kFridge', '冷蔵庫を開けた'],
  ['kSink', '蛇口から水'],
  ['kStove', 'コンロに火がついた'],
  ['kShelf', '棚の器がカチャカチャ'],
  ['kRice', '炊飯器を開けた'],
  ['kTeapot', '急須のふたがカタッ'],
  ['kBoil', 'やかんがピーッ'],
  ['cTea', 'お茶を淹れた（水→火→急須→湯呑み）', true],
  ['cOnigiri', '夜食のおにぎり（茶碗→ごはん→梅干し）', true],
];
const REACTIONS_GENKAN = [
  ['gLight', '玄関灯が灯った'],
  ['gDoor', '引き戸がガタガタ'],
  ['gShoebox', '下駄箱を開けた'],
  ['gUmbrella', '傘からしずく'],
  ['gKeys', '鍵がちゃりん'],
  ['gClock', '壁時計をつついた'],
  ['gSlippers', 'スリッパを揃えた'],
  ['gPlant', '観葉植物がゆらり'],
  ['cWelcome', 'おかえりの支度（スリッパ→灯り→足音）', true],
  ['cWallClock', '机の電池で壁時計が動き出した', true],
];
const ROOMS = {
  desk: { name: '机', list: REACTIONS },
  kitchen: { name: 'キッチン', list: REACTIONS_KITCHEN },
  genkan: { name: '玄関', list: REACTIONS_GENKAN },
};
const ALL_REACTIONS = [...REACTIONS, ...REACTIONS_KITCHEN, ...REACTIONS_GENKAN];
const LABEL = Object.fromEntries(ALL_REACTIONS.map(r => [r[0], r]));
const STORE = 'pixel-workbench-found-v1';
let found;
try { found = new Set(JSON.parse(localStorage.getItem(STORE) || '[]')); } catch { found = new Set(); }
$('nTotal').textContent = ALL_REACTIONS.length;

let toastTimer;
function discover(key) {
  if (found.has(key) || !LABEL[key]) return;
  found.add(key);
  try { localStorage.setItem(STORE, JSON.stringify([...found])); } catch { /* private mode */ }
  updateCounter();
  const [, label, chain] = LABEL[key];
  toast(`${chain ? '連鎖！ ' : '✦ '}${label}  (${countFound()}/${ALL_REACTIONS.length})`, chain);
}
function toast(msg, chain = false, ms = 2600) {
  const t = $('toast');
  t.textContent = msg; t.classList.toggle('chain', !!chain); t.classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), ms);
}
const countIn = list => list.filter(r => found.has(r[0])).length;
const countFound = () => countIn(ALL_REACTIONS);
function updateCounter() {
  $('nFound').textContent = countFound();
  // 部屋タブに部屋別の数
  document.querySelectorAll('#rooms button').forEach(b => {
    const r = ROOMS[b.dataset.room];
    b.querySelector('small').textContent = `${countIn(r.list)}/${r.list.length}`;
  });
  if (!$('list').hidden) renderList();
}
function renderList() {
  $('list').innerHTML = Object.values(ROOMS).map(r =>
    `<div class="lh">${r.name} ${countIn(r.list)}/${r.list.length}</div>` +
    r.list.map(([k, label, chain]) =>
      found.has(k) ? `<div>✓ ${chain ? '[連鎖] ' : ''}${label}</div>` : `<div class="no">・ ${chain ? '[連鎖] ' : ''}？？？</div>`).join('')).join('');
}
updateCounter();

// ---------------------------------------------------------------- 状態
const S = {
  lamp: false,
  radioPower: false, freq: 0.04, dirt: 1, clean: false, stations: new Set(), tuned: 0,
  record: false,
  drawerOpen: false, drawerD: 0,
  // 引き出しの道具: 'drawer' | 'hand' | 使用先
  where: { battery: 'drawer', key: 'drawer', letter: 'drawer', sugar: 'drawer' },
  held: null,
  steamTimer: null, sugarIn: 0, stir: 0, sweetTimer: null,
  bookOpen: false,
  scribbles: 0, reply: false,
  room: 'desk',
  want: null, // 電池を待っている時計（'desk' / 'wall'）。もう一方の動いている時計をタップすると電池を外せる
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
// 元絵に焼き込まれた湯気の範囲（カップの上）。消すための簡易プレートを作る
const STEAM_BOX = [1478, 628, 70, 86];
const toCanvas = (im, w, h) => { const k = document.createElement('canvas'); k.width = w; k.height = h; k.getContext('2d').putImageData(im, 0, 0); return k; };
async function makeCutouts() {
  const img = $('bg');
  try { await img.decode(); } catch { return; }
  const cv = document.createElement('canvas'); cv.width = IW; cv.height = IH;
  const c = cv.getContext('2d', { willReadFrequently: true });
  c.drawImage(img, 0, 0, IW, IH);
  try { c.getImageData(0, 0, 1, 1); } catch { return; } // tainted canvas (file://)
  for (const [id, def] of Object.entries(CUTS)) {
    const [x0, y0, w, h] = def.box;
    const src = c.getImageData(x0, y0, w, h);
    const d = src.data;
    let m = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      m[y * w + x] = def.mask(d[i], d[i + 1], d[i + 2], x + x0, y + y0) ? 1 : 0;
    }
    m = dilate(m, w, h, def.dilate);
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
    const plateCv = toCanvas(plate, w, h); plateCv.className = 'plate';
    placeBox(plateCv, x0, y0, w, h);
    const sprURL = toCanvas(spr, w, h).toDataURL();
    const targets = id === 'plant' ? [$('plant'), $('plantShadow')] : [$(id)];
    targets[0].before(plateCv);
    for (const el of targets) Object.assign(el.style, { backgroundImage: `url(${sprURL})`, backgroundSize: '100% 100%', backgroundPosition: '0 0' });
  }
  $('plantShadow').before($('plant').previousElementSibling); // plate を影より下へ
  makeSteamPlate(c);
}
function dilate(m, w, h, times) {
  for (let k = 0; k < times; k++) {
    const n = m.slice();
    for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      if (!m[i] && (m[i - 1] || m[i + 1] || m[i - w] || m[i + w])) n[i] = 1;
    }
    m = n;
  }
  return m;
}
// 焼き込み湯気（彩度が低く明るい画素）を左右の画素の補間で塗りつぶす
function makeSteamPlate(c) {
  const [x0, y0, w, h] = STEAM_BOX;
  const src = c.getImageData(x0, y0, w, h), d = src.data;
  let m = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) {
    const r = d[i * 4], g = d[i * 4 + 1], b = d[i * 4 + 2];
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
    m[i] = (mx > 100 && (mx - mn) < mx * 0.5) ? 1 : 0;
  }
  m = dilate(m, w, h, 3);
  const out = new ImageData(new Uint8ClampedArray(d), w, h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (!m[y * w + x]) continue;
      let l = x, r = x;
      while (l > 0 && m[y * w + l]) l--;
      while (r < w - 1 && m[y * w + r]) r++;
      const k = (x - l) / Math.max(1, r - l), pl = (y * w + l) * 4, pr = (y * w + r) * 4, p = (y * w + x) * 4;
      for (let ch = 0; ch < 3; ch++) out.data[p + ch] = d[pl + ch] * (1 - k) + d[pr + ch] * k;
    }
  }
  const cv = toCanvas(out, w, h); cv.className = 'plate steamPlate';
  placeBox(cv, x0, y0, w, h);
  $('fx').before(cv);
}
makeCutouts();

function replay(el, cls) { el.classList.remove(cls); void el.offsetWidth; el.classList.add(cls); }
['plant', 'plantShadow', 'clock', 'book'].forEach(id =>
  $(id).addEventListener('animationend', e => e.target.classList.remove('rustle', 'wobble', 'hop')));

// ---------------------------------------------------------------- ホットスポット（%）
// [id, left, top, width, height, ラベル, 種類]
// 後ろの行ほど上に重なる（ダイヤル > ラジオ筐体、本 > 植物、メモ > レコード、引き出しの中身 > 引き出し）
const HOTSPOTS = [
  ['radio', 30.7, 34.3, 9.9, 17.8, 'ラジオの筐体（こすって掃除・タップでノック・キーボードは ← → で拭く）', 'drag'],
  ['dial', 36.46, 36.77, 4.17, 9.92, 'ラジオのダイヤル（横ドラッグで選局・タップで電源）', 'drag dial'],
  ['record', 36.3, 44.5, 13.4, 15.3, 'レコードプレーヤー'],
  ['clock', 41.6, 32.1, 4.5, 10.6, '置き時計'],
  ['lamp', 45.8, 20.7, 6.6, 17.9, 'デスクランプ'],
  ['drawer', 53.9, 26.8, 7.8, 17.9, '引き出し'],
  ['plant', 60.9, 31.1, 9.8, 11.6, '植物'],
  ['books', 58.8, 43.5, 6.4, 9.7, '本'],
  ['coffee', 54.2, 42.1, 4.5, 11.0, 'コーヒー（タップ・ぐるぐるドラッグでかき混ぜる）', 'drag'],
  ['note', 47.0, 52.9, 11.2, 10.6, 'メモ帳'],
  ['drawerItems', 51.0, 30.8, 8.1, 6.2, '引き出しの中身（電池・鍵・手紙・角砂糖）'],
];
const HS = {};
// 部屋ごとのホットスポットを作る（キッチン・玄関は rooms.js から 'k-' / 'g-' 接頭辞で呼ぶ）
function buildHotspots(layer, list) {
  for (const [id, l, t, w, h, label, kind] of list) {
    const d = document.createElement('div');
    d.className = 'hs' + (kind ? ' ' + kind : '');
    d.id = 'hs-' + id; d.title = label;
    d.setAttribute('role', 'button'); d.setAttribute('aria-label', label); d.tabIndex = 0;
    Object.assign(d.style, { left: l + '%', top: t + '%', width: w + '%', height: h + '%' });
    layer.appendChild(d); HS[id] = d;
  }
}
buildHotspots($('hotspots'), HOTSPOTS);
HS.drawerItems.hidden = true;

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
  $('status').textContent = parts.join('  /  ');
}
function nearestStation() {
  let b = 0; SND.STATION_POS.forEach((p, i) => { if (Math.abs(S.freq - p) < Math.abs(S.freq - SND.STATION_POS[b])) b = i; }); return b;
}

// ---------------------------------------------------------------- 1. ランプ
onTap('lamp', () => {
  S.lamp = !S.lamp;
  body.classList.toggle('lamp', S.lamp);
  SND.sfx.lamp(S.lamp);
  if (S.lamp) { replay(body, 'flicker'); discover('lamp'); checkSteamChain(); }
});
body.addEventListener('animationend', e => { if (e.target === $('glow')) body.classList.remove('flicker'); });

// ---------------------------------------------------------------- 2/3. ラジオ（ダイヤル＝選局、筐体＝掃除）
const RB = { x: 820, y: 515, w: 275, h: 275 };
const RADIO_POLY = [[830, 605], [1015, 525], [1083, 560], [1090, 705], [905, 785], [830, 745]];
// ダイヤル窓＋選局つまみ（元画像座標）。ここは汚れを描かない（筐体とは別の操作部だと見て分かるように）
const DIAL_POLY = [[990, 590], [1072, 556], [1078, 690], [996, 724]];
const dirtCv = $('dirt'), dctx = dirtCv.getContext('2d', { willReadFrequently: true });
placeBox(dirtCv, RB.x, RB.y, RB.w, RB.h);
dirtCv.width = RB.w; dirtCv.height = RB.h;
let dirtTotal = 1;

function polyPath(ctx, poly, ox, oy) {
  ctx.beginPath(); poly.forEach(([x, y], i) => i ? ctx.lineTo(x - ox, y - oy) : ctx.moveTo(x - ox, y - oy)); ctx.closePath();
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
  dctx.save(); dctx.globalCompositeOperation = 'destination-out';
  polyPath(dctx, DIAL_POLY, RB.x, RB.y); dctx.fill(); dctx.restore();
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
function toggleRadio() { S.radioPower = !S.radioPower; SND.sfx.switchClick(S.radioPower); updateRadio(); }

function toImg(e) {
  const b = stage.getBoundingClientRect();
  return [(e.clientX - b.left) / b.width * IW, (e.clientY - b.top) / b.height * IH];
}
// ドラッグ共通: pointer capture し、移動量 6px 未満で離したら「タップ」
function dragZone(el, { start, move, end, tap }) {
  let g = null;
  el.addEventListener('pointerdown', e => {
    if (e.button > 0) return;
    try { el.setPointerCapture(e.pointerId); } catch { /* 合成イベント等 */ }
    g = { lx: e.clientX, ly: e.clientY, lt: performance.now(), lp: toImg(e), moved: 0 };
    start && start(g, e);
  });
  el.addEventListener('pointermove', e => {
    if (!g) return;
    const now = performance.now(), dx = e.clientX - g.lx, dy = e.clientY - g.ly;
    const dist = Math.hypot(dx, dy), dt = Math.max(8, now - g.lt);
    const sw = stage.getBoundingClientRect().width;
    g.moved += dist;
    const p = toImg(e);
    move(g, { dx, dy, dist, speed: (dist / sw) / (dt / 1000), sw, p });
    g.lx = e.clientX; g.ly = e.clientY; g.lt = now; g.lp = p;
  });
  const fin = () => {
    if (!g) return;
    const was = g; g = null;
    end && end(was);
    if (was.moved < 6) tap();
  };
  el.addEventListener('pointerup', fin);
  el.addEventListener('pointercancel', fin);
}

// 筐体: こすると汚れが落ちる（選局はしない）
let moveCount = 0;
function scrubStroke(a, b) {
  if (S.clean) return;
  dctx.save(); dctx.globalCompositeOperation = 'destination-out';
  dctx.strokeStyle = 'rgba(0,0,0,0.28)'; dctx.lineWidth = 36; dctx.lineCap = 'round';
  dctx.beginPath(); dctx.moveTo(a[0] - RB.x, a[1] - RB.y); dctx.lineTo(b[0] - RB.x, b[1] - RB.y); dctx.stroke();
  dctx.restore();
  if (++moveCount % 8 === 0) {
    S.dirt = countDirt() / dirtTotal;
    if (S.dirt < 0.1) cleanDone();
    else SND.setRadio(S.radioPower, S.freq, S.dirt);
  }
}
function scrubReverse(g, sgn) {
  if (g.dir && sgn !== g.dir) { g.revs = (g.revs || 0) + 1; if (g.revs >= 4) discover('scrub'); }
  g.dir = sgn;
}
dragZone(HS.radio, {
  move(g, { dx, speed, p }) {
    scrubStroke(g.lp, p);
    SND.setScrub(speed);
    if (Math.abs(dx) > 1.5) scrubReverse(g, Math.sign(dx));
  },
  end() { SND.setScrub(0); },
  tap() { SND.sfx.knock(); },
});
// キーボード: ← → で筐体を一往復ずつ拭く
const kbScrub = { row: 0 };
HS.radio.addEventListener('keydown', e => {
  if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
    e.preventDefault();
    const y = 545 + (kbScrub.row++ * 29) % 230, sgn = e.key === 'ArrowRight' ? 1 : -1;
    const a = [sgn > 0 ? 830 : 1090, y], b = [sgn > 0 ? 1090 : 830, y - 60];
    for (let k = 0; k < 8; k++) scrubStroke(a, b);
    scrubReverse(kbScrub, sgn);
    SND.setScrub(0.8); clearTimeout(kbScrub.t); kbScrub.t = setTimeout(() => SND.setScrub(0), 160);
  } else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); SND.sfx.knock(); }
});

// ダイヤル: 横ドラッグで選局、タップで電源（掃除はしない）
dragZone(HS.dial, {
  move(g, { dx, sw }) {
    if (g.moved <= 4) return;
    S.freq = Math.min(1, Math.max(0, S.freq + dx / (sw * 0.15)));
    if (!S.radioPower) { S.radioPower = true; SND.sfx.switchClick(true); }
    updateRadio();
  },
  tap: toggleRadio,
});
HS.dial.addEventListener('keydown', e => {
  if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
    S.freq = Math.min(1, Math.max(0, S.freq + (e.key === 'ArrowRight' ? 0.01 : -0.01)));
    S.radioPower = true; updateRadio(); e.preventDefault();
  } else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggleRadio(); }
});
function cleanDone() {
  S.clean = true; S.dirt = 0;
  dirtCv.style.opacity = 0;
  SND.sfx.sparkle(); discover('clean');
  sparkles([[880, 590], [1040, 560], [960, 700], [1070, 660], [860, 700]]);
  updateRadio();
}
function sparkles(pts) {
  const g = $('sparkles');
  pts.forEach(([x, y], i) => {
    const s = document.createElementNS(SVGNS, 'path');
    s.setAttribute('d', `M${x} ${y - 18}v12M${x} ${y + 6}v12M${x - 18} ${y}h12M${x + 6} ${y}h12`);
    s.setAttribute('stroke', '#fff6c8'); s.setAttribute('stroke-width', '5');
    s.setAttribute('class', 'spark'); s.style.transformOrigin = `${x}px ${y}px`; s.style.animationDelay = (i * 0.12) + 's';
    s.addEventListener('animationend', () => s.remove());
    g.appendChild(s);
  });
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

// ---------------------------------------------------------------- 5. 引き出しと道具
// 道具の絵（ローカル座標、中心 0,0）。引き出しの中と HUD のアイコンで共用
const ITEM = {
  battery: { name: '電池', svg: `<rect x="-24" y="-9" width="40" height="18" fill="#2f7a3a"/><rect x="-24" y="-9" width="40" height="5" fill="#57b062"/><rect x="16" y="-9" width="8" height="18" fill="#d8c27a"/><rect x="24" y="-4" width="4" height="8" fill="#e9e2c8"/>`,
    pick: '電池を手に取った', hint: () => S.room === 'genkan' ? '電池 → 壁時計へ' : '電池 → 時計へ', target: 'clock' },
  key: { name: '小さな鍵', svg: `<rect x="-18" y="-8" width="14" height="14" fill="none" stroke="#e0b44c" stroke-width="5"/><rect x="-4" y="-3" width="26" height="5" fill="#e0b44c"/><rect x="14" y="2" width="4" height="6" fill="#e0b44c"/><rect x="6" y="2" width="4" height="4" fill="#e0b44c"/>`,
    pick: '小さな真鍮の鍵。どこかに小さな鍵穴があったような…', hint: '鍵 → 鍵穴のあるものへ', target: 'books' },
  letter: { name: '手紙', svg: `<rect x="-20" y="-12" width="38" height="24" fill="#efe4c8"/><rect x="-20" y="-12" width="38" height="24" fill="none" stroke="#b9a37c" stroke-width="2"/><path d="M-20 -12 L-1 2 L18 -12" fill="none" stroke="#b9a37c" stroke-width="3"/><rect x="-3" y="-1" width="6" height="6" fill="#b3262a"/>`,
    pick: '手紙「この机を使うあなたへ。返事をもらえたら嬉しい」', hint: '手紙 → 返事を書けそうな所へ', target: 'note' },
  sugar: { name: '角砂糖', svg: `<rect x="-20" y="-6" width="34" height="18" fill="#3f6fa8"/><rect x="-20" y="-6" width="34" height="5" fill="#6d9ad0"/><rect x="-16" y="-14" width="10" height="10" fill="#fbf7ee"/><rect x="-16" y="-14" width="10" height="3" fill="#ffffff"/><rect x="-4" y="-13" width="10" height="10" fill="#f1ebdd"/><rect x="2" y="-1" width="8" height="4" fill="#fbf7ee"/>`,
    pick: '角砂糖をひとつつまんだ', hint: '角砂糖 → 飲みものへ', target: 'coffee' },
};
const ITEM_ORDER = ['battery', 'key', 'letter', 'sugar'];
const ITEM_U = { battery: 0.13, key: 0.38, letter: 0.62, sugar: 0.87 };
const inDrawer = k => k === 'sugar' ? S.held !== 'sugar' : S.where[k] === 'drawer';
const iconSVG = k => `<svg viewBox="-30 -18 60 36" aria-hidden="true"><g shape-rendering="crispEdges">${ITEM[k].svg}</g></svg>`;

const drawerG = $('drawerG');
const TL = [1462, 465], TR = [1588, 518], BR = [1588, 560], BL = [1462, 510];
const DRAWER_OPEN = 92, DOFF = [-1, 0.45];
const lerp = (a, b, k) => [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k];
function drawDrawer(d) {
  if (d < 1) { drawerG.innerHTML = ''; return; }
  const o = [DOFF[0] * d, DOFF[1] * d];
  const add = (p) => [p[0] + o[0], p[1] + o[1]];
  const pts = arr => arr.map(p => p.join(',')).join(' ');
  const fTL = add(TL), fTR = add(TR), fBR = add(BR), fBL = add(BL);
  let items = '';
  if (d > 60) {
    // 中身（引き出しの内側の帯に配置）
    const at = (u, v) => lerp(lerp(TL, TR, u), lerp(fTL, fTR, u), v);
    for (const k of ITEM_ORDER) {
      if (!inDrawer(k)) continue;
      const [x, y] = at(ITEM_U[k], 0.5);
      items += `<g transform="translate(${x},${y}) rotate(24) scale(.85)">${ITEM[k].svg}</g>`;
    }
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
function refreshItems() {
  drawDrawer(S.drawerD);
  const avail = ITEM_ORDER.filter(inDrawer);
  HS.drawerItems.hidden = !(S.drawerOpen && avail.length);
  // 引き出しの中（タッチでも押しやすい大きさの一覧）
  const tray = $('tray');
  tray.hidden = !S.drawerOpen;
  body.classList.toggle('trayOpen', S.drawerOpen);
  $('trayItems').innerHTML = avail.length
    ? avail.map(k => `<button type="button" data-item="${k}">${iconSVG(k)}<span>${ITEM[k].name}</span></button>`).join('')
    : '<span class="empty">（からっぽ）</span>';
  // 手に持っている道具
  const hand = $('hand');
  hand.hidden = !S.held;
  body.dataset.held = S.held || '';
  if (S.held) {
    const h = ITEM[S.held].hint;
    $('handIcon').innerHTML = iconSVG(S.held); $('handLabel').textContent = typeof h === 'function' ? h() : h;
  }
  refreshDrawerView();
  setStatus();
}
onTap('drawer', () => {
  S.drawerOpen = !S.drawerOpen;
  SND.sfx.drawer(S.drawerOpen);
  animateDrawer(S.drawerOpen ? DRAWER_OPEN : 0);
  if (S.drawerOpen) discover('drawer');
  refreshItems();
  if (S.drawerOpen) setTimeout(openDrawerView, 260); // 引き出しが開ききる頃にクローズアップ
});
function pickItem(k) {
  if (!inDrawer(k)) return;
  if (S.held) putBack(true);
  S.held = k;
  if (k !== 'sugar') S.where[k] = 'hand';
  k === 'letter' ? SND.sfx.paper() : SND.sfx.pickup();
  if (k === 'battery') discover('battery');
  toast(ITEM[k].pick, false, 3400);
  refreshItems();
  closeDrawerView(); // 手に取ったら机に戻って使い道を探す
}
function putBack(silent) {
  if (!S.held) return;
  // 台所の道具などは自分の置き場へ戻る（rooms.js が ITEM[k].putBack を定義）
  if (ITEM[S.held].putBack) { const k = S.held; S.held = null; ITEM[k].putBack(silent); refreshItems(); return; }
  if (S.held !== 'sugar') S.where[S.held] = 'drawer';
  S.held = null;
  if (!silent) { SND.sfx.drawer(false); toast('引き出しに戻した'); }
  refreshItems();
}
function useHeld() {
  const k = S.held;
  S.held = null;
  refreshItems();
  return k;
}
// 引き出しの中を直接タップ: 押した位置にいちばん近い道具を取る
HS.drawerItems.addEventListener('click', e => {
  const [px, py] = toImg(e);
  // p = TL + u*(TR-TL) + v*o を解いて u を得る
  const ax = TR[0] - TL[0], ay = TR[1] - TL[1], ox = DOFF[0] * DRAWER_OPEN, oy = DOFF[1] * DRAWER_OPEN;
  const det = ax * oy - ay * ox, qx = px - TL[0], qy = py - TL[1];
  const u = (qx * oy - qy * ox) / det;
  const avail = ITEM_ORDER.filter(inDrawer);
  if (!avail.length) return;
  avail.sort((a, b) => Math.abs(ITEM_U[a] - u) - Math.abs(ITEM_U[b] - u));
  pickItem(avail[0]);
});
HS.drawerItems.addEventListener('keydown', e => {
  if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); const a = ITEM_ORDER.filter(inDrawer); if (a.length) pickItem(a[0]); }
});
$('trayItems').addEventListener('click', e => { const b = e.target.closest('button[data-item]'); if (b) pickItem(b.dataset.item); });
$('handBack').addEventListener('click', () => putBack(false));

// ---------------------------------------------------------------- 5b. 引き出しのクローズアップ（assets/drawer.jpg）
// ホットスポットはクローズアップ画像に対する %。[left, top, width, height, ラベル]
const DV_SPOTS = {
  battery: [32.2, 26.9, 11.3, 14.5, '電池'],
  key: [45.4, 33.1, 15.7, 11.4, '鍵'],
  sugar: [63.3, 30.4, 8.0, 22.8, '砂糖の瓶（角砂糖）'],
  letter: [32.2, 44.6, 24.1, 24.4, '手紙'],
  watch: [56.9, 56.6, 13.6, 23.5, '懐中時計'],
};
const dv = $('drawerView'), dvSpots = $('dvSpots');
const DVS = {};
for (const [k, [l, t, w, h, label]] of Object.entries(DV_SPOTS)) {
  const b = document.createElement('button');
  b.type = 'button'; b.className = 'dvs'; b.dataset.k = k; b.setAttribute('aria-label', label); b.title = label;
  Object.assign(b.style, { left: l + '%', top: t + '%', width: w + '%', height: h + '%' });
  b.innerHTML = `<span class="dvTag">${label}</span>`;
  dvSpots.appendChild(b); DVS[k] = b;
}
// 文字盤の目盛り（円座標。SVG 側で縦 .79 につぶして楕円にしている）
$('watchTicks').innerHTML = Array.from({ length: 12 }, (_, i) => {
  const a = i * Math.PI / 6, r = 120, big = i % 3 === 0;
  return `<rect x="${Math.sin(a) * r - (big ? 6 : 4)}" y="${-Math.cos(a) * r - (big ? 9 : 5)}" width="${big ? 12 : 8}" height="${big ? 18 : 10}"/>`;
}).join('');

function refreshDrawerView() {
  for (const k of ITEM_ORDER) {
    const gone = !inDrawer(k);
    DVS[k].classList.toggle('gone', gone);
    DVS[k].disabled = gone;
    DVS[k].querySelector('.dvTag').textContent = !gone ? DV_SPOTS[k][4]
      : S.held === k ? '手に持っている' : '使った';
  }
}
let dvReturnFocus = null;
function openDrawerView() {
  if (!S.drawerOpen || !dv.hidden) return;
  dvReturnFocus = document.activeElement;
  refreshDrawerView();
  dv.hidden = false; body.classList.add('dvOpen');
  // スマホ縦: 画像は横スクロール。最初は道具が並ぶ中央へ
  const sc = $('dvScroll'), fr = $('dvFrame');
  sc.scrollLeft = fr.offsetWidth * 0.57 - sc.clientWidth / 2;
  if (dv.classList.contains('watchOn')) { drawWatch(); watchTimer = setInterval(drawWatch, 1000); }
  $('dvClose').focus({ preventScroll: true });
}
function closeDrawerView() {
  if (dv.hidden) return;
  dv.hidden = true; body.classList.remove('dvOpen');
  clearInterval(watchTimer);
  if (dvReturnFocus && dvReturnFocus.focus && document.contains(dvReturnFocus)) dvReturnFocus.focus({ preventScroll: true });
}
dvSpots.addEventListener('click', e => {
  const b = e.target.closest('.dvs');
  if (!b || b.disabled) return;
  if (b.dataset.k === 'watch') openWatch(); else pickItem(b.dataset.k);
});
$('dvClose').addEventListener('click', closeDrawerView);
// 外側（画像以外）をタップで閉じる
dv.addEventListener('click', e => { if (!e.target.closest('#dvFrame, #dvBar')) closeDrawerView(); });
document.addEventListener('keydown', e => { if (e.key === 'Escape' && !dv.hidden) { e.preventDefault(); closeDrawerView(); } });
// モーダル内でフォーカスを循環
dv.addEventListener('keydown', e => {
  if (e.key !== 'Tab') return;
  const f = [...dv.querySelectorAll('button:not([disabled])')];
  const i = f.indexOf(document.activeElement);
  if (e.shiftKey && i <= 0) { e.preventDefault(); f[f.length - 1].focus(); }
  else if (!e.shiftKey && i === f.length - 1) { e.preventDefault(); f[0].focus(); }
});
$('trayLook').addEventListener('click', openDrawerView);

// 懐中時計: タップで蓋が開く音、文字盤が今の時刻を指し、時刻を表示。もう一度タップで閉じる
let watchTimer = null;
function drawWatch() {
  const d = new Date(), s = d.getSeconds(), m = d.getMinutes() + s / 60, h = (d.getHours() % 12) + m / 60;
  $('wHour').setAttribute('transform', `rotate(${h * 30})`);
  $('wMin').setAttribute('transform', `rotate(${m * 6})`);
  $('wSec').setAttribute('transform', `rotate(${s * 6})`);
  const p = n => String(n).padStart(2, '0');
  $('watchTime').textContent = `${p(d.getHours())}:${p(d.getMinutes())}:${p(s)}`;
}
function openWatch() {
  if (dv.classList.toggle('watchOn')) {
    SND.sfx.watchOpen();
    drawWatch(); clearInterval(watchTimer); watchTimer = setInterval(drawWatch, 1000);
    S.watchSeen = true;
    discover('watch');
    if (S.where.battery === 'clock') discover('cWatch');
    else toast(`懐中時計は ${$('watchTime').textContent} を指している。机の置き時計は止まったまま…`, false, 3400);
  } else {
    SND.sfx.dullClick();
    clearInterval(watchTimer);
  }
}

// ---------------------------------------------------------------- 6. コーヒー（湯気・角砂糖・かき混ぜ）
const CUP = [1517, 735];
function checkSteamChain() { if (S.lamp && body.classList.contains('steam')) discover('cSteam'); }
function steamFor(ms) {
  body.classList.add('steam');
  clearTimeout(S.steamTimer);
  S.steamTimer = setTimeout(() => body.classList.remove('steam'), ms);
  checkSteamChain();
}
function coffeeTap() {
  if (S.held === 'sugar') { dropSugar(); return; }
  steamFor(body.classList.contains('sweet') ? 12000 : 8000);
  SND.sfx.clink(); SND.sfx.steam(body.classList.contains('sweet'));
  discover('coffee');
}
function dropSugar() {
  useHeld();
  S.sugarIn++; S.stir = 0;
  const cube = $('sugarCube'); replay(cube, 'drop');
  SND.sfx.plop();
  body.classList.add('sugared');
  toast('ぽちゃん。スプーンでかき混ぜてみよう（カップの上をぐるぐるドラッグ）', false, 3800);
}
let stirTimer, stirLastClink = 0;
function stirBy(dAng) {
  S.stir += Math.abs(dAng);
  body.classList.add('stirring');
  clearTimeout(stirTimer); stirTimer = setTimeout(() => body.classList.remove('stirring'), 500);
  if (S.stir - stirLastClink > Math.PI) { stirLastClink = S.stir; SND.sfx.spoon(); }
  if (S.sugarIn > 0 && S.stir > Math.PI * 4) {
    S.sugarIn = 0; S.stir = 0; stirLastClink = 0;
    body.classList.remove('sugared');
    body.classList.add('sweet');
    clearTimeout(S.sweetTimer); S.sweetTimer = setTimeout(() => body.classList.remove('sweet'), 14000);
    steamFor(14000);
    SND.sfx.steam(true);
    discover('coffee'); discover('cSugar');
  }
}
dragZone(HS.coffee, {
  start(g) { g.ang = Math.atan2(g.lp[1] - CUP[1], g.lp[0] - CUP[0]); },
  move(g, { p }) {
    if (Math.hypot(p[0] - CUP[0], p[1] - CUP[1]) < 6) return;
    const a = Math.atan2(p[1] - CUP[1], p[0] - CUP[0]);
    let d = a - g.ang; d = Math.atan2(Math.sin(d), Math.cos(d));
    g.ang = a;
    if (g.moved > 6) stirBy(d);
  },
  tap: coffeeTap,
});
HS.coffee.addEventListener('keydown', e => {
  if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); coffeeTap(); }
  else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); stirBy(Math.PI / 4); }
});

// ---------------------------------------------------------------- 時計（電池の連鎖・音楽の連鎖）
const hand = document.querySelector('#clockHand line');
onTap('clock', () => {
  const c = $('clock');
  if (S.held === 'battery') {
    useHeld(); S.where.battery = 'clock'; body.classList.add('clockRun');
    SND.setClock(true); SND.sfx.chime(); discover('cBattery'); discover('clock');
    if (S.watchSeen) discover('cWatch');
    S.want = null;
  } else if (S.where.battery === 'clock' && S.want === 'wall') {
    // 玄関の壁時計が電池を待っている: 置き時計から電池を外して持っていく
    takeBatteryFrom('desk');
    toast('置き時計から電池を外した。玄関の壁時計へ持っていこう', false, 3400);
  } else if (S.where.battery === 'clock') {
    SND.sfx.chime(); discover('clock');
  } else {
    SND.sfx.dullClick(); discover('clock');
    S.want = 'desk';
    toast(S.where.battery === 'wall' ? '…止まっている。電池は玄関の壁時計の中だ' : '…止まっている。電池が切れているみたい');
  }
  replay(c, 'wobble'); setStatus();
});
// 電池を時計から外して手に持つ（机の置き時計 'desk' / 玄関の壁時計 'wall'）
function takeBatteryFrom(which) {
  if (which === 'desk') { body.classList.remove('clockRun'); SND.setClock(false); }
  else stopWallClock();
  if (S.held) putBack(true);
  S.where.battery = 'hand'; S.held = 'battery'; S.want = null;
  SND.sfx.pickup();
  refreshItems();
}
let stopWallClock = () => {}; // rooms.js が差し替える
(function tickHand() {
  if (S.where.battery === 'clock') hand.setAttribute('transform', `rotate(${(Math.floor(Date.now() / 1000) % 60) * 6} 1190 572)`);
  requestAnimationFrame(tickHand);
})();

function updateMusicLinks() {
  const music = (S.radioPower && S.tuned > 0.6) || S.record;
  $('clock').classList.toggle('dance', music);
  $('plant').classList.toggle('groove', music);
  $('plantShadow').classList.toggle('groove', music);
  if (music) discover('cDance');
}

// ---------------------------------------------------------------- 本（鍵の連鎖）・植物
onTap('books', () => {
  if (S.held === 'key') {
    useHeld(); S.where.key = 'book';
    replay($('book'), 'hop'); SND.sfx.unlock();
    setTimeout(() => { S.bookOpen = true; body.classList.add('bookOpen'); SND.sfx.pages(); sparkles([[1640, 640], [1700, 660], [1672, 612]]); }, 380);
    discover('books'); discover('cKey');
    return;
  }
  if (S.bookOpen) { S.bookOpen = false; body.classList.remove('bookOpen'); SND.sfx.thump(); return; }
  replay($('book'), 'hop'); SND.sfx.thump(); SND.sfx.pages(); discover('books');
  if (S.where.key === 'book') toast('鍵をさしたままの本。もう一度開けてみる？');
  if (S.where.key === 'book') setTimeout(() => { S.bookOpen = true; body.classList.add('bookOpen'); }, 380);
});
onTap('plant', () => {
  replay($('plant'), 'rustle'); replay($('plantShadow'), 'rustle');
  SND.sfx.rustle(); discover('plant');
  if (S.lamp) discover('cShadow');
});

// ---------------------------------------------------------------- メモ（落書き・手紙の返事）
const scribG = $('scribbles');
// メモ帳の罫線方向 u と行送り w（元画像座標）
const NOTE_U = [1, 0.5], NOTE_W = [9, -10];
function noteLine(k, segs, jitter, delay = 0, cls = 'scrib') {
  const x = 1398 + NOTE_W[0] * k, y = 832 + NOTE_W[1] * k + 16;
  let d = `M${x} ${y}`;
  for (let i = 1; i <= segs; i++) d += ` L${x + NOTE_U[0] * 9 * i} ${y + NOTE_U[1] * 9 * i + (Math.random() - 0.5) * jitter}`;
  const p = document.createElementNS(SVGNS, 'path');
  p.setAttribute('d', d); p.setAttribute('class', cls); p.style.animationDelay = delay + 's';
  scribG.appendChild(p);
}
onTap('note', () => {
  if (S.held === 'letter') {
    useHeld(); S.where.letter = 'note';
    scribG.innerHTML = ''; S.scribbles = 0; S.reply = true;
    [9, 9, 8, 6].forEach((segs, k) => noteLine(k, segs, 4, k * 0.7, 'scrib reply'));
    const h = document.createElementNS(SVGNS, 'path'); // 署名がわりの小さなハート
    h.setAttribute('d', 'M1462 852 l6 -6 l6 6 l6 -6 l6 6 l-12 12 z');
    h.setAttribute('class', 'heart'); scribG.appendChild(h);
    [0, 0.7, 1.4, 2.1].forEach(t => setTimeout(() => SND.sfx.scribble(), t * 1000));
    setTimeout(() => { body.classList.add('replied'); SND.sfx.paper(); }, 3100);
    discover('note'); discover('cLetter');
    return;
  }
  if (S.reply || S.scribbles >= 4) { scribG.innerHTML = ''; S.scribbles = 0; S.reply = false; SND.sfx.pages(); return; }
  noteLine(S.scribbles++, 8, 7);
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
$('zoomBtn').addEventListener('click', () => {
  const fit = body.classList.toggle('fit');
  $('zoomBtn').textContent = fit ? '拡大' : '全体';
  $('zoomBtn').setAttribute('aria-pressed', fit);
  centerView();
});
if (new URLSearchParams(location.search).has('hints')) body.classList.add('showHints');
refreshItems();

// スマホ縦: 机を拡大表示し、最初は机の中央を表示。
// パンは viewport のネイティブスクロール（タップ物の上でもスワイプで動く）。
// ドラッグ操作する物（ラジオ・ダイヤル・コーヒー）は touch-action:none なのでスクロールと競合しない。
// 部屋ごとの見どころの中心（ステージ比）
const FOCUS = { desk: [0.505, 0.42], kitchen: [0.5, 0.52], genkan: [0.5, 0.45] };
const ROOM_STAGE = { desk: stage, kitchen: $('stageKitchen'), genkan: $('stageGenkan') };
function centerView() {
  const v = $('viewport'), st = ROOM_STAGE[S.room], f = FOCUS[S.room];
  v.scrollLeft = st.offsetWidth * f[0] - v.clientWidth / 2;
  v.scrollTop = st.offsetTop + st.offsetHeight * f[1] - v.clientHeight / 2;
}
// 部屋の切り替え。机の状態（ランプ・ラジオ・レコード・時計）はそのまま続き、音は壁越しにこもって聞こえる
const roomHooks = []; // rooms.js が (room) => void を登録
function setRoom(room) {
  if (!ROOMS[room] || room === S.room) return;
  S.room = room;
  for (const [k, el] of Object.entries(ROOM_STAGE)) el.hidden = k !== room;
  body.dataset.room = room;
  document.querySelectorAll('#rooms button').forEach(b => b.setAttribute('aria-selected', b.dataset.room === room));
  if (room !== 'desk') closeDrawerView();
  SND.setRoom(room);
  SND.sfx.stepsRoom();
  roomHooks.forEach(fn => fn(room));
  refreshItems();
  centerView();
}
$('rooms').addEventListener('click', e => { const b = e.target.closest('button[data-room]'); if (b) setRoom(b.dataset.room); });
body.dataset.room = 'desk';
// キーボード: 1 / 2 / 3 で部屋移動（クローズアップ表示中・入力中は無効）
document.addEventListener('keydown', e => {
  if (!dv.hidden || e.altKey || e.ctrlKey || e.metaKey) return;
  const r = { 1: 'desk', 2: 'kitchen', 3: 'genkan' }[e.key];
  if (r) setRoom(r);
});
let lastW = innerWidth;
window.addEventListener('resize', () => { if (innerWidth !== lastW) { lastW = innerWidth; centerView(); } });
centerView();
