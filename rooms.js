// Pixel Workbench — キッチン・玄関（main.js の S / HS / ITEM / discover / toast / refreshItems などを使う）
// 座標: ホットスポットはステージに対する % 、エフェクトとスプライトは元画像 2688x1512 px。
'use strict';

const KST = $('stageKitchen'), GST = $('stageGenkan');
const K = {
  light: false, fridgeOpen: false, flame: false,
  kettle: 'stove',      // 'stove' | 'hand'
  water: 'empty',       // やかんの中: 'empty' | 'water' | 'hot'
  boiling: false, boilTimers: [],
  teapot: 'empty',      // 'empty' | 'brewed'
  chawan: 'shelf',      // 'shelf' | 'hand'（ごはん入りも hand）
  onigiri: false,
};
const G = { light: false, neat: false, wallRun: false, visiting: false };

// ---------------------------------------------------------------- ホットスポット
// [id, left, top, width, height, ラベル]（後ろの行ほど上に重なる）
buildHotspots($('hotspotsKitchen'), [
  ['k-fridge', 26.98, 47.96, 8.93, 26.92, '冷蔵庫'],
  ['k-window', 33.77, 23.46, 11.26, 24.84, '窓'],
  ['k-light', 50.66, 20.36, 4.46, 12.77, '吊り照明'],
  ['k-shelf', 56.48, 26.92, 11.84, 19.32, '棚（器と茶碗）'],
  ['k-sink', 50.27, 44.17, 7.38, 10.70, 'シンクと蛇口'],
  ['k-stove', 58.42, 53.14, 9.59, 9.32, 'コンロ（タップで火をつける・消す）'],
  ['k-kettle', 62.89, 50.24, 3.69, 6.97, 'やかん'],
  ['k-rice', 68.01, 54.24, 4.35, 7.94, '炊飯器'],
  ['k-teapot', 43.71, 70.60, 3.53, 6.42, '急須'],
  ['k-cup', 47.24, 74.74, 4.08, 5.31, '湯呑み'],
  ['k-onigiri', 42.04, 76.40, 4.46, 5.30, 'おにぎり'],
]);
HS['k-onigiri'].hidden = true;
buildHotspots($('hotspotsGenkan'), [
  ['g-door', 30.47, 20.70, 11.84, 40.72, '格子の引き戸'],
  ['g-plant', 27.37, 55.56, 6.79, 15.18, '観葉植物'],
  ['g-light', 45.03, 23.46, 3.69, 9.66, '玄関灯'],
  ['g-umbrella', 43.67, 43.82, 3.49, 13.80, '傘立て'],
  ['g-shoebox', 47.17, 34.85, 13.78, 26.57, '下駄箱'],
  ['g-clock', 59.28, 23.67, 3.96, 8.42, '壁時計'],
  ['g-keys', 65.80, 37.61, 4.46, 10.01, '鍵掛け'],
  ['g-slippers', 49.49, 65.15, 7.80, 7.59, 'スリッパ'],
]);

