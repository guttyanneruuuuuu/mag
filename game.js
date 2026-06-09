/* ============================================================
   game.js — Magnet Bounce Arena コア物理エンジン & 描画
   ・論理座標は固定アリーナ(1200 x 675, 16:9)で計算
   ・描画時に canvas サイズへスケーリング（レスポンシブ）
   ・ホスト権威型：物理はホストが計算し状態を配信
   ============================================================ */
const Game = (() => {
  // --- 論理アリーナ寸法（16:9） ---
  const W = 1200, H = 675;
  const WALL = 0;                 // 外壁は端
  const GOAL_H = 300;             // ゴールの縦幅（やや広め＝得点しやすく）
  const GOAL_DEPTH = 16;          // ゴールの奥行き表示
  const PLAYER_R = 36;
  const CORE_R = 30;

  // --- 物理パラメータ ---
  const MOVE_ACCEL = 1600;        // タップ方向への加速度
  const FRICTION = 0.88;          // 速度減衰（毎フレームでなく時間補正）
  const MAX_PLAYER_SPEED = 780;
  const MAGNET_RANGE = 300;       // 磁力の有効範囲
  const MAGNET_FORCE = 9000;      // 磁力の強さ（インパクト重視）
  const COOLDOWN = 0.5;           // クールダウン秒
  const POWER_DURATION = 0.28;    // 磁力の持続時間
  const RESTITUTION = 0.9;        // 反発係数（壁・物体）

  // 速度倍率：得点ごとに増加（コアが速く・抵抗減）
  let speedMult = 1.0;

  // --- 状態 ---
  const state = {
    players: [
      { id: 0, x: W * 0.25, y: H / 2, vx: 0, vy: 0, color: '#2f6bff', target: null, cd: 0, power: null },
      { id: 1, x: W * 0.75, y: H / 2, vx: 0, vy: 0, color: '#ff4d5e', target: null, cd: 0, power: null },
    ],
    core: { x: W / 2, y: H / 2, vx: 0, vy: 0 },
    score: [0, 0],
    time: 120,           // 残り秒
    running: false,
    suddenDeath: false,
    goalFlash: 0,
    effects: [],         // 磁力エフェクト用
  };

  // --- canvas ---
  let canvas, cx, scale = 1, offX = 0, offY = 0, dpr = 1;

  function attachCanvas(c) {
    canvas = c; cx = c.getContext('2d');
    resize();
    window.addEventListener('resize', resize);
  }
  function resize() {
    if (!canvas) return;
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    const cw = canvas.clientWidth, ch = canvas.clientHeight;
    canvas.width = cw * dpr; canvas.height = ch * dpr;
    // アリーナをアスペクト維持でフィット
    scale = Math.min(cw / W, ch / H);
    offX = (cw - W * scale) / 2;
    offY = (ch - H * scale) / 2;
  }

  // 論理→画面
  function sx(x) { return (offX + x * scale) * dpr; }
  function sy(y) { return (offY + y * scale) * dpr; }
  function ss(v) { return v * scale * dpr; }
  // 画面→論理
  function toLogic(clientX, clientY) {
    const rect = canvas.getBoundingClientRect();
    const px = clientX - rect.left, py = clientY - rect.top;
    return { x: (px - offX) / scale, y: (py - offY) / scale };
  }

  // --- リセット ---
  function resetMatch() {
    state.score = [0, 0];
    state.time = 120;
    state.suddenDeath = false;
    speedMult = 1.0;
    resetPositions();
    state.effects = [];
  }
  function resetPositions(scoringSide = -1) {
    state.players[0].x = W * 0.25; state.players[0].y = H / 2; state.players[0].vx = state.players[0].vy = 0; state.players[0].target = null;
    state.players[1].x = W * 0.75; state.players[1].y = H / 2; state.players[1].vx = state.players[1].vy = 0; state.players[1].target = null;
    state.core.x = W / 2; state.core.y = H / 2; state.core.vx = 0; state.core.vy = 0;
  }

  // --- 入力（ローカルプレイヤーのみが操作。pid で対象指定） ---
  function setTarget(pid, lx, ly) {
    const p = state.players[pid]; if (!p) return;
    p.target = { x: lx, y: ly };
  }
  function setPower(pid, power) {
    const p = state.players[pid]; if (!p) return;
    if (p.cd > 0) return false;
    p.power = power; p.powerTimer = POWER_DURATION; p.cd = COOLDOWN;
    return true;
  }

  // --- 物理ステップ ---
  function step(dt) {
    if (!state.running) return;
    dt = Math.min(dt, 0.05); // スパイク防止

    // タイマー
    if (!state.suddenDeath) {
      state.time -= dt;
      if (state.time <= 0) { state.time = 0; checkEnd(); }
    }

    // プレイヤー更新
    for (const p of state.players) {
      if (p.cd > 0) p.cd -= dt;
      // 移動：targetへ加速
      if (p.target) {
        const dx = p.target.x - p.x, dy = p.target.y - p.y;
        const d = Math.hypot(dx, dy) || 1;
        if (d > 6) {
          p.vx += (dx / d) * MOVE_ACCEL * dt;
          p.vy += (dy / d) * MOVE_ACCEL * dt;
        }
      }
      // 速度制限
      const sp = Math.hypot(p.vx, p.vy);
      const maxSp = MAX_PLAYER_SPEED * (1 + (speedMult - 1) * 0.5);
      if (sp > maxSp) { p.vx = p.vx / sp * maxSp; p.vy = p.vy / sp * maxSp; }
      // 摩擦
      const f = Math.pow(FRICTION, dt * 60);
      p.vx *= f; p.vy *= f;
      // 位置
      p.x += p.vx * dt; p.y += p.vy * dt;
      // 磁力発動中
      if (p.powerTimer > 0) { p.powerTimer -= dt; applyMagnet(p); }
      else p.power = null;
      // 壁
      bounceWall(p, PLAYER_R);
    }

    // プレイヤー同士の衝突
    collideCircles(state.players[0], PLAYER_R, state.players[1], PLAYER_R, 1, 1);

    // コア更新
    const core = state.core;
    const coreFriction = Math.pow(0.985 - (speedMult - 1) * 0.02, dt * 60); // 速度倍率で抵抗減
    core.vx *= coreFriction; core.vy *= coreFriction;
    core.x += core.vx * dt; core.y += core.vy * dt;

    // プレイヤー↔コア衝突（体当たりでコアを押せるよう質量比は控えめ）
    for (const p of state.players) {
      collideCircles(p, PLAYER_R, core, CORE_R, 1.0, 1.5);
    }

    // コアの壁 / ゴール判定
    handleCoreWalls();

    // エフェクト寿命
    state.effects = state.effects.filter(e => (e.life -= dt) > 0);
    if (state.goalFlash > 0) state.goalFlash -= dt;
  }

  function applyMagnet(p) {
    const sign = p.power === 'attract' ? 1 : -1;
    // 対象：コア + 相手
    const targets = [state.core, ...state.players.filter(o => o !== p)];
    for (const t of targets) {
      const dx = p.x - t.x, dy = p.y - t.y;
      const d = Math.hypot(dx, dy);
      if (d < MAGNET_RANGE && d > 1) {
        const strength = MAGNET_FORCE * (1 - d / MAGNET_RANGE) * speedMult;
        const fx = (dx / d) * strength * sign;
        const fy = (dy / d) * strength * sign;
        const mass = (t === state.core) ? 1.6 : 1.2;
        t.vx += (fx / mass) * 0.016;
        t.vy += (fy / mass) * 0.016;
      }
    }
    // 視覚エフェクト記録
    state.effects.push({ x: p.x, y: p.y, r: MAGNET_RANGE, color: p.color, power: p.power, life: 0.16, max: 0.16 });
  }

  function bounceWall(o, r) {
    if (o.x < r)      { o.x = r;      o.vx = -o.vx * RESTITUTION; }
    if (o.x > W - r)  { o.x = W - r;  o.vx = -o.vx * RESTITUTION; }
    if (o.y < r)      { o.y = r;      o.vy = -o.vy * RESTITUTION; }
    if (o.y > H - r)  { o.y = H - r;  o.vy = -o.vy * RESTITUTION; }
  }

  function handleCoreWalls() {
    const core = state.core, r = CORE_R;
    const goalTop = (H - GOAL_H) / 2, goalBot = goalTop + GOAL_H;
    let scored = -1;
    // 左右：ゴール範囲ならゴール、それ以外は反射
    if (core.x < r) {
      if (core.y > goalTop && core.y < goalBot) scored = 1;       // 左ゴール→P2(右)の得点... ※左ゴールはP1が守る→入ると相手(1)の得点
      else { core.x = r; core.vx = -core.vx * RESTITUTION; Sound.sfx.wall(); }
    } else if (core.x > W - r) {
      if (core.y > goalTop && core.y < goalBot) scored = 0;       // 右ゴール→P1(左)の得点
      else { core.x = W - r; core.vx = -core.vx * RESTITUTION; Sound.sfx.wall(); }
    }
    if (core.y < r)     { core.y = r;     core.vy = -core.vy * RESTITUTION; Sound.sfx.wall(); }
    if (core.y > H - r) { core.y = H - r; core.vy = -core.vy * RESTITUTION; Sound.sfx.wall(); }

    if (scored >= 0) onScore(scored);
  }

  let onScoreCb = null, onEndCb = null;
  function onScore(side) {
    state.score[side]++;
    speedMult += 0.12;            // 得点ごとに加速
    state.goalFlash = 0.6;
    state.effects.push({ x: state.core.x, y: state.core.y, r: 120, color: '#ffcf33', power: 'burst', life: 0.6, max: 0.6 });
    Sound.sfx.goal();
    Sound.bumpBpm(8);
    if (onScoreCb) onScoreCb(side, state.score.slice());
    if (state.suddenDeath) { checkEnd(true); return; }
    resetPositions(side);
  }

  function checkEnd(forced = false) {
    if (state.time <= 0 && !state.suddenDeath) {
      if (state.score[0] === state.score[1]) {
        state.suddenDeath = true;   // サドンデス
        if (onScoreCb) onScoreCb(-1, state.score.slice(), 'sudden');
        resetPositions();
        return;
      }
    }
    if (state.time <= 0 || forced) {
      state.running = false;
      const winner = state.score[0] === state.score[1] ? -1 : (state.score[0] > state.score[1] ? 0 : 1);
      if (onEndCb) onEndCb(winner, state.score.slice());
    }
  }

  // 円同士の弾性衝突（質量比 m1:m2）
  function collideCircles(a, ra, b, rb, m1, m2) {
    const dx = b.x - a.x, dy = b.y - a.y;
    const dist = Math.hypot(dx, dy);
    const minD = ra + rb;
    if (dist < minD && dist > 0) {
      const nx = dx / dist, ny = dy / dist;
      const overlap = minD - dist;
      const totM = m1 + m2;
      // 位置補正
      a.x -= nx * overlap * (m2 / totM); a.y -= ny * overlap * (m2 / totM);
      b.x += nx * overlap * (m1 / totM); b.y += ny * overlap * (m1 / totM);
      // 速度交換（1D沿法線）
      const dvx = b.vx - a.vx, dvy = b.vy - a.vy;
      const rel = dvx * nx + dvy * ny;
      if (rel < 0) {
        const imp = -(1 + RESTITUTION) * rel / totM;
        a.vx -= imp * m2 * nx; a.vy -= imp * m2 * ny;
        b.vx += imp * m1 * nx; b.vy += imp * m1 * ny;
        if (Math.abs(rel) > 120) Sound.sfx.hit();
      }
    }
  }

  // --- 状態の同期用シリアライズ（ホスト→クライアント） ---
  function snapshot() {
    return {
      p: state.players.map(p => [Math.round(p.x), Math.round(p.y), Math.round(p.vx), Math.round(p.vy), p.power ? (p.power === 'attract' ? 1 : 2) : 0]),
      c: [Math.round(state.core.x), Math.round(state.core.y), Math.round(state.core.vx), Math.round(state.core.vy)],
      s: state.score, t: Math.round(state.time * 10) / 10, m: Math.round(speedMult * 100) / 100,
      sd: state.suddenDeath, r: state.running,
    };
  }
  function applySnapshot(snap) {
    for (let i = 0; i < 2; i++) {
      const p = state.players[i], d = snap.p[i];
      // 補間でなめらかに
      p.x += (d[0] - p.x) * 0.5; p.y += (d[1] - p.y) * 0.5;
      p.vx = d[2]; p.vy = d[3];
      p.power = d[4] === 1 ? 'attract' : d[4] === 2 ? 'repel' : null;
      if (p.power) p.powerTimer = 0.1;
    }
    const c = state.core;
    c.x += (snap.c[0] - c.x) * 0.5; c.y += (snap.c[1] - c.y) * 0.5;
    c.vx = snap.c[2]; c.vy = snap.c[3];
    const prevScore = state.score.slice();
    state.score = snap.s; state.time = snap.t; speedMult = snap.m;
    state.suddenDeath = snap.sd; state.running = snap.r;
    if (snap.s[0] > prevScore[0] || snap.s[1] > prevScore[1]) {
      Sound.sfx.goal(); state.goalFlash = 0.6;
    }
  }

  // ===================== 描画 =====================
  function draw() {
    if (!cx) return;
    cx.clearRect(0, 0, canvas.width, canvas.height);
    // 背景アリーナ（明るいクリーム＋ライン）
    cx.fillStyle = '#f7faff';
    cx.fillRect(sx(0), sy(0), ss(W), ss(H));

    // フィールドの装飾（薄いグリッド調）
    cx.strokeStyle = '#dbe7fb'; cx.lineWidth = ss(2);
    // 中央線
    cx.beginPath(); cx.moveTo(sx(W/2), sy(0)); cx.lineTo(sx(W/2), sy(H)); cx.stroke();
    // 中央円
    cx.beginPath(); cx.arc(sx(W/2), sy(H/2), ss(120), 0, Math.PI*2); cx.stroke();

    // ゴール（左=青の守り / 右=赤の守り、攻めの的）
    const goalTop = (H - GOAL_H) / 2;
    drawGoal(0, goalTop, '#2f6bff');           // 左
    drawGoal(W - GOAL_DEPTH, goalTop, '#ff4d5e'); // 右

    // 外枠
    cx.strokeStyle = '#9fb6e0'; cx.lineWidth = ss(6);
    cx.strokeRect(sx(0), sy(0), ss(W), ss(H));

    // 磁力エフェクト
    for (const e of state.effects) drawEffect(e);

    // プレイヤー
    drawSphere(state.players[0], PLAYER_R, '#2f6bff', '#1d4fd0');
    drawSphere(state.players[1], PLAYER_R, '#ff4d5e', '#d62f43');

    // コア
    drawCore();

    // ゴールフラッシュ
    if (state.goalFlash > 0) {
      cx.fillStyle = `rgba(255,207,51,${state.goalFlash * 0.4})`;
      cx.fillRect(sx(0), sy(0), ss(W), ss(H));
    }
  }

  function drawGoal(gx, gy, color) {
    cx.save();
    // ゴール内のうっすらした的エリア
    cx.fillStyle = color;
    cx.globalAlpha = 0.16;
    cx.fillRect(sx(gx === 0 ? 0 : W - 64), sy(gy), ss(64), ss(GOAL_H));
    // ゴールラインの柱
    cx.globalAlpha = 0.9;
    cx.fillRect(sx(gx), sy(gy), ss(GOAL_DEPTH), ss(GOAL_H));
    // ゴールネット風の点線
    cx.globalAlpha = 0.45;
    cx.strokeStyle = color; cx.lineWidth = ss(2);
    const step = GOAL_H / 6;
    for (let i = 0; i <= 6; i++) {
      cx.beginPath();
      cx.moveTo(sx(gx === 0 ? 0 : W - 64), sy(gy + i * step));
      cx.lineTo(sx(gx === 0 ? 64 : W), sy(gy + i * step));
      cx.stroke();
    }
    // ゴール上下のポスト（白）
    cx.globalAlpha = 1;
    cx.fillStyle = '#ffffff';
    cx.fillRect(sx(gx === 0 ? 0 : W - 64), sy(gy - 6), ss(64), ss(6));
    cx.fillRect(sx(gx === 0 ? 0 : W - 64), sy(gy + GOAL_H), ss(64), ss(6));
    cx.restore();
  }

  function drawSphere(p, r, c1, c2) {
    const cxp = sx(p.x), cyp = sy(p.y), rr = ss(r);
    // 影
    cx.fillStyle = 'rgba(31,42,68,0.15)';
    cx.beginPath(); cx.ellipse(cxp, cyp + rr * 0.55, rr * 0.9, rr * 0.4, 0, 0, Math.PI*2); cx.fill();
    // 本体
    const g = cx.createRadialGradient(cxp - rr*0.3, cyp - rr*0.3, rr*0.1, cxp, cyp, rr);
    g.addColorStop(0, '#ffffff'); g.addColorStop(0.25, c1); g.addColorStop(1, c2);
    cx.fillStyle = g;
    cx.beginPath(); cx.arc(cxp, cyp, rr, 0, Math.PI*2); cx.fill();
    // N/S 磁石風の帯
    cx.strokeStyle = 'rgba(255,255,255,0.7)'; cx.lineWidth = ss(3);
    cx.beginPath(); cx.arc(cxp, cyp, rr*0.6, -0.6, 0.6); cx.stroke();
  }

  function drawCore() {
    const c = state.core, cxp = sx(c.x), cyp = sy(c.y), rr = ss(CORE_R);
    cx.fillStyle = 'rgba(31,42,68,0.18)';
    cx.beginPath(); cx.ellipse(cxp, cyp + rr*0.55, rr*0.9, rr*0.4, 0, 0, Math.PI*2); cx.fill();
    const g = cx.createRadialGradient(cxp - rr*0.3, cyp - rr*0.3, rr*0.1, cxp, cyp, rr);
    g.addColorStop(0, '#fff7d6'); g.addColorStop(0.4, '#ffcf33'); g.addColorStop(1, '#e0a800');
    cx.fillStyle = g;
    cx.beginPath(); cx.arc(cxp, cyp, rr, 0, Math.PI*2); cx.fill();
    cx.strokeStyle = '#b88600'; cx.lineWidth = ss(3);
    cx.beginPath(); cx.arc(cxp, cyp, rr, 0, Math.PI*2); cx.stroke();
  }

  function drawEffect(e) {
    const t = e.life / e.max;
    const cxp = sx(e.x), cyp = sy(e.y);
    if (e.power === 'burst') {
      cx.strokeStyle = `rgba(255,207,51,${t})`; cx.lineWidth = ss(6);
      cx.beginPath(); cx.arc(cxp, cyp, ss(e.r * (1 - t) + 30), 0, Math.PI*2); cx.stroke();
      return;
    }
    // 波紋（引き寄せ＝内向き表現は色濃く、反発＝外向き）
    cx.save();
    cx.globalAlpha = t * 0.6;
    cx.strokeStyle = e.color; cx.lineWidth = ss(4);
    const rad = e.power === 'attract' ? ss(e.r) * (0.5 + t*0.5) : ss(e.r) * (1 - t*0.4);
    cx.beginPath(); cx.arc(cxp, cyp, rad, 0, Math.PI*2); cx.stroke();
    cx.restore();
  }

  return {
    W, H, attachCanvas, resize, toLogic, step, draw,
    setTarget, setPower, resetMatch, resetPositions,
    snapshot, applySnapshot,
    state,
    get speedMult() { return speedMult; },
    set onScore(cb) { onScoreCb = cb; },
    set onEnd(cb) { onEndCb = cb; },
    start() { state.running = true; },
    stop() { state.running = false; },
  };
})();
// デバッグ用にグローバル公開
if (typeof window !== 'undefined') window.Game = Game;
