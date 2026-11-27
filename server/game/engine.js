'use strict';
/**
 * 唬牌 · 核心规则引擎（纯状态机，与具体 AI/网络实现解耦）
 *
 * 通过 hooks 与外部模块协作：
 *  - hooks.onUpdate()          状态变化时通知同步
 *  - hooks.onEvent(evt)        向房间广播对局事件（绝不泄露手牌或真实 lie）
 *  - hooks.onInternal(evt)     仅面向服务端内部（供拟人 AI 情绪与对手画像感知）
 *  - hooks.ai                  可选 AI 控制器：{ attach(game), onPhase(game), decideTimeout(game, pi), destroy() }
 */
const { makeDeck, shuffle, sortHand, rankName } = require('./deck');

const DEFAULT_SETTINGS = {
  challengeSec: 8,   // 翻牌决策时间（秒）
  turnSec: 30,       // 出牌时限（秒）
  allowPass: true,   // 跟牌时是否允许“不出”
  hideAi: true,      // 局内隐藏 AI 标识（真假难辨模式，结算揭晓）
  decks: 2,          // 牌副数（108 张含 4 王）
};

function defaultFallbackPlay(game, pi) {
  const hand = game.players[pi].hand;
  if (game.currentRank == null) {
    const first = hand.find((c) => c.r !== 0) || hand[0];
    return { cards: [first.id], claim: first.r === 0 ? 3 : first.r };
  }
  const real = hand.find((c) => c.r === game.currentRank);
  if (real) return { cards: [real.id], claim: game.currentRank };
  if (game.canPass(pi)) return { pass: true };
  return { cards: [hand[0].id], claim: game.currentRank };
}

class Game {
  /**
   * @param {Array<{id,name,avatar,isBot,tier?,persona?,voiceProfile?}>} players
   * @param {object} settings
   * @param {{onUpdate?:Function,onEvent?:Function,onInternal?:Function,timing?:object,ai?:object}} hooks
   */
  constructor(players, settings, hooks) {
    this.settings = { ...DEFAULT_SETTINGS, ...(settings || {}) };
    this.hooks = hooks || {};
    this.timing = {
      roulette: 5600,
      reveal: 4200,
      ...(this.hooks.timing || {}),
    };
    this.ai = this.hooks.ai || null;

    this.players = players.map((p) => ({
      id: p.id,
      name: p.name,
      avatar: p.avatar,
      isBot: !!p.isBot,
      tier: p.tier || null,
      persona: p.persona || null,
      voiceProfile: p.voiceProfile || null,
      connected: true,
      autopilot: false,
      timeouts: 0,
      hand: [],
      stats: { plays: 0, lies: 0, caught: 0, catches: 0, wrong: 0, eaten: 0, cardsPlayed: 0, maxEat: 0 },
    }));

    this.phase = 'init';
    this.phaseId = 0;
    this.turn = 0;
    this.currentRank = null;
    this.pile = [];          // [{pi, cards, claim, spokenRank, byVoice, isLead}]
    this.lastPlay = null;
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

    if (this.ai && typeof this.ai.attach === 'function') this.ai.attach(this);
  }

  // ---------- 只读工具 ----------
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
  emitInternal(evt) { if (this.hooks.onInternal) this.hooks.onInternal(evt); }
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

  destroy() {
    this.destroyed = true;
    if (this.ai && typeof this.ai.destroy === 'function') this.ai.destroy();
  }

  notifyAI() {
    if (!this.destroyed && this.ai && typeof this.ai.onPhase === 'function') {
      this.ai.onPhase(this);
    }
  }

