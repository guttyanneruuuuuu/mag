/* ============================================================
   audio.js — Web Audio API による効果音と動的BGM
   外部ファイル不要。スコアごとにBGMのBPMが上がる。
   ============================================================ */
const Sound = (() => {
  let ctx = null;
  let bgmGain = null, sfxGain = null;
  let bgmTimer = null;
  let bpm = 110;
  let step = 0;
  let bgmRunning = false;
  let bgmVol = 0.55, sfxVol = 0.8;

  function ensure() {
    if (ctx) return;
    const AC = window.AudioContext || window.webkitAudioContext;
    ctx = new AC();
    bgmGain = ctx.createGain(); bgmGain.gain.value = bgmVol * 0.5; bgmGain.connect(ctx.destination);
    sfxGain = ctx.createGain(); sfxGain.gain.value = sfxVol;        sfxGain.connect(ctx.destination);
  }

  function resume() { ensure(); if (ctx.state === 'suspended') ctx.resume(); }

  function setBgmVol(v) { bgmVol = v; if (bgmGain) bgmGain.gain.value = v * 0.5; }
  function setSfxVol(v) { sfxVol = v; if (sfxGain) sfxGain.gain.value = v; }

  // --- 単発トーン ---
  function tone(freq, dur, type = 'sine', vol = 0.6, target = null, slideTo = null) {
    if (!ctx) return;
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = type; o.frequency.value = freq;
    if (slideTo) o.frequency.exponentialRampToValueAtTime(slideTo, ctx.currentTime + dur);
    g.gain.setValueAtTime(0, ctx.currentTime);
    g.gain.linearRampToValueAtTime(vol, ctx.currentTime + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + dur);
    o.connect(g); g.connect(target || sfxGain);
    o.start(); o.stop(ctx.currentTime + dur + 0.02);
  }

  function noise(dur, vol = 0.5) {
    if (!ctx) return;
    const buf = ctx.createBuffer(1, ctx.sampleRate * dur, ctx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / d.length);
    const src = ctx.createBufferSource(); src.buffer = buf;
    const g = ctx.createGain(); g.gain.value = vol;
    src.connect(g); g.connect(sfxGain); src.start();
  }

  // --- 効果音群 ---
  const sfx = {
    click:   () => { resume(); tone(660, 0.08, 'square', 0.4); },
    attract: () => { resume(); tone(300, 0.18, 'sine', 0.5, null, 620); },
    repel:   () => { resume(); tone(620, 0.18, 'sawtooth', 0.5, null, 200); },
    wall:    () => { resume(); tone(180, 0.07, 'triangle', 0.35); },
    hit:     () => { resume(); noise(0.08, 0.3); },
    goal:    () => { resume(); tone(523, 0.12, 'square', 0.6); setTimeout(()=>tone(659,0.12,'square',0.6),110); setTimeout(()=>tone(784,0.2,'square',0.6),220); },
    win:     () => { resume(); [523,659,784,1046].forEach((f,i)=>setTimeout(()=>tone(f,0.25,'triangle',0.6),i*140)); },
    lose:    () => { resume(); [392,330,262].forEach((f,i)=>setTimeout(()=>tone(f,0.3,'sine',0.5),i*180)); },
    count:   () => { resume(); tone(880, 0.1, 'square', 0.4); },
  };

  // --- 動的BGM（明るい4つ打ち + ベース） ---
  const scale = [0, 4, 7, 12, 7, 4]; // 明るいメジャー系
  function scheduleStep() {
    if (!ctx) return;
    const base = 220;
    // キック
    tone(70, 0.18, 'sine', 0.0); // ダミーで安定化
    const k = ctx.createOscillator(); const kg = ctx.createGain();
    k.frequency.setValueAtTime(140, ctx.currentTime); k.frequency.exponentialRampToValueAtTime(50, ctx.currentTime + 0.12);
    kg.gain.setValueAtTime(0.9, ctx.currentTime); kg.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.15);
    k.connect(kg); kg.connect(bgmGain); k.start(); k.stop(ctx.currentTime + 0.16);
    // メロディ（裏拍）
    if (step % 2 === 0) {
      const semis = scale[(step / 2) % scale.length];
      tone(base * Math.pow(2, semis / 12), 0.14, 'triangle', 0.25, bgmGain);
    }
    // ハイハット
    if (step % 1 === 0) noiseHat();
    step++;
  }
  function noiseHat() {
    if (!ctx) return;
    const buf = ctx.createBuffer(1, ctx.sampleRate * 0.03, ctx.sampleRate);
    const d = buf.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = (Math.random()*2-1);
    const src = ctx.createBufferSource(); src.buffer = buf;
    const g = ctx.createGain(); g.gain.value = 0.08;
    const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 7000;
    src.connect(hp); hp.connect(g); g.connect(bgmGain); src.start();
  }

  function loopBgm() {
    const interval = (60 / bpm) * 1000 / 2; // 8分音符
    scheduleStep();
    bgmTimer = setTimeout(loopBgm, interval);
  }

  function startBgm(initialBpm = 110) {
    resume();
    bpm = initialBpm; step = 0;
    if (bgmRunning) return;
    bgmRunning = true;
    loopBgm();
  }
  function stopBgm() {
    bgmRunning = false;
    if (bgmTimer) { clearTimeout(bgmTimer); bgmTimer = null; }
  }
  function setBpm(v) { bpm = Math.max(80, Math.min(220, v)); }
  function bumpBpm(delta) { setBpm(bpm + delta); }

  return { resume, sfx, startBgm, stopBgm, setBpm, bumpBpm, setBgmVol, setSfxVol };
})();
