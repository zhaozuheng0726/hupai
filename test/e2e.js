'use strict';
const assert = require('assert');
const http = require('http');
const { Game } = require('../server/game');
const { io: Client } = require('socket.io-client');

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

// =========================================================== 1. 精准规则测试
async function testRules() {
  const players = [
    { id: 'p0', name: '甲', avatar: '😀', isBot: false },
    { id: 'p1', name: '乙', avatar: '😎', isBot: false },
    { id: 'p2', name: '丙', avatar: '🦊', isBot: false },
  ];

  // 测试 A：王当赖子 -> 翻牌判真 -> 翻牌人收牌，被翻牌人继续先出
  {
    const g = new Game(players, { decks: 2, challengeSec: 5, turnSec: 30, allowPass: false }, { timing: { roulette: 5, reveal: 20 } });
    g.players[0].hand = [{ id: 1, r: 3, s: 'S' }, { id: 2, r: 0, s: 'RJ' }, { id: 3, r: 7, s: 'H' }];
    g.players[1].hand = [{ id: 4, r: 5, s: 'C' }, { id: 5, r: 9, s: 'D' }];
    g.players[2].hand = [{ id: 6, r: 10, s: 'S' }];
    g.startTurn(0, true);

    assert.strictEqual(g.play(0, [1, 2], 3).ok, true);
    assert.strictEqual(g.phase, 'challenge');
    assert.strictEqual(g.currentRank, 3);
    assert.strictEqual(g.doChallenge(1).ok, true);
    assert.strictEqual(g.phase, 'reveal');
    assert.strictEqual(g.reveal.truthful, true);
    assert.strictEqual(g.reveal.taker, 1);
    assert.strictEqual(g.players[1].hand.length, 4);
    await sleep(40);
    assert.strictEqual(g.phase, 'turn');
    assert.strictEqual(g.turn, 0); // 被翻牌人继续出新牌
    assert.strictEqual(g.currentRank, null);
    g.destroy();
  }

  // 测试 B：无人翻牌 -> 下家必须跟同一点数；混牌被翻 -> 被翻牌人收走桌面上所有牌，翻牌人先出
  {
    const g = new Game(players, { decks: 2, challengeSec: 5, turnSec: 30, allowPass: false }, { timing: { roulette: 5, reveal: 20 } });
    g.players[0].hand = [{ id: 1, r: 3, s: 'S' }, { id: 2, r: 8, s: 'H' }];
    g.players[1].hand = [{ id: 3, r: 3, s: 'D' }, { id: 4, r: 9, s: 'C' }, { id: 5, r: 10, s: 'S' }];
    g.players[2].hand = [{ id: 6, r: 2, s: 'S' }];
    g.startTurn(0, true);

    assert.strictEqual(g.play(0, [1], 3).ok, true);
    assert.strictEqual(g.decline(1).ok, true);
    assert.strictEqual(g.decline(2).ok, true);
    // 所有人不翻 -> 轮到 1 号玩家，点数锁定为 3
    assert.strictEqual(g.phase, 'turn');
    assert.strictEqual(g.turn, 1);
    assert.strictEqual(g.currentRank, 3);

    // 1 号试图传 claim=9，但跟牌必须强制为 3；且混入了 9，属于唬牌
    assert.strictEqual(g.play(1, [3, 4], 9).ok, true);
    assert.strictEqual(g.lastPlay.claim, 3);
    assert.strictEqual(g.pileCount(), 3);

    // 2 号翻牌 -> 抓包成功 -> 1 号拿走桌上全部 3 张，2 号出新牌
    assert.strictEqual(g.doChallenge(2).ok, true);
    assert.strictEqual(g.reveal.truthful, false);
    assert.strictEqual(g.reveal.taker, 1);
    assert.strictEqual(g.players[1].hand.length, 4); // 原剩 1 张 + 桌牌 3 张
    await sleep(40);
    assert.strictEqual(g.phase, 'turn');
    assert.strictEqual(g.turn, 2);
    assert.strictEqual(g.currentRank, null);
    g.destroy();
  }

  // 测试 C：最后一手真牌被翻 -> 翻牌人吃牌，出牌人直接获胜
  {
    const g = new Game(players, { decks: 2, challengeSec: 5, turnSec: 30, allowPass: false }, { timing: { roulette: 5, reveal: 20 } });
    g.players[0].hand = [{ id: 1, r: 0, s: 'BJ' }, { id: 2, r: 13, s: 'H' }];
    g.players[1].hand = [{ id: 3, r: 4, s: 'C' }];
    g.players[2].hand = [{ id: 4, r: 5, s: 'D' }];
    g.startTurn(0, true);
    assert.strictEqual(g.play(0, [1, 2], 13).ok, true);
    assert.strictEqual(g.doChallenge(1).ok, true);
    assert.strictEqual(g.reveal.truthful, true);
    await sleep(40);
    assert.strictEqual(g.phase, 'ended');
    assert.strictEqual(g.winner, 0);
    g.destroy();
  }

  // 测试 D：最后一手假牌被翻 -> 抓包成功，不能获胜，拿回所有牌
  {
    const g = new Game(players, { decks: 2, challengeSec: 5, turnSec: 30, allowPass: false }, { timing: { roulette: 5, reveal: 20 } });
    g.players[0].hand = [{ id: 1, r: 4, s: 'H' }];
    g.players[1].hand = [{ id: 2, r: 4, s: 'C' }];
    g.players[2].hand = [{ id: 3, r: 5, s: 'D' }];
    g.startTurn(0, true);
    assert.strictEqual(g.play(0, [1], 13).ok, true);
    assert.strictEqual(g.doChallenge(2).ok, true);
    assert.strictEqual(g.reveal.truthful, false);
    await sleep(40);
    assert.strictEqual(g.phase, 'turn');
    assert.strictEqual(g.winner, -1);
    assert.strictEqual(g.turn, 2);
    assert.strictEqual(g.players[0].hand.length, 1);
    g.destroy();
  }

  // 测试 E：默认允许后续玩家选择不出，全员不出则牌堆作废由最后出牌人出新牌（先手不可不出）
  {
    const g = new Game(players, {}, { timing: { roulette: 5, reveal: 20 } });
    assert.strictEqual(g.settings.allowPass, true);
    g.players[0].hand = [{ id: 1, r: 6, s: 'S' }, { id: 2, r: 7, s: 'H' }];
    g.players[1].hand = [{ id: 3, r: 8, s: 'C' }];
    g.players[2].hand = [{ id: 4, r: 9, s: 'D' }];
    g.startTurn(0, true);
    assert.strictEqual(g.canPass(0), false);
    assert(g.pass(0).error);
    assert.strictEqual(g.play(0, [1], 6).ok, true);
    assert.strictEqual(g.decline(1).ok, true);
    assert.strictEqual(g.decline(2).ok, true);
    assert.strictEqual(g.phase, 'turn');
    assert.strictEqual(g.turn, 1);
    assert.strictEqual(g.canPass(1), true);
    assert.strictEqual(g.pass(1).ok, true);
    assert.strictEqual(g.turn, 2);
    assert.strictEqual(g.pass(2).ok, true);
    // 全员不出 -> 牌堆 1 张作废，回到 0 号出新牌
    assert.strictEqual(g.discarded, 1);
    assert.strictEqual(g.pileCount(), 0);
    assert.strictEqual(g.turn, 0);
    assert.strictEqual(g.currentRank, null);
    g.destroy();
  }

  // 测试 F：语音跟牌 vs 自动播报随机 1~K，判定始终按本轮先手点数（例如 4）
  {
    const g = new Game(players, {}, { timing: { roulette: 5, reveal: 20 } });
    g.players[0].hand = [{ id: 1, r: 4, s: 'S' }, { id: 2, r: 9, s: 'H' }];
    g.players[1].hand = [{ id: 3, r: 4, s: 'H' }, { id: 4, r: 0, s: 'RJ' }, { id: 5, r: 8, s: 'C' }, { id: 8, r: 6, s: 'D' }];
    g.players[2].hand = [{ id: 6, r: 4, s: 'D' }, { id: 7, r: 2, s: 'S' }];
    g.startTurn(0, true);

    // 0 号先手出 1 张 4 -> 定本轮打 4
    assert.strictEqual(g.play(0, [1], 4, false, { inVoice: false }).ok, true);
    assert.strictEqual(g.lastPlay.claim, 4);
    assert.strictEqual(g.lastPlay.spokenRank, 4);
    g.decline(1); g.decline(2);

    // 1 号未开语音（自动播报）出 2 张真 4（含王）-> spokenRank 在 1..13 之间，按 4 判定仍为真牌！
    assert.strictEqual(g.play(1, [3, 4], null, false, { inVoice: false }).ok, true);
    assert.strictEqual(g.lastPlay.claim, 4);
    assert.strictEqual(g.lastPlay.byVoice, false);
    assert(g.lastPlay.spokenRank >= 1 && g.lastPlay.spokenRank <= 13);
    assert.strictEqual(g.doChallenge(2).ok, true);
    assert.strictEqual(g.reveal.truthful, true); // 即使播报随机到了别的数，按 4 判定依然为真！
    await sleep(40);

    // 1 号继续先手出 1 张 4 定打 4，2 号开语音跟牌 -> spokenRank 为 null（自己语音喊），按 4 判定
    assert.strictEqual(g.play(1, [5], 4, false, { inVoice: true }).ok, true);
    g.decline(0); g.decline(2);
    assert.strictEqual(g.play(2, [6], null, false, { inVoice: true }).ok, true);
    assert.strictEqual(g.lastPlay.claim, 4);
    assert.strictEqual(g.lastPlay.byVoice, true);
    assert.strictEqual(g.lastPlay.spokenRank, null);
    g.destroy();
  }

  console.log('精准规则测试通过 ✅');
}

