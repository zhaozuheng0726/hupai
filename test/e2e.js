'use strict';
const assert = require('assert');
const http = require('http');
const { Game } = require('../server/game/engine');
const { io: Client } = require('socket.io-client');

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

// =========================================================== 1. 精准规则测试
async function testRules() {
  const players = [
    { id: 'p0', name: '甲', avatar: '😀', isBot: false },
    { id: 'p1', name: '乙', avatar: '😎', isBot: true, tier: 'shark' },
    { id: 'p2', name: '丙', avatar: '🦊', isBot: true, tier: 'rookie' },
  ];

  // 测试 A：王当赖子 -> 翻牌判真 -> 翻牌人收牌，被翻牌人继续先出
  {
    const g = new Game(players, { decks: 2, challengeSec: 5, turnSec: 30, allowPass: false }, { timing: { roulette: 5, reveal: 20 } });
    g.players[0].hand = [{ id: 1, r: 3, s: 'S' }, { id: 2, r: 0, s: 'RJ' }, { id: 3, r: 7, s: 'H' }];
    g.players[1].hand = [{ id: 4, r: 5, s: 'C' }, { id: 5, r: 9, s: 'D' }];
    g.players[2].hand = [{ id: 6, r: 10, s: 'S' }];
    g.startTurn(0, true);

    // 验证 hideAi 默认开启：对局中视图隐藏 AI 身份与档次
    const viewDuring = g.getView(0);
    assert.strictEqual(viewDuring.players[1].isBot, false);
    assert.strictEqual(viewDuring.players[1].tier, null);

    assert.strictEqual(g.play(0, [1, 2], 3).ok, true);
    assert.strictEqual(g.phase, 'challenge');
    assert.strictEqual(g.currentRank, 3);
    // 两人同时点翻牌：第一个生效，第二个平滑返回 ok 而不报异常
    const [r1, r2] = [g.doChallenge(1), g.doChallenge(2)];
    assert.strictEqual(r1.ok, true);
    assert.strictEqual(r2.ok, true);
    assert.strictEqual(r2.alreadyChallenged, true);
    assert.strictEqual(g.phase, 'reveal');
    assert.strictEqual(g.reveal.truthful, true);
    assert.strictEqual(g.reveal.taker, 1);
    assert.strictEqual(g.players[1].hand.length, 4);
    await sleep(40);
    assert.strictEqual(g.phase, 'turn');
    assert.strictEqual(g.turn, 0);
    assert.strictEqual(g.currentRank, null);
    g.destroy();
  }

  // 测试 B：无人翻牌 -> 下家锁点数；混牌被翻 -> 被翻牌人收走桌牌
  {
    const g = new Game(players, { decks: 2, challengeSec: 5, turnSec: 30, allowPass: false }, { timing: { roulette: 5, reveal: 20 } });
    g.players[0].hand = [{ id: 1, r: 3, s: 'S' }, { id: 2, r: 8, s: 'H' }];
    g.players[1].hand = [{ id: 3, r: 3, s: 'D' }, { id: 4, r: 9, s: 'C' }, { id: 5, r: 10, s: 'S' }];
    g.players[2].hand = [{ id: 6, r: 2, s: 'S' }];
    g.startTurn(0, true);

    assert.strictEqual(g.play(0, [1], 3).ok, true);
    assert.strictEqual(g.decline(1).ok, true);
    assert.strictEqual(g.decline(2).ok, true);
    assert.strictEqual(g.phase, 'turn');
    assert.strictEqual(g.turn, 1);
    assert.strictEqual(g.currentRank, 3);

    assert.strictEqual(g.play(1, [3, 4], 9).ok, true);
    assert.strictEqual(g.lastPlay.claim, 3);
    assert.strictEqual(g.pileCount(), 3);

    assert.strictEqual(g.doChallenge(2).ok, true);
    assert.strictEqual(g.reveal.truthful, false);
    assert.strictEqual(g.reveal.taker, 1);
    assert.strictEqual(g.players[1].hand.length, 4);
    await sleep(40);
    assert.strictEqual(g.phase, 'turn');
    assert.strictEqual(g.turn, 2);
    assert.strictEqual(g.currentRank, null);
    g.destroy();
  }

  // 测试 C：最后一手真牌被翻 -> 直接获胜，且结算视图揭晓 AI 身份与档次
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
    const viewEnd = g.getView(0);
    assert.strictEqual(viewEnd.final[1].isBot, true);
    assert.strictEqual(viewEnd.final[1].tier, 'shark');
    g.destroy();
  }

  // 测试 D：最后一手假牌被翻 -> 不能获胜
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

  // 测试 E：默认允许后续不出，全员不出牌堆作废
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
    g.decline(1); g.decline(2);
    assert.strictEqual(g.pass(1).ok, true);
    assert.strictEqual(g.pass(2).ok, true);
    assert.strictEqual(g.discarded, 1);
    assert.strictEqual(g.pileCount(), 0);
    assert.strictEqual(g.turn, 0);
    assert.strictEqual(g.currentRank, null);
    g.destroy();
  }

  // 测试 F：语音跟牌 vs 自动播报随机 1~K，判定始终按本轮先手点数
  {
    const g = new Game(players, {}, { timing: { roulette: 5, reveal: 20 } });
    g.players[0].hand = [{ id: 1, r: 4, s: 'S' }, { id: 2, r: 9, s: 'H' }];
    g.players[1].hand = [{ id: 3, r: 4, s: 'H' }, { id: 4, r: 0, s: 'RJ' }, { id: 5, r: 8, s: 'C' }, { id: 8, r: 6, s: 'D' }];
    g.players[2].hand = [{ id: 6, r: 4, s: 'D' }, { id: 7, r: 2, s: 'S' }];
    g.players[1].isBot = false;
    g.players[2].isBot = false;
    g.startTurn(0, true);

    assert.strictEqual(g.play(0, [1], 4, false, { inVoice: false }).ok, true);
    assert.strictEqual(g.lastPlay.claim, 4);
    assert.strictEqual(g.lastPlay.spokenRank, 4);
    g.decline(1); g.decline(2);

    assert.strictEqual(g.play(1, [3, 4], null, false, { inVoice: false }).ok, true);
    assert.strictEqual(g.lastPlay.claim, 4);
    assert.strictEqual(g.lastPlay.byVoice, false);
    assert(g.lastPlay.spokenRank >= 1 && g.lastPlay.spokenRank <= 13);
    assert.strictEqual(g.doChallenge(2).ok, true);
    assert.strictEqual(g.reveal.truthful, true);
    await sleep(40);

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

// =========================================================== 2. 服务端 + TTS + AI + Socket.IO 端到端测试
async function testServer() {
  const port = 34567;
  const httpsPort = 34568;
  process.env.PORT = String(port);
  process.env.HTTPS_PORT = String(httpsPort);
  process.env.MATCH_WAIT_MS = '120';
  require('../server/server');
  await sleep(400);

  // HTTP 静态页 & /api/tts 检查
  const html = await new Promise((resolve, reject) => {
    http.get(`http://127.0.0.1:${port}/`, (res) => {
      assert.strictEqual(res.statusCode, 200);
      let data = '';
      res.on('data', (c) => (data += c));
      res.on('end', () => resolve(data));
    }).on('error', reject);
  });
  assert(html.includes('audio.js') && html.includes('hand.js') && html.includes('fx.js'));

  const ttsRes = await new Promise((resolve, reject) => {
    const q = encodeURIComponent('三个4');
    http.get(`http://127.0.0.1:${port}/api/tts?text=${q}&voice=zh-CN-YunxiNeural`, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, bytes: Buffer.concat(chunks).length }));
    }).on('error', reject);
  });
  assert(ttsRes.status === 200 || ttsRes.status === 204);
  console.log(`/api/tts 检查通过 (status=${ttsRes.status}, bytes=${ttsRes.bytes}) ✅`);

  const connect = (name, avatar) => new Promise((resolve, reject) => {
    const s = Client(`http://127.0.0.1:${port}`, { transports: ['websocket'] });
    const ctx = { socket: s, state: null, events: [], voicePeers: null, voiceSignals: [] };
    s.on('state', (st) => (ctx.state = st));
    s.on('gameEvent', (e) => ctx.events.push(e));
    s.on('voicePeers', (d) => (ctx.voicePeers = d));
    s.on('voiceSignal', (d) => ctx.voiceSignals.push(d));
    s.on('connect', () => {
      s.emit('hello', { name, avatar }, (r) => { ctx.token = r.token; resolve(ctx); });
    });
    s.on('connect_error', reject);
  });
  const emit = (c, ev, data) => new Promise((resolve) => c.socket.emit(ev, data, resolve));

  const c1 = await connect('房主', '🦊');
  const c2 = await connect('玩家二', '😎');

  // 建房 + 好友加入 + 添加 1 名拟人 AI + 切换档次
  const cr = await emit(c1, 'createRoom', { name: '房主', avatar: '🦊' });
  assert(cr.ok && /^\d{4}$/.test(cr.code));
  assert((await emit(c2, 'joinRoom', { code: cr.code, name: '玩家二', avatar: '😎' })).ok);
  assert((await emit(c1, 'addBot', { tier: 'shark' })).ok);
  await sleep(100);
  assert.strictEqual(c1.state.room.members.length, 3);
  const botMember = c1.state.room.members.find((m) => m.isBot);
  assert(botMember && botMember.tier === 'shark');
  // 房主可以切换 AI 档次
  assert((await emit(c1, 'setBotTier', { pid: botMember.pid, tier: 'rookie' })).ok);
  await sleep(60);
  // 非房主玩家在 hideAi=true 下看不到 AI 标记（真假难辨！）
  const botSeenByGuest = c2.state.room.members.find((m) => m.pid === botMember.pid);
  assert.strictEqual(botSeenByGuest.isBot, false);
  assert.strictEqual(botSeenByGuest.tier, null);

  // 语音信令测试
  c1.socket.emit('voiceJoin');
  await sleep(60);
  c2.socket.emit('voiceJoin');
  await sleep(80);
  assert.strictEqual(c2.voicePeers.peers.length, 1);
  c2.socket.emit('voiceSignal', { to: c1.state.you, data: { sdp: { type: 'offer', sdp: 'fake' } } });
  await sleep(60);
  assert.strictEqual(c1.voiceSignals.length, 1);
  c1.socket.emit('voiceLeave');
  c2.socket.emit('voiceLeave');
  await sleep(60);

  // 开始游戏
  assert((await emit(c1, 'startGame', {})).ok);
  await sleep(100);
  assert.strictEqual(c1.state.game.phase, 'roulette');
  const totalCards = c1.state.game.players.reduce((s, p) => s + p.count, 0);
  assert.strictEqual(totalCards, 108);
  // 局内所有玩家（含房主）视图都隐藏 AI 标记
  assert(c1.state.game.players.every((p) => p.isBot === false));

  // 等待轮盘结束进入出牌阶段
  for (let i = 0; i < 70; i++) {
    if (c1.state.game.phase === 'turn' || c1.state.game.phase === 'challenge') break;
    await sleep(100);
  }
  assert(c1.state.game.phase === 'turn' || c1.state.game.phase === 'challenge');

  // 主动退出并新建房间验证无冲突
  assert((await emit(c2, 'leaveRoom', {})).ok);
  const cr2 = await emit(c2, 'createRoom', { name: '新房主', avatar: '🐱' });
  assert(cr2.ok && cr2.code !== cr.code);

  // 快速匹配测试：1) 取消匹配；2) 两个真人同时快速匹配 -> 合入同一局并自动补 AI 直接开局
  const m1 = await connect('匹配甲', '😀');
  const m2 = await connect('匹配乙', '🐱');
  assert((await emit(m1, 'quickMatch', { name: '匹配甲', avatar: '😀', targetSize: 4 })).ok);
  assert((await emit(m1, 'cancelMatch', {})).ok);
  await sleep(60);
  assert.strictEqual(m1.state, null);

  assert((await emit(m1, 'quickMatch', { name: '匹配甲', avatar: '😀', targetSize: 4 })).ok);
  assert((await emit(m2, 'quickMatch', { name: '匹配乙', avatar: '🐱', targetSize: 4 })).ok);
  for (let i = 0; i < 40; i++) {
    if (m1.state && m1.state.game && m2.state && m2.state.game) break;
    await sleep(60);
  }
  assert(m1.state && m1.state.game && m2.state && m2.state.game, '快速匹配未按期开局');
  assert.strictEqual(m1.state.room.code, m2.state.room.code, '两名同时匹配的真人应分到同一桌');
  assert.strictEqual(m1.state.game.players.length, 4);
  assert.strictEqual(m1.state.game.phase, 'roulette');
  assert(m1.state.game.players.every((p) => p.isBot === false), '快速匹配对局默认隐藏 AI 身份');

  m1.socket.close();
  m2.socket.close();
  c1.socket.close();
  c2.socket.close();
  console.log('服务端 & 拟人 AI & 快速匹配 & 语音信令 E2E 测试通过 ✅');
}

(async () => {
  await testRules();
  await testServer();
  process.exit(0);
})().catch((e) => {
  console.error('E2E 失败:', e);
  process.exit(1);
});
