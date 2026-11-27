'use strict';
/**
 * 唬牌 服务器入口（精简网络胶水层）
 *  - HTTP  : 默认 3000 端口
 *  - HTTPS : 默认 3443 端口（局域网/手机语音必需）
 *  - REST  : GET /api/info, GET /api/tts（微软神经真人语音缓存接口）
 *  - WS    : Socket.IO 路由 → RoomManager & WebRTC 语音信令
 */
const path = require('path');
const http = require('http');
const https = require('https');
const express = require('express');
const { Server } = require('socket.io');
const { ROOT, loadConfig, lanIPs, loadOrCreateCert } = require('./config');
const { TTSService } = require('./tts/service');
const { RoomManager, clean } = require('./room/manager');
const { Matchmaker } = require('./match/queue');
const { voiceProfileForAvatar } = require('./ai');

const config = loadConfig();
const tts = new TTSService();

// ---------------------------------------------------------------- Express
const app = express();
app.use(express.static(path.join(ROOT, 'public'), { extensions: ['html'] }));
app.get('/api/info', (req, res) => res.json({ ok: true, rooms: roomManager.rooms.size, neuralTts: tts.enabled }));

// 微软神经真人语音接口（带磁盘缓存，断网或超时返回 204 由客户端静默降级）
app.get('/api/tts', async (req, res) => {
  const { text, voice, rate, pitch } = req.query;
  if (!text || String(text).length > 80) return res.status(400).end();
  const buf = await tts.synthesize({ text, voice, rate, pitch });
  if (!buf) return res.status(204).end();
  res.setHeader('Content-Type', 'audio/mpeg');
  res.setHeader('Cache-Control', 'public, max-age=86400');
  res.send(buf);
});

const httpServer = http.createServer(app);
// 放宽移动端心跳超时（手机切后台/锁屏/切微信回来不断线）
const io = new Server({ cors: { origin: '*' }, pingInterval: 20000, pingTimeout: 60000 });
io.attach(httpServer);

let httpsServer = null;
try {
  const { key, cert } = loadOrCreateCert();
  httpsServer = https.createServer({ key, cert }, app);
  io.attach(httpsServer);
} catch (e) {
  console.warn('HTTPS 启动失败（不影响本机游戏）:', e.message);
}

const roomManager = new RoomManager({ io, tts });
const matchmaker = new Matchmaker({ io, roomManager });

let publicUrl = null;
function getClientConfig() {
  return {
    iceServers: config.iceServers,
    httpsPort: httpsServer ? config.httpsPort : null,
    httpPort: config.port,
    lan: lanIPs(),
    publicUrl,
    neuralTts: tts.enabled,
  };
}
function setPublicUrl(url) {
  publicUrl = url || null;
  io.emit('config', getClientConfig());
}

