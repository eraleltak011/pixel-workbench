/* sprite-lab — 素材台帳（scenes/*.json）だけでシーンを組むエンジン。
 * シーン固有の名前（ランプ・猫・アヒル…）はこのファイルに一切書かない。
 * ここにあるのは「動詞」（操作: tap/drag/rub/static、アニメ名、パーティクル種、合成音プリセット）だけで、
 * 何をどこに置き、どの操作でどの反応が起きるかはすべて台帳が決める。
 */
(() => {
  'use strict';
  const $ = (s) => document.querySelector(s);
  const stage = $('#stage'), bgEl = $('#bg'), spritesEl = $('#sprites'), hitsEl = $('#hits'),
    fxEl = $('#fx'), dimEl = $('#dim'), glowEl = $('#glow'), scroller = $('#scroller'),
    statusEl = $('#status');
  const OPS = ['tap', 'drag', 'rub', 'static'];
  const ANIMS = ['wobble', 'bounce', 'shake', 'flip', 'spin', 'pop', 'swing'];
  const LOOPS = ['bob', 'breathe', 'swing'];
  const TAP_SLOP = 6; // px: これ以上動いたらタップではない

  let index = [];      // scenes/index.json
  let scene = null;    // 読み込んだ台帳
  let S = null;        // 実行時状態
  let scale = 1, fitAll = false;
  let warnings = [];

  /* ---------------- 読み込み ---------------- */
  async function getJSON(url) {
    const r = await fetch(url, { cache: 'no-cache' });
    if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
    return r.json();
  }

  async function boot() {
    try {
      index = await getJSON('scenes/index.json');
    } catch (e) {
      statusEl.className = 'warn';
      statusEl.textContent = location.protocol === 'file:'
        ? 'file:// では台帳（JSON）を読めません。python3 -m http.server などで開いてください'
        : `台帳一覧を読めませんでした: ${e.message}`;
      return;
    }
    const nav = $('#scenes');
    nav.innerHTML = '';
    for (const s of index.scenes) {
      const a = document.createElement('a');
      a.href = `?scene=${encodeURIComponent(s.id)}`;
      a.textContent = s.title;
      a.dataset.id = s.id;
      a.addEventListener('click', (ev) => { ev.preventDefault(); loadScene(s.id, true); });
      nav.appendChild(a);
    }
    const q = new URLSearchParams(location.search);
    if (q.has('hints')) toggleHints(true);
    const want = q.get('scene');
    loadScene(index.scenes.some((s) => s.id === want) ? want : index.scenes[0].id, false);
  }

  async function loadScene(id, push) {
    const entry = index.scenes.find((s) => s.id === id);
    let data;
    try {
      data = await getJSON(`scenes/${entry.file}`);
    } catch (e) {
      statusEl.className = 'warn';
      statusEl.textContent = `台帳を読めませんでした: ${e.message}`;
      return;
    }
    if (push) {
      const q = new URLSearchParams(location.search);
      q.set('scene', id);
      history.replaceState(null, '', `?${q}`);
    }
    for (const a of document.querySelectorAll('#scenes a')) {
      if (a.dataset.id === id) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
    }
    scene = data;
    scene.id = scene.id || id;
    document.title = `${scene.title} — sprite-lab`;
    validate();
    build();
  }

  /* ---------------- 台帳チェック ---------------- */
  function validate() {
    warnings = [];
    const w = (m) => warnings.push(m);
    if (!Array.isArray(scene.size) || scene.size.length !== 2) { w('size がない → [320,180] を使う'); scene.size = [320, 180]; }
    scene.sprites = scene.sprites || [];
    scene.zones = scene.zones || [];
    scene.reactions = scene.reactions || {};
    const ids = new Set();
    for (const z of scene.zones) {
      if (!Array.isArray(z.rect) || z.rect.length !== 4) w(`zone ${z.id}: rect は [x,y,w,h]`);
      ids.add(z.id);
    }
    const rx = (r, where) => {
      for (const id of [].concat(r || [])) if (!(id in scene.reactions)) w(`${where}: 反応 "${id}" が reactions にない`);
    };
    for (const sp of scene.sprites) {
      if (!sp.id) { w('id のないスプライトがある'); continue; }
      if (ids.has(sp.id)) w(`id "${sp.id}" が重複`);
      ids.add(sp.id);
      if (!sp.src && !sp.frames) w(`${sp.id}: src も frames もない`);
      if (sp.frames && sp.frame && !(sp.frame in sp.frames)) w(`${sp.id}: frame "${sp.frame}" が frames にない`);
      for (const k of ['pos', 'size']) if (!Array.isArray(sp[k]) || sp[k].length !== 2) w(`${sp.id}: ${k} は [x,y] / [w,h]`);
      if (!OPS.includes(sp.op)) { w(`${sp.id}: op "${sp.op}" は ${OPS.join('/')} のどれか → static 扱い`); sp.op = 'static'; }
      if (sp.hit && (!Array.isArray(sp.hit) || sp.hit.length !== 4)) w(`${sp.id}: hit は [x,y,w,h]（スプライト左上からの相対）`);
      rx(sp.reaction, sp.id);
      rx(sp.tap, `${sp.id}.tap`);
      if (sp.op === 'drag') {
        for (const d of (sp.drops || [])) rx(d.reaction, `${sp.id}.drops`);
        if (sp.else) rx(sp.else.reaction, `${sp.id}.else`);
      }
      if (sp.op === 'rub' && !(sp.rub && sp.rub.need > 0)) w(`${sp.id}: rub.need（こする量）がない → 120`);
    }
    const byId = Object.fromEntries(scene.sprites.filter((sp) => sp.id).map((sp) => [sp.id, sp]));
    for (const sp of scene.sprites) {
      for (const d of (sp.drops || [])) {
        if (!ids.has(d.on)) w(`${sp.id}.drops: 置き先 "${d.on}" が zones / sprites にない`);
        for (const [id, f] of Object.entries(d.when || {})) {
          const t = id === 'self' ? sp : byId[id];
          if (!t || !t.frames) { w(`${sp.id}.drops(${d.on}).when: "${id}" は frames を持つスプライトではない`); continue; }
          for (const k of [].concat(f)) if (!(k in t.frames)) w(`${sp.id}.drops(${d.on}).when: "${id}" に frame "${k}" がない`);
        }
      }
    }
    for (const [rid, r] of Object.entries(scene.reactions)) {
      for (const k of ['frames']) for (const t of Object.keys(r[k] || {})) if (t !== 'self' && !ids.has(t)) w(`反応 ${rid}: ${k} の "${t}" がない`);
      for (const k of ['show', 'hide']) for (const t of (r[k] || [])) if (!ids.has(t)) w(`反応 ${rid}: ${k} の "${t}" がない`);
      if (r.anim && !ANIMS.includes(r.anim)) w(`反応 ${rid}: anim "${r.anim}" は ${ANIMS.join('/')}`);
      if (r.loop && r.loop !== 'none' && !LOOPS.includes(r.loop)) w(`反応 ${rid}: loop "${r.loop}" は ${LOOPS.join('/')}/none`);
      if (r.particles && !(r.particles.kind in PARTICLES)) w(`反応 ${rid}: particles.kind "${r.particles.kind}" は ${Object.keys(PARTICLES).join('/')}`);
      const snd = typeof r.sound === 'string' ? r.sound : r.sound && r.sound.fallback;
      if (snd && !(snd in SYNTH)) w(`反応 ${rid}: sound "${snd}" は ${Object.keys(SYNTH).join('/')}`);
    }
    if (warnings.length) console.warn('[sprite-lab] 台帳の警告', warnings);
  }

  /* ---------------- シーン構築 ---------------- */
  function build() {
    clearTimers();
    spritesEl.innerHTML = '';
    hitsEl.innerHTML = '';
    fxEl.innerHTML = '';
    const store = loadFound();
    S = { sp: {}, found: new Set(store), cycle: {}, light: scene.light || 0, glow: scene.glow || null, timers: [] };
    for (const z of scene.zones) {
      const el = document.createElement('div');
      el.className = 'zone';
      el.dataset.id = z.id;
      hitsEl.appendChild(el);
      S.sp[z.id] = { def: z, zone: true, zoneEl: el };
    }
    for (const def of scene.sprites) {
      const el = document.createElement('div');
      el.className = 'sprite';
      el.dataset.id = def.id;
      if (def.smooth) el.classList.add('smooth');
      const img = document.createElement('img');
      img.alt = def.label || def.id;
      img.draggable = false;
      img.addEventListener('error', () => {
        el.classList.add('missing');
        warn(`画像が読めない: ${img.getAttribute('src')}（${def.id}）`);
      });
      el.appendChild(img);
      spritesEl.appendChild(el);
      const hit = document.createElement('div');
      hit.className = `hit op-${def.op}`;
      hit.dataset.id = def.id;
      hit.dataset.label = `${def.label || def.id}（${opName(def.op)}）`;
      hitsEl.appendChild(hit);
      const st = {
        def, el, img, hit,
        x: def.pos[0], y: def.pos[1], z: def.z || 0,
        frame: def.frame || (def.frames ? Object.keys(def.frames)[0] : null),
        hidden: !!def.hidden, rubbed: 0, rubDone: false, loop: null,
      };
      S.sp[def.id] = st;
      bindPointer(st);
    }
    for (const st of Object.values(S.sp)) if (!st.zone) paintSprite(st);
    setLight(S.light);
    layout();
    setGlow(S.glow);
    updateCounter();
    statusEl.className = warnings.length ? 'warn' : '';
    statusEl.textContent = warnings.length
      ? `台帳に警告 ${warnings.length} 件（「台帳」ボタンで確認）`
      : (scene.intro || 'さわってみてください');
  }

  function opName(op) { return { tap: 'タップ', drag: 'ドラッグ', rub: 'こする', static: '飾り' }[op] || op; }

  function srcOf(st) {
    const d = st.def;
    return d.frames ? d.frames[st.frame] : d.src;
  }

  function paintSprite(st) {
    const src = srcOf(st);
    if (st.img.getAttribute('src') !== src) {
      st.el.classList.remove('missing');
      st.img.src = src;
    }
    st.el.classList.toggle('hidden', st.hidden);
    st.hit.classList.toggle('hidden', st.hidden);
    st.el.style.zIndex = st.z;
    st.hit.style.zIndex = st.z;
    if (st.def.op === 'rub' && st.def.rub && st.def.rub.fade) {
      const need = st.def.rub.need || 120;
      st.el.style.opacity = Math.max(st.def.rub.minOpacity || 0, 1 - st.rubbed / need);
    }
    place(st);
  }

  /* 単位座標 → px（scale はシーン 1 単位の px 数） */
  function place(st) {
    const d = st.def, u = scale;
    if (st.zone) {
      const [x, y, w, h] = d.rect;
      Object.assign(st.zoneEl.style, { left: `${x * u}px`, top: `${y * u}px`, width: `${w * u}px`, height: `${h * u}px` });
      return;
    }
    const [w, h] = d.size;
    Object.assign(st.el.style, { left: `${st.x * u}px`, top: `${st.y * u}px`, width: `${w * u}px`, height: `${h * u}px` });
    const [hx, hy, hw, hh] = d.hit || [0, 0, w, h];
    Object.assign(st.hit.style, { left: `${(st.x + hx) * u}px`, top: `${(st.y + hy) * u}px`, width: `${hw * u}px`, height: `${hh * u}px` });
  }

  function hitRect(st) {
    if (st.zone) return st.def.rect;
    const [w, h] = st.def.size;
    const [hx, hy, hw, hh] = st.def.hit || [0, 0, w, h];
    return [st.x + hx, st.y + hy, hw, hh];
  }

  /* ---------------- 背景（CSS だけ） ---------------- */
  function paintBackground() {
    const b = scene.background || {};
    const [W, H] = scene.size, u = scale;
    const floorY = (b.floorY ?? Math.round(H * .65)) * u;
    const layers = [];
    const base = b.baseboard ? `linear-gradient(${b.baseboard}, ${b.baseboard}) 0 ${floorY - 3 * u}px / 100% ${3 * u}px no-repeat` : null;
    if (base) layers.push(base);
    const fp = b.floorPattern, fa = b.floorAccent || '#0003', fl = b.floor || '#6a4a2a';
    const floorBox = `0 ${floorY}px / 100% ${H * u - floorY}px no-repeat`;
    if (fp === 'boards') {
      layers.push(`repeating-linear-gradient(90deg, transparent 0 ${23 * u}px, ${fa} ${23 * u}px ${24 * u}px) ${floorBox}`);
      layers.push(`repeating-linear-gradient(180deg, transparent 0 ${7 * u}px, ${fa} ${7 * u}px ${8 * u}px) ${floorBox}`);
    } else if (fp === 'tiles') {
      const t = (b.floorTile || b.tile || 12) * u;
      layers.push(`repeating-linear-gradient(90deg, transparent 0 ${t - u}px, ${fa} ${t - u}px ${t}px) ${floorBox}`);
      layers.push(`repeating-linear-gradient(180deg, transparent 0 ${t - u}px, ${fa} ${t - u}px ${t}px) ${floorBox}`);
    }
    layers.push(`linear-gradient(${fl}, ${b.floorFar || fl}) ${floorBox}`);
    const wp = b.wallPattern, wa = b.wallAccent || '#0002', wl = b.wall || '#4a3a5a';
    const wallBox = `0 0 / 100% ${floorY}px no-repeat`;
    if (wp === 'stripes') {
      layers.push(`repeating-linear-gradient(90deg, transparent 0 ${10 * u}px, ${wa} ${10 * u}px ${12 * u}px) ${wallBox}`);
    } else if (wp === 'tiles') {
      const t = (b.tile || 12) * u, ty = (b.wallTileTop ?? 0) * u;
      const tileBox = `0 ${ty}px / 100% ${floorY - ty}px no-repeat`;
      layers.push(`repeating-linear-gradient(90deg, transparent 0 ${t - u}px, ${wa} ${t - u}px ${t}px) ${tileBox}`);
      layers.push(`repeating-linear-gradient(180deg, transparent 0 ${t - u}px, ${wa} ${t - u}px ${t}px) ${tileBox}`);
      if (b.wallTileColor) layers.push(`linear-gradient(${b.wallTileColor}, ${b.wallTileColor}) ${tileBox}`);
    }
    layers.push(`linear-gradient(${b.wallTop || wl}, ${wl}) ${wallBox}`);
    bgEl.style.background = layers.join(', ');
    bgEl.style.backgroundColor = b.color || '#14121c';
    document.body.style.background = b.color || '#14121c';
  }

  /* ---------------- レイアウト ---------------- */
  function layout() {
    if (!scene) return;
    const [W, H] = scene.size;
    const aw = scroller.clientWidth, ah = scroller.clientHeight;
    const fit = Math.min(aw / W, ah / H);
    const portrait = innerHeight > innerWidth;
    // 縦持ちでは幅に合わせると小さすぎるので、高さ寄りで拡大して左右スクロール（「全体」で切替）
    scale = (portrait && !fitAll) ? Math.min(ah / H, Math.max(fit, 4)) : fit;
    $('#zoomBtn').hidden = !portrait;
    $('#zoomBtn').setAttribute('aria-pressed', String(fitAll));
    stage.style.width = `${W * scale}px`;
    stage.style.height = `${H * scale}px`;
    paintBackground();
    for (const st of Object.values(S.sp)) place(st);
    if (S.glow) setGlow(S.glow);
  }
  addEventListener('resize', layout);

  /* ---------------- 入力 ---------------- */
  function unitsFromEvent(ev) {
    const r = stage.getBoundingClientRect();
    return [(ev.clientX - r.left) / scale, (ev.clientY - r.top) / scale];
  }

  function bindPointer(st) {
    const hit = st.hit;
    let g = null; // ジェスチャ
    hit.addEventListener('pointerdown', (ev) => {
      if (st.def.op === 'static' || ev.button > 0) return;
      ev.preventDefault();
      Audio.unlock();
      hit.setPointerCapture(ev.pointerId);
      const [ux, uy] = unitsFromEvent(ev);
      g = { id: ev.pointerId, sx: ev.clientX, sy: ev.clientY, ux, uy, lx: ux, ly: uy, ox: st.x, oy: st.y, oz: st.z, moved: false, lastPuff: 0 };
      if (st.def.op === 'drag') hit.classList.add('active');
    });
    hit.addEventListener('pointermove', (ev) => {
      if (!g || ev.pointerId !== g.id) return;
      const [ux, uy] = unitsFromEvent(ev);
      if (!g.moved && Math.hypot(ev.clientX - g.sx, ev.clientY - g.sy) > TAP_SLOP) {
        g.moved = true;
        if (st.def.op === 'drag') startDrag(st);
      }
      if (st.def.op === 'drag' && g.moved) {
        const [W, H] = scene.size, [w, h] = st.def.size;
        st.x = clamp(g.ox + ux - g.ux, -w / 2, W - w / 2);
        st.y = clamp(g.oy + uy - g.uy, -h / 2, H - h / 2);
        place(st);
        markDropOver(st);
      } else if (st.def.op === 'rub' && g.moved) {
        rubMove(st, g, Math.hypot(ux - g.lx, uy - g.ly), ux, uy);
      }
      g.lx = ux; g.ly = uy;
    });
    const end = (ev) => {
      if (!g || ev.pointerId !== g.id) return;
      const was = g;
      g = null;
      hit.classList.remove('active');
      if (ev.type === 'pointercancel') {
        if (st.def.op === 'drag' && was.moved) endDrag(st, was, true);
        return;
      }
      if (!was.moved) return tapSprite(st);
      if (st.def.op === 'drag') endDrag(st, was, false);
      else if (st.def.op === 'rub') rubEnd(st);
    };
    hit.addEventListener('pointerup', end);
    hit.addEventListener('pointercancel', end);
  }

  function tapSprite(st) {
    const d = st.def;
    if (d.op === 'tap') return fireFrom(st, d.reaction);
    if (d.tap) return fireFrom(st, d.tap);
    // 主操作がタップ以外: 操作のヒントだけ出す
    pulse(st, 'pop');
    say(d.hint || (d.op === 'drag' ? `${d.label || d.id}: ドラッグで動かせる` : d.op === 'rub' ? `${d.label || d.id}: 指でこすってみて` : ''));
  }

  /* 反応 id（配列ならタップごとに順番に） */
  function fireFrom(st, r) {
    if (!r) return;
    if (Array.isArray(r)) {
      const key = st.def.id + ':' + r.join(',');
      const i = S.cycle[key] || 0;
      S.cycle[key] = (i + 1) % r.length;
      return fire(r[i], st);
    }
    return fire(r, st);
  }

  /* ドラッグ */
  /* 状態条件 when: { self: "full", cat: ["sleep"] } … 各スプライトの今の frame が一致するときだけ有効 */
  function whenOk(when, st) {
    if (!when) return true;
    return Object.entries(when).every(([id, f]) => {
      const t = id === 'self' ? st : S.sp[id];
      return !!t && [].concat(f).includes(t.frame);
    });
  }
  function dropTargets(st) {
    return (st.def.drops || []).filter((d) => whenOk(d.when, st))
      .map((d) => ({ d, t: S.sp[d.on] })).filter((x) => x.t && !x.t.hidden);
  }
  function startDrag(st) {
    st.el.classList.remove('glide');
    st.el.classList.add('dragging');
    st.z = 9000;
    st.el.style.zIndex = st.z; st.hit.style.zIndex = st.z;
    document.body.classList.add('dragging');
    for (const { t } of dropTargets(st)) (t.zone ? t.zoneEl : t.hit).classList.add(t.zone ? 'target' : 'droptarget');
    Audio.play('swish');
  }
  function centerOf(st) {
    const [w, h] = st.def.size;
    return [st.x + w / 2, st.y + h * .75];
  }
  function inRect([px, py], [x, y, w, h]) { return px >= x && px <= x + w && py >= y && py <= y + h; }
  function findDrop(st) {
    const c = centerOf(st);
    return dropTargets(st).find(({ t }) => inRect(c, hitRect(t)));
  }
  function markDropOver(st) {
    const hitD = findDrop(st);
    for (const { t } of dropTargets(st)) (t.zone ? t.zoneEl : t.hit).classList.toggle('over', !!hitD && hitD.t === t);
  }
  function endDrag(st, g, cancel) {
    st.el.classList.remove('dragging');
    document.body.classList.remove('dragging');
    for (const { t } of dropTargets(st)) for (const c of ['target', 'droptarget', 'over']) (t.zone ? t.zoneEl : t.hit).classList.remove(c);
    const found = cancel ? null : findDrop(st);
    const [W, H] = scene.size, [w, h] = st.def.size;
    if (found) {
      const { d, t } = found;
      const [tx, ty, tw, th] = hitRect(t);
      if (Array.isArray(d.snap)) { st.x = d.snap[0]; st.y = d.snap[1]; }
      else if (d.snap === 'center') { st.x = tx + tw / 2 - w / 2; st.y = ty + th / 2 - h / 2; }
      else if (d.snap === 'top') { st.x = clamp(st.x, tx - w / 4, tx + tw - w * 3 / 4); st.y = ty - h + (d.sink || 0); }
      st.z = d.z ?? Math.round(st.y + h); // 指定がなければ足もとの y で重ねる
      st.el.classList.add('glide');
      paintSprite(st);
      fire(d.reaction, st);
      return;
    }
    const e = st.def.else || { mode: 'return' };
    if (cancel || e.mode === 'return') {
      st.x = g.ox; st.y = g.oy; st.z = g.oz;
      st.el.classList.add('glide');
      paintSprite(st);
      if (!cancel) say(e.text || 'ここには置けないみたい');
      return;
    }
    if (e.mode === 'floor') {
      const floorY = (scene.background && scene.background.floorY) ?? Math.round(H * .65);
      const bottom = clamp(st.y + h, floorY + (e.inset ?? 4), H - 1);
      st.y = bottom - h;
      st.x = clamp(st.x, 0, W - w);
      // 奥（上）ほど後ろ。床に置いたものの重ね順は足もとの y で決める
      st.z = e.z ?? Math.round(bottom);
    } else {
      st.z = e.z ?? g.oz;
    }
    st.el.classList.add('glide');
    paintSprite(st);
    if (e.reaction) fire(e.reaction, st); else Audio.play('thud');
  }

  /* こする */
  function rubMove(st, g, dist, ux, uy) {
    const r = st.def.rub || {};
    const need = r.need || 120;
    if (st.rubDone && !r.repeat) return;
    st.rubbed += dist;
    const now = performance.now();
    if (now - g.lastPuff > 90) {
      g.lastPuff = now;
      if (r.particles) spawn({ ...r.particles, n: r.particles.n || 1 }, [ux, uy]);
      Audio.play(r.sound || 'rub');
    }
    if (r.fade) st.el.style.opacity = Math.max(r.minOpacity || 0, 1 - st.rubbed / need);
    if (st.rubbed >= need) {
      st.rubbed = r.repeat ? 0 : need;
      st.rubDone = true;
      fireFrom(st, st.def.reaction);
    }
  }
  function rubEnd(st) {
    const r = st.def.rub || {};
    if (!st.rubDone && r.decay !== false && !r.fade) st.rubbed = 0; // 途中でやめたら最初から（fade は残す）
  }

  /* ---------------- 反応 ---------------- */
  function fire(rid, src) {
    const r = scene.reactions[rid];
    if (!r) { warn(`反応 "${rid}" がない`); return; }
    const on = r.on ? S.sp[r.on] : src;
    if (r.frames) for (const [id, f] of Object.entries(r.frames)) {
      const t = id === 'self' ? src : S.sp[id];
      if (!t || !t.def.frames) continue;
      if (f === 'next') {
        const keys = Object.keys(t.def.frames);
        t.frame = keys[(keys.indexOf(t.frame) + 1) % keys.length];
      } else t.frame = f;
      paintSprite(t);
    }
    for (const id of (r.hide || [])) { const t = S.sp[id]; if (t && !t.zone) { t.hidden = true; paintSprite(t); } }
    for (const id of (r.show || [])) {
      const t = S.sp[id];
      if (t && !t.zone) {
        t.hidden = false; t.rubbed = 0; t.rubDone = false;
        if (t.def.rub && t.def.rub.fade) t.el.style.opacity = 1;
        paintSprite(t);
      }
    }
    if (on && !on.zone) {
      if (r.loop) setLoop(on, r.loop === 'none' ? null : r.loop);
      if (r.anim) pulse(on, r.anim);
    }
    if (r.particles) {
      const p = r.particles;
      const at = p.on ? S.sp[p.on] : on;
      const pt = at ? emitPoint(at, p) : null;
      if (pt) {
        spawn(p, pt);
        if (p.loop) {
          const until = performance.now() + p.loop;
          const tick = () => {
            if (performance.now() > until || !scene) return;
            spawn({ ...p, n: Math.max(1, Math.round((p.n || 4) / 3)) }, emitPoint(at, p));
            S.timers.push(setTimeout(tick, p.every || 350));
          };
          S.timers.push(setTimeout(tick, p.every || 350));
        }
      }
    }
    if ('light' in r) setLight(r.light);
    if ('glow' in r) setGlow(r.glow);
    if (r.sound) Audio.play(r.sound);
    if (r.text) say(r.text);
    if (!S.found.has(rid)) {
      S.found.add(rid);
      saveFound();
      updateCounter();
      if (S.found.size === Object.keys(scene.reactions).length) setTimeout(() => say(scene.complete || 'このシーンの反応をぜんぶ見つけた！'), 1600);
    }
    if (r.then) S.timers.push(setTimeout(() => fire(r.then, src), r.thenDelay || 800));
  }

  function emitPoint(st, p) {
    if (st.zone) { const [x, y, w, h] = st.def.rect; return [x + w / 2, y + h / 2]; }
    const [w, h] = st.def.size;
    const [ax, ay] = p.from || [.5, .2]; // スプライト内の割合
    return [st.x + w * ax, st.y + h * ay];
  }

  function pulse(st, name) {
    const el = st.el;
    for (const a of ANIMS) el.classList.remove(`a-${a}`);
    if (st.loop) el.classList.remove(`l-${st.loop}`);
    void el.offsetWidth;
    el.classList.add(`a-${name}`);
    el.addEventListener('animationend', function f() {
      el.classList.remove(`a-${name}`);
      if (st.loop) el.classList.add(`l-${st.loop}`);
      el.removeEventListener('animationend', f);
    });
  }
  function setLoop(st, name) {
    if (st.loop) st.el.classList.remove(`l-${st.loop}`);
    st.loop = name;
    if (name) st.el.classList.add(`l-${name}`);
  }

  function setLight(v) {
    S.light = v;
    dimEl.style.opacity = v;
  }
  function setGlow(g) {
    S.glow = g;
    if (!g) { glowEl.classList.remove('on'); return; }
    const t = S.sp[g.on];
    if (!t) return;
    const [x, y] = emitPoint(t, { from: g.from || [.5, .2] });
    const r = (g.r || 60) * scale;
    glowEl.style.background = `radial-gradient(circle ${r}px at ${x * scale}px ${y * scale}px, ${g.color || '#ffcf70'}aa, ${g.color || '#ffcf70'}33 55%, transparent 100%)`;
    glowEl.classList.add('on');
  }

  /* ---------------- パーティクル ---------------- */
  // kind → 見た目と動き（単位はシーン単位）
  const PARTICLES = {
    hearts:  { txt: '♥', color: ['#ff8fb0', '#ff6f9a'], size: 6, dy: [-22, -34], dx: [-8, 8], t: 1.4 },
    steam:   { box: [2, 3], color: ['#ffffffbb', '#e8e8f0aa'], dy: [-14, -22], dx: [-4, 4], t: 1.6 },
    bubbles: { ring: true, size: [2, 5], color: ['#d8f4ff', '#ffffff'], dy: [-12, -26], dx: [-10, 10], t: 1.3 },
    sparkle: { txt: '✦', color: ['#ffe58a', '#fff6c8'], size: 5, dy: [-4, 4], dx: [-4, 4], t: .9, cls: 'twinkle', spread: 10 },
    zz:      { txt: 'z', color: ['#c9d6ff'], size: 6, dy: [-18, -26], dx: [4, 12], t: 1.8 },
    drops:   { box: [1, 2], color: ['#8ccad8', '#c8eef4'], dy: [-10, 10], dx: [-16, 16], t: .8 },
    dust:    { box: [1, 1], color: ['#d8ccb488', '#ffffff66'], dy: [-6, -12], dx: [-8, 8], t: 1.0 },
    notes:   { txt: '♪', color: ['#ffd27a', '#c9d6ff'], size: 6, dy: [-20, -30], dx: [-10, 10], t: 1.6 },
  };
  const rnd = (a, b) => a + Math.random() * (b - a);
  const pick = (a) => a[Math.floor(Math.random() * a.length)];
  function spawn(p, [x, y]) {
    const k = PARTICLES[p.kind];
    if (!k) return;
    const u = scale;
    for (let i = 0; i < (p.n || 6); i++) {
      const el = document.createElement('div');
      el.className = 'p' + (k.cls ? ` ${k.cls}` : '') + (k.txt ? ' txt' : '');
      const sp = k.spread || 3;
      const px = x + rnd(-sp, sp), py = y + rnd(-sp / 2, sp / 2);
      el.style.left = `${px * u}px`;
      el.style.top = `${py * u}px`;
      const col = pick(p.color ? [p.color] : k.color);
      if (k.txt) {
        el.textContent = k.txt;
        el.style.fontSize = `${k.size * u}px`;
        el.style.color = col;
        el.style.marginLeft = el.style.marginTop = `${-k.size * u / 2}px`;
      } else if (k.ring) {
        const s = rnd(k.size[0], k.size[1]) * u;
        Object.assign(el.style, { width: `${s}px`, height: `${s}px`, border: `${Math.max(1, u * .6)}px solid ${col}`, borderRadius: '50%' });
      } else {
        Object.assign(el.style, { width: `${k.box[0] * u}px`, height: `${k.box[1] * u}px`, background: col });
      }
      el.style.setProperty('--dx', `${rnd(k.dx[0], k.dx[1]) * u}px`);
      el.style.setProperty('--dy', `${rnd(k.dy[0], k.dy[1]) * u}px`);
      const t = k.t * rnd(.8, 1.2);
      el.style.setProperty('--t', `${t}s`);
      el.style.animationDelay = `${i * .06}s`;
      if (k.dy[1] > 0 && k.dy[0] < 0 && !k.cls) el.classList.add('fall');
      fxEl.appendChild(el);
      setTimeout(() => el.remove(), (t + i * .06) * 1000 + 100);
    }
  }

  /* ---------------- 音（WebAudio 合成。台帳で file を指定するとファイル優先） ---------------- */
  const SYNTH = {
    click:  (a) => { a.tone(1800, .03, 'square', .12); a.tone(900, .05, 'square', .06, 0, .03); },
    pop:    (a) => a.tone(520, .09, 'sine', .25, 1100),
    squeak: (a) => { a.tone(1300, .09, 'square', .07, 1900); a.tone(1700, .12, 'square', .06, 1100, .1); },
    purr:   (a) => { for (let i = 0; i < 10; i++) a.noise(.05, 260, .16, i * .07); },
    meow:   (a) => a.tone(620, .45, 'sawtooth', .05, 880, 0, 500),
    splash: (a) => { a.noise(.35, 1600, .25); a.noise(.2, 3200, .12, .08); },
    chime:  (a) => { a.tone(1318, .6, 'sine', .12); a.tone(1976, .5, 'sine', .07, 0, .08); },
    thud:   (a) => { a.tone(140, .12, 'sine', .3, 70); a.noise(.05, 600, .12); },
    swish:  (a) => a.noise(.12, 1200, .05),
    rub:    (a) => a.noise(.07, 2400, .05),
    bubble: (a) => { for (let i = 0; i < 3; i++) a.tone(700 + Math.random() * 700, .06, 'sine', .1, 1600, i * .07); },
    page:   (a) => { a.noise(.08, 3000, .1); a.noise(.1, 1800, .08, .09); },
    soft:   (a) => { a.noise(.18, 400, .2); a.tone(110, .15, 'sine', .15, 80); },
    sip:    (a) => { a.noise(.25, 900, .08); a.tone(300, .15, 'sine', .04, 200, .1); },
  };
  const Audio = (() => {
    let ctx = null, master = null;
    const files = {};
    function unlock() {
      if (ctx) { if (ctx.state === 'suspended') ctx.resume(); return; }
      try {
        ctx = new (window.AudioContext || window.webkitAudioContext)();
        master = ctx.createGain();
        master.gain.value = .8;
        master.connect(ctx.destination);
      } catch (e) { ctx = null; }
    }
    const api = {
      tone(f, dur, type = 'sine', vol = .2, f2 = 0, delay = 0, lp = 0) {
        const t = ctx.currentTime + delay;
        const o = ctx.createOscillator(), g = ctx.createGain();
        o.type = type;
        o.frequency.setValueAtTime(f, t);
        if (f2) o.frequency.exponentialRampToValueAtTime(f2, t + dur);
        g.gain.setValueAtTime(0, t);
        g.gain.linearRampToValueAtTime(vol, t + .008);
        g.gain.exponentialRampToValueAtTime(.0005, t + dur);
        let n = o;
        if (lp) { const fl = ctx.createBiquadFilter(); fl.frequency.value = lp * 3; o.connect(fl); n = fl; }
        n.connect(g); g.connect(master);
        o.start(t); o.stop(t + dur + .02);
      },
      noise(dur, freq = 1000, vol = .2, delay = 0) {
        const t = ctx.currentTime + delay;
        const len = Math.ceil(ctx.sampleRate * dur);
        const buf = ctx.createBuffer(1, len, ctx.sampleRate);
        const d = buf.getChannelData(0);
        for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
        const s = ctx.createBufferSource(), fl = ctx.createBiquadFilter(), g = ctx.createGain();
        s.buffer = buf; fl.type = 'bandpass'; fl.frequency.value = freq; fl.Q.value = .8;
        g.gain.setValueAtTime(vol, t);
        g.gain.exponentialRampToValueAtTime(.0005, t + dur);
        s.connect(fl); fl.connect(g); g.connect(master);
        s.start(t);
      },
    };
    async function playFile(url, fallback) {
      try {
        if (!(url in files)) {
          files[url] = fetch(url).then((r) => { if (!r.ok) throw new Error(r.status); return r.arrayBuffer(); })
            .then((b) => ctx.decodeAudioData(b)).catch(() => null);
        }
        const buf = await files[url];
        if (!buf) throw new Error('no buffer');
        const s = ctx.createBufferSource(), g = ctx.createGain();
        s.buffer = buf; g.gain.value = .9;
        s.connect(g); g.connect(master); s.start();
      } catch (e) {
        if (fallback && SYNTH[fallback]) SYNTH[fallback](api);
      }
    }
    function play(spec) {
      if (!ctx) return;
      if (typeof spec === 'string') { if (SYNTH[spec]) SYNTH[spec](api); return; }
      if (spec && spec.file) playFile(spec.file, spec.fallback);
      else if (spec && spec.fallback && SYNTH[spec.fallback]) SYNTH[spec.fallback](api);
    }
    return { unlock, play };
  })();

  /* ---------------- 記録・UI ---------------- */
  const key = () => `sprite-lab:found:${scene.id}`;
  function loadFound() { try { return JSON.parse(localStorage.getItem(key()) || '[]'); } catch (e) { return []; } }
  function saveFound() { try { localStorage.setItem(key(), JSON.stringify([...S.found])); } catch (e) { /* private mode */ } }
  function updateCounter() {
    const all = Object.keys(scene.reactions);
    $('#nFound').textContent = all.filter((k) => S.found.has(k)).length;
    $('#nTotal').textContent = all.length;
  }
  let sayT = 0;
  function say(t) {
    if (!t) return;
    statusEl.className = '';
    statusEl.textContent = t;
    clearTimeout(sayT);
  }
  function warn(m) {
    if (!warnings.includes(m)) warnings.push(m);
    statusEl.className = 'warn';
    statusEl.textContent = `台帳に警告 ${warnings.length} 件（「台帳」ボタンで確認）`;
  }
  function clearTimers() { if (S && S.timers) S.timers.forEach(clearTimeout); }
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

  function toggleHints(on) {
    const v = on ?? !document.body.classList.contains('hints');
    document.body.classList.toggle('hints', v);
    $('#hintBtn').setAttribute('aria-pressed', String(v));
  }

  function esc(s) { return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }
  function openPanel(title, html) {
    $('#panelTitle').textContent = title;
    $('#panelBody').innerHTML = html;
    $('#panel').hidden = false;
    $('#panelClose').focus();
  }
  function closePanel() { $('#panel').hidden = true; }

  function ledgerHTML() {
    const rows = scene.sprites.map((d) => {
      const st = S.sp[d.id];
      const img = d.frames ? Object.entries(d.frames).map(([k, v]) => `${esc(k)}: ${esc(v)}`).join('<br>') : esc(d.src);
      const r = d.op === 'drag'
        ? (d.drops || []).map((x) => `${x.on}${x.when ? `（${Object.entries(x.when).map(([k, v]) => `${k}=${[].concat(v).join('|')}`).join(', ')} のとき）` : ''} → ${x.reaction}`).concat(d.else && d.else.reaction ? [`それ以外 → ${d.else.reaction}`] : []).concat(d.tap ? [`タップ → ${[].concat(d.tap).join(' / ')}`] : []).join('<br>')
        : [].concat(d.reaction || []).join(' / ');
      return `<tr><td><code>${esc(d.id)}</code><br>${esc(d.label || '')}</td><td><code>${img}</code></td>
        <td>${d.pos.join(', ')}<br><small>今 ${Math.round(st.x)}, ${Math.round(st.y)}</small></td><td>${d.size.join('×')}</td>
        <td>${d.z || 0}</td><td>${(d.hit || [0, 0, ...d.size]).join(', ')}</td><td>${opName(d.op)}</td><td><code>${r}</code></td></tr>`;
    }).join('');
    const zones = scene.zones.map((z) => `<li><code>${esc(z.id)}</code> ${esc(z.label || '')} [${z.rect.join(', ')}]</li>`).join('');
    const warn = warnings.length
      ? `<p class="warn">警告 ${warnings.length} 件</p><ul class="warn">${warnings.map((w) => `<li>${esc(w)}</li>`).join('')}</ul>`
      : '<p>台帳チェック: 警告なし</p>';
    const entry = index.scenes.find((s) => s.id === scene.id);
    return `<p>ファイル: <code>sprite-lab/scenes/${esc(entry ? entry.file : '?')}</code>（単位はシーン座標 ${scene.size.join('×')}。hit はスプライト左上からの相対 [x, y, w, h]）</p>
      ${warn}
      <table><thead><tr><th>id</th><th>画像</th><th>位置</th><th>サイズ</th><th>z</th><th>当たり</th><th>操作</th><th>反応</th></tr></thead><tbody>${rows}</tbody></table>
      ${zones ? `<p>置き場所（zones）</p><ul>${zones}</ul>` : ''}`;
  }
  function listHTML() {
    return '<ul>' + Object.entries(scene.reactions).map(([k, r]) => S.found.has(k)
      ? `<li class="found">${esc(r.label || k)}</li>`
      : `<li class="unfound">？？？${r.hint ? `（${esc(r.hint)}）` : ''}</li>`).join('') + '</ul>';
  }

  $('#hintBtn').addEventListener('click', () => toggleHints());
  $('#ledgerBtn').addEventListener('click', () => scene && openPanel(`台帳: ${scene.title}`, ledgerHTML()));
  $('#listBtn').addEventListener('click', () => scene && openPanel(`見つけた反応 ${$('#nFound').textContent} / ${$('#nTotal').textContent}`, listHTML()));
  $('#zoomBtn').addEventListener('click', () => { fitAll = !fitAll; layout(); });
  $('#resetBtn').addEventListener('click', () => {
    if (!scene) return;
    try { localStorage.removeItem(key()); } catch (e) { /* noop */ }
    build();
    say('最初の状態に戻しました');
  });
  $('#panelClose').addEventListener('click', closePanel);
  $('#panel').addEventListener('click', (e) => { if (e.target.id === 'panel') closePanel(); });
  addEventListener('keydown', (e) => { if (e.key === 'Escape') closePanel(); });

  // 自動テスト・デバッグ用（台帳の中身を外から確かめる）
  window.spriteLab = {
    get scene() { return scene; },
    get found() { return S ? [...S.found] : []; },
    get warnings() { return warnings.slice(); },
    rectOf(id) { const st = S.sp[id]; const [x, y, w, h] = hitRect(st); const r = stage.getBoundingClientRect(); return { x: r.left + x * scale, y: r.top + y * scale, w: w * scale, h: h * scale }; },
    pos(id) { const st = S.sp[id]; return [st.x, st.y, st.z]; },
    scale: () => scale,
  };

  boot();
})();
