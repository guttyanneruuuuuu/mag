/* ============================================================
   main.js — 画面遷移・入力・CPU・ゲームループ・P2P統合・横画面ロック
   ============================================================ */
(() => {
  'use strict';

  // ---- モード ----
  const MODE = { SOLO: 'solo', HOST: 'host', CLIENT: 'client' };
  let mode = MODE.SOLO;
  let localPid = 0;          // 自分が操作する index（SOLO/HOST=0, CLIENT=1）
  let cpuLevel = 'normal';
  let running = false;
  let lastT = 0;
  let netSendAcc = 0;

  // 設定
  const settings = { bgm: 0.55, sfx: 0.8, cpu: 'normal' };

  // ---- DOM ----
  const $ = (s) => document.querySelector(s);
  const screens = {
    title: $('#screen-title'), howto: $('#screen-howto'), settings: $('#screen-settings'),
    lobby: $('#screen-lobby'), game: $('#screen-game'), result: $('#screen-result'),
  };
  const canvas = $('#game-canvas');
  Game.attachCanvas(canvas);

  function show(name) {
    Object.values(screens).forEach(s => s.classList.remove('active'));
    screens[name].classList.add('active');
    if (name === 'game') setTimeout(() => Game.resize(), 30);
  }

  // ============================================================
  //  横画面ロック & 縦画面うながし
  // ============================================================
  const rotateOverlay = $('#rotate-overlay');
  function isPortrait() {
    return window.matchMedia('(orientation: portrait)').matches && window.innerHeight > window.innerWidth;
  }
  function updateOrientation() {
    if (isPortrait()) rotateOverlay.classList.remove('hidden');
    else rotateOverlay.classList.add('hidden');
    Game.resize();
  }
  window.addEventListener('resize', updateOrientation);
  window.addEventListener('orientationchange', () => setTimeout(updateOrientation, 200));
  updateOrientation();

  async function lockLandscape() {
    try {
      const el = document.documentElement;
      if (el.requestFullscreen) await el.requestFullscreen().catch(()=>{});
      if (screen.orientation && screen.orientation.lock) {
        await screen.orientation.lock('landscape').catch(()=>{});
      }
    } catch (e) { /* 対応外端末は無視（CSSうながしで誘導） */ }
  }

  // ============================================================
  //  入力（キャンバスのタップ/クリックで移動、磁力はボタン）
  // ============================================================
  let pointerDown = false;
  function canvasPoint(clientX, clientY) {
    const lp = Game.toLogic(clientX, clientY);
    sendInputTarget(lp.x, lp.y);
  }
  function onDown(e) {
    if (!running) return;
    pointerDown = true;
    Sound.resume();
    const t = e.touches ? e.touches[0] : e;
    canvasPoint(t.clientX, t.clientY);
  }
  function onMove(e) {
    if (!running || !pointerDown) return;
    const t = e.touches ? e.touches[0] : e;
    canvasPoint(t.clientX, t.clientY);
    e.preventDefault();
  }
  function onUp() { pointerDown = false; }

  canvas.addEventListener('mousedown', onDown);
  canvas.addEventListener('mousemove', onMove);
  window.addEventListener('mouseup', onUp);
  canvas.addEventListener('touchstart', onDown, { passive: true });
  canvas.addEventListener('touchmove', onMove, { passive: false });
  canvas.addEventListener('touchend', onUp);

  // 磁力ボタン
  function bindPower(btnId, power) {
    const btn = $(btnId);
    const fire = (e) => {
      e.preventDefault();
      if (!running) return;
      Sound.resume();
      const ok = doPower(power);
      if (ok) {
        btn.classList.remove('cooling'); void btn.offsetWidth;
        btn.classList.add('cooling');
        setTimeout(() => btn.classList.remove('cooling'), 500);
      }
    };
    btn.addEventListener('touchstart', fire, { passive: false });
    btn.addEventListener('mousedown', fire);
  }
  bindPower('#btn-attract', 'attract');
  bindPower('#btn-repel', 'repel');

  // ---- 入力の送出（モード別） ----
  function sendInputTarget(x, y) {
    if (mode === MODE.CLIENT) {
      Net.send({ t: 'input', kind: 'move', x: Math.round(x), y: Math.round(y) });
    } else {
      Game.setTarget(localPid, x, y);
    }
  }
  function doPower(power) {
    if (mode === MODE.CLIENT) {
      Net.send({ t: 'input', kind: 'power', power });
      Sound.sfx[power]();
      return true;  // クライアントはCD表示のみ即時（権威はホスト）
    } else {
      const ok = Game.setPower(localPid, power);
      if (ok) Sound.sfx[power]();
      return ok;
    }
  }

  // ============================================================
  //  CPU AI（SOLOモードの相手 = pid 1）
  // ============================================================
  let cpuTimer = 0;
  function updateCPU(dt) {
    if (mode !== MODE.SOLO) return;
    const cpu = Game.state.players[1];
    const core = Game.state.core;
    const W = Game.W, H = Game.H;
    const params = {
      easy:   { react: 0.45, aggro: 0.5, powChance: 0.25 },
      normal: { react: 0.28, aggro: 0.75, powChance: 0.45 },
      hard:   { react: 0.15, aggro: 0.95, powChance: 0.7 },
    }[cpuLevel];

    // CPU(pid1=赤)は左ゴール(x=0)を狙う。コアの「右後ろ」に回り込んで左へ押す。
    const goalX = 0, goalY = H / 2;
    // コアからゴールへの方向（押したい向き）
    const gdx = goalX - core.x, gdy = goalY - core.y;
    const gd = Math.hypot(gdx, gdy) || 1;
    // 押す位置 = コアの反対側（ゴールと逆方向に少し離れた地点）
    const standoff = 95;
    const targetX = core.x - (gdx / gd) * standoff;
    const targetY = core.y - (gdy / gd) * standoff;

    cpuTimer -= dt;
    if (cpuTimer <= 0) {
      cpuTimer = params.react;
      Game.setTarget(1, Math.max(20, Math.min(W - 20, targetX)), Math.max(20, Math.min(H - 20, targetY)));

      // 磁力判断
      const d = Math.hypot(core.x - cpu.x, core.y - cpu.y);
      if (d < 240 && Math.random() < params.powChance && cpu.cd <= 0) {
        // CPUがコアとゴールの「逆側(右後ろ)」にいれば反発で押し込む
        const behind = (cpu.x - core.x) * (-gdx) + (cpu.y - core.y) * (-gdy) > 0;
        const power = behind ? 'repel' : 'attract';
        const ok = Game.setPower(1, power);
        if (ok) Sound.sfx[power]();
      }
    }
  }

  // ============================================================
  //  ゲームループ
  // ============================================================
  function loop(ts) {
    if (!running) return;
    const dt = lastT ? (ts - lastT) / 1000 : 0;
    lastT = ts;

    if (mode === MODE.SOLO) {
      updateCPU(dt);
      Game.step(dt);
    } else if (mode === MODE.HOST) {
      Game.step(dt);
      // 12Hzで snapshot 送信
      netSendAcc += dt;
      if (netSendAcc >= 1/15) { netSendAcc = 0; Net.send({ t: 'snapshot', s: Game.snapshot() }); }
    } else if (mode === MODE.CLIENT) {
      // クライアントは受信スナップショットを補間しつつ軽く前進描画
      Game.step(dt * 0); // ローカル物理は進めない（描画は applySnapshot 済み状態）
    }

    updateHUD();
    Game.draw();
    requestAnimationFrame(loop);
  }

  function startLoop() {
    if (running) return;
    running = true; lastT = 0; netSendAcc = 0;
    requestAnimationFrame(loop);
  }
  function stopLoop() { running = false; }

  // ---- HUD ----
  const elTimer = $('#timer'), elSpeed = $('#speed-tag');
  const elScoreB = $('#score-blue'), elScoreR = $('#score-red');
  const elNameB = $('#name-blue'), elNameR = $('#name-red');
  function updateHUD() {
    const s = Game.state;
    const t = Math.max(0, s.time);
    const m = Math.floor(t / 60), sec = Math.floor(t % 60);
    elTimer.textContent = s.suddenDeath ? 'SD' : `${m}:${sec.toString().padStart(2,'0')}`;
    elSpeed.textContent = `SPEED ×${Game.speedMult.toFixed(1)}`;
    // 自分が左(0)か右(1)かで表示順は固定（左=青, 右=赤）
    elScoreB.textContent = s.score[0];
    elScoreR.textContent = s.score[1];
  }

  // ============================================================
  //  得点・終了コールバック
  // ============================================================
  const centerMsg = $('#center-msg');
  function flashMsg(text, ms = 900) {
    centerMsg.textContent = text;
    centerMsg.classList.remove('hidden');
    void centerMsg.offsetWidth;
    centerMsg.style.animation = 'none'; void centerMsg.offsetWidth; centerMsg.style.animation = '';
    clearTimeout(flashMsg._t);
    flashMsg._t = setTimeout(() => centerMsg.classList.add('hidden'), ms);
  }

  Game.onScore = (side, score, special) => {
    if (special === 'sudden') { flashMsg('SUDDEN DEATH!', 1400); return; }
    flashMsg('GOAL!', 800);
  };
  Game.onEnd = (winner, score) => {
    stopLoop();
    Sound.stopBgm();
    showResult(winner, score);
  };

  function showResult(winner, score) {
    const title = $('#result-title');
    let mineWon;
    if (winner === -1) { title.textContent = 'ひきわけ'; title.className = 'result-title draw'; }
    else {
      mineWon = (winner === localPid);
      title.textContent = mineWon ? '勝利！' : '敗北…';
      title.className = 'result-title ' + (mineWon ? 'win' : 'lose');
      Sound.sfx[mineWon ? 'win' : 'lose']();
    }
    $('#result-blue').textContent = score[0];
    $('#result-red').textContent = score[1];
    show('result');
  }

  // ============================================================
  //  対戦開始
  // ============================================================
  function beginMatch() {
    Game.resetMatch();
    show('game');
    lockLandscape();
    Sound.startBgm(110);
    // 名前表示
    if (mode === MODE.SOLO) { elNameB.textContent = 'あなた'; elNameR.textContent = 'CPU'; }
    else { elNameB.textContent = (localPid === 0 ? 'あなた' : 'あいて'); elNameR.textContent = (localPid === 1 ? 'あなた' : 'あいて'); }
    // カウントダウン
    let c = 3;
    Game.stop();
    flashMsg(String(c), 700); Sound.sfx.count();
    const iv = setInterval(() => {
      c--;
      if (c > 0) { flashMsg(String(c), 700); Sound.sfx.count(); }
      else { clearInterval(iv); flashMsg('START!', 700); Game.start(); }
    }, 750);
    startLoop();
  }

  // ============================================================
  //  ボタン・画面遷移
  // ============================================================
  document.body.addEventListener('click', (e) => {
    const el = e.target.closest('[data-action]');
    if (!el) return;
    const act = el.dataset.action;
    Sound.resume(); Sound.sfx.click();
    handleAction(act, el);
  });

  function handleAction(act, el) {
    switch (act) {
      case 'solo':
        mode = MODE.SOLO; localPid = 0; cpuLevel = settings.cpu;
        beginMatch();
        break;
      case 'online':
        mode = MODE.HOST; // 仮。create/join で確定
        resetLobby(); show('lobby');
        break;
      case 'howto': show('howto'); break;
      case 'settings': show('settings'); break;
      case 'back-title':
        cleanupNet(); stopLoop(); Sound.stopBgm(); show('title'); break;
      case 'create-room': createRoom(); break;
      case 'join-room': joinRoom(); break;
      case 'copy-code': copyCode(); break;
      case 'host-start': hostStartGame(); break;
      case 'rematch': doRematch(); break;
      case 'quit':
        cleanupNet(); stopLoop(); Sound.stopBgm(); show('title'); break;
    }
  }

  // ============================================================
  //  オンライン：ロビー処理
  // ============================================================
  const lobbyStatus = $('#lobby-status'), roomInfo = $('#room-info'), roomCodeEl = $('#room-code');
  const peerList = $('#peer-list'), hostStartBtn = $('#host-start'), clientWait = $('#client-wait');
  let peerReady = false;

  function resetLobby() {
    lobbyStatus.innerHTML = '<div class="status-line">ボタンを押して対戦をはじめましょう。</div>';
    roomInfo.classList.add('hidden');
    hostStartBtn.classList.add('hidden');
    clientWait.classList.add('hidden');
    peerReady = false;
    peerList.innerHTML = '<div class="peer-chip me">あなた</div>';
  }

  function setLobbyStatus(msg) { lobbyStatus.innerHTML = `<div class="status-line">${msg}</div>`; }

  function createRoom() {
    mode = MODE.HOST; localPid = 0;
    setLobbyStatus('部屋を作成しています…');
    Net.createRoom();
  }
  function joinRoom() {
    const code = $('#join-code').value.trim().toUpperCase();
    if (!code) { setLobbyStatus('コードを入力してください。'); return; }
    mode = MODE.CLIENT; localPid = 1;
    setLobbyStatus('部屋に接続しています…');
    Net.joinRoom(code);
  }
  function copyCode() {
    const code = roomCodeEl.textContent;
    if (navigator.clipboard) navigator.clipboard.writeText(code).then(() => setLobbyStatus('コードをコピーしました：' + code));
  }
  function hostStartGame() {
    Net.send({ t: 'start' });
    beginMatch();
  }
  function doRematch() {
    if (mode === MODE.SOLO) { beginMatch(); return; }
    Net.send({ t: 'rematch' });
    if (mode === MODE.HOST) beginMatch();
    else setLobbyStatus('ホストの再戦を待っています…');
  }
  function cleanupNet() { Net.cleanup(); }

  function addOpponentChip() {
    if (!peerList.querySelector('.opp')) {
      const chip = document.createElement('div');
      chip.className = 'peer-chip opp'; chip.textContent = 'あいて';
      peerList.appendChild(chip);
    }
  }

  // ---- Net イベント ----
  Net.on('room-created', (code) => {
    roomCodeEl.textContent = code;
    roomInfo.classList.remove('hidden');
    setLobbyStatus('部屋ができました。相手にコードを伝えてください。');
  });
  Net.on('connected', ({ isHost }) => {
    if (isHost) {
      addOpponentChip();
      hostStartBtn.classList.remove('hidden');
      setLobbyStatus('相手が参加しました！対戦開始を押してください。');
    } else {
      roomInfo.classList.remove('hidden');
      roomCodeEl.textContent = Net.code;
      clientWait.classList.remove('hidden');
      addOpponentChip();
      setLobbyStatus('接続しました。ホストの開始を待っています…');
    }
  });
  Net.on('peer-joined', () => { addOpponentChip(); });
  Net.on('start-game', () => { beginMatch(); }); // クライアント側
  Net.on('peer-input', (d) => {
    // ホストが受信：相手(pid1)の入力を反映
    if (mode !== MODE.HOST) return;
    if (d.kind === 'move') Game.setTarget(1, d.x, d.y);
    else if (d.kind === 'power') Game.setPower(1, d.power);
  });
  Net.on('snapshot', (snap) => {
    if (mode !== MODE.CLIENT) return;
    Game.applySnapshot(snap);
    if (!snap.r && Game.state.time <= 0) { /* 終了はホスト主導 */ }
  });
  Net.on('rematch', () => {
    if (mode === MODE.CLIENT) { /* ホストがstartを送る */ }
    else beginMatch();
  });
  Net.on('disconnected', () => {
    setLobbyStatus('相手との接続が切れました。');
    if (running) { stopLoop(); Sound.stopBgm(); flashMsg('切断されました', 1500); setTimeout(() => show('title'), 1600); }
  });
  Net.on('error', (msg) => { setLobbyStatus('⚠️ ' + msg); });

  // クライアント終了監視：snapshotのr=falseで終了したら結果へ
  let clientEndCheck = setInterval(() => {
    if (mode === MODE.CLIENT && running && !Game.state.running && Game.state.time <= 0.1) {
      stopLoop(); Sound.stopBgm();
      const sc = Game.state.score;
      const winner = sc[0] === sc[1] ? -1 : (sc[0] > sc[1] ? 0 : 1);
      showResult(winner, sc);
    }
  }, 300);

  // ============================================================
  //  設定
  // ============================================================
  $('#set-bgm').addEventListener('input', (e) => { settings.bgm = e.target.value/100; Sound.setBgmVol(settings.bgm); });
  $('#set-sfx').addEventListener('input', (e) => { settings.sfx = e.target.value/100; Sound.setSfxVol(settings.sfx); });
  $('#set-cpu').addEventListener('change', (e) => { settings.cpu = e.target.value; });

  // 大文字化補助
  $('#join-code').addEventListener('input', (e) => { e.target.value = e.target.value.toUpperCase(); });

  // 初期描画
  Game.draw();
  show('title');
})();
