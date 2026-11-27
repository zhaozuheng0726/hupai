'use strict';
/**
 * 拟人 AI 控制器（统一门面，实现 Game 的 hooks.ai 适配器接口）
 *
 * 职责：
 *  - 调度每个 AI / 托管玩家的出牌与翻牌时机
 *  - 生成自然口语台词，并通过 TTSService 提前预热神经语音音频
 *  - 监听对局事件（翻牌结果、残局、超大牌堆），触发有节制的真人感聊天与表情反应
 */
const { TIERS, createBotIdentity, voiceProfileForAvatar } = require('./profiles');
const { OpponentMemory, decidePlay, decideChallenge, chooseSpokenRank } = require('./strategy');
const {
  buildPlayLine,
  buildPassLine,
  buildChallengeLine,
  buildRevealReaction,
  buildAmbientLine,
} = require('./dialogue');
const { playDelayMs, challengeDelayMs } = require('./timing');

class AIController {
  /**
   * @param {{
   *   fast?: boolean,
   *   tts?: object,
   *   onChat?: (pi:number, text:string, kind:'text'|'emoji', voiceProfile?:object)=>void,
   * }} opts
   */
  constructor(opts = {}) {
    this.fast = !!opts.fast;
    this.tts = opts.tts || null;
    this.onChat = opts.onChat || null;
    this.game = null;
    this.memory = null;
    this.scheduledKeys = new Set();
    this.timers = new Set();
    this.lastChatAt = 0; // 全局闲聊节流，绝不刷屏
  }

  attach(game) {
    this.game = game;
    this.memory = new OpponentMemory(game.n);
    this.scheduledKeys.clear();
  }

  destroy() {
    for (const t of this.timers) clearTimeout(t);
    this.timers.clear();
    this.scheduledKeys.clear();
  }

  _later(ms, fn) {
    const t = setTimeout(() => {
      this.timers.delete(t);
      if (this.game && !this.game.destroyed) fn();
    }, ms);
    if (t.unref) t.unref();
    this.timers.add(t);
    return t;
  }

  /** 游戏内部事件监听（更新对手画像 + 驱动情绪反应） */
  onInternal(evt) {
    if (!this.game || this.game.destroyed) return;
    if (evt.type === 'play') {
      if (this.memory) this.memory.onPlay(evt.pi);
      if (!this.fast && this.onChat) this._maybeAmbientChat(evt);
    } else if (evt.type === 'reveal') {
      if (this.memory) this.memory.onReveal(evt);
      if (!this.fast && this.onChat) this._scheduleRevealReactions(evt);
    }
  }

  /** 游戏超时保底决策 */
  decideTimeout(game, pi) {
    const d = decidePlay(game, pi, this.memory, true);
    if (d.pass) return { pass: true };
    return { cards: d.cards, claim: d.claim };
  }

  /** 阶段切换时调度需要自动行动的座位 */
  onPhase(game) {
    if (game.destroyed) return;
    if (game.phase === 'turn') {
      this._scheduleTurn(game);
    } else if (game.phase === 'challenge') {
      this._scheduleChallenges(game);
    }
    if (this.scheduledKeys.size > 400) this.scheduledKeys.clear();
  }

  _scheduleTurn(game) {
    const pi = game.turn;
    if (!game.isAuto(pi)) return;
    const key = `turn:${game.phaseId}:${pi}`;
    if (this.scheduledKeys.has(key)) return;
    this.scheduledKeys.add(key);

    const p = game.players[pi];
    const decision = decidePlay(game, pi, this.memory, false);
    const delay = playDelayMs({
      isBot: p.isBot,
      tier: p.tier,
      persona: p.persona,
      intent: decision.intent || 'honest',
      handSize: p.hand.length,
      fast: this.fast,
    });

    // 提前算出按档次加权的播报点数与拟人台词，立刻预热神经语音 MP3！
    let spokenRank = null;
    let speechText = null;
    const vp = p.voiceProfile || voiceProfileForAvatar(p.avatar);
    if (!decision.pass) {
      const isLead = game.currentRank == null;
      const cards = p.hand.filter((c) => decision.cards.includes(c.id));
      spokenRank = chooseSpokenRank(p, cards, decision.claim, isLead);
      if (p.isBot && !this.fast) {
        const lie = cards.some((c) => c.r !== 0 && c.r !== decision.claim);
        const tierCfg = TIERS[p.tier] || TIERS.regular;
        const tell = lie && Math.random() < tierCfg.tellRate;
        speechText = buildPlayLine({
          count: decision.cards.length,
          spokenRank,
          isLead,
          lie,
          tier: p.tier,
          persona: p.persona,
          tell,
        });
      }
    } else if (p.isBot && !this.fast) {
      speechText = buildPassLine({ persona: p.persona });
    }
    if (this.tts && speechText) {
      this.tts.prewarm({ text: speechText, voice: vp.voice, rate: vp.rate, pitch: vp.pitch });
    }

    const phaseId = game.phaseId;
    game.later(delay, () => {
      if (game.phaseId !== phaseId || game.phase !== 'turn' || game.turn !== pi) return;
      if (decision.pass && game.canPass(pi)) {
        game.pass(pi, { isAuto: true, speechText, voiceProfile: vp });
      } else {
        game.play(pi, decision.cards, decision.claim, true, {
          spokenRank,
          speechText,
          voiceProfile: vp,
        });
      }
    });
  }

