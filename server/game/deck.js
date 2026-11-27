'use strict';
/**
 * 扑克牌基础工具（纯函数，无副作用）
 */
const RANK_NAMES = ['王', 'A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
const SUITS = ['S', 'H', 'C', 'D'];

function makeDeck(decks = 2) {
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
  // 大小王放最后，其余按点数、花色排序
  const key = (c) => (c.r === 0 ? 100 + (c.s === 'RJ' ? 1 : 0) : c.r * 4 + SUITS.indexOf(c.s));
  return hand.slice().sort((a, b) => key(a) - key(b));
}

function rankName(r) {
  return RANK_NAMES[r] || '?';
}

module.exports = { RANK_NAMES, SUITS, makeDeck, shuffle, sortHand, rankName };
