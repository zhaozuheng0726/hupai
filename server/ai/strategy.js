'use strict';
/**
 * 三档拟人 AI 决策引擎（rookie / regular / shark）
 *  - 仅读取 Game 公开状态与自身手牌，不偷看他人手牌（绝对公平！）
 *  - 维护每局的对手画像记忆（opponentModel），影帝档会据此动态针对爱唬/爱乱翻的对手
 */
const { TIERS } = require('./profiles');

function groupHand(hand) {
  const byRank = new Map();
  const jokers = [];
  for (const c of hand) {
    if (c.r === 0) jokers.push(c);
    else {
      if (!byRank.has(c.r)) byRank.set(c.r, []);
      byRank.get(c.r).push(c);
    }
  }
  return { byRank, jokers };
}

/** 挑出最适合夹带/偷跑的杂牌（优先挑孤张、单张，绝不拆对子/三张、不挑王） */
function pickJunk(hand, byRank, excludeRank, k) {
  const cand = hand
    .filter((c) => c.r !== 0 && c.r !== excludeRank)
    .map((c) => {
      const cnt = byRank.get(c.r).length;
      // 孤张权重最低（最优先丢掉）
      return { c, score: cnt * 2 + Math.random() * 0.8 };
    })
    .sort((a, b) => a.score - b.score)
    .map((x) => x.c);
  return cand.slice(0, k);
}

function getTierCfg(player) {
  return TIERS[player.tier] || TIERS.regular;
}

class OpponentMemory {
  constructor(n) {
    this.stats = Array.from({ length: n }, () => ({
      plays: 0,
      caught: 0,     // 被抓唬牌次数
      truthRevealed: 0, // 被翻但其实是真牌次数
      wrongCalls: 0, // 翻错次数（说明此人爱瞎翻，适合用真牌钓他）
      catches: 0,
    }));
  }
  onPlay(pi) {
    if (this.stats[pi]) this.stats[pi].plays++;
  }
  onReveal(rv) {
    const ch = this.stats[rv.challenger];
    const tg = this.stats[rv.target];
    if (rv.truthful) {
      if (tg) tg.truthRevealed++;
      if (ch) ch.wrongCalls++;
    } else {
      if (tg) tg.caught++;
      if (ch) ch.catches++;
    }
  }
  /** 某对手的可疑度加成（>1 表示惯犯，<1 表示老实人） */
  bluffReputation(pi) {
    const s = this.stats[pi];
    if (!s) return 1;
    return Math.max(0.65, Math.min(1.65, 1 + s.caught * 0.24 - s.truthRevealed * 0.16));
  }
  /** 桌上是否有人爱乱翻（适合影帝出大把真牌钓鱼） */
  hasTriggerHappyOpponent(selfPi) {
    return this.stats.some((s, i) => i !== selfPi && s.wrongCalls >= 1);
  }
}

/**
 * 决策出牌/不出
 * @returns {{ pass?:boolean, cards?:number[], claim?:number, intent?:'honest'|'bluff'|'bait'|'finish'|'desperate' }}
 */