// ---------------------------------------------------------------- 切り抜きスプライト
// 背景から物だけ切り抜き、元の位置は上下の近い画素で埋めたプレートで隠す（http で開いたときだけ。file:// は矩形のまま）
function roomSprite(el, img, box) {
  el.style.backgroundImage = `url("${img.getAttribute('src')}")`;
  placeSprite(el, ...box);
}
async function cutRoom(img, defs) {
  try { await img.decode(); } catch { return false; }
  const cv = document.createElement('canvas'); cv.width = IW; cv.height = IH;
  const c = cv.getContext('2d', { willReadFrequently: true });
  c.drawImage(img, 0, 0, IW, IH);
  try { c.getImageData(0, 0, 1, 1); } catch { return false; }
  for (const def of defs) {
    const [x0, y0, w, h] = def.box;
    const src = c.getImageData(x0, y0, w, h), d = src.data;
    let m = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      m[y * w + x] = def.mask(d[i], d[i + 1], d[i + 2], x + x0, y + y0) ? 1 : 0;
    }
    if (def.rowFill) { // 物ごとに各行の左端〜右端を埋めて穴（中敷きの影など）をなくす
      const filled = new Uint8Array(w * h);
      for (const sp of def.sprites) for (let y = 0; y < h; y++) {
        let l = -1, r = -1;
        for (let x = 0; x < w; x++) if (m[y * w + x] && sp.sel(x + x0, y + y0)) { if (l < 0) l = x; r = x; }
        for (let x = l; l >= 0 && x <= r; x++) if (sp.sel(x + x0, y + y0)) filled[y * w + x] = 1;
      }
      m = filled;
    }
    m = dilate(m, w, h, def.dilate);
    // プレート: def.dir の向き（既定は縦）に沿って、近いほうの非マスク画素で埋める。
    // def.fill(x, y) が 'back' を返す画素は dir の逆向き（上・奥）だけから取る（タイル壁など）
    const plate = new ImageData(new Uint8ClampedArray(d), w, h);
    const [dx, dy] = def.dir || [0, 1];
    const inside = (x, y) => x >= 0 && y >= 0 && x < w && y < h;
    const walk = (x, y, sx, sy) => { let n = 0; while (inside(x, y) && m[y * w + x]) { x += sx; y += sy; n++; } return inside(x, y) ? [x, y, n] : null; };
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      if (!m[y * w + x]) continue;
      const back = def.fill && def.fill(x + x0, y + y0) === 'back';
      if (back && def.periodY) { // 壁タイル: 1枚ぶん（periodY px）ずつ上の画素を写して目地をつなげる
        let yy = y - def.periodY; while (yy >= 0 && m[yy * w + x]) yy -= def.periodY;
        if (yy >= 0) { plate.data.set(d.subarray((yy * w + x) * 4, (yy * w + x) * 4 + 4), (y * w + x) * 4); continue; }
      }
      const hz = def.fill && def.fill(x + x0, y + y0) === 'h'; // 'h': 左右から（コンロの奥の縁など）
      const [ex, ey] = hz ? [1, 0] : [dx, dy];
      const a = walk(x, y, -ex, -ey), b = back ? null : walk(x, y, ex, ey);
      const q = !a ? b : !b ? a : (a[2] <= b[2] ? a : b);
      if (q) plate.data.set(d.subarray((q[1] * w + q[0]) * 4, (q[1] * w + q[0]) * 4 + 4), (y * w + x) * 4);
    }
    const plateCv = toCanvas(plate, w, h); plateCv.className = 'plate';
    placeBox(plateCv, x0, y0, w, h);
    def.sprites[0].el.before(plateCv);
    for (const sp of def.sprites) {
      const spr = new ImageData(w, h);
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const i = y * w + x;
        if (m[i] && (!sp.sel || sp.sel(x + x0, y + y0))) spr.data.set(d.subarray(i * 4, i * 4 + 4), i * 4);
      }
      Object.assign(sp.el.style, { backgroundImage: `url(${toCanvas(spr, w, h).toDataURL()})`, backgroundSize: '100% 100%', backgroundPosition: '0 0' });
    }
  }
  return true;
}
const KETTLE_BOX = [1686, 652, 108, 216]; // 上の 100px は壁タイルの写し元（スプライトは透明）
const SLIP_BOX = [1326, 982, 218, 122];
const GPLANT_BOX = [730, 836, 192, 150];
roomSprite($('kKettle'), KST.querySelector('.rbg'), KETTLE_BOX);
roomSprite($('gSlipA'), GST.querySelector('.rbg'), SLIP_BOX);
roomSprite($('gSlipB'), GST.querySelector('.rbg'), SLIP_BOX);
roomSprite($('gPlant'), GST.querySelector('.rbg'), GPLANT_BOX);
cutRoom(KST.querySelector('.rbg'), [{
  box: KETTLE_BOX, dilate: 2,
  // 青緑の胴＋濃い輪郭・取っ手（左下のコンロの五徳は除く）。胴の上半分は上の壁タイルで埋める
  mask: (r, g, b, x, y) => (b > r + 6 && g > r + 4) || (r < 95 && g < 95 && b < 105 && !(x < 1697 && y > 828)),
  fill: (x, y) => y < 840 ? 'back' : 'h', periodY: 27,
  sprites: [{ el: $('kKettle') }],
}]).then(ok => KST.classList.toggle('cut', ok));
cutRoom(GST.querySelector('.rbg'), [{
  box: SLIP_BOX, dilate: 2, rowFill: true, dir: [-2, 1], fill: () => 'back', // 床板の向きに沿って右上の板から埋める（左下は土間の石）
  mask: (r, g, b) => r > 140 && b > 95 && r - b < 90,
  // 2組: 近いほうの中心に振り分け（左手前の組 A / 右奥の組 B）
  sprites: [
    { el: $('gSlipA'), sel: (x, y) => Math.hypot(x - 1390, y - 1060) < Math.hypot(x - 1480, y - 1020) },
    { el: $('gSlipB'), sel: (x, y) => Math.hypot(x - 1390, y - 1060) >= Math.hypot(x - 1480, y - 1020) },
  ],
}, {
  box: GPLANT_BOX, dilate: 1,
  mask: (r, g, b) => g > r + 6 && g > b + 6,
  sprites: [{ el: $('gPlant') }],
}]).then(ok => GST.classList.toggle('cut', ok));
['gPlant'].forEach(id => $(id).addEventListener('animationend', e => e.target.classList.remove('rustle')));