  _scheduleChallenges(game) {
    const lp = game.lastPlay;
    if (!lp || !game.challenge) return;
    const limitMs = Math.max(400, game.challenge.deadline - Date.now() - 500);

    for (let pi = 0; pi < game.n; pi++) {
      if (pi === lp.pi || !game.isAuto(pi) || game.challenge.declined.has(pi)) continue;
      const key = `ch:${game.phaseId}:${pi}`;
      if (this.scheduledKeys.has(key)) continue;
      this.scheduledKeys.add(key);

      const p = game.players[pi];
      const { challenge, confidence } = decideChallenge(game, pi, this.memory);
      const delay = challengeDelayMs({
        wants: challenge,
        confidence,
        tier: p.tier,
        limitMs,
        fast: this.fast,
      });

      const vp = p.voiceProfile || voiceProfileForAvatar(p.avatar);
      let speechText = null;
      if (challenge && p.isBot && !this.fast) {
        speechText = buildChallengeLine({
          persona: p.persona,
          pileCount: game.pileCount(),
          targetLeft: game.players[lp.pi].hand.length,
        });
        if (this.tts && speechText) {
          this.tts.prewarm({ text: speechText, voice: vp.voice, rate: vp.rate, pitch: vp.pitch });
        }
      }

      const phaseId = game.phaseId;
      game.later(delay, () => {
        if (game.phaseId !== phaseId || game.phase !== 'challenge') return;
        if (challenge) game.doChallenge(pi, { speechText, voiceProfile: vp });
        else game.decline(pi);
      });
    }
  }

  _canChat(cooldownMs = 5500) {
    const now = Date.now();
    if (now - this.lastChatAt < cooldownMs) return false;
    this.lastChatAt = now;
    return true;
  }

  _emitBotChat(pi, text, kind) {
    if (!this.game || this.game.destroyed || !this.onChat) return;
    const p = this.game.players[pi];
    if (!p || !p.isBot) return;
    const vp = p.voiceProfile || voiceProfileForAvatar(p.avatar);
    this.onChat(pi, text, kind, vp);
  }

  _scheduleRevealReactions(rv) {
    const g = this.game;
    // 揭晓盖章大约在 1.6s~2.2s 后完成，之后再自然接一句吐槽
    const candidates = [];
    if (rv.truthful) {
      if (g.players[rv.challenger].isBot) candidates.push({ pi: rv.challenger, role: 'wrong_challenger', w: 0.72 });
      if (g.players[rv.target].isBot) candidates.push({ pi: rv.target, role: 'vindicated_target', w: 0.65 });
    } else {
      if (g.players[rv.target].isBot) candidates.push({ pi: rv.target, role: 'caught_liar', w: 0.72 });
      if (g.players[rv.challenger].isBot) candidates.push({ pi: rv.challenger, role: 'good_catch', w: 0.68 });
    }
    for (let i = 0; i < g.n; i++) {
      if (i !== rv.challenger && i !== rv.target && g.players[i].isBot && rv.count >= 10) {
        candidates.push({ pi: i, role: 'bystander', w: 0.35 });
      }
    }
    if (!candidates.length) return;
    const chosen = candidates[Math.floor(Math.random() * candidates.length)];
    const p = g.players[chosen.pi];
    const chatProb = chosen.w * ((p.persona && p.persona.chattiness) || 0.5) * 1.45;
    if (Math.random() > chatProb || !this._canChat(4500)) return;

    const reaction = buildRevealReaction({ role: chosen.role, rv, persona: p.persona });
    if (!reaction) return;
    const vp = p.voiceProfile || voiceProfileForAvatar(p.avatar);
    if (reaction.kind === 'text' && this.tts) {
      this.tts.prewarm({ text: reaction.text, voice: vp.voice, rate: vp.rate, pitch: vp.pitch });
    }
    this._later(2100 + Math.random() * 1000, () => {
      this._emitBotChat(chosen.pi, reaction.text, reaction.kind);
    });
  }

  _maybeAmbientChat(evt) {
    const g = this.game;
    let reason = null;
    if (evt.left > 0 && evt.left <= 2) reason = 'low_cards';
    else if (g.pileCount() >= 13) reason = 'huge_pile';
    if (!reason) return;

    const bots = g.players
      .map((p, i) => ({ p, i }))
      .filter(({ p, i }) => p.isBot && i !== evt.pi);
    if (!bots.length || Math.random() > 0.42 || !this._canChat(9000)) return;
    const { p, i } = bots[Math.floor(Math.random() * bots.length)];
    const text = buildAmbientLine({ reason });
    if (!text) return;
    const vp = p.voiceProfile || voiceProfileForAvatar(p.avatar);
    if (this.tts) this.tts.prewarm({ text, voice: vp.voice, rate: vp.rate, pitch: vp.pitch });
    this._later(700 + Math.random() * 900, () => {
      this._emitBotChat(i, text, 'text');
    });
  }
}

module.exports = { AIController, TIERS, createBotIdentity, voiceProfileForAvatar };