  // ---------- 核心流程 ----------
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
    this.emitInternal({ type: 'turn', pi, lead });
    this.update();
    this.notifyAI();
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
    const d = this.ai && typeof this.ai.decideTimeout === 'function'
      ? this.ai.decideTimeout(this, pi)
      : defaultFallbackPlay(this, pi);
    if (d.pass && this.canPass(pi)) this.pass(pi, { isAuto: true });
    else this.play(pi, d.cards, d.claim, true, d.opts || {});
  }

  canPass(pi) {
    return this.settings.allowPass && this.phase === 'turn' && this.turn === pi && this.currentRank != null;
  }

  /**
   * 出牌
   * @param {number} pi
   * @param {number[]} cardIds
   * @param {number|null} claim
   * @param {boolean} isAuto
   * @param {{inVoice?:boolean, spokenRank?:number, speechText?:string, voiceProfile?:object}} opts
   */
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
    //  - 先手定本轮打几（rank），播报 rank
    //  - 跟牌时：开启语音的真人自己口头喊（spokenRank = null）；
    //            AI 按档次传入加权后的 spokenRank；未开麦真人 75% 报目标点数、25% 随机报其他点数
    const byVoice = !!(opts && opts.inVoice && !p.isBot && !isAuto);
    let spokenRank;
    if (isLead) {
      spokenRank = rank;
    } else if (byVoice) {
      spokenRank = null;
    } else if (opts && opts.spokenRank >= 1 && opts.spokenRank <= 13) {
      spokenRank = Number(opts.spokenRank);
    } else if (Math.random() < 0.75) {
      spokenRank = rank;
    } else {
      const others = [];
      for (let r = 1; r <= 13; r++) if (r !== rank) others.push(r);
      spokenRank = others[Math.floor(Math.random() * others.length)];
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

    const speechText = opts && opts.speechText ? String(opts.speechText) : null;
    const voiceProfile = (opts && opts.voiceProfile) || p.voiceProfile || null;
    this.emit({
      type: 'play',
      pi,
      count: cards.length,
      claim: rank,
      spokenRank,
      byVoice,
      isLead,
      left: p.hand.length,
      speechText,
      voiceProfile,
    });
    this.emitInternal({ type: 'play', pi, count: cards.length, claim: rank, spokenRank, lie, isLead, left: p.hand.length });
    this.update();
    this.notifyAI();
    return { ok: true, spokenRank, lie };
  }

  /** 不出 */
  pass(pi, opts = {}) {
    if (!this.canPass(pi)) return { error: '现在不能不出' };
    const p = this.players[pi];
    if (!opts.isAuto) p.timeouts = 0;
    this.passes++;
    const byVoice = !!(opts && opts.inVoice && !p.isBot && !opts.isAuto);
    this.addLog(`「${p.name}」选择不出`, 'pass');
    this.emit({
      type: 'pass',
      pi,
      byVoice,
      speechText: opts && opts.speechText ? String(opts.speechText) : null,
      voiceProfile: (opts && opts.voiceProfile) || p.voiceProfile || null,
    });
    this.emitInternal({ type: 'pass', pi });

    if (this.lastPlay && this.next(pi) === this.lastPlay.pi) {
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

  endChallenge() {
    if (this.phase !== 'challenge') return;
    const lp = this.lastPlay;
    const p = this.players[lp.pi];
    if (p.hand.length === 0) {
      this.addLog('没有人翻牌……', 'info');
      this.finish(lp.pi);
      return;
    }
    this.startTurn(this.next(lp.pi), false);
  }

  /** 翻牌 */
  doChallenge(pi, opts = {}) {
    if (this.phase === 'reveal') return { ok: true, alreadyChallenged: true };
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
      speechText: opts && opts.speechText ? String(opts.speechText) : null,
      voiceProfile: (opts && opts.voiceProfile) || challenger.voiceProfile || null,
      at: Date.now(),
    };
    this.addLog(`🔍「${challenger.name}」翻了「${target.name}」的牌！`, 'em');
    if (truthful) this.addLog(`✅ 是真的！「${challenger.name}」收走 ${all.length} 张牌`, 'good');
    else this.addLog(`❌ 唬牌被抓！「${target.name}」收走 ${all.length} 张牌`, 'bad');

    this.pile = [];
    this.lastPlay = null;
    this.emit({ type: 'reveal', ...this.reveal });
    this.emitInternal({ type: 'reveal', ...this.reveal });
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
    this.emitInternal({ type: 'win', pi });
    this.update();
  }

  // ---------- 托管 ----------
  setConnected(id, connected) {
    const pi = this.indexOf(id);
    if (pi < 0) return;
    this.players[pi].connected = connected;
    this.update();
    this.notifyAI();
  }

  setAutopilot(id, on) {
    const pi = this.indexOf(id);
    if (pi < 0) return;
    this.players[pi].autopilot = !!on;
    if (!on) this.players[pi].timeouts = 0;
    this.update();
    this.notifyAI();
  }

  // ---------- 视图（严格保护手牌 & 按房规隐藏 AI 身份） ----------
  getView(pi) {
    const now = Date.now();
    const maskBot = !!(this.settings.hideAi && this.phase !== 'ended');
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
        isBot: maskBot ? false : p.isBot,
        tier: maskBot ? null : p.tier,
        voiceProfile: p.voiceProfile,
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
      v.final = this.players.map((p) => ({
        hand: p.hand,
        stats: p.stats,
        isBot: p.isBot,
        tier: p.tier,
      }));
    }
    return v;
  }
}

module.exports = { Game, DEFAULT_SETTINGS, makeDeck, shuffle, sortHand, rankName };
