'use strict';
// 纯引擎模拟：验证牌数守恒 + 三档拟人 AI（萌新 / 熟手 / 影帝）行为差异与胜率
const { Game } = require('../server/game/engine');
const { AIController, createBotIdentity } = require('../server/ai');

function runGame(tiers, settings) {
  return new Promise((resolve, reject) => {
    let g;
    const events = { play: 0, reveal: 0, truthful: 0, pass: 0, discard: 0 };
    const total = settings.decks * 54;
    const usedNames = new Set();
    const usedVoices = new Set();
    const players = tiers.map((tier, i) => {
      const id = createBotIdentity(usedNames, usedVoices, tier);
      usedNames.add(id.name);
      usedVoices.add(id.voiceProfile.voice);
      return { id: 'b' + i, ...id, isBot: true };
    });

    const ai = new AIController({ fast: true });
    const spokeStats = players.map(() => ({ follow: 0, spokeTarget: 0 }));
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

    const timer = setTimeout(() => {
      g.destroy();
      reject(new Error('对局超时 phase=' + g.phase + ' events=' + JSON.stringify(events)));
    }, 25000);

    g = new Game(players, settings, {
      ai,
      timing: { roulette: 2, reveal: 2 },
      onUpdate: check,
      onInternal: (e) => ai.onInternal(e),
      onEvent: (e) => {
        if (e.type in events) events[e.type]++;
        if (e.type === 'play' && !e.isLead && e.spokenRank != null) {
          spokeStats[e.pi].follow++;
          if (e.spokenRank === e.claim) spokeStats[e.pi].spokeTarget++;
        }
        if (e.type === 'reveal' && e.truthful) events.truthful++;
        if (e.type === 'win') {
          clearTimeout(timer);
          g.destroy();
          resolve({
            winner: e.pi,
            winnerTier: g.players[e.pi].tier,
            events,
            rounds: g.round,
            players: g.players.map((p, idx) => ({ tier: p.tier, stats: p.stats, spoke: spokeStats[idx] })),
          });
        }
      },
    });
    g.start();
  });
}

(async () => {
  // 1. 人数与规则守恒验证
  const configs = [
    { tiers: ['rookie', 'regular', 'shark'], s: { decks: 2, challengeSec: 0.05, turnSec: 5, allowPass: true } },
    { tiers: ['rookie', 'regular', 'regular', 'shark'], s: { decks: 2, challengeSec: 0.05, turnSec: 5, allowPass: true } },
    { tiers: ['rookie', 'rookie', 'regular', 'shark', 'shark'], s: { decks: 2, challengeSec: 0.05, turnSec: 5, allowPass: false } },
  ];
  for (const { tiers, s } of configs) {
    const agg = { plays: 0, reveals: 0, truthful: 0, passes: 0, discards: 0 };
    const G = 12;
    const results = await Promise.all(Array.from({ length: G }, () => runGame(tiers, s)));
    for (const r of results) {
      agg.plays += r.events.play;
      agg.reveals += r.events.reveal;
      agg.truthful += r.events.truthful;
      agg.passes += r.events.pass;
      agg.discards += r.events.discard;
    }
    console.log(
      `${tiers.length}人 allowPass=${s.allowPass}: 平均出牌 ${(agg.plays / G).toFixed(1)} 次, 翻牌 ${(agg.reveals / G).toFixed(1)} 次 (翻错率 ${((agg.truthful / Math.max(1, agg.reveals)) * 100).toFixed(0)}%), 不出 ${(agg.passes / G).toFixed(1)}, 弃堆 ${(agg.discards / G).toFixed(1)}`
    );
  }

  // 2. 三档同台竞技对比（验证 萌新 / 熟手 / 影帝 唬牌率、报目标点数占比梯度）
  const tierStats = {
    rookie:  { wins: 0, plays: 0, lies: 0, catches: 0, wrong: 0, follow: 0, spokeTarget: 0 },
    regular: { wins: 0, plays: 0, lies: 0, catches: 0, wrong: 0, follow: 0, spokeTarget: 0 },
    shark:   { wins: 0, plays: 0, lies: 0, catches: 0, wrong: 0, follow: 0, spokeTarget: 0 },
  };
  const N = 60;
  const duelResults = await Promise.all(
    Array.from({ length: N }, () => runGame(['rookie', 'regular', 'shark'], { decks: 2, challengeSec: 0.05, turnSec: 5, allowPass: true }))
  );
  for (const r of duelResults) {
    tierStats[r.winnerTier].wins++;
    for (const p of r.players) {
      const t = tierStats[p.tier];
      t.plays += p.stats.plays;
      t.lies += p.stats.lies;
      t.catches += p.stats.catches;
      t.wrong += p.stats.wrong;
      t.follow += p.spoke.follow;
      t.spokeTarget += p.spoke.spokeTarget;
    }
  }
  console.log(`\n三档同台 ${N} 局对比：`);
  const pct = {};
  for (const k of ['rookie', 'regular', 'shark']) {
    const t = tierStats[k];
    const liePct = ((t.lies / Math.max(1, t.plays)) * 100).toFixed(1);
    const winPct = ((t.wins / N) * 100).toFixed(1);
    const targetPct = (t.spokeTarget / Math.max(1, t.follow)) * 100;
    pct[k] = targetPct;
    console.log(
      `  ${k.padEnd(7)} | 胜率 ${winPct}% (${t.wins}/${N}) | 唬牌率 ${liePct}% | 报目标点数 ${targetPct.toFixed(1)}% (${t.spokeTarget}/${t.follow}) | 抓包 ${t.catches}`
    );
  }
  if (!(pct.rookie > pct.regular && pct.regular > pct.shark && pct.shark > 45)) {
    throw new Error(`报目标点数梯度不符合预期: ${JSON.stringify(pct)}`);
  }
  console.log('引擎与三档 AI 模拟通过 ✅');
})().catch((e) => { console.error('失败:', e); process.exit(1); });
