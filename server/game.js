'use strict';
/**
 * 唬牌 —— 核心规则引擎
 *
 * 规则：
 *  - 两副牌（含 4 张王），3~5 人，随机发牌；轮盘随机决定首个出牌人。
 *  - 出牌人选若干张牌扣着出，并声称它们是某个点数（例如 “2 张 3”）。
 *  - 其他人可以“翻牌”：
 *      · 若确实全是该点数（王是赖子，可当任何点数）→ 桌上所有牌归翻牌人，被翻牌人继续出新牌；
 *      · 若混入了其他牌 → 被翻牌人收走桌上所有牌，由翻牌人出新牌。
 *  - 若无人翻牌，下一个人继续出，必须声称同一点数（实际可以混任何牌）。
 *  - 第一个出完手牌的人获胜。
 *  - 可选房规：允许“过”。所有人都过回到最后出牌人时，牌堆作废，由其出新牌。
 */

const RANK_NAMES = ['王', 'A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
const SUITS = ['S', 'H', 'C', 'D'];

const DEFAULT_SETTINGS = {
  challengeSec: 8,   // 翻牌决策时间
  turnSec: 30,       // 出牌时限
  allowPass: true,   // 是否允许“不出”（跟牌时可选择不出）
  decks: 2,          // 牌副数
};

function makeDeck(decks) {
  const cards = [];
  let id = 0;
  for (let d = 0; d < decks; d++) {
    for (const s of SUITS) {
      for (let r = 1; r <= 13; r++) cards.push({ id: id++, r, s });
    }
    cards.push({ id: id++, r: 0, s: 'BJ' }); // 小王
    cards.push({ id: id++, r: 0, s: 'RJ' }); // 大王
  }
  return cards;
}

function shuffle(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function sortHand(hand) {
  // 王放最后，其余按点数、花色
  const key = (c) => (c.r === 0 ? 100 + (c.s === 'RJ' ? 1 : 0) : c.r * 4 + SUITS.indexOf(c.s));
  return hand.slice().sort((a, b) => key(a) - key(b));
}

function rankName(r) {
  return RANK_NAMES[r] || '?';
}

class Game {
  /**
   * @param {Array<{id,name,avatar,isBot}>} players
   * @param {object} settings
   * @param {{onUpdate:Function,onEvent:Function,timing?:object,bot?:object}} hooks
   */
  constructor(players, settings, hooks) {
    this.settings = { ...DEFAULT_SETTINGS, ...(settings || {}) };
    this.hooks = hooks || {};
    this.timing = {
      roulette: 5600,
      reveal: 4200,
      botMin: 1100,
      botMax: 2800,
      ...(this.hooks.timing || {}),
    };
    this.bot = this.hooks.bot || require('./bot');
    this.players = players.map((p) => ({
      id: p.id,
      name: p.name,
      avatar: p.avatar,
      isBot: !!p.isBot,
      connected: true,
      autopilot: false,
      timeouts: 0,
      hand: [],
      style: {
        bold: 0.12 + Math.random() * 0.4,       // 唬牌倾向
        suspicious: 0.75 + Math.random() * 0.6, // 多疑程度
      },
      stats: { plays: 0, lies: 0, caught: 0, catches: 0, wrong: 0, eaten: 0, cardsPlayed: 0, maxEat: 0 },
    }));
    this.phase = 'init';
    this.phaseId = 0;
    this.turn = 0;
    this.currentRank = null;
    this.pile = [];          // 本轮出的牌 [{pi, cards, claim}]
    this.lastPlay = null;    // {pi, cards, claim}
    this.passes = 0;
    this.discarded = 0;
    this.deadline = 0;
    this.challenge = null;   // {deadline, declined:Set}
    this.reveal = null;
    this.winner = -1;
    this.roulette = null;
    this.log = [];
    this.round = 0;
    this.destroyed = false;
    this._botKeys = new Set();
  }

  // ---------- 工具 ----------
  get n() { return this.players.length; }
  indexOf(id) { return this.players.findIndex((p) => p.id === id); }
  isAuto(pi) { const p = this.players[pi]; return p.isBot || p.autopilot || !p.connected; }
  pileCount() { return this.pile.reduce((s, p) => s + p.cards.length, 0); }
  roundClaimed() { return this.pileCount(); }
  next(pi) { return (pi + 1) % this.n; }

  addLog(text, kind = 'info') {
    this.log.push({ t: Date.now(), text, kind });
    if (this.log.length > 80) this.log.shift();
  }
  emit(evt) { if (this.hooks.onEvent) this.hooks.onEvent(evt); }
  update() { if (this.hooks.onUpdate) this.hooks.onUpdate(); }

  setPhase(phase) {
    this.phase = phase;
    this.phaseId++;
  }
  later(ms, fn) {
    const id = this.phaseId;
    const t = setTimeout(() => {
      if (!this.destroyed && this.phaseId === id) fn();
    }, ms);
    if (t.unref) t.unref();
    return t;
  }
  destroy() { this.destroyed = true; }

  // ---------- 流程 ----------
  start() {
    const deck = shuffle(makeDeck(this.settings.decks));
    const startAt = Math.floor(Math.random() * this.n);
    deck.forEach((c, i) => this.players[(startAt + i) % this.n].hand.push(c));
    this.players.forEach((p) => (p.hand = sortHand(p.hand)));

    const first = Math.floor(Math.random() * this.n);
    this.setPhase('roulette');
    this.roulette = { target: first, spins: 4 + Math.floor(Math.random() * 3), at: Date.now() };
    this.addLog(`🃏 发牌完毕，共 ${deck.length} 张牌`);
    this.emit({ type: 'roulette', target: first });
    this.later(this.timing.roulette, () => {
      this.addLog(`🎯 轮盘选中「${this.players[first].name}」先出牌`, 'em');
      this.startTurn(first, true);
    });
    this.update();
  }

  startTurn(pi, lead) {
    if (lead) {
      this.currentRank = null;
      this.pile = [];
      this.lastPlay = null;
      this.passes = 0;
      this.round++;
    }
    this.turn = pi;
    this.setPhase('turn');
    this.challenge = null;
    this.reveal = null;
    this.deadline = Date.now() + this.settings.turnSec * 1000;
    this.later(this.settings.turnSec * 1000 + 300, () => this.onTurnTimeout());
    this.emit({ type: 'turn', pi, lead });
    this.update();
    this.kickBots();
  }

  onTurnTimeout() {
    if (this.phase !== 'turn') return;
    const pi = this.turn;
    const p = this.players[pi];
    p.timeouts++;
    if (p.timeouts >= 2 && !p.isBot) {
      p.autopilot = true;
      this.addLog(`⏰「${p.name}」连续超时，已进入托管`, 'warn');
    }
    this.autoAct(pi, true);
  }

  autoAct(pi, timeout) {
    if (this.phase !== 'turn' || this.turn !== pi) return;
    const d = this.bot.decidePlay(this, pi, timeout);
    if (d.pass && this.canPass(pi)) this.pass(pi);
    else this.play(pi, d.cards, d.claim, true);
  }

  canPass(pi) {
    return this.settings.allowPass && this.phase === 'turn' && this.turn === pi && this.currentRank != null;
  }

  /** 出牌 */
  play(pi, cardIds, claim, isAuto = false, opts = {}) {
    if (this.phase !== 'turn') return { error: '现在不能出牌' };
    if (pi !== this.turn) return { error: '还没轮到你' };
    const p = this.players[pi];
    if (!Array.isArray(cardIds) || cardIds.length === 0) return { error: '请选择要出的牌' };
    const ids = [...new Set(cardIds.map(Number))];
    const cards = [];
    for (const id of ids) {
      const c = p.hand.find((x) => x.id === id);
      if (!c) return { error: '手牌不存在' };
      cards.push(c);
    }
    const isLead = this.currentRank == null;
    let rank;
    if (isLead) {
      rank = Number(claim);
      if (!(rank >= 1 && rank <= 13)) return { error: '请选择要声称的点数（A~K）' };
    } else {
      rank = this.currentRank;
    }
    if (!isAuto) p.timeouts = 0;

    // 播报规则：
    //  - 先手出牌定下本轮打几（rank），播报 rank
    //  - 跟牌时：开启语音的玩家自己口头喊几个几（spokenRank = null）；
    //            未开语音（自动播报/AI）则在 1~K 中随机播报一个点数，但真假判定始终按本轮 rank 判定！
    const byVoice = !!(opts && opts.inVoice && !p.isBot && !isAuto);
    let spokenRank;
    if (isLead) {
      spokenRank = rank;
    } else if (byVoice) {
      spokenRank = null;
    } else {
      spokenRank = 1 + Math.floor(Math.random() * 13);
    }

    p.hand = p.hand.filter((c) => !ids.includes(c.id));
    this.currentRank = rank;
    const playObj = { pi, cards, claim: rank, spokenRank, byVoice, isLead };
    this.pile.push(playObj);
    this.lastPlay = playObj;
    this.passes = 0;
    const lie = cards.some((c) => c.r !== 0 && c.r !== rank);
    p.stats.plays++;
    p.stats.cardsPlayed += cards.length;
    if (lie) p.stats.lies++;

    if (isLead) {
      this.addLog(`「${p.name}」出了 ${cards.length} 张，定本轮打「${rankName(rank)}」`, 'play');
    } else if (byVoice) {
      this.addLog(`「${p.name}」出了 ${cards.length} 张（语音喊牌 · 本轮打「${rankName(rank)}」）`, 'play');
    } else if (spokenRank !== rank) {
      this.addLog(`「${p.name}」出了 ${cards.length} 张，自动播报「${rankName(spokenRank)}」（本轮按「${rankName(rank)}」判定）`, 'play');
    } else {
      this.addLog(`「${p.name}」出了 ${cards.length} 张，自动播报「${rankName(spokenRank)}」`, 'play');
    }

    this.setPhase('challenge');
    const ms = this.settings.challengeSec * 1000;
    this.challenge = { deadline: Date.now() + ms, declined: new Set() };
    this.deadline = this.challenge.deadline;
    this.later(ms + 200, () => this.endChallenge());
    this.emit({ type: 'play', pi, count: cards.length, claim: rank, spokenRank, byVoice, isLead, left: p.hand.length });
    this.update();
    this.kickBots();
    return { ok: true };
  }

  /** 不出（过） */
  pass(pi, opts = {}) {
    if (!this.canPass(pi)) return { error: '现在不能不出' };
    const p = this.players[pi];
    p.timeouts = 0;
    this.passes++;
    const byVoice = !!(opts && opts.inVoice && !p.isBot);
    this.addLog(`「${p.name}」选择不出`, 'pass');
    this.emit({ type: 'pass', pi, byVoice });
    if (this.lastPlay && this.next(pi) === this.lastPlay.pi) {
      // 所有人都选择不出，牌堆作废
      const cnt = this.pileCount();
      this.discarded += cnt;
      this.addLog(`🗑️ 全员不出，牌堆 ${cnt} 张作废，「${this.players[this.lastPlay.pi].name}」出新牌`, 'em');
      this.emit({ type: 'discard', count: cnt });
      this.startTurn(this.lastPlay.pi, true);
    } else {
      this.startTurn(this.next(pi), false);
    }
    return { ok: true };
  }

  /** 不翻 */
  decline(pi) {
    if (this.phase !== 'challenge') return { error: '现在不能操作' };
    if (pi === this.lastPlay.pi) return { error: '不能翻自己的牌' };
    if (this.challenge.declined.has(pi)) return { ok: true };
    this.challenge.declined.add(pi);
    this.emit({ type: 'decline', pi });
    if (this.challenge.declined.size >= this.n - 1) {
      this.endChallenge();
    } else {
      this.update();
    }
    return { ok: true };
  }

  /** 无人翻牌 */
  endChallenge() {
    if (this.phase !== 'challenge') return;
    const lp = this.lastPlay;
    const p = this.players[lp.pi];
    if (p.hand.length === 0) {
      this.addLog(`没有人翻牌……`, 'info');
      this.finish(lp.pi);
      return;
    }
    this.startTurn(this.next(lp.pi), false);
  }

  /** 翻牌 */
  doChallenge(pi) {
    if (this.phase !== 'challenge') return { error: '现在不能翻牌' };
    const lp = this.lastPlay;
    if (pi === lp.pi) return { error: '不能翻自己的牌' };
    const challenger = this.players[pi];
    const target = this.players[lp.pi];
    const truthful = lp.cards.every((c) => c.r === 0 || c.r === lp.claim);
    const all = this.pile.flatMap((x) => x.cards);
    const takerIdx = truthful ? pi : lp.pi;
    const nextLead = truthful ? lp.pi : pi;
    const taker = this.players[takerIdx];
    taker.hand = sortHand(taker.hand.concat(all));
    taker.stats.eaten += all.length;
    taker.stats.maxEat = Math.max(taker.stats.maxEat, all.length);
    if (truthful) challenger.stats.wrong++;
    else { challenger.stats.catches++; target.stats.caught++; }

    this.setPhase('reveal');
    this.challenge = null;
    this.reveal = {
      challenger: pi,
      target: lp.pi,
      claim: lp.claim,
      spokenRank: lp.spokenRank,
      byVoice: !!lp.byVoice,
      cards: lp.cards.map((c) => ({ ...c })),
      truthful,
      taker: takerIdx,
      count: all.length,
      nextLead,
      at: Date.now(),
    };
    this.addLog(`🔍「${challenger.name}」翻了「${target.name}」的牌！`, 'em');
    if (truthful) this.addLog(`✅ 是真的！「${challenger.name}」收走 ${all.length} 张牌`, 'good');
    else this.addLog(`❌ 唬牌被抓！「${target.name}」收走 ${all.length} 张牌`, 'bad');
    this.pile = [];
    this.lastPlay = null;
    this.emit({ type: 'reveal', ...this.reveal });
    this.update();

    this.later(this.timing.reveal, () => {
      if (truthful && target.hand.length === 0) this.finish(lp.pi);
      else this.startTurn(nextLead, true);
    });
    return { ok: true };
  }

  finish(pi) {
    this.setPhase('ended');
    this.winner = pi;
    this.deadline = 0;
    this.challenge = null;
    this.addLog(`🏆「${this.players[pi].name}」出完了所有手牌，获得胜利！`, 'win');
    this.emit({ type: 'win', pi });
    this.update();
  }

  // ---------- 托管 / 机器人 ----------
  setConnected(id, connected) {
    const pi = this.indexOf(id);
    if (pi < 0) return;
    this.players[pi].connected = connected;
    this.update();
    this.kickBots();
  }
  setAutopilot(id, on) {
    const pi = this.indexOf(id);
    if (pi < 0) return;
    this.players[pi].autopilot = !!on;
    if (!on) this.players[pi].timeouts = 0;
    this.update();
    this.kickBots();
  }

  botDelay(min, max) {
    const a = min ?? this.timing.botMin;
    const b = max ?? this.timing.botMax;
    return a + Math.random() * (b - a);
  }

  kickBots() {
    if (this.destroyed) return;
    if (this.phase === 'turn') {
      const pi = this.turn;
      if (!this.isAuto(pi)) return;
      const key = `${this.phaseId}:${pi}`;
      if (this._botKeys.has(key)) return;
      this._botKeys.add(key);
      const p = this.players[pi];
      const delay = p.isBot ? this.botDelay() : this.botDelay(600, 1200);
      this.later(delay, () => this.autoAct(pi, false));
    } else if (this.phase === 'challenge') {
      const lp = this.lastPlay;
      const limit = Math.max(400, this.challenge.deadline - Date.now() - 600);
      for (let pi = 0; pi < this.n; pi++) {
        if (pi === lp.pi || !this.isAuto(pi) || this.challenge.declined.has(pi)) continue;
        const key = `${this.phaseId}:${pi}`;
        if (this._botKeys.has(key)) continue;
        this._botKeys.add(key);
        const p = this.players[pi];
        const wants = p.isBot ? this.bot.decideChallenge(this, pi) : false; // 托管不主动翻牌
        const delay = Math.min(limit, wants ? this.botDelay(this.timing.botMin * 0.8, this.timing.botMax * 1.3) : this.botDelay(this.timing.botMin * 0.6, this.timing.botMax));
        this.later(delay, () => {
          if (wants) this.doChallenge(pi);
          else this.decline(pi);
        });
      }
    }
    if (this._botKeys.size > 500) this._botKeys.clear();
  }

  // ---------- 视图 ----------
  getView(pi) {
    const now = Date.now();
    const v = {
      phase: this.phase,
      me: pi,
      now,
      round: this.round,
      settings: this.settings,
      players: this.players.map((p, i) => ({
        id: p.id,
        name: p.name,
        avatar: p.avatar,
        isBot: p.isBot,
        connected: p.connected,
        autopilot: p.autopilot,
        count: p.hand.length,
        declined: this.challenge ? this.challenge.declined.has(i) : false,
      })),
      hand: pi >= 0 ? this.players[pi].hand : [],
      turn: this.turn,
      currentRank: this.currentRank,
      pileCount: this.pileCount(),
      pilePlays: this.pile.map((x) => ({ pi: x.pi, count: x.cards.length })),
      lastPlay: this.lastPlay
        ? {
            pi: this.lastPlay.pi,
            count: this.lastPlay.cards.length,
            claim: this.lastPlay.claim,
            spokenRank: this.lastPlay.spokenRank,
            byVoice: !!this.lastPlay.byVoice,
            isLead: !!this.lastPlay.isLead,
          }
        : null,
      deadline: this.deadline,
      challengeDeadline: this.challenge ? this.challenge.deadline : 0,
      reveal: this.reveal,
      winner: this.winner,
      discarded: this.discarded,
      canPass: pi >= 0 ? this.canPass(pi) : false,
      roulette: this.phase === 'roulette' ? this.roulette : null,
      log: this.log.slice(-40),
    };
    if (this.phase === 'ended') {
      v.final = this.players.map((p) => ({ hand: p.hand, stats: p.stats }));
    }
    return v;
  }
}

module.exports = { Game, makeDeck, shuffle, sortHand, rankName, RANK_NAMES, DEFAULT_SETTINGS };
