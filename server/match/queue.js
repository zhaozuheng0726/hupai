'use strict';
/**
 * 快速匹配队列引擎（真人优先匹配池 + 拟真节奏自动补拟人 AI）
 *
 * 设计亮点：
 *  - 预留完整的多真人匹配池：同一时间点击“快速匹配”的真人玩家会优先凑到同一桌。
 *  - 若等待窗口内真人人数不足，则按拟真进人节奏逐步补入随机三档拟人 AI，并开启 hideAi 隐身模式，
 *    让真人玩家无法分辨匹配到的是真人还是机器人，满员后直接开局。
 */
const { createBotIdentity } = require('../ai');
const { clean } = require('../room/manager');

class Matchmaker {
  /**
   * @param {{
   *   io: object,
   *   roomManager: object,
   *   humanWaitMs?: number,
   *   botStepMinMs?: number,
   *   botStepMaxMs?: number,
   *   launchDelayMs?: number,
   * }} deps
   */
  constructor(deps) {
    this.io = deps.io;
    this.roomManager = deps.roomManager;
    const fastEnv = Number(process.env.MATCH_WAIT_MS);
    this.humanWaitMs = Number.isFinite(fastEnv) && fastEnv > 0 ? fastEnv : (deps.humanWaitMs ?? 1400);
    this.botStepMinMs = Number.isFinite(fastEnv) && fastEnv > 0 ? Math.max(40, Math.floor(fastEnv * 0.4)) : (deps.botStepMinMs ?? 750);
    this.botStepMaxMs = Number.isFinite(fastEnv) && fastEnv > 0 ? Math.max(80, Math.floor(fastEnv * 0.7)) : (deps.botStepMaxMs ?? 1450);
    this.launchDelayMs = Number.isFinite(fastEnv) && fastEnv > 0 ? 60 : (deps.launchDelayMs ?? 450);

    // 正在凑桌的匹配批次列表（支持并发多桌，优先塞入未满的真人桌）
    this.lobbies = [];
  }

  /** 查找某 socket 当前所在的匹配桌 */
  _findBySocket(socketId) {
    for (const lobby of this.lobbies) {
      const idx = lobby.humans.findIndex((h) => h.socketId === socketId);
      if (idx >= 0) return { lobby, idx };
    }
    return null;
  }

  _clearTimer(lobby) {
    if (lobby.timer) {
      clearTimeout(lobby.timer);
      lobby.timer = null;
    }
  }

  _broadcastStatus(lobby) {
    const players = [
      ...lobby.humans.map((h) => ({ name: h.name, avatar: h.avatar })),
      ...lobby.bots.map((b) => ({ name: b.name, avatar: b.avatar })),
    ];
    const payload = {
      searching: true,
      found: players.length,
      target: lobby.targetSize,
      players,
    };
    for (const h of lobby.humans) {
      const s = this.io.sockets.sockets.get(h.socketId);
      if (s) s.emit('matchStatus', payload);
    }
  }

  /**
   * 玩家加入快速匹配队列
   * @param {object} socket
   * @param {{ name?:string, avatar?:string, targetSize?:number }} data
   */
  enqueue(socket, data = {}) {
    const info = this.roomManager.sockets.get(socket.id);
    if (!info || !info.token) return { error: '未登录' };

    // 如果已在匹配中，直接返回当前状态
    const existing = this._findBySocket(socket.id);
    if (existing) {
      this._broadcastStatus(existing.lobby);
      return { ok: true, target: existing.lobby.targetSize };
    }

    // 先离开原房间（若有）
    this.roomManager.leaveRoom(socket);

    const name = clean(data.name) || info.name || '玩家';
    const avatar = clean(data.avatar, 4) || info.avatar || '😀';
    info.name = name;
    info.avatar = avatar;

    const reqSize = Number(data.targetSize);
    const preferredSize = [3, 4, 5].includes(reqSize) ? reqSize : null;

    // 1. 优先加入已有未满的真人匹配桌（预留并直接支持多真人同桌匹配！）
    let lobby = this.lobbies.find((l) => {
      if (l.launching) return false;
      if (preferredSize && l.targetSize !== preferredSize) return false;
      if (l.humans.some((h) => h.token === info.token)) return false;
      return l.humans.length + l.bots.length < l.targetSize;
    });

    const entry = { socketId: socket.id, token: info.token, name, avatar, joinedAt: Date.now() };
    if (lobby) {
      lobby.humans.push(entry);
    } else {
      const targetSize = preferredSize || (Math.random() < 0.65 ? 4 : 3);
      lobby = {
        targetSize,
        humans: [entry],
        bots: [],
        createdAt: Date.now(),
        timer: null,
        launching: false,
      };
      this.lobbies.push(lobby);
    }

    this._broadcastStatus(lobby);

    if (lobby.humans.length + lobby.bots.length >= lobby.targetSize) {
      this._scheduleLaunch(lobby);
    } else if (!lobby.timer) {
      this._scheduleNextFill(lobby, this.humanWaitMs);
    }

    return { ok: true, target: lobby.targetSize };
  }