// ---------------------------------------------------------------- Socket.IO
io.on('connection', (socket) => {
  roomManager.registerSocket(socket);
  socket.emit('config', getClientConfig());

  const ack = (cb, data) => typeof cb === 'function' && cb(data);

  const hostOnly = (fn) => (data, cb) => {
    const { room, m } = roomManager.memberBySocket(socket);
    if (!room || !m) return ack(cb, { error: '不在房间中' });
    if (room.hostPid !== m.pid) return ack(cb, { error: '只有房主可以操作' });
    ack(cb, fn(room, m, data || {}) || { ok: true });
  };

  const gameAct = (fn) => (data, cb) => {
    const { room, m } = roomManager.memberBySocket(socket);
    if (!room || !room.game) return ack(cb, { error: '没有进行中的对局' });
    const pi = room.game.indexOf(m.pid);
    if (pi < 0) return ack(cb, { error: '你不在本局中' });
    ack(cb, fn(room.game, pi, data || {}, m) || { ok: true });
  };

  // ---- 房间与快速匹配
  socket.on('hello', (d, cb) => ack(cb, roomManager.hello(socket, d)));
  socket.on('sync', (_, cb) => {
    const { room, m } = roomManager.memberBySocket(socket);
    if (room && m) {
      roomManager.sendState(room);
      return ack(cb, { ok: true, inRoom: true });
    }
    return ack(cb, { ok: true, inRoom: false });
  });
  socket.on('quickMatch', (d, cb) => ack(cb, matchmaker.enqueue(socket, d)));
  socket.on('cancelMatch', (_, cb) => ack(cb, matchmaker.cancel(socket)));
  socket.on('createRoom', (d, cb) => { matchmaker.cancel(socket); ack(cb, roomManager.createRoom(socket, d)); });
  socket.on('joinRoom', (d, cb) => { matchmaker.cancel(socket); ack(cb, roomManager.joinRoom(socket, d)); });
  socket.on('leaveRoom', (_, cb) => ack(cb, roomManager.leaveRoom(socket, true)));
  socket.on('updateProfile', (data) => {
    const { room, m, info } = roomManager.memberBySocket(socket);
    if (!m || (room.game && room.game.phase !== 'ended')) return;
    m.name = clean(data && data.name) || m.name;
    m.avatar = clean(data && data.avatar, 4) || m.avatar;
    m.voiceProfile = voiceProfileForAvatar(m.avatar);
    info.name = m.name;
    info.avatar = m.avatar;
    roomManager.scheduleState(room);
  });

  // ---- 房主操作
  socket.on('addBot', hostOnly((room, m, d) => roomManager.addBot(room, d.tier || 'random')));
  socket.on('setBotTier', hostOnly((room, m, d) => roomManager.setBotTier(room, d.pid, d.tier)));
  socket.on('kick', hostOnly((room, m, d) => roomManager.kick(room, m, d.pid)));
  socket.on('updateSettings', hostOnly((room, m, d) => roomManager.updateSettings(room, d)));
  socket.on('startGame', hostOnly((room) => roomManager.startGame(room)));
  socket.on('backToRoom', hostOnly((room) => roomManager.backToRoom(room)));

  // ---- 对局操作
  socket.on('play', gameAct((g, pi, d, m) => g.play(pi, d.cards, d.claim, false, { inVoice: !!m.inVoice })));
  socket.on('pass', gameAct((g, pi, d, m) => g.pass(pi, { inVoice: !!m.inVoice })));
  socket.on('challenge', gameAct((g, pi) => g.doChallenge(pi)));
  socket.on('decline', gameAct((g, pi) => g.decline(pi)));
  socket.on('autopilot', gameAct((g, pi, d, m) => { g.setAutopilot(m.pid, !!d.on); return { ok: true }; }));

  // ---- 表情 / 聊天
  let lastChat = 0;
  socket.on('emote', (data) => {
    const { room, m } = roomManager.memberBySocket(socket);
    if (!m) return;
    const now = Date.now();
    if (now - lastChat < 600) return;
    lastChat = now;
    const text = clean(data && data.text, 60);
    if (!text) return;
    roomManager.broadcast(room, 'emote', {
      pid: m.pid,
      text,
      kind: data.kind === 'emoji' ? 'emoji' : 'text',
      voiceProfile: m.voiceProfile || voiceProfileForAvatar(m.avatar),
    });
  });

  // ---- WebRTC 语音信令
  socket.on('voiceJoin', () => {
    const { room, m } = roomManager.memberBySocket(socket);
    if (!m) return;
    const peers = room.members.filter((x) => x.inVoice && x !== m && x.socketId).map((x) => x.pid);
    m.inVoice = true;
    m.muted = false;
    socket.emit('voicePeers', { peers });
    roomManager.scheduleState(room);
  });
  socket.on('voiceLeave', () => {
    const { room, m } = roomManager.memberBySocket(socket);
    if (!m) return;
    roomManager.voiceLeave(room, m);
    roomManager.scheduleState(room);
  });
  socket.on('voiceSignal', (data) => {
    const { room, m } = roomManager.memberBySocket(socket);
    if (!m || !data) return;
    const t = room.members.find((x) => x.pid === data.to);
    if (!t || !t.socketId) return;
    io.to(t.socketId).emit('voiceSignal', { from: m.pid, data: data.data });
  });
  socket.on('voiceMute', (data) => {
    const { room, m } = roomManager.memberBySocket(socket);
    if (!m) return;
    m.muted = !!(data && data.muted);
    roomManager.scheduleState(room);
  });
  socket.on('speaking', (data) => {
    const { room, m } = roomManager.memberBySocket(socket);
    if (!m || !m.inVoice) return;
    socket.to('room:' + room.code).emit('speaking', { pid: m.pid, on: !!(data && data.on) });
  });

  socket.on('disconnect', () => {
    matchmaker.onDisconnect(socket);
    roomManager.disconnect(socket);
  });
});

// ---------------------------------------------------------------- 启动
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

module.exports = { app, io, roomManager, matchmaker, rooms: roomManager.rooms, setPublicUrl, config, tts };