// ---------------------------------------------------------------- 持ち物（台所の道具）
// 何か持っていたら元の場所へ戻してから持ち替える（引き出しの道具と同じふるまい）。トースト用の注記を返す
function freeHands() {
  if (!S.held) return '';
  const n = ITEM[S.held].name; putBack(true);
  return `（${n}は元の場所へ戻した）`;
}
Object.assign(ITEM, {
  kettle: { name: 'やかん',
    svg: `<rect x="-14" y="-6" width="28" height="18" fill="#3f8f8c"/><rect x="-14" y="-6" width="28" height="4" fill="#6cc0b8"/><rect x="-6" y="-10" width="12" height="4" fill="#3f8f8c"/><rect x="-10" y="-16" width="20" height="3" fill="#2a2a34"/><rect x="-10" y="-16" width="3" height="8" fill="#2a2a34"/><rect x="7" y="-16" width="3" height="8" fill="#2a2a34"/><rect x="-22" y="-2" width="8" height="4" fill="#3f8f8c"/><rect x="-26" y="-6" width="4" height="4" fill="#3f8f8c"/>`,
    hint: () => ({ empty: 'からっぽのやかん → シンクで水を', water: '水入りのやかん → コンロへ', hot: 'お湯 → 急須へ' })[K.water],
    putBack(silent) { K.kettle = 'stove'; syncKettle(); if (!silent) { SND.sfx.thump(); toast('やかんをコンロに戻した'); } },
  },
  chawan: { name: '茶碗',
    svg: `<polygon points="-16,-6 16,-6 10,8 -10,8" fill="#e9e2d0"/><rect x="-16" y="-6" width="32" height="3" fill="#3f5f8f"/><rect x="-6" y="8" width="12" height="3" fill="#b9a37c"/>`,
    hint: '茶碗 → 炊飯器へ',
    putBack(silent) { K.chawan = 'shelf'; if (!silent) { SND.sfx.bowls(); toast('茶碗を棚に戻した'); } },
  },
  chawanRice: { name: 'ごはん',
    svg: `<polygon points="-16,-6 16,-6 10,8 -10,8" fill="#e9e2d0"/><rect x="-16" y="-6" width="32" height="3" fill="#3f5f8f"/><rect x="-12" y="-12" width="24" height="7" fill="#ffffff"/><rect x="-6" y="-15" width="12" height="4" fill="#ffffff"/><rect x="-6" y="8" width="12" height="3" fill="#b9a37c"/>`,
    hint: 'ごはん → 冷蔵庫（梅干し）へ',
    putBack(silent) { K.chawan = 'shelf'; if (!silent) { SND.sfx.bowls(); toast('ごはんはお櫃に戻して、茶碗を棚へ'); } },
  },
});
function holdKitchen(k) {
  S.held = k;
  refreshItems();
}
function syncKettle() {
  KST.classList.toggle('kettleAway', K.kettle !== 'stove');
  KST.classList.toggle('hot', K.water === 'hot' && K.kettle === 'stove');
  body.dataset.kettle = K.water;
}

// ---------------------------------------------------------------- キッチン
onTap('k-light', () => {
  K.light = !K.light;
  KST.classList.toggle('lit', K.light);
  SND.sfx.switchClick(K.light);
  if (K.light) { replay(KST, 'flicker'); discover('kLight'); }
});
KST.addEventListener('animationend', e => { if (e.target.id === 'kGlow') KST.classList.remove('flicker'); });

onTap('k-window', () => {
  SND.sfx.windChime(); discover('kWindow');
  const g = $('kLeaves');
  for (let i = 0; i < 5; i++) {
    const r = document.createElementNS(SVGNS, 'rect');
    const x = 1000 + Math.random() * 160, y = 430 + Math.random() * 220;
    Object.entries({ x, y, width: 12, height: 8, fill: i % 2 ? '#8fbf5a' : '#f2c38a', class: 'leaf' }).forEach(([k, v]) => r.setAttribute(k, v));
    r.style.animationDelay = (i * 0.18) + 's';
    r.addEventListener('animationend', () => r.remove());
    g.appendChild(r);
  }
});