function decidePlay(game, pi, memory, isTimeout = false) {
  const p = game.players[pi];
  const hand = p.hand;
  const tier = getTierCfg(p);
  const persona = p.persona || { bluffScale: 1 };
  const isHumanAuto = !p.isBot; // 真人托管时偏老实稳妥
  const bluffLead = isHumanAuto ? 0.05 : tier.bluffLead * persona.bluffScale;
  const bluffFollow = isHumanAuto ? 0.08 : tier.bluffFollow * persona.bluffScale;
  const { byRank, jokers } = groupHand(hand);
  const rank = game.currentRank;

  // ==================== 一、先手出新牌 ====================
  if (rank == null) {
    // 1. 手里全是王 → 随便定个点数直接赢
    if (byRank.size === 0) {
      return { cards: hand.map((c) => c.id), claim: 1 + Math.floor(Math.random() * 13), intent: 'finish' };
    }
    // 2. 手里只剩 1 种点数（+王）→ 一把诚实出完直接赢！
    if (byRank.size === 1) {
      const r = [...byRank.keys()][0];
      return { cards: hand.map((c) => c.id), claim: r, intent: 'finish' };
    }

    const entries = [...byRank.entries()];
    // 影帝档：如果手牌较多，优先留一组强牌在残局，先打中等张数配合清孤张；或者有爱乱翻的对手时出最大组真牌钓鱼！
    const baitOpp = tier.id === 'shark' && memory && memory.hasTriggerHappyOpponent(pi) && Math.random() < 0.35;
    let bestRank = entries[0][0];
    let bestScore = -999;

    for (const [r, arr] of entries) {
      let sc = arr.length + Math.random() * 0.7;
      if (tier.id === 'shark' && hand.length > 8 && !baitOpp) {
        // 影帝前期更爱留 3~4 张大组做残局武器，先用 2 张组配合偷溜孤张
        if (arr.length === 2) sc += 1.0;
        if (arr.length >= 4) sc -= 0.5;
      } else if (baitOpp && arr.length >= 3) {
        sc += 2.0; // 真牌钓鱼！
      }
      if (sc > bestScore) { bestScore = sc; bestRank = r; }
    }

    let cards = byRank.get(bestRank).slice();
    // 萌新容易早早把王一起糊涂打出；熟手/影帝会留王到残局
    if (!isTimeout && jokers.length && Math.random() > tier.jokerKeep && hand.length - cards.length > 1) {
      cards.push(jokers[0]);
    }
    if (isTimeout) {
      return { cards: [cards[0].id], claim: bestRank, intent: 'honest' };
    }

    // 影帝真牌钓鱼：手里 3+ 张真牌，直接诚实出，不夹杂牌
    if (baitOpp && cards.length >= 3) {
      return { cards: cards.map((c) => c.id), claim: bestRank, intent: 'bait' };
    }

    // 夹带杂牌唬人（前期牌堆空、风险小，偷溜孤张收益极高）
    const canBluff = hand.length - cards.length > 1;
    let intent = 'honest';
    if (canBluff && Math.random() < bluffLead) {
      const junkCount = tier.id === 'shark' && cards.length <= 2 && Math.random() < 0.4 ? 2 : 1;
      const junk = pickJunk(hand, byRank, bestRank, junkCount);
      if (junk.length) {
        cards.push(...junk);
        intent = 'bluff';
      }
    }
    return { cards: cards.map((c) => c.id), claim: bestRank, intent };
  }

  // ==================== 二、跟牌 ====================
  const real = byRank.get(rank) || [];
  const decks = game.settings.decks || 2;
  const maxPossible = decks * 6; // 理论上限（12张）
  const pileCount = game.pileCount();

  // 1. 真牌 + 王正好出完所有手牌 → 必出赢！
  if (real.length + jokers.length === hand.length) {
    return { cards: hand.map((c) => c.id), claim: rank, intent: 'finish' };
  }

  // 2. 手里有真牌
  if (real.length > 0) {
    let cards = isTimeout ? real.slice(0, 1) : real.slice();
    let intent = 'honest';
    // 影帝档若牌堆已很大（>=8），绝不冒险在真牌里混假牌，老实出真牌防吃大堆
    const safeToMix = pileCount < (tier.id === 'shark' ? 7 : 10);
    if (!isTimeout && safeToMix && hand.length - cards.length > 1 && Math.random() < bluffFollow * 0.75) {
      const junk = pickJunk(hand, byRank, rank, 1);
      if (junk.length) {
        cards.push(...junk);
        intent = 'bluff';
      }
    } else if (tier.id === 'shark' && pileCount >= 6 && real.length >= 2) {
      intent = 'bait';
    }
    return { cards: cards.map((c) => c.id), claim: rank, intent };
  }

  // 3. 没真牌，但手里有王（赖子）
  if (jokers.length > 0) {
    const useJokerProb = hand.length <= 5 ? 0.9 : (1 - tier.jokerKeep * 0.65);
    if (Math.random() < useJokerProb) {
      return { cards: [jokers[0].id], claim: rank, intent: 'honest' };
    }
  }

  // 4. 既没真牌又不想用王 → 权衡“不出” vs “硬唬”
  if (game.canPass(pi)) {
    let passProb = isHumanAuto ? 0.85 : tier.passBias;
    // 影帝懂得看局势：牌堆快爆表了（>=7 张）绝对不往枪口上撞，直接不出！
    if (tier.id === 'shark' && pileCount >= 7) passProb = Math.min(0.92, passProb + 0.55);
    // 牌堆很小（<=3 张）且手里孤张多，熟手/影帝更敢偷溜 1 张
    if (tier.id !== 'rookie' && pileCount <= 3 && hand.length > 6) passProb *= 0.65;
    if (isTimeout || Math.random() < passProb) {
      return { pass: true };
    }
  }

  // 5. 硬着头皮唬牌
  const k = !isTimeout && tier.id === 'shark' && pileCount <= 2 && hand.length > 5 && Math.random() < 0.35 ? 2 : 1;
  let cards = pickJunk(hand, byRank, rank, k);
  if (!cards.length) cards = [hand[0]];
  return { cards: cards.map((c) => c.id), claim: rank, intent: tier.id === 'rookie' ? 'desperate' : 'bluff' };
}

/**
 * 决策是否翻牌
 * @returns {{ challenge: boolean, confidence: number }}
 */
