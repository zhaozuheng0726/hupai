'use strict';
/**
 * 唬牌 服务器
 *  - HTTP  : 默认 3000 端口（本机 http://localhost:3000 可直接用语音）
 *  - HTTPS : 默认 3443 端口（局域网/外网的其他设备使用语音必须走 HTTPS，自签名证书）
 *  - Socket.IO 负责房间、对局同步以及 WebRTC 语音信令
 */
const path = require('path');
const fs = require('fs');
const os = require('os');
const http = require('http');
const https = require('https');
const crypto = require('crypto');
const express = require('express');
const { Server } = require('socket.io');
const { Game, DEFAULT_SETTINGS, shuffle } = require('./game');

const ROOT = path.join(__dirname, '..');
const CONFIG_PATH = path.join(ROOT, 'config.json');
const config = {
  port: 3000,
  httpsPort: 3443,
  iceServers: [
    { urls: ['stun:stun.miwifi.com:3478', 'stun:stun.qq.com:3478'] },
    { urls: 'stun:stun.cloudflare.com:3478' },
  ],
};
try {
  if (fs.existsSync(CONFIG_PATH)) Object.assign(config, JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')));
} catch (e) {
  console.warn('config.json 解析失败，使用默认配置:', e.message);
}
if (process.env.PORT) config.port = Number(process.env.PORT);
if (process.env.HTTPS_PORT) config.httpsPort = Number(process.env.HTTPS_PORT);

const BOT_NAMES = ['老狐狸', '诚实的阿宝', '戏精小美', '扑克脸', '赌神高进', '吹牛大王', '小迷糊', '铁头娃', '笑面虎', '算盘精'];
const BOT_AVATARS = ['🦊', '🐼', '🐱', '🗿', '😎', '🐮', '🐣', '🐯', '🐵', '🦉'];
const MAX_PLAYERS = 5;
const MIN_PLAYERS = 3;

// ---------------------------------------------------------------- app
const app = express();
app.use(express.static(path.join(ROOT, 'public'), { extensions: ['html'] }));
app.get('/api/info', (req, res) => res.json({ ok: true, rooms: rooms.size }));

const httpServer = http.createServer(app);
const io = new Server({ cors: { origin: '*' }, pingInterval: 10000, pingTimeout: 15000 });
io.attach(httpServer);

let httpsServer = null;
try {
  const { key, cert } = loadOrCreateCert();
  httpsServer = https.createServer({ key, cert }, app);
  io.attach(httpsServer);
} catch (e) {
  console.warn('HTTPS 启动失败（不影响本机游戏）:', e.message);
}

function loadOrCreateCert() {
  const dir = path.join(ROOT, 'certs');
  const keyPath = path.join(dir, 'key.pem');
  const certPath = path.join(dir, 'cert.pem');
  if (fs.existsSync(keyPath) && fs.existsSync(certPath)) {
    return { key: fs.readFileSync(keyPath), cert: fs.readFileSync(certPath) };
  }
  const selfsigned = require('selfsigned');
  const altNames = [{ type: 2, value: 'localhost' }, { type: 7, ip: '127.0.0.1' }];
  for (const ip of lanIPs()) altNames.push({ type: 7, ip });
  const pems = selfsigned.generate([{ name: 'commonName', value: 'hupai.local' }], {
    days: 3650,
    keySize: 2048,
    algorithm: 'sha256',
    extensions: [{ name: 'subjectAltName', altNames }],
  });
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(keyPath, pems.private);
  fs.writeFileSync(certPath, pems.cert);
  return { key: pems.private, cert: pems.cert };
}

function lanIPs() {
  const real = [];
  const other = [];
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    const virtual = /vEthernet|WSL|Docker|VMware|VirtualBox|Clash|Mihomo|Meta|Loopback|Tailscale|ZeroTier/i.test(name);
    for (const i of list || []) {
      if (i.family !== 'IPv4' || i.internal) continue;
      const isFakeIp = i.address.startsWith('198.18.') || i.address.startsWith('169.254.');
      if (virtual || isFakeIp) other.push(i.address);
      else real.push(i.address);
    }
  }
  return real.length ? real : other;
}