function setFridge(open) {
  K.fridgeOpen = open;
  KST.classList.toggle('fridgeOpen', open);
  SND.sfx.fridge(open);
}
onTap('k-fridge', () => {
  if (S.held === 'chawanRice') { makeOnigiri(); return; }
  setFridge(!K.fridgeOpen);
  if (K.fridgeOpen) discover('kFridge');
});
function makeOnigiri() {
  if (!K.fridgeOpen) setFridge(true);
  discover('kFridge');
  replay($('kUme'), 'pop');
  S.held = null; K.chawan = 'shelf'; refreshItems();
  toast('梅干しをひとつ。にぎにぎ…', false, 2000);
  setTimeout(() => SND.sfx.scoop(), 700);
  setTimeout(() => SND.sfx.scoop(), 1050);
  setTimeout(() => {
    setFridge(false);
    K.onigiri = true; KST.classList.add('onigiri'); HS['k-onigiri'].hidden = false;
    SND.sfx.sparkle();
    discover('cOnigiri');
    setTimeout(() => toast('ちゃぶ台におにぎりを置いた（タップで食べる）', false, 3000), 2700);
  }, 1500);
}
onTap('k-onigiri', () => {
  if (!K.onigiri) return;
  K.onigiri = false; KST.classList.remove('onigiri'); HS['k-onigiri'].hidden = true;
  SND.sfx.munch(); toast('いただきます。梅がすっぱい…おいしい');
});

onTap('k-sink', () => {
  replay(KST, 'tap');
  if (S.held === 'kettle') {
    if (K.water !== 'empty') { SND.sfx.water(0.6); toast('もう水が入っている。コンロへ'); return; }
    SND.sfx.water(1.8, true); K.water = 'water'; syncKettle(); refreshItems();
    discover('kSink');
    toast('やかんに水を汲んだ。コンロにかけよう');
    return;
  }
  SND.sfx.water(1.4); discover('kSink');
});

function startBoilIfReady() {
  if (!(K.flame && K.kettle === 'stove' && K.water === 'water') || K.boiling) return;
  K.boiling = true;
  KST.classList.add('boiling');
  SND.sfx.boil();
  toast('コトコト…', false, 1800);
  K.boilTimers = [
    setTimeout(() => { K.water = 'hot'; syncKettle(); discover('kBoil'); toast('ピーッ！お湯が沸いた。やかんを持って急須へ', false, 3400); }, 2600),
    setTimeout(() => { K.boiling = false; KST.classList.remove('boiling'); }, 5000),
  ];
}
function stopBoil() {
  K.boilTimers.forEach(clearTimeout); K.boilTimers = [];
  if (K.boiling) { K.boiling = false; KST.classList.remove('boiling'); toast('火を止めた。まだ沸いていない'); }
}
function placeKettle() {
  S.held = null; K.kettle = 'stove'; syncKettle(); refreshItems();
  SND.sfx.thump();
  if (K.water === 'water') K.flame ? startBoilIfReady() : toast('やかんをかけた。コンロに火をつけよう');
  else if (K.water === 'empty') toast('からっぽのやかんを置いた');
}
onTap('k-stove', () => {
  if (S.held === 'kettle') { placeKettle(); return; }
  K.flame = !K.flame;
  KST.classList.toggle('flame', K.flame);
  if (K.flame) { SND.sfx.ignite(); discover('kStove'); startBoilIfReady(); }
  else { SND.sfx.flameOff(); stopBoil(); }
});
onTap('k-kettle', () => {
  if (S.held === 'kettle') { placeKettle(); return; }
  if (K.kettle !== 'stove') return;
  if (K.boiling && K.water !== 'hot') { toast('もうすぐ沸く…'); return; }
  if (K.boiling) { K.boilTimers.forEach(clearTimeout); K.boilTimers = []; K.boiling = false; KST.classList.remove('boiling'); }
  const note = freeHands();
  K.kettle = 'hand'; syncKettle(); holdKitchen('kettle');
  SND.sfx.pickup();
  toast({ empty: 'やかんを手に取った。からっぽだ', water: '水の入ったやかん', hot: '熱いお湯のやかん。急須へ' }[K.water] + note, false, 3000);
});

