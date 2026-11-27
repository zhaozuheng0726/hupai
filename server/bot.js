'use strict';
/**
 * 唬牌 AI —— 简单但有“性格”的机器人
 *  style.bold        唬牌倾向
 *  style.suspicious  多疑程度
 */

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

/** 从手里挑 k 张“垃圾牌”用来唬：优先挑零散的点数，不挑王、不挑声称点数 */
function pickBluff(hand, byRank, exclude, k) {
  const cand = hand
    .filter((c) => c.r !== 0 && c.r !== exclude)
    .map((c) => ({ c, w: byRank.get(c.r).length + Math.random() * 1.5 }))
    .sort((a, b) => a.w - b.w)
    .map((x) => x.c);
  return cand.slice(0, k);
}

function decidePlay(game, pi, timeout) {
  const p = game.players[pi];
  const hand = p.hand;
  const bold = p.isBot ? p.style.bold : 0.05; // 托管时老实一点
  const { byRank, jokers } = groupHand(hand);
  const rank = game.currentRank;

  // 能一把诚实出完：直接出完
  if (rank == null) {
    if (byRank.size === 0) {
      return { cards: hand.map((c) => c.id), claim: 1 + Math.floor(Math.random() * 13) };
    }
    if (byRank.size === 1) {
      const r = [...byRank.keys()][0];
      return { cards: hand.map((c) => c.id), claim: r };
    }
    // 选数量最多的点数
    let best = null;
    let bestScore = -1;
    for (const [r, arr] of byRank) {
      const s = arr.length + Math.random() * 0.9;
      if (s > bestScore) { bestScore = s; best = r; }
    }
    let cards = byRank.get(best).slice();
    if (timeout) cards = cards.slice(0, 1);
    else if (Math.random() < bold && hand.length - cards.length > 1) {
      cards.push(...pickBluff(hand, byRank, best, Math.random() < 0.7 ? 1 : 2));
    }
    return { cards: cards.map((c) => c.id), claim: best };
  }

  const real = byRank.get(rank) || [];
  if (real.length + jokers.length === hand.length) {
    return { cards: hand.map((c) => c.id), claim: rank };
  }
  if (real.length) {
    let cards = timeout ? real.slice(0, 1) : real.slice();
    if (!timeout && Math.random() < bold * 0.8 && hand.length - cards.length > 1) {
      cards.push(...pickBluff(hand, byRank, rank, 1));
    }
    return { cards: cards.map((c) => c.id), claim: rank };
  }
  if (jokers.length && Math.random() < (hand.length <= 4 ? 0.9 : 0.5)) {
    return { cards: [jokers[0].id], claim: rank };
  }
  if (game.settings.allowPass && Math.random() < (p.isBot ? 0.45 : 0.8)) {
    return { pass: true };
  }
  let k = !timeout && Math.random() < bold ? 2 : 1;
  let cards = pickBluff(hand, byRank, rank, k);
  if (!cards.length) cards = [hand[0]];
  return { cards: cards.map((c) => c.id), claim: rank };
}

function decideChallenge(game, pi) {
  const lp = game.lastPlay;
  if (!lp) return false;
  const p = game.players[pi];
  const R = lp.claim;
  const c = lp.cards.length;
  const ownR = p.hand.filter((x) => x.r === R).length;
  const ownJ = p.hand.filter((x) => x.r === 0).length;
  const decks = game.settings.decks;
  const maxValid = decks * 4 + decks * 2; // 该点数 + 所有王
  const remaining = maxValid - ownR - ownJ;
  const claimed = game.roundClaimed();
  const target = game.players[lp.pi];
  const others = game.n - 1;

  // 数学上不可能 → 必翻
  if (c > remaining) return Math.random() < 0.97;

  // 基础怀疑（多人分摊，避免一桌机器人人人都翻）
  let prob = (0.05 + 0.04 * Math.max(0, c - 2)) / Math.max(1, others * 0.8);

  // 本轮声称总量越逼近剩余可能数量，越可疑
  const ratio = claimed / Math.max(1, remaining);
  if (ratio > 0.5) prob += 0.3 * (ratio - 0.5) * (ratio - 0.5) * 4 / others;
  if (claimed > remaining) prob += 0.3;

  // 对手快出完了
  if (target.hand.length === 0) prob = Math.max(prob, 0.8);
  else if (target.hand.length <= 2) prob += 0.12;
  else if (target.hand.length <= 4) prob += 0.04;

  // 牌堆越大翻错代价越高
  prob -= Math.min(0.12, game.pileCount() * 0.004);

  prob *= p.style.suspicious;
  prob = Math.max(0.02, Math.min(0.95, prob));
  return Math.random() < prob;
}

module.exports = { decidePlay, decideChallenge };