function decideChallenge(game, pi, memory) {
  const lp = game.lastPlay;
  if (!lp) return { challenge: false, confidence: 0 };
  const p = game.players[pi];
  if (!p.isBot) return { challenge: false, confidence: 0 }; // 托管真人不替他乱翻吃大牌

  const tier = getTierCfg(p);
  const persona = p.persona || { suspicionScale: 1 };
  const R = lp.claim;
  const c = lp.cards.length;
  const ownR = p.hand.filter((x) => x.r === R).length;
  const ownJ = p.hand.filter((x) => x.r === 0).length;
  const decks = game.settings.decks || 2;
  const maxValid = decks * 4 + decks * 2;
  const remaining = Math.max(0, maxValid - ownR - ownJ);
  const claimed = game.roundClaimed();
  const target = game.players[lp.pi];
  const others = Math.max(1, game.n - 1);

  // 1. 数学上绝对不可能（单手张数 > 剩余可能真牌数）
  if (c > remaining) {
    const catchProb = tier.mathAccuracy;
    return { challenge: Math.random() < catchProb, confidence: 0.98 };
  }

  // 2. 基础怀疑度（多人分摊，防止一桌 AI 疯狂互翻）
  let prob = (0.045 + 0.038 * Math.max(0, c - 2)) / Math.max(1, others * 0.8);

  // 3. 本轮声称总量逼近或超过剩余理论上限
  const ratio = claimed / Math.max(1, remaining);
  if (ratio > 0.5) {
    prob += (0.28 * tier.mathAccuracy * Math.pow((ratio - 0.5) * 2, 2)) / others;
  }
  if (claimed > remaining) {
    prob += 0.34 * tier.mathAccuracy;
  }

  // 4. 对手快出完了（特别是 0 张最后一手！）
  if (target.hand.length === 0) {
    prob = Math.max(prob, tier.id === 'shark' ? 0.92 : tier.id === 'regular' ? 0.80 : 0.62);
  } else if (target.hand.length <= 2) {
    prob += tier.id === 'shark' ? 0.16 : 0.10;
  } else if (target.hand.length <= 4) {
    prob += 0.04;
  }

  // 5. 影帝/熟手利用对手画像（惯犯更爱抓，老实人少去撞枪口）
  if (memory && tier.id !== 'rookie') {
    const rep = memory.bluffReputation(lp.pi);
    prob *= tier.id === 'shark' ? rep : 1 + (rep - 1) * 0.5;
  }

  // 6. 牌堆风险评估（牌堆越大翻错代价越惨重；影帝很懂得趋利避害）
  const pilePenalty = game.pileCount() * (tier.id === 'shark' ? 0.007 : 0.003);
  if (claimed <= remaining && target.hand.length > 0) {
    prob -= Math.min(0.16, pilePenalty);
  }

  // 萌新偶尔凭直觉冲动瞎翻一下
  if (tier.id === 'rookie' && c >= 3 && Math.random() < 0.08) {
    prob += 0.18;
  }

  prob *= tier.suspicion * persona.suspicionScale;
  prob = Math.max(0.015, Math.min(0.96, prob));
  return { challenge: Math.random() < prob, confidence: prob };
}

/**
 * 按 AI 档次决定跟牌时口头播报的点数（1~13）：
 *  - 先手定点数始终报本轮目标点数
 *  - 跟牌时：按档次依次降低报“目标点数”的概率（萌新 88% > 熟手 72% > 影帝 55%），
 *    但哪怕是影帝，报目标点数的概率也依然远大于其他任何点数！
 *  - 当报其他点数时：萌新更常“嘴瓢”念出自己刚混进去的杂牌或相邻数，影帝则会选干扰点数。
 */
function chooseSpokenRank(player, cards, targetRank, isLead) {
  if (isLead || !targetRank) return targetRank;
  const tier = getTierCfg(player);
  const targetProb = player.isBot ? tier.speakTargetProb : 0.75;
  if (Math.random() < targetProb) return targetRank;

  const others = [];
  for (let r = 1; r <= 13; r++) if (r !== targetRank) others.push(r);

  // 萌新/熟手“嘴瓢”：有概率顺口念出自己刚出的杂牌点数或相邻点数
  if (tier.id === 'rookie' || (tier.id === 'regular' && Math.random() < 0.45)) {
    const slipped = cards.filter((c) => c.r >= 1 && c.r <= 13 && c.r !== targetRank).map((c) => c.r);
    if (slipped.length && Math.random() < 0.6) {
      return slipped[Math.floor(Math.random() * slipped.length)];
    }
    const near = [targetRank - 1, targetRank + 1].filter((r) => r >= 1 && r <= 13);
    if (near.length && Math.random() < 0.5) {
      return near[Math.floor(Math.random() * near.length)];
    }
  }
  return others[Math.floor(Math.random() * others.length)];
}

module.exports = { OpponentMemory, decidePlay, decideChallenge, chooseSpokenRank, groupHand };