// =========================================================== 2. 服务端 + Socket.IO 端到端测试
async function testServer() {
  const port = 34567;
  const httpsPort = 34568;
  process.env.PORT = String(port);
  process.env.HTTPS_PORT = String(httpsPort);
  require('../server/server');
  await sleep(400);

  // HTTP 静态页与 API 检查
  const html = await new Promise((resolve, reject) => {
    http.get(`http://127.0.0.1:${port}/`, (res) => {
      assert.strictEqual(res.statusCode, 200);
      let data = '';
      res.on('data', (c) => (data += c));
      res.on('end', () => resolve(data));
    }).on('error', reject);
  });
  assert(html.includes('唬牌'));

  const connect = (name, avatar) => new Promise((resolve, reject) => {
    const s = Client(`http://127.0.0.1:${port}`, { transports: ['websocket'] });
    const ctx = { socket: s, state: null, events: [], voicePeers: null, voiceSignals: [] };
    s.on('state', (st) => (ctx.state = st));
    s.on('gameEvent', (e) => ctx.events.push(e));
    s.on('voicePeers', (d) => (ctx.voicePeers = d));
    s.on('voiceSignal', (d) => ctx.voiceSignals.push(d));
    s.on('connect', () => {
      s.emit('hello', { name, avatar }, (r) => {
        ctx.token = r.token;
        resolve(ctx);
      });
    });
    s.on('connect_error', reject);
  });
  const emit = (c, ev, data) => new Promise((resolve) => c.socket.emit(ev, data, resolve));

  const c1 = await connect('房主', '🦊');
  const c2 = await connect('玩家二', '😎');
  const c3 = await connect('玩家三', '🐼');

  // 建房 & 加入
  const cr = await emit(c1, 'createRoom', { name: '房主', avatar: '🦊' });
  assert(cr.ok && /^\d{4}$/.test(cr.code));
  assert((await emit(c2, 'joinRoom', { code: cr.code, name: '玩家二', avatar: '😎' })).ok);
  assert((await emit(c3, 'joinRoom', { code: cr.code, name: '玩家三', avatar: '🐼' })).ok);
  assert((await emit(c1, 'updateSettings', { challengeSec: 5, turnSec: 15, allowPass: false })).ok);
  await sleep(100);
  assert.strictEqual(c1.state.room.members.length, 3);

  // 语音信令测试
  c1.socket.emit('voiceJoin');
  await sleep(60);
  c2.socket.emit('voiceJoin');
  await sleep(80);
  assert.strictEqual(c2.voicePeers.peers.length, 1);
  assert.strictEqual(c2.voicePeers.peers[0], c1.state.you);
  c2.socket.emit('voiceSignal', { to: c1.state.you, data: { sdp: { type: 'offer', sdp: 'fake' } } });
  await sleep(60);
  assert.strictEqual(c1.voiceSignals.length, 1);
  assert.strictEqual(c1.voiceSignals[0].data.sdp.type, 'offer');
  c1.socket.emit('voiceMute', { muted: true });
  c1.socket.emit('voiceLeave');
  c2.socket.emit('voiceLeave');
  await sleep(60);

  // 开始游戏
  assert((await emit(c1, 'startGame', {})).ok);
  await sleep(100);
  assert.strictEqual(c1.state.game.phase, 'roulette');
  const totalCards = c1.state.game.players.reduce((s, p) => s + p.count, 0);
  assert.strictEqual(totalCards, 108);

  // 等待轮盘结束进入出牌阶段
  const clients = [c1, c2, c3];
  for (let i = 0; i < 70; i++) {
    if (c1.state.game.phase === 'turn') break;
    await sleep(100);
  }
  assert.strictEqual(c1.state.game.phase, 'turn');

  // 找到当前出牌人，出一张牌
  const curIdx = c1.state.game.turn;
  const actor = clients.find((c) => c.state.game.me === curIdx);
  const others = clients.filter((c) => c !== actor);
  const firstCard = actor.state.game.hand[0];
  const claimRank = firstCard.r === 0 ? 3 : firstCard.r;
  assert((await emit(actor, 'play', { cards: [firstCard.id], claim: claimRank })).ok);
  await sleep(80);
  assert.strictEqual(c1.state.game.phase, 'challenge');

  // 其他人翻牌（已知出的是真牌）
  assert((await emit(others[0], 'challenge', {})).ok);
  await sleep(80);
  assert.strictEqual(c1.state.game.phase, 'reveal');
  assert.strictEqual(c1.state.game.reveal.truthful, true);
  assert.strictEqual(c1.state.game.reveal.taker, others[0].state.game.me);

  // 主动退出对局并创建新房间（验证无 token 冲突）
  assert((await emit(others[1], 'leaveRoom', {})).ok);
  const cr2 = await emit(others[1], 'createRoom', { name: '新房主', avatar: '🐱' });
  assert(cr2.ok && cr2.code !== cr.code);

  clients.forEach((c) => c.socket.close());
  console.log('服务端 & 语音信令 E2E 测试通过 ✅');
}

(async () => {
  await testRules();
  await testServer();
  process.exit(0);
})().catch((e) => {
  console.error('E2E 失败:', e);
  process.exit(1);
});
