/* ============================================================
   net.js — PeerJS による P2P 通信
   ・ホスト：物理を計算し snapshot を送信、相手の入力を受信
   ・クライアント：自分の入力を送信、snapshot を受信して反映
   ============================================================ */
const Net = (() => {
  let peer = null;
  let conn = null;
  let isHost = false;
  let connected = false;
  let myCode = '';
  const handlers = {};

  function on(evt, cb) { handlers[evt] = cb; }
  function emit(evt, ...args) { if (handlers[evt]) handlers[evt](...args); }

  // 6文字の読みやすいコード（紛らわしい文字を除外）
  function genCode() {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let s = ''; for (let i = 0; i < 5; i++) s += chars[Math.floor(Math.random() * chars.length)];
    return s;
  }

  const PREFIX = 'mba-'; // PeerJS ID 衝突回避用プレフィックス

  function createRoom() {
    cleanup();
    isHost = true;
    myCode = genCode();
    peer = new Peer(PREFIX + myCode, { debug: 1 });
    peer.on('open', () => emit('room-created', myCode));
    peer.on('connection', (c) => {
      conn = c;
      setupConn();
    });
    peer.on('error', (err) => emit('error', translateErr(err)));
  }

  function joinRoom(code) {
    cleanup();
    isHost = false;
    code = (code || '').trim().toUpperCase();
    if (code.length < 4) { emit('error', 'コードを正しく入力してください'); return; }
    myCode = code;
    // 参加側は自分のランダムIDで接続
    peer = new Peer({ debug: 1 });
    peer.on('open', () => {
      conn = peer.connect(PREFIX + code, { reliable: true });
      setupConn();
    });
    peer.on('error', (err) => emit('error', translateErr(err)));
  }

  function setupConn() {
    conn.on('open', () => {
      connected = true;
      startKeepAlive();
      emit('connected', { isHost });
      if (isHost) send({ t: 'hello', role: 'host' });
    });
    conn.on('data', (d) => handleData(d));
    conn.on('close', () => { connected = false; stopKeepAlive(); emit('disconnected'); });
    conn.on('error', (err) => emit('error', translateErr(err)));
  }

  function handleData(d) {
    switch (d.t) {
      case 'hello':       emit('peer-joined', d.role); break;
      case 'start':       emit('start-game'); break;
      case 'input':       emit('peer-input', d); break;     // ホストが受信
      case 'snapshot':    emit('snapshot', d.s); break;     // クライアントが受信
      case 'rematch':     emit('rematch'); break;
      case 'chat':        emit('chat', d.msg); break;
      case 'ping':        send({ t: 'pong', ts: d.ts }); break;
      case 'pong':        break;
    }
  }

  function send(obj) {
    if (conn && connected) { try { conn.send(obj); } catch (e) {} }
  }

  // キープアライブ（接続維持・切断検知補助）
  let pingTimer = null;
  function startKeepAlive() {
    stopKeepAlive();
    pingTimer = setInterval(() => { if (connected) send({ t: 'ping', ts: Date.now() }); }, 4000);
  }
  function stopKeepAlive() { if (pingTimer) { clearInterval(pingTimer); pingTimer = null; } }

  function translateErr(err) {
    const t = (err && err.type) || '';
    if (t === 'peer-unavailable') return 'その部屋は見つかりません。コードを確認してください。';
    if (t === 'network') return 'ネットワークエラーが発生しました。';
    if (t === 'unavailable-id') return 'このコードは使用中です。もう一度作成してください。';
    return '接続エラーが発生しました。';
  }

  function cleanup() {
    stopKeepAlive();
    try { if (conn) conn.close(); } catch (e) {}
    try { if (peer) peer.destroy(); } catch (e) {}
    peer = null; conn = null; connected = false;
  }

  return {
    on, createRoom, joinRoom, send, cleanup,
    get isHost() { return isHost; },
    get connected() { return connected; },
    get code() { return myCode; },
  };
})();
