/* furnish 移動共通テスト（ページ内で評価される）。furnish_move_test.py が注入して window.__mt.* を順に呼ぶ。
 * 判定の基準は furnish.js の freeAt（足元楕円 9 点）と同じ式。描画順の基準だけは独立した式
 * （家具の床ポリゴンの上下の縁と足元の y を同じ x で比べる）で、実装の actorInFront と突き合わせる。
 */
(() => {
  const F = window.__furnish, S = F.S;
  const frame = () => new Promise((r) => requestAnimationFrame(r));
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const R = (v) => Math.round(v * 10) / 10;
  let rng = 12345;
  const rand = () => ((rng = (rng * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);

  // ---- 幾何（furnish.js の blockOf と同じ） ----
  function footPoly(cx, cy, r, l) { return [[cx + r - l, cy + r / 2 + l / 2], [cx + r + l, cy + r / 2 - l / 2], [cx - r + l, cy - r / 2 - l / 2], [cx - r - l, cy - r / 2 + l / 2]]; }
  function ellipsePoly(cx, cy, r, l) { const rx = r + l, ry = (r + l) / 2, p = []; for (let i = 0; i < 20; i++) { const a = i / 20 * Math.PI * 2; p.push([cx + Math.cos(a) * rx, cy + Math.sin(a) * ry]); } return p; }
  function block(it) {
    const b = it.block || {}, sh = it.shadow || {};
    let foot = (b.foot || sh.foot || [8, 8]).slice();
    if (it.flip) foot = [foot[1], foot[0]];
    const shape = b.shape || sh.shape || 'diamond', [cx, cy] = it.pos;
    return { it, cx, cy, r: foot[0], l: foot[1], shape, poly: shape === 'ellipse' ? ellipsePoly(cx, cy, foot[0], foot[1]) : footPoly(cx, cy, foot[0], foot[1]) };
  }
  // ポリゴンの x における上下の縁
  function spanAt(poly, x) {
    let top = Infinity, bot = -Infinity;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const [x0, y0] = poly[j], [x1, y1] = poly[i];
      if ((x0 - x) * (x1 - x) > 0 || x0 === x1) continue;
      const y = y0 + (y1 - y0) * (x - x0) / (x1 - x0);
      top = Math.min(top, y); bot = Math.max(bot, y);
    }
    return top <= bot ? [top, bot] : null;
  }
  function distToPoly(x, y, poly) {
    let best = Infinity;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const [ax, ay] = poly[j], [bx, by] = poly[i], vx = bx - ax, vy = by - ay;
      const t = Math.max(0, Math.min(1, ((x - ax) * vx + (y - ay) * vy) / (vx * vx + vy * vy)));
      best = Math.min(best, Math.hypot(x - ax - vx * t, y - ay - vy * t));
    }
    return best;
  }
  const byId = (id) => S.layout.items.find((i) => i.id === id);
  // 独立した描画順の期待値: true=手前 / false=奥 / null=判定対象外（x が床ポリゴンの外）
  function expectFront(it, x, y) {
    const sp = spanAt(block(it).poly, x);
    if (!sp) return null;
    if (y >= sp[1]) return true;
    if (y <= sp[0]) return false;
    return null;
  }
  function actualFront(id) {
    const L = F.drawList(), ai = L.findIndex((i) => i._actor), ii = L.findIndex((i) => i.id === id);
    return ai > ii;
  }
  // キャラ絵と家具絵の矩形が重なるか（重なるときだけ前後関係が見た目に出る）
  function spritesOverlap(it, x, y) {
    const a = S.layout.actor, g = F.geo(it);
    const ax = Math.round(x) - a.anchor[0], ay = Math.round(y) - a.anchor[1];
    return ax < g.x + g.w && ax + a.frame[0] > g.x && ay < g.y + g.h && ay + a.frame[1] > g.y;
  }

  // ---- 実行補助 ----
  async function reset(id, speed = 160) {
    const j = await (await fetch('furnish/layouts/' + id + '.json', { cache: 'no-cache' })).json();
    if (S.edit) F.setEdit(false);
    await F.applyLayout(j, true);
    document.querySelector('#layoutSel').value = id + '.json';
    S.layout.actor.speed = speed; S.keys.clear();
    await frame();
  }
  // 移動が終わるまで毎フレーム記録（位置・freeAt・各家具の前後）
  async function follow(timeout = 12000) {
    const tr = [], t0 = performance.now(); let still = 0;
    while (performance.now() - t0 < timeout) {
      await frame();
      const A = S.actor;
      tr.push({ x: A.x, y: A.y, free: A.seat ? true : F.freeAt(A.x, A.y), seat: A.seat, front: Object.fromEntries(S.layout.items.map((it) => [it.id, actualFront(it.id)])) });
      if (!A.path && !A.moving) { if (++still > 3) break; } else still = 0;
    }
    return tr;
  }
  // 区間を 0.25px 刻みで調べる（糸引きの直線が角を削っていないか）
  function segBad(pts) {
    let bad = 0, worst = null;
    for (let k = 1; k < pts.length; k++) {
      const [x0, y0] = pts[k - 1], [x1, y1] = pts[k], n = Math.ceil(Math.hypot(x1 - x0, y1 - y0) / 0.25);
      for (let i = 0; i <= n; i++) { const x = x0 + (x1 - x0) * i / n, y = y0 + (y1 - y0) * i / n; if (!F.freeAt(x, y)) { bad++; worst = worst || [R(x), R(y)]; } }
    }
    return { bad, worst };
  }
  const len = (pts) => pts.slice(1).reduce((s, p, i) => s + Math.hypot(p[0] - pts[i][0], p[1] - pts[i][1]), 0);
  // 検査図: 経路（水色）と、ずれ（桃）を SVG に重ねる
  function drawTrail(tr, marks = []) {
    const svg = document.querySelector('#overlay'), NS = 'http://www.w3.org/2000/svg';
    const pl = document.createElementNS(NS, 'polyline');
    pl.setAttribute('points', tr.map((p) => `${R(p.x)},${R(p.y)}`).join(' '));
    pl.setAttribute('style', 'fill:none;stroke:#3ff;stroke-width:0.8;opacity:.9');
    svg.append(pl);
    for (const [x, y, c] of marks) {
      const e = document.createElementNS(NS, 'circle');
      e.setAttribute('cx', x); e.setAttribute('cy', y); e.setAttribute('r', 2.2);
      e.setAttribute('style', `fill:none;stroke:${c || '#f6c'};stroke-width:1`);
      svg.append(e);
    }
  }
  const result = (name, checks, info = {}) => ({ name, pass: checks.every((c) => c.ok), checks, ...info });
  const ck = (ok, msg) => ({ ok: !!ok, msg });
  const outward = (it, k) => {
    // 家具の床ポリゴンの 4 辺の外側 k px の点（前=下の 2 辺 / 奥=上の 2 辺）
    const b = block(it), P = footPoly(b.cx, b.cy, b.r, b.l);
    const mid = (a, c) => [(a[0] + c[0]) / 2, (a[1] + c[1]) / 2], n = (x, y) => { const m = Math.hypot(x, y); return [x / m * k, y / m * k]; };
    const add = (p, v) => [p[0] + v[0], p[1] + v[1]];
    return { frontR: add(mid(P[0], P[1]), n(1, 2)), frontL: add(mid(P[3], P[0]), n(-1, 2)), backL: add(mid(P[3], P[2]), n(-1, -2)), backR: add(mid(P[2], P[1]), n(1, -2)), b };
  };
  const freeNear = (p) => { for (let k = 0; k < 40; k += 2) for (const [dx, dy] of [[0, 0], [k, 0], [-k, 0], [0, k / 2], [0, -k / 2]]) if (F.freeAt(p[0] + dx, p[1] + dy)) return [p[0] + dx, p[1] + dy]; return null; };

  // ---- 1. 家具回り込み ----
  async function around(layout) {
    await reset(layout);
    const checks = [], trails = [];
    for (const id of ['table', 'chair']) {
      const it = byId(id), o = outward(it, 10);
      for (const [a, b] of [['frontR', 'backL'], ['frontL', 'backR']]) {
        const s = freeNear(o[a]), g = freeNear(o[b]);
        if (!s || !g) { checks.push(ck(true, `${id} ${a}->${b}: 端点が壁際で取れない（対象外）`)); continue; }
        F.placeActor(s[0], s[1]);
        // 直線が家具を横切る組だけを検査する
        const crosses = segBad([s, g]).bad > 0;
        F.walkTo(g[0], g[1]);
        // 細分検査は計画経路の線分で行う（フレーム間の弦は曲がり角の内側を削るので検査に使わない）
        const plan = [s, ...(S.actor.path || []).map((q) => q.slice())];
        const tr = await follow();
        const pts = tr.map((p) => [p.x, p.y]), end = pts[pts.length - 1];
        const bad = tr.filter((p) => !p.free).length, sb = segBad(plan);
        trails.push(...tr);
        checks.push(ck(crosses && bad === 0 && sb.bad === 0 && Math.hypot(end[0] - g[0], end[1] - g[1]) < 2 && len(pts) > Math.hypot(g[0] - s[0], g[1] - s[1]),
          `${id} ${a}->${b}: 直線は家具を横切る=${crosses} 到着誤差 ${R(Math.hypot(end[0] - g[0], end[1] - g[1]))}px 経路 ${R(len(pts))}/直線 ${R(Math.hypot(g[0] - s[0], g[1] - s[1]))} めり込みフレーム ${bad} 細分 ${sb.bad}`));
      }
    }
    drawTrail(trails);
    return result(`around:${layout}`, checks);
  }

  // ---- 2. テーブル裏通過（奥の 2 辺の外を通り、その間ずっとテーブルの奥に描かれる） ----
  async function behind(layout) {
    await reset(layout);
    const it = byId('table'), checks = [];
    const o = outward(it, 12), s = freeNear(o.backL), g = freeNear(o.backR);
    F.placeActor(s[0], s[1]);
    F.walkTo(g[0], g[1]);
    const tr = await follow(), end = tr[tr.length - 1];
    let wentFront = 0, wrong = 0, overlapN = 0; const marks = [];
    for (const p of tr) {
      const e = expectFront(it, p.x, p.y);
      if (e === true) wentFront++;
      if (e !== null && spritesOverlap(it, p.x, p.y)) { overlapN++; if (p.front.table !== e) { wrong++; marks.push([R(p.x), R(p.y)]); } }
    }
    checks.push(ck(Math.hypot(end.x - g[0], end.y - g[1]) < 2, `裏の端まで到着（誤差 ${R(Math.hypot(end.x - g[0], end.y - g[1]))}px）`));
    checks.push(ck(wentFront === 0, `テーブルの手前側へ回らない（手前フレーム ${wentFront}）`));
    checks.push(ck(tr.every((p) => p.free), 'めり込みなし'));
    checks.push(ck(overlapN > 0 && wrong === 0, `絵が重なる ${overlapN} フレームすべてテーブルの奥に描画（食い違い ${wrong}）`));
    drawTrail(tr, marks);
    return result(`behind:${layout}`, checks, { from: s.map(R), to: g.map(R) });
  }

  // ---- 3. 斜め貫通なし（乱数経路 200 本を細分検査 + 矢印キーの斜め押しで家具の角・壁へ） ----
  async function diagonal(layout) {
    await reset(layout);
    const checks = [], G = () => S.grid;
    F.findPath(S.actor.x, S.actor.y, S.actor.x, S.actor.y);
    let n = 0, badPaths = 0, worst = null; rng = 777;
    while (n < 200) {
      const s = [rand() * 480, 120 + rand() * 150], g = [rand() * 480, 120 + rand() * 150];
      if (!F.freeAt(s[0], s[1])) continue;
      const p = F.findPath(s[0], s[1], g[0], g[1]); n++;
      if (!p) continue;
      const sb = segBad([s, ...p]);
      if (sb.bad) { badPaths++; worst = worst || { s: s.map(R), g: g.map(R), at: sb.worst }; }
    }
    checks.push(ck(badPaths === 0, `乱数経路 200 本の糸引き直線（0.25px 細分）: 角削り ${badPaths} 本${worst ? ' 例 ' + JSON.stringify(worst) : ''}`));
    // 格子の斜め移動で塞がれた角を擦り抜けていないか（findPath の格子経路そのものを、隣り合う 2 格子の両脇で確認）
    let cut = 0; rng = 99;
    for (let t = 0; t < 100; t++) {
      const s = [rand() * 480, 120 + rand() * 150], g = [rand() * 480, 120 + rand() * 150];
      if (!F.freeAt(s[0], s[1])) continue;
      const p = F.findPath(s[0], s[1], g[0], g[1]); if (!p) continue;
      const { gw, ok } = G(), pts = [s, ...p];
      for (let k = 1; k < pts.length; k++) {
        const i0 = Math.floor(pts[k - 1][0] / 3), j0 = Math.floor(pts[k - 1][1] / 3), i1 = Math.floor(pts[k][0] / 3), j1 = Math.floor(pts[k][1] / 3);
        if (Math.abs(i1 - i0) === 1 && Math.abs(j1 - j0) === 1 && (!ok[j0 * gw + i1] || !ok[j1 * gw + i0])) cut++;
      }
    }
    // 矢印キー斜め押し: 各家具の 4 角へ向かって 1.2 秒押し続ける
    S.layout.actor.speed = 46;
    let pen = 0, frames = 0; const tr = [];
    for (const it of S.layout.items) {
      const b = block(it);
      for (const [kx, ky] of [[1, 1], [-1, 1], [1, -1], [-1, -1]]) {
        const st = freeNear([b.cx - kx * (b.r + b.l + 14), b.cy - ky * ((b.r + b.l) / 2 + 10)]);
        if (!st) continue;
        F.placeActor(st[0], st[1]);
        S.keys.clear(); S.keys.add(kx > 0 ? 'ArrowRight' : 'ArrowLeft'); S.keys.add(ky > 0 ? 'ArrowDown' : 'ArrowUp');
        const t0 = performance.now();
        while (performance.now() - t0 < 1200) { await frame(); frames++; tr.push({ x: S.actor.x, y: S.actor.y }); if (!F.freeAt(S.actor.x, S.actor.y)) pen++; for (const q of S.layout.items) if (q.block !== false && inside(block(q).poly, S.actor.x, S.actor.y)) pen++; }
        S.keys.clear();
      }
    }
    // 斜めの壁へも（左上・右上の壁に向かって）
    for (const [x, y, kx] of [[120, 200, -1], [360, 200, 1]]) {
      F.placeActor(x, y); S.keys.clear(); S.keys.add(kx > 0 ? 'ArrowRight' : 'ArrowLeft'); S.keys.add('ArrowUp');
      const t0 = performance.now();
      while (performance.now() - t0 < 2500) { await frame(); frames++; tr.push({ x: S.actor.x, y: S.actor.y }); if (!F.freeAt(S.actor.x, S.actor.y)) pen++; }
      S.keys.clear();
    }
    checks.push(ck(pen === 0, `矢印キー斜め押し ${frames} フレーム: めり込み ${pen}`));
    checks.push(ck(cut === 0, '格子の角擦り抜け 0'));
    drawTrail(tr);
    return result(`diagonal:${layout}`, checks);
  }
  function inside(poly, x, y) { let c = false; for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) { const [xi, yi] = poly[i], [xj, yj] = poly[j]; if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) c = !c; } return c; }

  // ---- 4. 遮蔽切替（各家具の前→横→奥を一周。絵が重なるフレームで独立判定と実装の描画順を突き合わせる） ----
  async function occlusion(layout) {
    await reset(layout, 120);
    const checks = [], all = [], marks = [];
    for (const it of S.layout.items) {
      const o = outward(it, 9), ring = ['frontR', 'backR', 'backL', 'frontL', 'frontR'].map((k) => freeNear(o[k])).filter(Boolean);
      F.placeActor(ring[0][0], ring[0][1]);
      let n = 0, wrong = 0, flips = 0, last = null, sawF = false, sawB = false;
      for (const g of ring.slice(1)) {
        F.walkTo(g[0], g[1]);
        const tr = await follow(); all.push(...tr);
        for (const p of tr) {
          const e = expectFront(it, p.x, p.y);
          if (e === null || !spritesOverlap(it, p.x, p.y)) continue;
          n++; if (e) sawF = true; else sawB = true;
          if (p.front[it.id] !== e) { wrong++; marks.push([R(p.x), R(p.y)]); }
          if (last !== null && p.front[it.id] !== last) flips++;
          last = p.front[it.id];
        }
      }
      // 奥の 2 辺の外が壁（歩けない）なら奥へは回れないので、手前だけで判定
      const backOpen = F.freeAt(...o.backL) || F.freeAt(...o.backR);
      checks.push(ck(n > 0 && sawF && (sawB || !backOpen) && wrong === 0, `${it.id}: 重なる ${n} フレーム、手前=${sawF} 奥=${sawB}${backOpen ? '' : '（奥は壁で通れない）'}、食い違い ${wrong}、切替 ${flips} 回`));
    }
    // 着席中は椅子の直後（座面の上）
    const ch = byId('chair'); F.interact(ch); await follow();
    const L = F.drawList(), ai = L.findIndex((i) => i._actor), ci = L.findIndex((i) => i.id === 'chair');
    checks.push(ck(S.actor.seat === 'chair' && ai === ci + 1, `着席中は椅子の直後に描画（キャラ ${ai + 1} / 椅子 ${ci + 1}）`));
    F.standUp();
    drawTrail(all, marks);
    return result(`occlusion:${layout}`, checks);
  }

  // ---- 5. 家具移動後の当たり更新（実ドラッグは py 側。ここは前後の検査） ----
  const M = {};
  async function moveSetup() {
    await reset('default');
    const t = byId('table'); M.before = t.pos.slice(); M.oldPoly = block(t).poly;
    F.findPath(S.actor.x, S.actor.y, 100, 240); M.oldKey = S.grid.key;
    return { name: 'move:setup', pass: true, checks: [], table: t.pos };
  }
  async function moveCheck() {
    await frame(); await frame();
    const t = byId('table'), checks = [], nb = block(t);
    const dx = t.pos[0] - M.before[0], dy = t.pos[1] - M.before[1];
    checks.push(ck(Math.abs(dx) >= 30, `ドラッグでテーブルが動いた (${dx}, ${dy})`));
    // 旧位置にだけ入っていた点は歩ける / 新位置の中心は歩けない
    const oc = [M.before[0], M.before[1]];
    checks.push(ck(F.freeAt(oc[0], oc[1]) && !inside(nb.poly, oc[0], oc[1]), `旧中心 (${oc}) が歩ける`));
    checks.push(ck(!F.freeAt(nb.cx, nb.cy), `新中心 (${nb.cx}, ${nb.cy}) は歩けない`));
    F.findPath(S.actor.x, S.actor.y, 100, 240);
    checks.push(ck(S.grid.key !== M.oldKey, '経路格子が作り直された'));
    // 旧位置を真っすぐ通る経路が引ける（新位置は避ける）
    const o = outward(t, 10), s = freeNear(o.frontL), g = freeNear(o.backR);
    F.placeActor(s[0], s[1]); F.walkTo(g[0], g[1]);
    const plan = [s, ...(S.actor.path || []).map((q) => q.slice())];
    const tr = await follow(), pts = tr.map((p) => [p.x, p.y]);
    checks.push(ck(tr.every((p) => p.free) && segBad(plan).bad === 0, `新位置のまわりを回り込み、めり込みなし（${tr.length} フレーム）`));
    const throughOld = pts.filter(([x, y]) => inside(M.oldPoly, x, y)).length;
    checks.push(ck(true, `旧位置の床を通過したフレーム ${throughOld}（参考）`));
    drawTrail(tr);
    return result('move:after-drag', checks, { table: t.pos });
  }
  // 歩行中に家具を経路上へ置かれたら引き直す / キャラの上に置かれたら押し出す
  async function moveOnto() {
    const l = byId('lamp'), A = S.actor;
    // キャラをランプの右下へ置き、ランプの真上をキャラへ寄せるドラッグ量を返す
    F.placeActor(l.pos[0] + 40, l.pos[1] + 40);
    return { name: 'move:onto-setup', pass: true, checks: [], from: [l.pos[0], l.pos[1] - 40], to: [A.x, A.y - 40], actor: [A.x, A.y] };
  }
  async function moveOntoCheck(actor) {
    await frame();
    const l = byId('lamp'), A = S.actor, checks = [];
    checks.push(ck(Math.hypot(l.pos[0] - actor[0], l.pos[1] - actor[1]) < 12, `ランプをキャラの足元へ (${l.pos})`));
    checks.push(ck(F.freeAt(A.x, A.y), `キャラが押し出された (${R(A.x)}, ${R(A.y)}) 移動 ${R(Math.hypot(A.x - actor[0], A.y - actor[1]))}px`));
    return result('move:onto-actor', checks);
  }
  async function moveWalkSetup() {
    await reset('default', 40);
    const t = byId('table'), o = outward(t, 10);
    const s = freeNear([o.frontL[0] - 30, o.frontL[1] + 5]), g = [S.actor.x, S.actor.y];
    F.placeActor(s[0], s[1]); F.walkTo(g[0], g[1]); M.goal = g;
    return { name: 'move:walk-setup', pass: true, checks: [] };
  }
  async function moveWalkCheck() {
    const tr = await follow(), end = tr[tr.length - 1], checks = [];
    checks.push(ck(tr.every((p) => p.free), `歩行中にテーブルを動かしてもめり込みなし（${tr.length} フレーム）`));
    checks.push(ck(Math.hypot(end.x - M.goal[0], end.y - M.goal[1]) < 3, `目的地へ到着（誤差 ${R(Math.hypot(end.x - M.goal[0], end.y - M.goal[1]))}px）`));
    drawTrail(tr);
    return result('move:during-walk', checks, { table: byId('table').pos });
  }

  // ---- 6. JSON 再読込（書き出し → 読み込みで当たり・経路・キャラが同じ。UI の読み込みボタン経由も） ----
  function snapshot() {
    const bl = S.layout.items.map((it) => { const b = block(it); return [it.id, b.cx, b.cy, b.r, b.l, b.shape]; });
    const qs = [[60, 240], [440, 240], [250, 150], [120, 214], [374, 205]];
    const paths = qs.map(([x, y]) => { const p = F.findPath(S.actor.x, S.actor.y, x, y); return p ? p.map((q) => q.map(R)) : null; });
    const freeMap = []; for (let y = 120; y < 270; y += 4) for (let x = 0; x < 480; x += 4) freeMap.push(F.freeAt(x, y) ? 1 : 0);
    return JSON.stringify({ bl, a: [Math.round(S.actor.x), Math.round(S.actor.y), S.actor.dir, S.actor.seat], paths, free: freeMap.join('') });
  }
  async function jsonReload() {
    const checks = [];
    for (const layout of ['default', 'alt']) {
      await reset(layout);
      // 家具を JSON の外から動かした状態にしてから書き出す
      const t = byId('chair'); t.pos = [t.pos[0] + 6, t.pos[1] + 3];
      F.placeActor(S.actor.x - 20, S.actor.y + 6);
      const a0 = snapshot(), text = F.exportJSON();
      document.querySelector('#importBtn').click();
      document.querySelector('#json').value = text;
      document.querySelector('#applyBtn').click();
      await sleep(300); await frame();
      const a1 = snapshot();
      checks.push(ck(a0 === a1 && document.querySelector('#modal').hidden, `${layout}: 書き出し→読み込みボタンで当たり・経路 5 本・歩行マップ・キャラが一致`));
      // 元に戻す: JSON の初期配置の当たりに戻る
      document.querySelector('#resetBtn').click(); await sleep(300); await frame();
      const j = await (await fetch('furnish/layouts/' + layout + '.json')).json();
      const bc = byId('chair');
      checks.push(ck(bc.pos.join() === j.items.find((i) => i.id === 'chair').pos.join() && !F.freeAt(bc.pos[0], bc.pos[1]), `${layout}: 元に戻すで椅子の当たりも元位置`));
      // 着席状態の往復
      F.interact(byId('chair')); S.layout.actor.speed = 160; await follow();
      const seated = S.actor.seat, t2 = F.exportJSON();
      await F.applyLayout(JSON.parse(t2), false); await frame();
      checks.push(ck(seated === 'chair' && S.actor.seat === 'chair', `${layout}: 着席状態も書き出し→読み込みで再現`));
    }
    // 配置切替（セレクタ）で格子が古いまま残らない
    const sel = document.querySelector('#layoutSel');
    await reset('default'); F.findPath(S.actor.x, S.actor.y, 60, 240); const k0 = S.grid.key;
    sel.value = 'alt.json'; sel.onchange(); await sleep(400); F.findPath(S.actor.x, S.actor.y, 60, 240);
    checks.push(ck(S.grid.key !== k0 && !F.freeAt(318, 212), '配置切替で当たりが切り替わる（B のテーブル位置が歩けない）'));
    return result('json-reload', checks);
  }

  // ---- 8. 到達不能停止 ----
  async function reachable() {
    // 初期位置から 4 近傍+角規則で行ける格子
    F.findPath(S.actor.x, S.actor.y, S.actor.x, S.actor.y);
    const { gw, gh, ok } = S.grid, seen = new Uint8Array(gw * gh);
    const s0 = Math.floor(S.actor.y / 3) * gw + Math.floor(S.actor.x / 3), q = [s0]; seen[s0] = 1;
    while (q.length) {
      const k = q.pop(), x = k % gw, y = (k / gw) | 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const nx = x + dx, ny = y + dy, n = ny * gw + nx;
        if (nx < 0 || ny < 0 || nx >= gw || ny >= gh || seen[n] || !ok[n]) continue;
        if (dx && dy && (!ok[y * gw + nx] || !ok[ny * gw + x])) continue;
        seen[n] = 1; q.push(n);
      }
    }
    return { gw, gh, ok, seen };
  }
  async function stopCase(label, tx, ty, checks, all) {
    const A = S.actor, x0 = A.x, y0 = A.y;
    const okWalk = F.walkTo(tx, ty, () => {});
    const tr = await follow(); all.push(...tr);
    // 止まった後 30 フレーム動かない（目的地の手前で行ったり来たりしない）
    const sx = A.x, sy = A.y; let jitter = 0;
    for (let i = 0; i < 30; i++) { await frame(); jitter = Math.max(jitter, Math.hypot(A.x - sx, A.y - sy)); }
    const st = document.querySelector('#status').textContent;
    const moved = Math.hypot(sx - x0, sy - y0), gap = Math.hypot(sx - tx, (sy - ty) * 2);
    return { okWalk, moved, gap, jitter, st, free: F.freeAt(sx, sy), path: A.path, tr, end: [sx, sy] };
  }
  async function unreachable(layout) {
    await reset(layout);
    const checks = [], all = [], marks = [];
    const home = [S.actor.x, S.actor.y];
    const cases = [['壁の中', 240, 60], ['テーブルの中', byId('table').pos[0], byId('table').pos[1]], ['ランプの中', byId('lamp').pos[0], byId('lamp').pos[1]], ['床の外（左下）', 4, 268]];
    // 歩けるが行けない隙間（閉じた隙間）の画素
    const R0 = await reachable(); const pocket = [];
    for (let j = 0; j < R0.gh; j++) for (let i = 0; i < R0.gw; i++) if (R0.ok[j * R0.gw + i] && !R0.seen[j * R0.gw + i]) pocket.push([i * 3 + 1.5, j * 3 + 1.5]);
    let px = null;
    if (!pocket.length) {
      // 格子に乗らない細い隙間: freeAt=true だが近くの格子がすべて行けない画素
      for (let y = 120; y < 270 && !px; y++) for (let x = 0; x < 480 && !px; x++) if (F.freeAt(x + 0.5, y + 0.5)) {
        const i = Math.floor(x / 3), j = Math.floor(y / 3);
        if (!R0.seen[j * R0.gw + i] && !R0.ok[j * R0.gw + i]) { let near = false; for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) if (R0.seen[(j + dj) * R0.gw + i + di]) near = true; if (!near) px = [x + 0.5, y + 0.5]; }
      }
    }
    if (pocket.length) cases.push(['閉じた隙間（格子）', ...pocket[0]]);
    if (px) cases.push(['閉じた隙間（画素）', ...px]);
    for (const [label, tx, ty] of cases) {
      F.placeActor(home[0], home[1]);
      const r = await stopCase(label, tx, ty, checks, all);
      marks.push([tx, ty, '#f66']);
      checks.push(ck(r.free && !r.path && r.jitter < 0.01 && (r.moved > 5 || /行けない/.test(r.st)),
        `${label} (${R(tx)}, ${R(ty)}): ${r.moved > 5 ? '近くまで歩いて停止' : '動かず停止'} 移動 ${R(r.moved)}px 残り ${R(r.gap)} 停止後の揺れ ${R(r.jitter)} 「${r.st}」`));
      if (label.startsWith('閉じた')) checks.push(ck(r.moved > 5, `${label}: 手前まで歩いて止まる（その場で固まらない）`));
    }
    // キャラ自身が閉じた隙間にいる: どこをタップしても例外なく止まる
    if (pocket.length || px) {
      const p = pocket[0] || px; S.actor.x = p[0]; S.actor.y = p[1]; S.actor.path = null; F.render();
      let err = null; try { F.walkTo(60, 240); await follow(3000); } catch (e) { err = e.message; }
      checks.push(ck(!err && F.freeAt(S.actor.x, S.actor.y) && !S.actor.path, `隙間に閉じ込められた状態からのタップ: 例外なし・停止（${document.querySelector('#status').textContent}）`));
    }
    F.placeActor(home[0], home[1]);
    drawTrail(all, marks);
    return result(`unreachable:${layout}`, checks, { pockets: pocket.length, pixelGap: px });
  }

  // ---- 9. 接近停止位置（各家具を 4 か所から使う） ----
  async function approach(layout) {
    await reset(layout);
    const checks = [], all = [], marks = [];
    const starts = [[S.actor.x, S.actor.y], [60, 238], [440, 245], [250, 150]].map(freeNear).filter(Boolean);
    const reach = S.layout.actor.reach, ra = S.layout.actor.radius[0];
    for (const it of S.layout.items) {
      for (const st of starts) {
        await reset(layout); F.placeActor(st[0], st[1]);
        if (it.light) F.setLamp(false, true);
        F.interact(it);
        const tr = await follow(); all.push(...tr);
        const A = S.actor, b = block(it), msg = document.querySelector('#status').textContent;
        const d = distToPoly(A.x, A.y, b.poly), pl = len(tr.map((p) => [p.x, p.y]));
        marks.push([R(A.x), R(A.y), '#ff0']);
        const tag = `${it.id} ← (${st.map(Math.round)})`;
        if (it.seat) {
          checks.push(ck(A.seat === it.id && /座った/.test(msg), `${tag}: 着席「${msg}」 歩行 ${R(pl)}px`));
        } else if (it.light) {
          const reachOk = Math.hypot(A.x - b.cx, (A.y - b.cy) * 2) <= b.r + b.l + reach + 6;
          checks.push(ck(reachOk && S.lampOn && A.dir && F.freeAt(A.x, A.y), `${tag}: 停止 (${R(A.x)}, ${R(A.y)}) 縁から ${R(d)}px 点灯=${S.lampOn} 向き ${A.dir}「${msg}」`));
        } else {
          checks.push(ck(d <= ra + reach && F.freeAt(A.x, A.y) && /そば/.test(msg), `${tag}: 停止 (${R(A.x)}, ${R(A.y)}) 縁から ${R(d)}px（上限 ${ra + reach}） 向き ${A.dir}「${msg}」 歩行 ${R(pl)}px`));
        }
        if (!it.seat) {
          // 家具の方を向いて止まる
          const want = (() => { const dx = it.pos[0] - A.x, dy = (it.pos[1] - A.y) * 2; return Math.abs(dx) >= Math.abs(dy) * 1.2 ? (dx < 0 ? 'left' : 'right') : (dy < 0 ? 'up' : 'down'); })();
          checks.push(ck(A.dir === want, `${tag}: 家具の方を向く（${A.dir} / 期待 ${want}）`));
          // 遠回りしない: 出発点に近い側の縁で止まる（最短の到達点の 1.35 倍 + 12px 以内）
          const opt = optimalApproach(st, it, b);
          checks.push(ck(opt == null || pl <= opt * 1.35 + 12, `${tag}: 歩行 ${R(pl)}px / 最短の届く位置まで ${opt == null ? '-' : R(opt)}px`));
        }
      }
    }
    drawTrail(all, marks);
    return result(`approach:${layout}`, checks);
  }
  // 格子上のダイクストラ: 出発点から「家具に手が届く」格子までの最短距離（px）
  function optimalApproach(st, it, b) {
    F.findPath(st[0], st[1], st[0], st[1]);
    const { gw, gh, ok } = S.grid, D = new Float32Array(gw * gh).fill(Infinity);
    const s0 = Math.floor(st[1] / 3) * gw + Math.floor(st[0] / 3); if (!ok[s0]) return null;
    D[s0] = 0; const ra = S.layout.actor.radius[0], reach = S.layout.actor.reach;
    // 二分ヒープ
    const H = [[0, s0]];
    const hpush = (e) => { H.push(e); let i = H.length - 1; while (i) { const p = (i - 1) >> 1; if (H[p][0] <= H[i][0]) break; [H[p], H[i]] = [H[i], H[p]]; i = p; } };
    const hpop = () => { const t = H[0], l = H.pop(); if (H.length) { H[0] = l; let i = 0; for (;;) { const a = 2 * i + 1, b = a + 1; let m = i; if (a < H.length && H[a][0] < H[m][0]) m = a; if (b < H.length && H[b][0] < H[m][0]) m = b; if (m === i) break; [H[m], H[i]] = [H[i], H[m]]; i = m; } } return t; };
    const good = (x, y) => (it.light ? Math.hypot(x - b.cx, (y - b.cy) * 2) <= b.r + b.l + reach + 6 : distToPoly(x, y, b.poly) <= ra + reach);
    while (H.length) {
      const [d, k] = hpop();
      if (d > D[k]) continue;
      const x = k % gw, y = (k / gw) | 0;
      if (good(x * 3 + 1.5, y * 3 + 1.5)) return d * 3;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const nx = x + dx, ny = y + dy, n = ny * gw + nx;
        if ((!dx && !dy) || nx < 0 || ny < 0 || nx >= gw || ny >= gh || !ok[n]) continue;
        if (dx && dy && (!ok[y * gw + nx] || !ok[ny * gw + x])) continue;
        const nd = d + (dx && dy ? 1.414 : 1); if (nd < D[n]) { D[n] = nd; hpush([nd, n]); }
      }
    }
    return null;
  }

  // ---- 7. スマホ移動（py 側でタッチ。ここは前後の検査） ----
  async function mobileSetup() { await reset('default', 46); M.m0 = [S.actor.x, S.actor.y]; const r = document.querySelector('#scene').getBoundingClientRect(); return { name: 'mobile:setup', pass: true, checks: [], scene: [R(r.width), R(r.height)], viewport: [innerWidth, innerHeight] }; }
  async function mobileCheck(target, label) {
    const tr = await follow(15000), end = tr[tr.length - 1], checks = [];
    const A = S.actor, st = document.querySelector('#status').textContent;
    checks.push(ck(Math.hypot(end.x - target[0], end.y - target[1]) < 3 && tr.every((p) => p.free) && tr.length > 5, `${label}: タップ先 (${target}) へ到着 誤差 ${R(Math.hypot(end.x - target[0], end.y - target[1]))}px、めり込みなし（${tr.length} フレーム）「${st}」`));
    drawTrail(tr); void A;
    return result(`mobile:${label}`, checks);
  }
  async function mobileLamp() {
    const tr = await follow(15000), checks = [], st = document.querySelector('#status').textContent;
    checks.push(ck(S.lampOn && tr.every((p) => p.free), `タップでランプまで歩いて点灯（${tr.length} フレーム）「${st}」`));
    drawTrail(tr);
    return result('mobile:lamp-tap', checks);
  }
  async function mobileSit() {
    const tr = await follow(15000), checks = [], st = document.querySelector('#status').textContent;
    checks.push(ck(S.actor.seat === 'chair', `タップで椅子まで歩いて着席「${st}」`));
    drawTrail(tr);
    return result('mobile:chair-tap', checks);
  }

  // モフ反例（試遊で見つかった描画順の食い違い）を固定座標で再現し、独立式と突き合わせる
  async function counter(layout, actor, moves = {}, want = {}) {
    await reset(layout);
    for (const [id, p] of Object.entries(moves)) byId(id).pos = p.slice();
    F.render(); F.placeActor(actor[0], actor[1]); await frame();
    const A = S.actor, checks = [];
    const at = [R(A.x), R(A.y)];
    checks.push(ck(Math.hypot(A.x - actor[0], A.y - actor[1]) < 0.01, `キャラを (${actor}) に置けた（実位置 ${at}）`));
    const order = F.drawList().map((i) => (i._actor ? '★人物' : i.id));
    for (const it of S.layout.items) {
      if (!spritesOverlap(it, A.x, A.y)) continue;
      const ex = expectFront(it, A.x, A.y), ac = actualFront(it.id);
      if (it.id in want) checks.push(ck(want[it.id] === ac, `${it.id}: 反例の正解 ${want[it.id] ? '手前' : '奥'} / 実装 ${ac ? '手前' : '奥'}`));
      if (ex === null) { checks.push(ck(true, `${it.id}: 足元 x が床ポリゴンの外か縦範囲内（独立式は対象外）`)); continue; }
      checks.push(ck(ex === ac, `${it.id}: 独立式 ${ex ? '手前' : '奥'} / 実装 ${ac ? '手前' : '奥'}`));
    }
    for (const id of Object.keys(want)) checks.push(ck(spritesOverlap(byId(id), A.x, A.y), `${id} と絵が重なる（反例の前提）`));
    const tag = Object.keys(moves).length ? `${layout}+${Object.entries(moves).map(([k, p]) => `${k}@${p}`).join(',')}` : layout;
    return result(`counter:${tag}:${actor}`, checks, { order });
  }
  window.__mt = { counter, around, behind, diagonal, occlusion, moveSetup, moveCheck, moveOnto, moveOntoCheck, moveWalkSetup, moveWalkCheck, jsonReload, unreachable, approach, mobileSetup, mobileCheck, mobileLamp, mobileSit, reset };
})();
