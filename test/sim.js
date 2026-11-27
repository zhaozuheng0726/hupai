'use strict';
// 纯引擎模拟：全机器人快速对局，检查牌数守恒和规则流程
const { Game } = require('../server/game');

function runGame(n, settings) {
  return new Promise((resolve, reject) => {
    let g;
    let events = { play: 0, reveal: 0, truthful: 0, pass: 0, discard: 0 };
    const total = settings.decks * 54;
    const check = () => {
      const inHands = g.players.reduce((s, p) => s + p.hand.length, 0);
      const sum = inHands + g.pileCount() + g.discarded;
      if (sum !== total) {
        g.destroy();
        reject(new Error(`牌数不守恒: ${sum} != ${total} (phase ${g.phase})`));
      }
      const ids = new Set();
      g.players.forEach((p) => p.hand.forEach((c) => ids.add(c.id)));
      g.pile.forEach((x) => x.cards.forEach((c) => ids.add(c.id)));
      if (ids.size !== inHands + g.pileCount()) reject(new Error('出现重复的牌'));
    };
    const timer = setTimeout(() => { g.destroy(); reject(new Error('对局超时 phase=' + g.phase + ' events=' + JSON.stringify(events))); }, 20000);
    g = new Game(
      Array.from({ length: n }, (_, i) => ({ id: 'b' + i, name: '机器人' + i, avatar: '🤖', isBot: true })),
      settings,
      {
        timing: { roulette: 5, reveal: 5, botMin: 1, botMax: 3 },
        onUpdate: check,
        onEvent: (e) => {
          if (e.type in events) events[e.type]++;
          if (e.type === 'reveal' && e.truthful) events.truthful++;
          if (e.type === 'win') {
            clearTimeout(timer);
            g.destroy();
            resolve({ winner: e.pi, events, rounds: g.round, stats: g.players.map((p) => p.stats) });
          }
        },
      }
    );
    g.start();
  });
}

(async () => {
  const configs = [
    { n: 3, s: { decks: 2, challengeSec: 0.05, turnSec: 5, allowPass: false } },
    { n: 4, s: { decks: 2, challengeSec: 0.05, turnSec: 5, allowPass: false } },
    { n: 5, s: { decks: 2, challengeSec: 0.05, turnSec: 5, allowPass: true } },
    { n: 3, s: { decks: 2, challengeSec: 0.05, turnSec: 5, allowPass: true } },
  ];
  for (const { n, s } of configs) {
    let agg = { plays: 0, reveals: 0, truthful: 0, rounds: 0, passes: 0, discards: 0 };
    const G = 15;
    for (let i = 0; i < G; i++) {
      const r = await runGame(n, s);
      agg.plays += r.events.play;
      agg.reveals += r.events.reveal;
      agg.truthful += r.events.truthful;
      agg.rounds += r.rounds;
      agg.passes += r.events.pass;
      agg.discards += r.events.discard;
    }
    console.log(`${n}人 allowPass=${s.allowPass}: 平均每局出牌 ${(agg.plays / G).toFixed(1)} 次, 翻牌 ${(agg.reveals / G).toFixed(1)} 次 (翻错率 ${((agg.truthful / Math.max(1, agg.reveals)) * 100).toFixed(0)}%), 过 ${(agg.passes / G).toFixed(1)}, 弃堆 ${(agg.discards / G).toFixed(1)}`);
  }
  console.log('引擎模拟通过 ✅');
})().catch((e) => { console.error('失败:', e); process.exit(1); });