let publicUrl = null;
function setPublicUrl(url) {
  publicUrl = url || null;
  io.emit('config', getClientConfig());
}
function getClientConfig() {
  return {
    iceServers: config.iceServers,
    httpsPort: httpsServer ? config.httpsPort : null,
    httpPort: config.port,
    lan: lanIPs(),
    publicUrl,
  };
}

// ---------------------------------------------------------------- rooms
/**
 * room = {
 *   code, hostPid, settings, game, createdAt, chat:[],
 *   members: [{ pid, token, name, avatar, isBot, socketId, connected, inVoice, muted, leftAt }]
 * }
 */
const rooms = new Map();
const sockets = new Map(); // socketId -> { token, pid, name, avatar, room }

function genCode() {
  let code;
  do code = String(Math.floor(1000 + Math.random() * 9000));
  while (rooms.has(code));
  return code;
}
const genId = () => crypto.randomBytes(6).toString('hex');

function clean(s, max = 12) {
  return String(s || '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, max);
}

function roomPublic(room) {
  return {
    code: room.code,
    hostPid: room.hostPid,
    settings: room.settings,
    inGame: !!room.game,
    members: room.members.map((m) => ({
      pid: m.pid,
      name: m.name,
      avatar: m.avatar,
      isBot: m.isBot,
      connected: m.connected,
      inVoice: m.inVoice,
      muted: m.muted,
    })),
  };
}

function sendState(room) {
  const pub = roomPublic(room);
  for (const m of room.members) {
    if (m.isBot || !m.socketId) continue;
    const s = io.sockets.sockets.get(m.socketId);
    if (!s) continue;
    const payload = { room: pub, you: m.pid };
    if (room.game) payload.game = room.game.getView(room.game.indexOf(m.pid));
    s.emit('state', payload);
  }
}

let pending = new Set();
function scheduleState(room) {
  // 合并同一 tick 内的多次更新
  if (pending.has(room)) return;
  pending.add(room);
  setImmediate(() => {
    pending.delete(room);
    if (rooms.get(room.code) === room) sendState(room);
  });
}

function broadcast(room, event, data) {
  io.to('room:' + room.code).emit(event, data);
}

function memberBySocket(socket) {
  const info = sockets.get(socket.id);
  if (!info || !info.room) return {};
  const room = rooms.get(info.room);
  if (!room) return {};
  const m = room.members.find((x) => x.token === info.token);
  return { room, m, info };
}

function addBot(room) {
  if (room.members.length >= MAX_PLAYERS) return false;
  const used = new Set(room.members.map((m) => m.name));
  const idxs = BOT_NAMES.map((_, i) => i).filter((i) => !used.has(BOT_NAMES[i]));
  const i = idxs[Math.floor(Math.random() * idxs.length)] ?? 0;
  room.members.push({
    pid: 'bot_' + genId(),
    token: 'bot_' + genId(),
    name: BOT_NAMES[i],
    avatar: BOT_AVATARS[i],
    isBot: true,
    connected: true,
    socketId: null,
    inVoice: false,
    muted: false,
  });
  return true;
}

function ensureHost(room) {
  const host = room.members.find((m) => m.pid === room.hostPid && !m.isBot);
  if (host && host.connected) return;
  const next = room.members.find((m) => !m.isBot && m.connected) || room.members.find((m) => !m.isBot);
  if (next) room.hostPid = next.pid;
}

function startGame(room) {
  const players = room.members.map((m) => ({ id: m.pid, name: m.name, avatar: m.avatar, isBot: m.isBot }));
  if (room.game) room.game.destroy();
  const game = new Game(players, room.settings, {
    onUpdate: () => scheduleState(room),
    onEvent: (evt) => broadcast(room, 'gameEvent', evt),
  });
  room.game = game;
  for (const m of room.members) if (!m.isBot && !m.connected) game.setConnected(m.pid, false);
  game.start();
}

function leaveRoom(socket, explicit) {
  const { room, m } = memberBySocket(socket);
  const info = sockets.get(socket.id);
  if (info) info.room = null;
  socket.leave(room ? 'room:' + room.code : '');
  if (!room || !m) return;
  voiceLeave(room, m);
  if (room.game && room.game.phase !== 'ended') {
    // 对局中离开：保留座位、托管；主动退出则解绑 token，方便开新房
    m.connected = false;
    m.socketId = null;
    m.leftAt = Date.now();
    if (explicit) m.token = 'left_' + genId();
    room.game.setConnected(m.pid, false);
  } else {
    room.members = room.members.filter((x) => x !== m);
    if (room.game) room.game.players.forEach((p) => { if (p.id === m.pid) p.connected = false; });
  }
  ensureHost(room);
  cleanupRoom(room);
  scheduleState(room);
}

function cleanupRoom(room) {
  const humans = room.members.filter((m) => !m.isBot);
  if (humans.length === 0 || humans.every((m) => !m.connected && Date.now() - (m.leftAt || 0) > 10 * 60 * 1000)) {
    if (room.game) room.game.destroy();
    rooms.delete(room.code);
  }
}
setInterval(() => {
  for (const room of rooms.values()) {
    // 大厅中断线超过 60 秒的玩家移出
    if (!room.game || room.game.phase === 'ended') {
      const before = room.members.length;
      room.members = room.members.filter((m) => m.isBot || m.connected || Date.now() - (m.leftAt || 0) < 60000);
      if (room.members.length !== before) { ensureHost(room); scheduleState(room); }
    }
    cleanupRoom(room);
  }
}, 15000).unref();

// ---------------------------------------------------------------- voice
function voiceLeave(room, m) {
  if (!m.inVoice) return;
  m.inVoice = false;
  broadcast(room, 'voicePeerLeft', { pid: m.pid });
}

// ---------------------------------------------------------------- sockets
io.on('connection', (socket) => {
  sockets.set(socket.id, { token: null, room: null });
  socket.emit('config', getClientConfig());

  const ack = (cb, data) => typeof cb === 'function' && cb(data);

  socket.on('hello', (data, cb) => {
    const token = clean(data && data.token, 40) || genId();
    const info = sockets.get(socket.id);
    info.token = token;
    info.name = clean(data && data.name) || '玩家';
    info.avatar = clean(data && data.avatar, 4) || '😀';
    // 断线重连：找回原房间
    for (const room of rooms.values()) {
      const m = room.members.find((x) => x.token === token);
      if (m) {
        const old = m.socketId && io.sockets.sockets.get(m.socketId);
        if (old && old.id !== socket.id) { old.emit('kicked', '你在其他页面打开了游戏'); sockets.get(old.id) && (sockets.get(old.id).room = null); old.disconnect(true); }
        m.socketId = socket.id;
        m.connected = true;
        m.inVoice = false;
        info.room = room.code;
        socket.join('room:' + room.code);
        if (room.game) room.game.setConnected(m.pid, true);
        ensureHost(room);
        scheduleState(room);
        return ack(cb, { ok: true, token, room: room.code });
      }
    }
    ack(cb, { ok: true, token });
  });

  socket.on('createRoom', (data, cb) => {
    const info = sockets.get(socket.id);
    if (!info.token) return ack(cb, { error: '未登录' });
    leaveRoom(socket);
    const code = genCode();
    const pid = genId();
    const room = {
      code,
      hostPid: pid,
      settings: { ...DEFAULT_SETTINGS },
      game: null,
      createdAt: Date.now(),
      members: [{ pid, token: info.token, name: clean(data && data.name) || info.name, avatar: clean(data && data.avatar, 4) || info.avatar, isBot: false, socketId: socket.id, connected: true, inVoice: false, muted: false }],
    };
    rooms.set(code, room);
    info.room = code;
    socket.join('room:' + code);
    scheduleState(room);
    ack(cb, { ok: true, code });
  });

  socket.on('joinRoom', (data, cb) => {
    const info = sockets.get(socket.id);
    if (!info.token) return ack(cb, { error: '未登录' });
    const code = clean(data && data.code, 6);
    const room = rooms.get(code);
    if (!room) return ack(cb, { error: '房间不存在' });
    const existing = room.members.find((m) => m.token === info.token);
    if (existing) {
      existing.socketId = socket.id;
      existing.connected = true;
      info.room = code;
      socket.join('room:' + code);
      if (room.game) room.game.setConnected(existing.pid, true);
      scheduleState(room);
      return ack(cb, { ok: true, code });
    }
    if (room.game && room.game.phase !== 'ended') return ack(cb, { error: '该房间正在游戏中' });
    if (room.members.length >= MAX_PLAYERS) {
      // 有机器人就踢掉一个机器人让位
      const bi = room.members.findIndex((m) => m.isBot);
      if (bi < 0) return ack(cb, { error: '房间已满（最多 5 人）' });
      room.members.splice(bi, 1);
    }
    leaveRoom(socket);
    const name = clean(data && data.name) || info.name;
    room.members.push({ pid: genId(), token: info.token, name, avatar: clean(data && data.avatar, 4) || info.avatar, isBot: false, socketId: socket.id, connected: true, inVoice: false, muted: false });
    info.room = code;
    socket.join('room:' + code);
    broadcast(room, 'toast', { text: `${name} 加入了房间` });
    scheduleState(room);
    ack(cb, { ok: true, code });
  });

  socket.on('leaveRoom', (_, cb) => {
    leaveRoom(socket, true);
    ack(cb, { ok: true });
  });

  socket.on('updateProfile', (data) => {
    const { room, m, info } = memberBySocket(socket);
    if (!m) return;
    if (room.game && room.game.phase !== 'ended') return;
    m.name = clean(data && data.name) || m.name;
    m.avatar = clean(data && data.avatar, 4) || m.avatar;
    info.name = m.name; info.avatar = m.avatar;
    scheduleState(room);
  });

  const hostOnly = (fn) => (data, cb) => {
    const { room, m } = memberBySocket(socket);
    if (!room || !m) return ack(cb, { error: '不在房间中' });
    if (room.hostPid !== m.pid) return ack(cb, { error: '只有房主可以操作' });
    fn(room, m, data || {}, cb);
  };

  socket.on('addBot', hostOnly((room, m, data, cb) => {
    if (room.game && room.game.phase !== 'ended') return ack(cb, { error: '游戏进行中' });
    if (!addBot(room)) return ack(cb, { error: '房间已满' });
    scheduleState(room);
    ack(cb, { ok: true });
  }));

  socket.on('kick', hostOnly((room, m, data, cb) => {
    if (room.game && room.game.phase !== 'ended') return ack(cb, { error: '游戏进行中' });
    const t = room.members.find((x) => x.pid === data.pid);
    if (!t || t === m) return ack(cb, { error: '无效操作' });
    room.members = room.members.filter((x) => x !== t);
    if (!t.isBot && t.socketId) {
      const s = io.sockets.sockets.get(t.socketId);
      if (s) { voiceLeave(room, t); s.leave('room:' + room.code); const i = sockets.get(s.id); if (i) i.room = null; s.emit('kicked', '你被房主移出了房间'); }
    }
    scheduleState(room);
    ack(cb, { ok: true });
  }));

  socket.on('updateSettings', hostOnly((room, m, data, cb) => {
    if (room.game && room.game.phase !== 'ended') return ack(cb, { error: '游戏进行中' });
    const s = room.settings;
    if ([5, 8, 12, 20].includes(Number(data.challengeSec))) s.challengeSec = Number(data.challengeSec);
    if ([15, 30, 60, 120].includes(Number(data.turnSec))) s.turnSec = Number(data.turnSec);
    if (typeof data.allowPass === 'boolean') s.allowPass = data.allowPass;
    scheduleState(room);
    ack(cb, { ok: true });
  }));

  socket.on('startGame', hostOnly((room, m, data, cb) => {
    if (room.game && room.game.phase !== 'ended') return ack(cb, { error: '游戏已经开始' });
    if (room.members.length < MIN_PLAYERS) return ack(cb, { error: `至少需要 ${MIN_PLAYERS} 人（可以添加机器人）` });
    // 打乱座位
    shuffle(room.members);
    startGame(room);
    scheduleState(room);
    ack(cb, { ok: true });
  }));

  socket.on('backToRoom', hostOnly((room, m, data, cb) => {
    if (room.game && room.game.phase !== 'ended') return ack(cb, { error: '游戏进行中' });
    if (room.game) room.game.destroy();
    room.game = null;
    room.members = room.members.filter((x) => x.isBot || x.connected);
    ensureHost(room);
    scheduleState(room);
    ack(cb, { ok: true });
  }));

  // ---- 对局操作
  const gameAct = (fn) => (data, cb) => {
    const { room, m } = memberBySocket(socket);
    if (!room || !room.game) return ack(cb, { error: '没有进行中的对局' });
    const pi = room.game.indexOf(m.pid);
    if (pi < 0) return ack(cb, { error: '你不在本局中' });
    const r = fn(room.game, pi, data || {}, m);
    ack(cb, r || { ok: true });
  };
  socket.on('play', gameAct((g, pi, d, m) => g.play(pi, d.cards, d.claim, false, { inVoice: !!m.inVoice })));
  socket.on('pass', gameAct((g, pi, d, m) => g.pass(pi, { inVoice: !!m.inVoice })));
  socket.on('challenge', gameAct((g, pi) => g.doChallenge(pi)));
  socket.on('decline', gameAct((g, pi) => g.decline(pi)));
  socket.on('autopilot', gameAct((g, pi, d, m) => { g.setAutopilot(m.pid, !!d.on); return { ok: true }; }));

  // ---- 表情 / 聊天
  let lastChat = 0;
  socket.on('emote', (data) => {
    const { room, m } = memberBySocket(socket);
    if (!m) return;
    const now = Date.now();
    if (now - lastChat < 600) return;
    lastChat = now;
    const text = clean(data && data.text, 60);
    if (!text) return;
    broadcast(room, 'emote', { pid: m.pid, text, kind: data.kind === 'emoji' ? 'emoji' : 'text' });
  });

  // ---- 语音信令（WebRTC mesh）
  socket.on('voiceJoin', () => {
    const { room, m } = memberBySocket(socket);
    if (!m) return;
    const peers = room.members.filter((x) => x.inVoice && x !== m && x.socketId).map((x) => x.pid);
    m.inVoice = true;
    m.muted = false;
    socket.emit('voicePeers', { peers });
    scheduleState(room);
  });
  socket.on('voiceLeave', () => {
    const { room, m } = memberBySocket(socket);
    if (!m) return;
    voiceLeave(room, m);
    scheduleState(room);
  });
  socket.on('voiceSignal', (data) => {
    const { room, m } = memberBySocket(socket);
    if (!m || !data) return;
    const t = room.members.find((x) => x.pid === data.to);
    if (!t || !t.socketId) return;
    io.to(t.socketId).emit('voiceSignal', { from: m.pid, data: data.data });
  });
  socket.on('voiceMute', (data) => {
    const { room, m } = memberBySocket(socket);
    if (!m) return;
    m.muted = !!(data && data.muted);
    scheduleState(room);
  });
  socket.on('speaking', (data) => {
    const { room, m } = memberBySocket(socket);
    if (!m || !m.inVoice) return;
    socket.to('room:' + room.code).emit('speaking', { pid: m.pid, on: !!(data && data.on) });
  });

  socket.on('disconnect', () => {
    const { room, m } = memberBySocket(socket);
    sockets.delete(socket.id);
    if (!room || !m || m.socketId !== socket.id) return;
    m.connected = false;
    m.socketId = null;
    m.leftAt = Date.now();
    voiceLeave(room, m);
    if (room.game) room.game.setConnected(m.pid, false);
    ensureHost(room);
    scheduleState(room);
  });
});

// ---------------------------------------------------------------- start
httpServer.listen(config.port, () => {
  const ips = lanIPs();
  console.log('');
  console.log('  🃏  唬牌 服务器已启动');
  console.log('  ─────────────────────────────────────────');
  console.log(`  本机访问:   http://localhost:${config.port}`);
  if (httpsServer) {
    httpsServer.listen(config.httpsPort, () => {
      for (const ip of ips) console.log(`  局域网访问: https://${ip}:${config.httpsPort}   (支持语音，首次需点“继续访问”)`);
      for (const ip of ips) console.log(`              http://${ip}:${config.port}    (不支持语音)`);
      console.log('  ─────────────────────────────────────────');
    });
  }
});

module.exports = { app, io, rooms, setPublicUrl, config };