onTap('k-shelf', () => {
  SND.sfx.bowls(); discover('kShelf');
  if (K.chawan !== 'shelf') return;
  if (S.held === 'chawan' || S.held === 'chawanRice') return;
  const note = freeHands();
  K.chawan = 'hand'; holdKitchen('chawan');
  toast('茶碗を手に取った。炊飯器へ' + note, false, 3000);
});
onTap('k-rice', () => {
  SND.sfx.riceOpen(); discover('kRice');
  replay($('kRiceSteam'), 'puff');
  if (S.held === 'chawan') {
    setTimeout(() => SND.sfx.scoop(), 500);
    holdKitchen('chawanRice');
    toast('ほかほかのごはんをよそった。冷蔵庫に梅干しがあったはず', false, 3200);
  }
});

onTap('k-teapot', () => {
  if (S.held === 'kettle' && K.water === 'hot') {
    SND.sfx.pour(1.4);
    K.water = 'empty'; K.teapot = 'brewed'; K.kettle = 'stove'; S.held = null;
    syncKettle(); refreshItems();
    KST.classList.add('brewed');
    discover('kTeapot');
    toast('急須にお湯を注いだ。少し蒸らして…湯呑みへ', false, 3200);
    return;
  }
  SND.sfx.lidRattle(); discover('kTeapot');
  if (S.held === 'kettle') toast(K.water === 'water' ? 'まだ水のまま。沸かしてから' : 'やかんはからっぽ');
  else if (K.teapot === 'brewed') toast('いい香り。湯呑みに注ごう');
});
let cupTimer;
onTap('k-cup', () => {
  if (K.teapot === 'brewed') {
    K.teapot = 'empty'; KST.classList.remove('brewed');
    KST.classList.add('pouring'); setTimeout(() => KST.classList.remove('pouring'), 1300);
    SND.sfx.pour(1.2);
    setTimeout(() => {
      KST.classList.add('cupSteam'); clearTimeout(cupTimer);
      cupTimer = setTimeout(() => KST.classList.remove('cupSteam'), 20000);
      SND.sfx.steam(false); discover('cTea');
    }, 1100);
    return;
  }
  SND.sfx.sip();
  toast(KST.classList.contains('cupSteam') ? 'ずず…あったかい' : 'ずず…すっかり冷めている');
});

// ---------------------------------------------------------------- 玄関
onTap('g-light', () => {
  G.light = !G.light;
  GST.classList.toggle('lit', G.light);
  SND.sfx.switchClick(G.light);
  if (G.light) { replay(GST, 'flicker'); discover('gLight'); checkWelcome(); }
});
GST.addEventListener('animationend', e => { if (e.target.id === 'gGlow') GST.classList.remove('flicker'); });

onTap('g-slippers', () => {
  G.neat = !G.neat;
  GST.classList.toggle('neat', G.neat);
  SND.sfx.slippers();
  if (G.neat) {
    discover('gSlippers');
    if (!G.light) toast('スリッパを揃えた。玄関灯もつけておこう');
    checkWelcome();
  }
});
function checkWelcome() {
  if (!(G.neat && G.light) || G.visiting) return;
  G.visiting = true;
  setTimeout(() => {
    if (!(G.neat && G.light)) { G.visiting = false; return; }
    SND.sfx.footsteps();
    GST.classList.add('visitor');
    toast('…外から足音が近づいてくる', false, 3000);
    setTimeout(() => { toast('「ただいま」', true, 3000); discover('cWelcome'); }, 4300);
    setTimeout(() => { GST.classList.remove('visitor'); G.visiting = false; }, 7000);
  }, 1200);
}