  /** 取消匹配 */
  cancel(socket) {
    const hit = this._findBySocket(socket.id);
    if (!hit) {
      socket.emit('matchStatus', { searching: false });
      return { ok: true };
    }
    const { lobby, idx } = hit;
    lobby.humans.splice(idx, 1);
    socket.emit('matchStatus', { searching: false });

    if (lobby.humans.length === 0) {
      this._clearTimer(lobby);
      this.lobbies = this.lobbies.filter((l) => l !== lobby);
    } else if (!lobby.launching) {
      this._broadcastStatus(lobby);
      if (!lobby.timer) this._scheduleNextFill(lobby, this.botStepMinMs);
    }
    return { ok: true };
  }

  onDisconnect(socket) {
    const hit = this._findBySocket(socket.id);
    if (!hit) return;
    const { lobby, idx } = hit;
    lobby.humans.splice(idx, 1);
    if (lobby.humans.length === 0) {
      this._clearTimer(lobby);
      this.lobbies = this.lobbies.filter((l) => l !== lobby);
    } else if (!lobby.launching) {
      this._broadcastStatus(lobby);
    }
  }

  _scheduleNextFill(lobby, delayMs) {
    this._clearTimer(lobby);
    lobby.timer = setTimeout(() => {
      lobby.timer = null;
      if (!this.lobbies.includes(lobby) || lobby.launching) return;
      // 过滤已断线真人
      lobby.humans = lobby.humans.filter((h) => this.io.sockets.sockets.has(h.socketId));
      if (lobby.humans.length === 0) {
        this.lobbies = this.lobbies.filter((l) => l !== lobby);
        return;
      }

      if (lobby.humans.length + lobby.bots.length < lobby.targetSize) {
        const usedNames = new Set([
          ...lobby.humans.map((h) => h.name),
          ...lobby.bots.map((b) => b.name),
        ]);
        const usedVoices = new Set(lobby.bots.map((b) => b.voiceProfile && b.voiceProfile.voice).filter(Boolean));
        // 补入随机三档（萌新 / 熟手 / 影帝）拟人 AI
        const bot = createBotIdentity(usedNames, usedVoices, 'random');
        lobby.bots.push(bot);
        this._broadcastStatus(lobby);
      }

      if (lobby.humans.length + lobby.bots.length >= lobby.targetSize) {
        this._scheduleLaunch(lobby);
      } else {
        const nextDelay = this.botStepMinMs + Math.random() * (this.botStepMaxMs - this.botStepMinMs);
        this._scheduleNextFill(lobby, nextDelay);
      }
    }, delayMs);
    if (lobby.timer.unref) lobby.timer.unref();
  }

  _scheduleLaunch(lobby) {
    if (lobby.launching) return;
    lobby.launching = true;
    this._clearTimer(lobby);
    lobby.timer = setTimeout(() => {
      lobby.timer = null;
      this.lobbies = this.lobbies.filter((l) => l !== lobby);
      const liveHumans = lobby.humans
        .map((h) => ({ ...h, socket: this.io.sockets.sockets.get(h.socketId) }))
        .filter((h) => !!h.socket);
      if (!liveHumans.length) return;

      const room = this.roomManager.createMatchedRoom({
        humans: liveHumans,
        bots: lobby.bots,
      });
      for (const h of liveHumans) {
        h.socket.emit('matchStatus', { searching: false, matched: true, code: room.code });
      }
      this.roomManager.startGame(room);
    }, this.launchDelayMs);
    if (lobby.timer.unref) lobby.timer.unref();
  }
}

module.exports = { Matchmaker };
