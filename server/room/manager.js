'use strict';
/**
 * 房间管理器：封装房间生命周期、成员管理、AI 补位与对局编排
 */
const crypto = require('crypto');
const { Game, DEFAULT_SETTINGS, shuffle } = require('../game/engine');
const { AIController, TIERS, createBotIdentity, voiceProfileForAvatar } = require('../ai');

const MAX_PLAYERS = 5;
const MIN_PLAYERS = 3;

const genId = () => crypto.randomBytes(6).toString('hex');
function clean(s, max = 12) {
  return String(s || '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, max);
}

class RoomManager {
  /**
   * @param {{ io: object, tts?: object }} deps
   */
  constructor({ io, tts = null }) {
    this.io = io;
    this.tts = tts;
    this.rooms = new Map();
    this.sockets = new Map(); // socketId -> { token, name, avatar, room }
    this._pending = new Set();

    // 定期清理断线超时成员与空房间
    this._gcTimer = setInterval(() => this._gc(), 15000);
    if (this._gcTimer.unref) this._gcTimer.unref();
  }

  genCode() {
    let code;
    do code = String(Math.floor(1000 + Math.random() * 9000));
    while (this.rooms.has(code));
    return code;
  }

  broadcast(room, event, data) {
    this.io.to('room:' + room.code).emit(event, data);
  }

  roomPublic(room, viewerPid) {
    const maskForViewer = !!(room.settings.hideAi && viewerPid !== room.hostPid && (!room.game || room.game.phase !== 'ended'));
    return {
      code: room.code,
      hostPid: room.hostPid,
      settings: room.settings,
      inGame: !!room.game,
      members: room.members.map((m) => ({
        pid: m.pid,
        name: m.name,
        avatar: m.avatar,
        isBot: maskForViewer ? false : m.isBot,
        tier: maskForViewer ? null : (m.tier || null),
        voiceProfile: m.voiceProfile || voiceProfileForAvatar(m.avatar),
        connected: m.connected,
        inVoice: m.inVoice,
        muted: m.muted,
      })),
    };
  }

  sendState(room) {
    for (const m of room.members) {
      if (m.isBot || !m.socketId) continue;
      const s = this.io.sockets.sockets.get(m.socketId);
      if (!s) continue;
      const payload = { room: this.roomPublic(room, m.pid), you: m.pid };
      if (room.game) payload.game = room.game.getView(room.game.indexOf(m.pid));
      s.emit('state', payload);
    }
  }

  scheduleState(room) {
    if (this._pending.has(room)) return;
    this._pending.add(room);
    setImmediate(() => {
      this._pending.delete(room);
      if (this.rooms.get(room.code) === room) this.sendState(room);
    });
  }

  memberBySocket(socket) {
    const info = this.sockets.get(socket.id);
    if (!info || !info.room) return {};
    const room = this.rooms.get(info.room);
    if (!room) return {};
    const m = room.members.find((x) => x.token === info.token);
    return { room, m, info };
  }

  ensureHost(room) {
    const host = room.members.find((m) => m.pid === room.hostPid && !m.isBot);
    if (host && host.connected) return;
    const next = room.members.find((m) => !m.isBot && m.connected) || room.members.find((m) => !m.isBot);
    if (next) room.hostPid = next.pid;
  }

  cleanupRoom(room) {
    const humans = room.members.filter((m) => !m.isBot);
    if (humans.length === 0 || humans.every((m) => !m.connected && Date.now() - (m.leftAt || 0) > 10 * 60 * 1000)) {
      if (room.game) room.game.destroy();
      this.rooms.delete(room.code);
    }
  }

  _gc() {
    for (const room of this.rooms.values()) {
      if (!room.game || room.game.phase === 'ended') {
        const before = room.members.length;
        // 大厅宽限 3 分钟，避免手机切微信发邀请回来被清出房间
        room.members = room.members.filter((m) => m.isBot || m.connected || Date.now() - (m.leftAt || 0) < 180000);
        if (room.members.length !== before) {
          this.ensureHost(room);
          this.scheduleState(room);
        }
      }
      this.cleanupRoom(room);
    }
  }

  // ---------- 成员与语音 ----------
  registerSocket(socket) {
    this.sockets.set(socket.id, { token: null, room: null });
  }

  voiceLeave(room, m) {
    if (!m.inVoice) return;
    m.inVoice = false;
    this.broadcast(room, 'voicePeerLeft', { pid: m.pid });
  }

  hello(socket, data) {
    const token = clean(data && data.token, 40) || genId();
    const info = this.sockets.get(socket.id);
    info.token = token;
    info.name = clean(data && data.name) || '玩家';
    info.avatar = clean(data && data.avatar, 4) || '😀';

    for (const room of this.rooms.values()) {
      const m = room.members.find((x) => x.token === token);
      if (m) {
        const old = m.socketId && this.io.sockets.sockets.get(m.socketId);
        if (old && old.id !== socket.id) {
          old.emit('kicked', '你在其他页面打开了游戏');
          const oldInfo = this.sockets.get(old.id);
          if (oldInfo) oldInfo.room = null;
          old.disconnect(true);
        }
        m.socketId = socket.id;
        m.connected = true;
        m.inVoice = false;
        info.room = room.code;
        socket.join('room:' + room.code);
        if (room.game) room.game.setConnected(m.pid, true);
        this.ensureHost(room);
        this.scheduleState(room);
        return { ok: true, token, room: room.code };
      }
    }
    return { ok: true, token };
  }

  createRoom(socket, data) {
    const info = this.sockets.get(socket.id);
    if (!info || !info.token) return { error: '未登录' };
    this.leaveRoom(socket);
    const code = this.genCode();
    const pid = genId();
    const name = clean(data && data.name) || info.name;
    const avatar = clean(data && data.avatar, 4) || info.avatar;
    const room = {
      code,
      hostPid: pid,
      settings: { ...DEFAULT_SETTINGS },
      game: null,
      createdAt: Date.now(),
      members: [{
        pid,
        token: info.token,
        name,
        avatar,
        isBot: false,
        tier: null,
        persona: null,
        voiceProfile: voiceProfileForAvatar(avatar),
        socketId: socket.id,
        connected: true,
        inVoice: false,
        muted: false,
      }],
    };
    this.rooms.set(code, room);
    info.room = code;
    socket.join('room:' + code);
    this.scheduleState(room);
    return { ok: true, code };
  }

  /**
   * 由匹配队列直接创建满员房间（默认开启 hideAi 隐身模式，方便无缝直接开局）
   * @param {{ humans: Array<{socket, token, name, avatar}>, bots: Array<object> }} opts
   */
  createMatchedRoom({ humans, bots }) {
    const code = this.genCode();
    const members = [];
    let hostPid = null;

    for (const h of humans) {
      const pid = genId();
      if (!hostPid) hostPid = pid;
      const info = this.sockets.get(h.socket.id);
      if (info) info.room = code;
      h.socket.join('room:' + code);
      members.push({
        pid,
        token: h.token,
        name: h.name,
        avatar: h.avatar,
        isBot: false,
        tier: null,
        persona: null,
        voiceProfile: voiceProfileForAvatar(h.avatar),
        socketId: h.socket.id,
        connected: true,
        inVoice: false,
        muted: false,
      });
    }

    for (const bot of bots) {
      members.push({
        pid: 'bot_' + genId(),
        token: 'bot_' + genId(),
        name: bot.name,
        avatar: bot.avatar,
        isBot: true,
        tier: bot.tier,
        persona: bot.persona,
        voiceProfile: bot.voiceProfile,
        connected: true,
        socketId: null,
        inVoice: false,
        muted: false,
      });
    }

    const room = {
      code,
      hostPid,
      settings: { ...DEFAULT_SETTINGS, hideAi: true },
      game: null,
      createdAt: Date.now(),
      isQuickMatch: true,
      members,
    };
    this.rooms.set(code, room);
    return room;
  }

  joinRoom(socket, data) {
    const info = this.sockets.get(socket.id);
    if (!info || !info.token) return { error: '未登录' };
    const code = clean(data && data.code, 6);
    const room = this.rooms.get(code);
    if (!room) return { error: '房间不存在' };

    const existing = room.members.find((m) => m.token === info.token);
    if (existing) {
      existing.socketId = socket.id;
      existing.connected = true;
      info.room = code;
      socket.join('room:' + code);
      if (room.game) room.game.setConnected(existing.pid, true);
      this.scheduleState(room);
      return { ok: true, code };
    }
    if (room.game && room.game.phase !== 'ended') return { error: '该房间正在游戏中' };
    if (room.members.length >= MAX_PLAYERS) {
      const bi = room.members.findIndex((m) => m.isBot);
      if (bi < 0) return { error: '房间已满（最多 5 人）' };
      room.members.splice(bi, 1);
    }

    this.leaveRoom(socket);
    const name = clean(data && data.name) || info.name;
    const avatar = clean(data && data.avatar, 4) || info.avatar;
    room.members.push({
      pid: genId(),
      token: info.token,
      name,
      avatar,
      isBot: false,
      tier: null,
      persona: null,
      voiceProfile: voiceProfileForAvatar(avatar),
      socketId: socket.id,
      connected: true,
      inVoice: false,
      muted: false,
    });
    info.room = code;
    socket.join('room:' + code);
    this.broadcast(room, 'toast', { text: `${name} 加入了房间` });
    this.scheduleState(room);
    return { ok: true, code };
  }

  leaveRoom(socket, explicit = false) {
    const { room, m } = this.memberBySocket(socket);
    const info = this.sockets.get(socket.id);
    if (info) info.room = null;
    if (room) socket.leave('room:' + room.code);
    if (!room || !m) return { ok: true };

    this.voiceLeave(room, m);
    if (room.game && room.game.phase !== 'ended') {
      m.connected = false;
      m.socketId = null;
      m.leftAt = Date.now();
      if (explicit) m.token = 'left_' + genId();
      room.game.setConnected(m.pid, false);
    } else {
      room.members = room.members.filter((x) => x !== m);
      if (room.game) room.game.players.forEach((p) => { if (p.id === m.pid) p.connected = false; });
    }
    this.ensureHost(room);
    this.cleanupRoom(room);
    this.scheduleState(room);
    return { ok: true };
  }

  disconnect(socket) {
    const { room, m } = this.memberBySocket(socket);
    this.sockets.delete(socket.id);
    if (!room || !m || m.socketId !== socket.id) return;
    m.connected = false;
    m.socketId = null;
    m.leftAt = Date.now();
    this.voiceLeave(room, m);
    if (room.game) room.game.setConnected(m.pid, false);
    this.ensureHost(room);
    this.scheduleState(room);
  }

  // ---------- 房主管理 ----------
  addBot(room, tierChoice = 'random') {
    if (room.game && room.game.phase !== 'ended') return { error: '游戏进行中' };
    if (room.members.length >= MAX_PLAYERS) return { error: '房间已满' };
    const usedNames = new Set(room.members.map((m) => m.name));
    const usedVoices = new Set(room.members.map((m) => m.voiceProfile && m.voiceProfile.voice).filter(Boolean));
    const bot = createBotIdentity(usedNames, usedVoices, tierChoice);
    room.members.push({
      pid: 'bot_' + genId(),
      token: 'bot_' + genId(),
      name: bot.name,
      avatar: bot.avatar,
      isBot: true,
      tier: bot.tier,
      persona: bot.persona,
      voiceProfile: bot.voiceProfile,
      connected: true,
      socketId: null,
      inVoice: false,
      muted: false,
    });
    this.scheduleState(room);
    return { ok: true };
  }

  setBotTier(room, pid, tier) {
    if (room.game && room.game.phase !== 'ended') return { error: '游戏进行中' };
    if (!TIERS[tier]) return { error: '无效的档次' };
    const t = room.members.find((x) => x.pid === pid && x.isBot);
    if (!t) return { error: '找不到该 AI 玩家' };
    t.tier = tier;
    if (t.persona) t.persona.tier = tier;
    this.scheduleState(room);
    return { ok: true };
  }

  kick(room, hostMember, pid) {
    if (room.game && room.game.phase !== 'ended') return { error: '游戏进行中' };
    const t = room.members.find((x) => x.pid === pid);
    if (!t || t === hostMember) return { error: '无效操作' };
    room.members = room.members.filter((x) => x !== t);
    if (!t.isBot && t.socketId) {
      const s = this.io.sockets.sockets.get(t.socketId);
      if (s) {
        this.voiceLeave(room, t);
        s.leave('room:' + room.code);
        const i = this.sockets.get(s.id);
        if (i) i.room = null;
        s.emit('kicked', '你被房主移出了房间');
      }
    }
    this.scheduleState(room);
    return { ok: true };
  }

  updateSettings(room, data) {
    if (room.game && room.game.phase !== 'ended') return { error: '游戏进行中' };
    const s = room.settings;
    if ([5, 8, 12, 20].includes(Number(data.challengeSec))) s.challengeSec = Number(data.challengeSec);
    if ([15, 30, 60, 120].includes(Number(data.turnSec))) s.turnSec = Number(data.turnSec);
    if (typeof data.allowPass === 'boolean') s.allowPass = data.allowPass;
    if (typeof data.hideAi === 'boolean') s.hideAi = data.hideAi;
    this.scheduleState(room);
    return { ok: true };
  }

  startGame(room) {
    if (room.game && room.game.phase !== 'ended') return { error: '游戏已经开始' };
    if (room.members.length < MIN_PLAYERS) return { error: `至少需要 ${MIN_PLAYERS} 人（可以添加 AI 补位）` };
    shuffle(room.members);
    if (room.game) room.game.destroy();

    const players = room.members.map((m) => ({
      id: m.pid,
      name: m.name,
      avatar: m.avatar,
      isBot: m.isBot,
      tier: m.tier,
      persona: m.persona,
      voiceProfile: m.voiceProfile || voiceProfileForAvatar(m.avatar),
    }));

    const ai = new AIController({
      tts: this.tts,
      onChat: (pi, text, kind, voiceProfile) => {
        if (!room.game || !room.game.players[pi]) return;
        const pid = room.game.players[pi].id;
        this.broadcast(room, 'emote', { pid, text, kind, voiceProfile });
      },
    });

    const game = new Game(players, room.settings, {
      ai,
      onUpdate: () => this.scheduleState(room),
      onEvent: (evt) => this.broadcast(room, 'gameEvent', evt),
      onInternal: (evt) => ai.onInternal(evt),
    });

    room.game = game;
    for (const m of room.members) {
      if (!m.isBot && !m.connected) game.setConnected(m.pid, false);
    }
    game.start();
    this.scheduleState(room);
    return { ok: true };
  }

  backToRoom(room) {
    if (room.game && room.game.phase !== 'ended') return { error: '游戏进行中' };
    if (room.game) room.game.destroy();
    room.game = null;
    room.members = room.members.filter((x) => x.isBot || x.connected);
    this.ensureHost(room);
    this.scheduleState(room);
    return { ok: true };
  }
}

module.exports = { RoomManager, clean, MAX_PLAYERS, MIN_PLAYERS };
