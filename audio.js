// Pixel Workbench — WebAudio 合成 ＋ 一部ファイル音（assets/sfx/、sfx-skill で合成した WAV）
// AudioContext は最初のユーザー操作で SND.init() されるまで作らない（自動再生しない）。
// ファイル音が読めない（file:// で開いた・404・デコード失敗・未対応ブラウザ）ときは従来の合成音で鳴らす。
'use strict';

const SND = (() => {
  let ctx = null, master, noiseBuf;

  // ---------- ファイル音（ランプ・引き出し・コーヒー） ----------
  // gain は既存の合成音と同じ聞こえ方になるよう、同じ master→compressor を通した RMS で合わせた値
  const FILE_SFX = {
    lamp:   { urls: ['assets/sfx/lamp_click_01.wav', 'assets/sfx/lamp_click_02.wav'], gain: 0.50 },
    drawer: { urls: ['assets/sfx/drawer_slide_01.wav', 'assets/sfx/drawer_slide_02.wav'], gain: 0.28 },
    tink:   { urls: ['assets/sfx/coffee_tink_01.wav', 'assets/sfx/coffee_tink_02.wav'], gain: 0.18 },
  };
  const fileBufs = {}; // key -> AudioBuffer[]（読めたものだけ）
  const fileTurn = {}; // key -> 次に鳴らすバリアント番号（交互）
  // AudioBuffer はコンテキストに依存しないので、ページ読み込み時に OfflineAudioContext でデコードしておく
  // （ユーザー操作前でも音は出ない。最初のタップから即ファイル音で鳴らせる）
  function preloadFiles() {
    const OAC = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    if (!OAC || !window.fetch) return;
    let dec;
    try { dec = new OAC(1, 1, 48000); } catch (e) { return; }
    Object.entries(FILE_SFX).forEach(([key, def]) => {
      def.urls.forEach((url, i) => {
        fetch(url)
          .then(r => { if (!r.ok) throw new Error(r.status); return r.arrayBuffer(); })
          .then(ab => new Promise((res, rej) => {
            const p = dec.decodeAudioData(ab, res, rej); // 旧 Safari はコールバック形式のみ
            if (p && p.catch) p.catch(rej);
          }))
          .then(buf => { (fileBufs[key] = fileBufs[key] || [])[i] = buf; })
          .catch(() => { /* 合成音にフォールバック */ });
      });
    });
  }
  preloadFiles();

  // 鳴らせたら true。バッファが無ければ false（呼び出し側で合成音へ）
  function playFile(key, o = {}) {
    if (!ctx) return false;
    const bufs = (fileBufs[key] || []).filter(Boolean);
    if (!bufs.length) return false;
    const n = fileTurn[key] || 0;
    fileTurn[key] = n + 1;
    const { rate = 1, vol = 1, t = ctx.currentTime } = o;
    try {
      const s = ctx.createBufferSource(), g = ctx.createGain();
      s.buffer = bufs[n % bufs.length];
      s.playbackRate.value = rate;
      g.gain.value = FILE_SFX[key].gain * vol;
      s.connect(g).connect(master);
      s.start(t);
      return true;
    } catch (e) { return false; }
  }
  // ラジオ系
  let radioBus, radioFilter, radioPower, noiseG, musicG, staticLoop;
  // こすり音
  let scrubG, scrubBP;
  // レコード
  let recordG;

  const mtof = m => 440 * Math.pow(2, (m - 69) / 12);

  function init() {
    if (!ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      ctx = new AC();
      const comp = ctx.createDynamicsCompressor();
      comp.threshold.value = -16; comp.ratio.value = 4;
      master = ctx.createGain(); master.gain.value = 0.75;
      master.connect(comp).connect(ctx.destination);

      noiseBuf = ctx.createBuffer(1, ctx.sampleRate * 4, ctx.sampleRate);
      const d = noiseBuf.getChannelData(0);
      for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;

      // radio: (noise + music) -> lowpass(汚れ) -> power -> master
      radioBus = ctx.createGain();
      radioFilter = ctx.createBiquadFilter(); radioFilter.type = 'lowpass'; radioFilter.frequency.value = 900; radioFilter.Q.value = 2;
      radioPower = ctx.createGain(); radioPower.gain.value = 0;
      radioBus.connect(radioFilter).connect(radioPower).connect(master);
      staticLoop = loopNoise();
      const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 1800; bp.Q.value = 0.6;
      noiseG = ctx.createGain(); noiseG.gain.value = 0.3;
      staticLoop.connect(bp).connect(noiseG).connect(radioBus);
      musicG = ctx.createGain(); musicG.gain.value = 0;
      musicG.connect(radioBus);

      // scrub (摩擦音)
      const sl = loopNoise();
      scrubBP = ctx.createBiquadFilter(); scrubBP.type = 'bandpass'; scrubBP.frequency.value = 1200; scrubBP.Q.value = 1.4;
      scrubG = ctx.createGain(); scrubG.gain.value = 0;
      sl.connect(scrubBP).connect(scrubG).connect(master);

      // record
      const rf = ctx.createBiquadFilter(); rf.type = 'lowpass'; rf.frequency.value = 4200;
      recordG = ctx.createGain(); recordG.gain.value = 0;
      recordG.connect(rf).connect(master);

      setInterval(scheduler, 25);
    }
    if (ctx.state === 'suspended') ctx.resume();
    return ctx;
  }

  function loopNoise() {
    const s = ctx.createBufferSource(); s.buffer = noiseBuf; s.loop = true; s.start(); return s;
  }

  // ---------- 基本音 ----------
  function tone(f, t, dur, o = {}) {
    const { type = 'sine', vol = 0.2, a = 0.005, f2 = null, dest = master } = o;
    const osc = ctx.createOscillator(), g = ctx.createGain();
    osc.type = type; osc.frequency.setValueAtTime(f, t);
    if (f2) osc.frequency.exponentialRampToValueAtTime(f2, t + dur);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(vol, t + a);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    osc.connect(g).connect(dest); osc.start(t); osc.stop(t + dur + 0.05);
  }
  function noise(t, dur, o = {}) {
    const { vol = 0.2, type = 'bandpass', f = 1000, q = 1, f2 = null, a = 0.004, dest = master } = o;
    const s = ctx.createBufferSource(); s.buffer = noiseBuf;
    const fl = ctx.createBiquadFilter(); fl.type = type; fl.frequency.setValueAtTime(f, t); fl.Q.value = q;
    if (f2) fl.frequency.exponentialRampToValueAtTime(f2, t + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(vol, t + a);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    s.connect(fl).connect(g).connect(dest);
    s.start(t, Math.random() * 2); s.stop(t + dur + 0.05);
  }
  const now = () => ctx.currentTime;
  const ok = () => !!ctx;

  // ---------- 効果音 ----------
  const sfx = {
    switchClick(on) {
      if (!ok()) return; const t = now();
      tone(on ? 1900 : 1300, t, 0.03, { type: 'square', vol: 0.12 });
      tone(on ? 950 : 650, t + 0.012, 0.05, { type: 'square', vol: 0.08 });
      if (on) tone(120, t + 0.05, 0.6, { vol: 0.03, a: 0.08 }); // 電球のうなり
    },
    // ランプのスイッチ: ファイル音（消灯は少し低く再生して点灯と区別）＋点灯時は電球のうなり（合成）
    lamp(on) {
      if (!ok()) return;
      if (!playFile('lamp', on ? {} : { rate: 0.82, vol: 0.45 })) { sfx.switchClick(on); return; }
      if (on) tone(120, now() + 0.05, 0.6, { vol: 0.03, a: 0.08 });
    },
    drawer(open) {
      if (!ok()) return;
      if (playFile('drawer', { rate: open ? 1 : 1.08 })) return;
      sfx.drawerSynth(open);
    },
    drawerSynth(open) {
      if (!ok()) return; const t = now();
      noise(t, 0.32, { type: 'lowpass', f: open ? 300 : 900, f2: open ? 900 : 300, q: 3, vol: 0.35, a: 0.05 });
      tone(open ? 95 : 70, t + 0.3, 0.14, { f2: 45, vol: 0.35 });
      noise(t + 0.3, 0.05, { f: 600, vol: 0.2 });
    },
    clink() {
      if (!ok()) return;
      if (playFile('tink')) return;
      sfx.clinkSynth();
    },
    clinkSynth() {
      if (!ok()) return; const t = now();
      tone(2637, t, 0.5, { vol: 0.08 }); tone(3951, t, 0.3, { vol: 0.04 }); tone(5274, t + 0.01, 0.2, { vol: 0.02 });
    },
    steam(sweet = false) {
      if (!ok()) return; const t = now();
      if (sweet) {
        // 甘い湯気: こもった柔らかい息＋ゆっくり上がる暖かい和音
        noise(t, 3.2, { type: 'bandpass', f: 900, f2: 1800, q: 0.7, vol: 0.09, a: 0.9 });
        [[60, 0], [64, 0.25], [67, 0.5], [72, 0.8]].forEach(([m, dt]) => tone(mtof(m), t + dt, 2.2, { type: 'triangle', vol: 0.035, a: 0.3 }));
        return;
      }
      noise(t, 2.2, { type: 'highpass', f: 2500, f2: 5000, vol: 0.07, a: 0.6 });
      noise(t + 0.4, 0.5, { f: 400, q: 4, vol: 0.05, a: 0.1 }); // ずずっ
    },
    plop() {
      if (!ok()) return; const t = now();
      tone(900, t, 0.12, { f2: 260, vol: 0.18 });
      noise(t + 0.02, 0.12, { f: 1400, q: 3, vol: 0.06 });
      tone(1500, t + 0.09, 0.08, { f2: 700, vol: 0.05 });
    },
    spoon() {
      if (!ok()) return; const t = now();
      const f = 3300 + Math.random() * 500;
      tone(f, t, 0.18, { vol: 0.05 }); tone(f * 1.48, t, 0.1, { vol: 0.02 });
    },
    unlock() {
      if (!ok()) return; const t = now();
      tone(2400, t, 0.03, { type: 'square', vol: 0.08 }); noise(t, 0.04, { f: 3000, q: 2, vol: 0.12 });
      tone(1700, t + 0.16, 0.04, { type: 'square', vol: 0.1 }); noise(t + 0.16, 0.05, { f: 2000, q: 2, vol: 0.15 });
      [76, 79, 84].forEach((m, i) => tone(mtof(m), t + 0.35 + i * 0.09, 0.9, { type: 'triangle', vol: 0.05 }));
    },
    paper() {
      if (!ok()) return; const t = now();
      noise(t, 0.18, { type: 'bandpass', f: 2500, f2: 1200, q: 0.9, vol: 0.12, a: 0.02 });
      noise(t + 0.2, 0.1, { type: 'highpass', f: 3000, vol: 0.08 });
    },
    thump() { if (!ok()) return; const t = now(); tone(140, t, 0.16, { f2: 55, vol: 0.4 }); noise(t, 0.05, { f: 500, vol: 0.15 }); },
    pages() {
      if (!ok()) return; const t = now();
      for (let i = 0; i < 4; i++) noise(t + 0.12 + i * 0.06, 0.05, { f: 2200 + Math.random() * 1500, q: 0.8, vol: 0.12 });
    },
    rustle() {
      if (!ok()) return; const t = now();
      for (let i = 0; i < 9; i++) noise(t + i * 0.07 + Math.random() * 0.04, 0.08, { type: 'highpass', f: 3500 + Math.random() * 3000, vol: 0.07 + Math.random() * 0.06 });
    },
    scribble() {
      if (!ok()) return; const t = now();
      for (let i = 0; i < 12; i++) noise(t + i * 0.065, 0.05, { f: 1600 + Math.random() * 1400, q: 2, vol: 0.12, a: 0.01 });
    },
    chime() {
      if (!ok()) return; const t = now();
      [[1047, 0], [784, 0.45]].forEach(([f, dt]) => {
        [1, 2.76, 5.4].forEach((p, i) => tone(f * p, t + dt, 1.6 / (i + 1), { vol: 0.1 / (i + 1) }));
      });
    },
    dullClick() { if (!ok()) return; const t = now(); tone(400, t, 0.03, { type: 'square', vol: 0.05 }); tone(320, t + 0.15, 0.03, { type: 'square', vol: 0.05 }); },
    tick(t) { tone(3000, t, 0.012, { type: 'square', vol: 0.03 }); noise(t, 0.01, { type: 'highpass', f: 5000, vol: 0.05 }); },
    knock() { if (!ok()) return; const t = now(); tone(210, t, 0.08, { f2: 120, vol: 0.25 }); tone(230, t + 0.11, 0.07, { f2: 130, vol: 0.2 }); },
    needle() {
      if (!ok()) return; const t = now();
      tone(90, t, 0.12, { f2: 50, vol: 0.3 }); noise(t, 0.08, { type: 'highpass', f: 1500, vol: 0.25 });
    },
    windDown() {
      if (!ok()) return; const t = now();
      tone(523, t, 0.7, { f2: 180, vol: 0.06, type: 'triangle' });
    },
    // 懐中時計: 竜頭を押す カチッ → 蓋がパカッ → 小さなベル → 数秒チクタク
    watchOpen() {
      if (!ok()) return; const t = now();
      tone(2800, t, 0.02, { type: 'square', vol: 0.07 }); noise(t, 0.03, { f: 4000, q: 3, vol: 0.1 });
      noise(t + 0.09, 0.07, { type: 'highpass', f: 2500, vol: 0.12 }); tone(1200, t + 0.09, 0.08, { f2: 1900, type: 'triangle', vol: 0.05 });
      [1, 2.76, 5.4].forEach((p, i) => tone(2093 * p, t + 0.22, 0.9 / (i + 1), { vol: 0.05 / (i + 1) }));
      for (let i = 0; i < 6; i++) sfx.tick(t + 0.6 + i * 0.5);
    },
    pickup() { if (!ok()) return; const t = now(); tone(1568, t, 0.08, { type: 'square', vol: 0.05 }); tone(2093, t + 0.07, 0.12, { type: 'square', vol: 0.05 }); },
    sparkle() {
      if (!ok()) return; const t = now();
      [72, 76, 79, 84, 88].forEach((m, i) => tone(mtof(m), t + i * 0.07, 0.4, { type: 'triangle', vol: 0.06 }));
    },
  };

  // ---------- 音楽パターン ----------
  // 各局: stepDur 秒ごとに play(step, t, dest)
  const STATIONS = [
    { name: 'Lo-Fi', stepDur: 60 / 76 / 2, play(step, t, dest) {
        const ch = [[53, 57, 60, 64], [52, 55, 59, 62], [50, 53, 57, 60], [48, 52, 55, 59]][Math.floor(step / 8) % 4];
        const s = step % 8;
        if (s === 0) ch.forEach(m => tone(mtof(m), t, 1.9, { type: 'triangle', vol: 0.045, a: 0.04, dest }));
        if (s === 0 || s === 5) tone(mtof(ch[0] - 12), t, 0.5, { vol: 0.2, dest });
        if (s === 0 || s === 4) tone(110, t, 0.15, { f2: 45, vol: 0.3, dest });
        if (s === 2 || s === 3 || s === 6) tone(mtof(ch[(step * 7) % 4] + 12), t, 0.35, { vol: 0.06, dest });
        if (s % 2 === 1) noise(t, 0.03, { type: 'highpass', f: 7000, vol: 0.04, dest });
      } },
    { name: 'Chip', stepDur: 60 / 132 / 4, play(step, t, dest) {
        const bar = Math.floor(step / 16) % 4, s = step % 16;
        const root = [57, 53, 48, 55][bar], minor = bar === 0;
        const arp = minor ? [0, 3, 7, 12] : [0, 4, 7, 12];
        tone(mtof(root + 12 + arp[s % 4]), t, this.stepDur * 0.9, { type: 'square', vol: 0.035, dest });
        if (s % 4 === 0) tone(mtof(root - 12), t, 0.2, { type: 'triangle', vol: 0.18, dest });
        if (s === 4 || s === 12) noise(t, 0.08, { f: 2000, vol: 0.1, dest });
      } },
    { name: 'Jazz', stepDur: 60 / 120, play(step, t, dest) {
        const bar = Math.floor(step / 4) % 4, s = step % 4;
        const bass = [[50, 53, 57, 55], [43, 47, 50, 49], [48, 52, 55, 57], [48, 47, 45, 44]][bar];
        tone(mtof(bass[s]), t, 0.45, { type: 'triangle', vol: 0.22, dest });
        noise(t, 0.14, { type: 'highpass', f: 6500, vol: 0.035, dest });
        if (s % 2 === 1) noise(t + this.stepDur * 0.66, 0.08, { type: 'highpass', f: 6500, vol: 0.025, dest });
        if (s === 1 || (s === 3 && Math.random() < 0.5)) {
          const ch = [[65, 69, 72, 76], [65, 71, 74, 77], [64, 67, 71, 74], [64, 67, 71, 76]][bar];
          ch.forEach(m => tone(mtof(m), t + this.stepDur * 0.66, 0.25, { vol: 0.03, dest }));
        }
      } },
  ];
  const STATION_POS = [0.18, 0.52, 0.83];

  // オルゴール風（レコード）: 3/4拍子、8小節
  const MELODY = [72, 0, 76, 0, 79, 0, 77, 0, 76, 0, 74, 0, 72, 0, 74, 76, 77, 0, 76, 0, 0, 0, 0, 0,
                  69, 0, 72, 0, 76, 0, 74, 0, 72, 0, 71, 0, 72, 0, 0, 0, 67, 0, 72, 0, 0, 0, 0, 0];
  const MEL_ROOTS = [48, 53, 48, 43, 45, 50, 43, 48];
  const RECORD_STEP = 60 / 100 / 2;

  // ---------- 状態とスケジューラ ----------
  const st = {
    radioOn: false, station: 0, rStep: 0, rNext: 0, dirt: 1,
    recordOn: false, mStep: 0, mNext: 0,
    clockOn: false, cNext: 0,
    lastCrackle: 0,
  };

  function scheduler() {
    if (!ctx) return;
    const t0 = ctx.currentTime, ahead = t0 + 0.15;
    if (st.radioOn) {
      const S = STATIONS[st.station];
      if (st.rNext < t0) st.rNext = t0 + 0.05;
      while (st.rNext < ahead) { S.play(st.rStep, st.rNext, musicG); st.rNext += S.stepDur; st.rStep++; }
    }
    if (st.recordOn) {
      if (st.mNext < t0) st.mNext = t0 + 0.05;
      while (st.mNext < ahead) {
        const i = st.mStep % MELODY.length, m = MELODY[i], t = st.mNext;
        if (m) { tone(mtof(m), t, 1.1, { vol: 0.12, dest: recordG }); tone(mtof(m) * 4.02, t, 0.25, { vol: 0.02, dest: recordG }); }
        if (i % 6 === 0) tone(mtof(MEL_ROOTS[Math.floor(i / 6)]), t, 1.6, { vol: 0.08, a: 0.02, dest: recordG });
        st.mNext += RECORD_STEP; st.mStep++;
      }
    }
    if (st.clockOn) {
      if (st.cNext < t0) st.cNext = Math.ceil(t0);
      while (st.cNext < ahead) { sfx.tick(st.cNext); st.cNext += 1; }
    }
    // パチパチ（汚れたラジオ / レコード針）
    const from = Math.max(st.lastCrackle, t0), win = ahead - from;
    if (win > 0) {
      const rate = (st.radioOn ? st.dirt * 22 : 0) + (st.recordOn ? 5 : 0);
      const n = Math.floor(rate * win + Math.random());
      for (let i = 0; i < n; i++) noise(from + Math.random() * win, 0.004 + Math.random() * 0.006, { type: 'highpass', f: 1800, vol: 0.04 + Math.random() * 0.1 });
      st.lastCrackle = ahead;
    }
  }

  // freq: 0..1 / 戻り値 {tuned 0..1, station, mhz}
  function setRadio(on, freq, dirt) {
    let best = 0, d = 9;
    STATION_POS.forEach((p, i) => { const dd = Math.abs(freq - p); if (dd < d) { d = dd; best = i; } });
    const tuned = Math.max(0, 1 - d / 0.05);
    if (ctx) {
      const t = ctx.currentTime;
      if (best !== st.station) { st.station = best; st.rStep = 0; }
      if (on && !st.radioOn) st.rNext = t + 0.05;
      st.radioOn = on; st.dirt = dirt;
      radioPower.gain.setTargetAtTime(on ? 0.9 : 0, t, 0.08);
      musicG.gain.setTargetAtTime(Math.pow(tuned, 1.5) * 0.9, t, 0.05);
      noiseG.gain.setTargetAtTime((1 - tuned * 0.93) * 0.32, t, 0.05);
      // 汚れているとこもった音に
      radioFilter.frequency.setTargetAtTime(700 + Math.pow(1 - dirt, 2) * 11000, t, 0.2);
    }
    return { tuned, station: best, mhz: (76 + freq * 32).toFixed(1) };
  }

  function setScrub(speed) {
    if (!ctx) return; const t = ctx.currentTime;
    scrubG.gain.setTargetAtTime(Math.min(0.4, speed * 0.35), t, 0.03);
    scrubBP.frequency.setTargetAtTime(800 + Math.min(speed, 3) * 900, t, 0.03);
  }

  function setRecord(on) {
    if (!ctx) return; const t = ctx.currentTime;
    if (on) { st.mStep = 0; st.mNext = t + 0.45; recordG.gain.setTargetAtTime(1, t + 0.4, 0.05); }
    else recordG.gain.setTargetAtTime(0, t, 0.15);
    st.recordOn = on;
  }
  function setClock(on) { st.clockOn = on; }

  // 確認用: 読み込めたファイル音の数（例 {lamp:2, drawer:2, tink:2}。0 なら合成音で鳴る）
  function fileStatus() {
    const o = {}; Object.keys(FILE_SFX).forEach(k => { o[k] = (fileBufs[k] || []).filter(Boolean).length; }); return o;
  }

  return { init, sfx, fileStatus, setRadio, setScrub, setRecord, setClock, STATIONS, STATION_POS };
})();