onTap('g-door', () => {
  if (G.visiting) { SND.sfx.knock(); return; }
  SND.sfx.gara(); discover('gDoor');
  replay(GST, 'rattle');
});
let shoeTimer;
onTap('g-shoebox', () => {
  const open = !GST.classList.contains('shoeOpen');
  GST.classList.toggle('shoeOpen', open);
  SND.sfx.gara(true);
  if (open) { discover('gShoebox'); clearTimeout(shoeTimer); shoeTimer = setTimeout(() => GST.classList.remove('shoeOpen'), 6000); }
});
onTap('g-umbrella', () => {
  SND.sfx.umbrella(); discover('gUmbrella');
  const g = $('gDrip');
  [0.5, 0.95, 1.5].forEach(dt => {
    const r = document.createElementNS(SVGNS, 'rect');
    Object.entries({ x: 1268, y: 800, width: 5, height: 9, fill: '#bfe0ff', class: 'drop' }).forEach(([k, v]) => r.setAttribute(k, v));
    r.style.animationDelay = (dt - 0.45) + 's';
    r.addEventListener('animationend', () => r.remove());
    g.appendChild(r);
  });
  GST.classList.add('puddle');
});
onTap('g-keys', () => {
  SND.sfx.keys(); discover('gKeys');
  roomSparkles($('gSparks'), [[1790, 615], [1830, 650], [1856, 610]]);
});
onTap('g-plant', () => {
  replay($('gPlant'), 'rustle'); SND.sfx.rustle(); discover('gPlant');
});
function roomSparkles(g, pts) {
  pts.forEach(([x, y], i) => {
    const s = document.createElementNS(SVGNS, 'path');
    s.setAttribute('d', `M${x} ${y - 14}v9M${x} ${y + 5}v9M${x - 14} ${y}h9M${x + 5} ${y}h9`);
    s.setAttribute('stroke', '#fff6c8'); s.setAttribute('stroke-width', '4');
    s.setAttribute('class', 'spark'); s.style.transformOrigin = `${x}px ${y}px`; s.style.animationDelay = (i * 0.12) + 's';
    s.addEventListener('animationend', () => s.remove());
    g.appendChild(s);
  });
}

// 壁時計: 止まっている。机の電池を入れると動く（置き時計と電池を貸し借りできる）
const WC = [1643, 420];
$('gTicks').innerHTML = Array.from({ length: 12 }, (_, i) => {
  const a = i * Math.PI / 6, r = 34, big = i % 3 === 0;
  return `<rect x="${WC[0] + Math.sin(a) * r - (big ? 2.5 : 1.5)}" y="${WC[1] - Math.cos(a) * r - (big ? 4 : 2.5)}" width="${big ? 5 : 3}" height="${big ? 8 : 5}"/>`;
}).join('');
function drawWall(d) {
  const s = d ? d.getSeconds() : 0, m = d ? d.getMinutes() + s / 60 : 42, h = d ? (d.getHours() % 12) + m / 60 : 10 + 42 / 60;
  $('gHour').setAttribute('transform', `rotate(${h * 30} ${WC[0]} ${WC[1]})`);
  $('gMin').setAttribute('transform', `rotate(${m * 6} ${WC[0]} ${WC[1]})`);
  $('gSec').setAttribute('transform', `rotate(${s * 6} ${WC[0]} ${WC[1]})`);
}
drawWall(null); // 止まった時刻 10:42
let wallTimer = null;
function startWall() {
  G.wallRun = true; GST.classList.add('wallRun');
  SND.setWallClock(true);
  drawWall(new Date()); clearInterval(wallTimer); wallTimer = setInterval(() => drawWall(new Date()), 1000);
}
stopWallClock = () => { G.wallRun = false; GST.classList.remove('wallRun'); SND.setWallClock(false); clearInterval(wallTimer); };
onTap('g-clock', () => {
  replay($('gWallFace'), 'wobble');
  if (S.held === 'battery') {
    S.held = null; S.where.battery = 'wall'; S.want = null; refreshItems();
    startWall(); SND.sfx.bong();
    discover('gClock'); discover('cWallClock');
    return;
  }
  if (G.wallRun) {
    if (S.want === 'desk') {
      takeBatteryFrom('wall');
      toast('壁時計から電池を外した。机の置き時計へ持っていこう', false, 3400);
      return;
    }
    SND.sfx.bong(); discover('gClock');
    return;
  }
  SND.sfx.dullClick(); discover('gClock');
  S.want = 'wall';
  toast(S.where.battery === 'clock' ? '止まっている。机の置き時計の電池を借りてこよう（置き時計をタップで外せる）'
    : S.where.battery === 'drawer' ? '止まっている。机の引き出しに電池があったような…'
    : '止まっている。電池が要りそうだ', false, 3600);
});

// ---------------------------------------------------------------- 部屋に入ったとき
roomHooks.push(room => {
  if (room === 'genkan' && !found.has('cWelcome') && !G.neat) setTimeout(() => S.room === 'genkan' && toast('スリッパが脱ぎっぱなし…', false, 2200), 400);
  if (room === 'kitchen' && !found.has('cTea') && !found.has('cOnigiri')) setTimeout(() => S.room === 'kitchen' && toast('夜の台所。お茶か夜食でも…', false, 2200), 400);
});
syncKettle();
SND.setRoom(S.room);
