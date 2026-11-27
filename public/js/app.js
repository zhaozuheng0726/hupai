/* 唬牌 · 客户端主逻辑 */
(function () {
  'use strict';
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const RL = (r) => Cards.rankLabel(r);

  const AVATARS = ['😀', '😎', '🤠', '🥸', '😈', '👻', '🤡', '🤓', '🐶', '🐱', '🐼', '🦊', '🐯', '🐸', '🐵', '🐧'];
  const EMOJIS = ['😂', '🤔', '😱', '🤥', '😏', '👏', '🙏', '💢'];
  const PHRASES = ['你在唬我吧？', '我发誓是真的！', '翻他！', '快点出啦～', '这把稳了', '手下留情🙏'];
  const WHEEL_COLORS = ['#e5484d', '#f2a93b', '#31c878', '#4c7dff', '#a855f7'];

  const S = {
    token: localStorage.getItem('hupai_token'),
    name: localStorage.getItem('hupai_name') || '',
    avatar: localStorage.getItem('hupai_avatar') || AVATARS[Math.floor(Math.random() * AVATARS.length)],
    room: null,
    you: null,
    game: null,
    offset: 0,
    config: {},
    selected: new Set(),
    claim: null,
    claimManual: false,
    lastHandIds: null,
    newIds: new Set(),
    speaking: new Set(),
    meSpeaking: false,
    logOpen: window.innerWidth > 1100,
    chat: [],
    seatsKey: '',
    rouletteKey: null,
    revealKey: null,
    resultKey: null,
    pileHold: null, // {count, until}
    lastTick: -1,
    screen: '',
    askedVoiceRoom: null,
  };

  const socket = io({ transports: ['websocket', 'polling'] });
  const voice = new Voice();
  voice.bind(socket);

  // =========================================================== 工具
  function toast(text, type) {
    const el = document.createElement('div');
    el.className = 'toast' + (type === 'err' ? ' err' : '');
    el.innerHTML = text;
    $('#toasts').appendChild(el);
    setTimeout(() => { el.style.transition = 'opacity .3s'; el.style.opacity = '0'; }, 2600);
    setTimeout(() => el.remove(), 3000);
  }
  function bigFx(text, red) {
    const el = document.createElement('div');
    el.className = 'big-fx' + (red ? ' red' : '');
    el.textContent = text;
    document.body.appendChild(el);
    setTimeout(() => el.remove(), 1400);
  }
  const now = () => Date.now() + S.offset;
  const cssPx = (name) => parseFloat(getComputedStyle(document.documentElement).getPropertyValue(name)) || 0;
  function emit(ev, data) {
    return new Promise((resolve) => socket.emit(ev, data, (r) => {
      if (r && r.error) toast(r.error, 'err');
      resolve(r || {});
    }));
  }
  function memberOf(pid) { return S.room ? S.room.members.find((m) => m.pid === pid) : null; }
  function isHost() { return S.room && S.room.hostPid === S.you; }
  function showOverlay(id, on) { $('#' + id).classList.toggle('hidden', !on); }
  async function copyText(t) {
    try { await navigator.clipboard.writeText(t); return true; } catch (e) {
      const ta = document.createElement('textarea');
      ta.value = t; document.body.appendChild(ta); ta.select();
      let ok = false; try { ok = document.execCommand('copy'); } catch (e2) { /* ignore */ }
      ta.remove(); return ok;
    }
  }

  // =========================================================== 连接
  socket.on('connect', () => {
    socket.emit('hello', { token: S.token, name: S.name, avatar: S.avatar }, (r) => {
      if (r && r.token) { S.token = r.token; localStorage.setItem('hupai_token', r.token); }
      if (!r.room) { S.room = null; S.game = null; render(); }
    });
  });
  socket.on('disconnect', () => {
    toast('⚠️ 与服务器断开，正在重连…', 'err');
    voice.reset();
  });
  socket.on('config', (c) => { S.config = c; voice.iceServers = c.iceServers || []; });
  socket.on('kicked', (msg) => { toast(msg, 'err'); voice.leave(); S.room = null; S.game = null; render(); });
  socket.on('toast', (d) => { toast(esc(d.text)); Sound.play('join'); });

  socket.on('state', (d) => {
    const prevGame = S.game;
    S.room = d.room;
    S.you = d.you;
    S.game = d.game || null;
    if (S.game) S.offset = S.game.now - Date.now();
    if (!S.game) {
      S.lastHandIds = null;
      S.selected.clear();
      S.claim = null;
      S.claimManual = false;
      S.newIds.clear();
      S.chat = S.chat.slice(-20);
    } else if (!prevGame || (prevGame.phase === 'ended' && S.game.phase === 'roulette')) {
      S.lastHandIds = null;
      S.selected.clear();
      S.claim = null;
      S.claimManual = false;
      S.newIds.clear();
    }
    render();
  });

  socket.on('gameEvent', onGameEvent);
  socket.on('emote', ({ pid, text, kind }) => {
    const m = memberOf(pid);
    showBubbleByPid(pid, esc(text), kind === 'emoji' ? 'big' : '', 2600);
    if (m) S.chat.push({ t: now(), kind: 'chat', text: `<span class="who">${esc(m.avatar)} ${esc(m.name)}</span>：${esc(text)}` });
    if (kind === 'emoji') {
      Sound.play('pop');
    } else {
      const pi = S.game ? S.game.players.findIndex((p) => p.id === pid) : (S.room ? S.room.members.findIndex((x) => x.pid === pid) : 0);
      Sound.announcePhrase(text, pi >= 0 ? pi : 0, m ? m.avatar : null);
    }
    renderLog(true);
  });
  socket.on('speaking', ({ pid, on }) => {
    if (on) S.speaking.add(pid); else S.speaking.delete(pid);
    updateSpeaking();
  });
  voice.onSpeaking = (on) => { S.meSpeaking = on; updateSpeaking(); };
  voice.onChange = () => {
    Sound.setVoiceDuck(voice.active);
    updateVoiceButtons();
    if (S.screen === 'game' && S.game) renderActionBar();
  };

  // =========================================================== 渲染总入口
  function setScreen(name) {
    if (S.screen === name) return;
    S.screen = name;
    $$('.screen').forEach((s) => s.classList.toggle('active', s.id === 'screen-' + name));
  }

  function render() {
    if (!S.room) {
      S.askedVoiceRoom = null;
      setScreen('home');
      renderHome();
      ['ov-roulette', 'ov-reveal', 'ov-result', 'ov-voice-ask'].forEach((id) => showOverlay(id, false));
      return;
    }
    const g = S.game;
    if (S.room.inGame && g && g.me >= 0) {
      setScreen('game');
      renderGame();
    } else {
      setScreen('room');
      renderRoom();
      ['ov-roulette', 'ov-reveal', 'ov-result'].forEach((id) => showOverlay(id, false));
      S.seatsKey = '';
    }
    // 首次进入房间时申请开启语音，不开启则自动使用播报模式
    if (S.askedVoiceRoom !== S.room.code) {
      S.askedVoiceRoom = S.room.code;
      if (!voice.active) showOverlay('ov-voice-ask', true);
    }
    updateVoiceButtons();
  }

  // =========================================================== 首页
  let homeInit = false;
  function renderHome() {
    if (!homeInit) {
      homeInit = true;
      $('#in-name').value = S.name;
      const grid = $('#avatar-grid');
      grid.innerHTML = AVATARS.map((a) => `<button data-a="${a}">${a}</button>`).join('');
      grid.addEventListener('click', (e) => {
        const b = e.target.closest('button');
        if (!b) return;
        S.avatar = b.dataset.a;
        localStorage.setItem('hupai_avatar', S.avatar);
        Sound.play('select');
        renderHome();
      });
      const code = new URLSearchParams(location.search).get('room');
      if (code) $('#in-code').value = code.slice(0, 4);
    }
    $$('#avatar-grid button').forEach((b) => b.classList.toggle('on', b.dataset.a === S.avatar));
  }
  function saveName() {
    const n = $('#in-name').value.trim().slice(0, 12);
    if (!n) { toast('先给自己起个名字吧', 'err'); $('#in-name').focus(); return false; }
    S.name = n;
    localStorage.setItem('hupai_name', n);
    return true;
  }
  $('#btn-create').onclick = async () => {
    if (!saveName()) return;
    await emit('createRoom', { name: S.name, avatar: S.avatar });
    Sound.play('join');
  };
  async function joinRoom() {
    if (!saveName()) return;
    const code = $('#in-code').value.trim();
    if (!/^\d{4}$/.test(code)) { toast('请输入 4 位房间号', 'err'); return; }
    const r = await emit('joinRoom', { code, name: S.name, avatar: S.avatar });
    if (r.ok) Sound.play('join');
  }
  $('#btn-join').onclick = joinRoom;
  $('#in-code').addEventListener('keydown', (e) => { if (e.key === 'Enter') joinRoom(); });
  $('#in-name').addEventListener('keydown', (e) => { if (e.key === 'Enter') { if ($('#in-code').value) joinRoom(); else $('#btn-create').click(); } });

  // =========================================================== 房间
  function renderRoom() {
    const r = S.room;
    $('#room-code').textContent = r.code;
    const host = isHost();
    const seats = [];
    for (let i = 0; i < 5; i++) {
      const m = r.members[i];
      if (m) {
        const tags = [];
        if (m.pid === r.hostPid) tags.push('<span class="tag host">房主</span>');
        if (m.isBot) tags.push('<span class="tag bot">AI</span>');
        if (!m.connected) tags.push('<span class="tag off">离线</span>');
        if (m.inVoice) tags.push(`<span class="tag voice">${m.muted ? '🔇' : '🎙️'} 语音</span>`);
        const kick = host && m.pid !== S.you ? `<button class="kick" data-kick="${m.pid}" title="移出">✕</button>` : '';
        seats.push(`<div class="r-seat ${m.pid === S.you ? 'me' : ''}" data-pid="${m.pid}">${kick}
          <div class="av">${esc(m.avatar)}</div><div class="nm">${esc(m.name)}</div><div class="tags">${tags.join('')}</div></div>`);
      } else {
        seats.push(`<div class="r-seat empty ${host ? 'can-add' : ''}" ${host ? 'data-addbot="1"' : ''}>
          <div class="plus">＋</div><div class="small">${host ? '添加 AI 机器人' : '等待加入'}</div></div>`);
      }
    }
    $('#room-seats').innerHTML = seats.join('');
    $$('#room-seats [data-kick]').forEach((b) => (b.onclick = (e) => { e.stopPropagation(); emit('kick', { pid: b.dataset.kick }); }));
    $$('#room-seats [data-addbot]').forEach((b) => (b.onclick = () => { emit('addBot'); Sound.play('pop'); }));

    // 设置
    $$('.room-settings .seg').forEach((seg) => {
      const key = seg.dataset.key;
      seg.classList.toggle('locked', !host);
      $$('button', seg).forEach((b) => b.classList.toggle('on', String(r.settings[key]) === b.dataset.v));
    });
    $('#settings-hint').textContent = host ? '' : '（仅房主可修改）';

    const enough = r.members.length >= 3;
    $('#btn-start').classList.toggle('hidden', !host);
    $('#btn-start').disabled = !enough;
    $('#btn-start').textContent = enough ? '开 始 游 戏' : `还差 ${3 - r.members.length} 人（可加机器人）`;
    $('#room-wait').classList.toggle('hidden', host);
    $('#room-wait').textContent = S.room.inGame ? '本局游戏进行中，请等待下一局…' : '等待房主开始游戏…';
  }
  $$('.room-settings .seg').forEach((seg) => {
    seg.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b || !isHost()) return;
      let v = b.dataset.v;
      if (v === 'true' || v === 'false') v = v === 'true';
      else v = Number(v);
      emit('updateSettings', { [seg.dataset.key]: v });
    });
  });
  let confirmResolve = null;
  function askConfirm({ icon = '🚪', title = '确认操作', msg = '', okText = '确认退出', cancelText = '取消' }) {
    $('#cf-icon').textContent = icon;
    $('#cf-title').textContent = title;
    $('#cf-msg').innerHTML = msg;
    $('#cf-ok').textContent = okText;
    $('#cf-cancel').textContent = cancelText;
    showOverlay('ov-confirm', true);
    return new Promise((resolve) => {
      confirmResolve = resolve;
    });
  }
  function closeConfirm(val) {
    showOverlay('ov-confirm', false);
    if (confirmResolve) {
      const fn = confirmResolve;
      confirmResolve = null;
      fn(val);
    }
  }
  $('#cf-ok').onclick = () => closeConfirm(true);
  $('#cf-cancel').onclick = () => closeConfirm(false);

  $('#btn-start').onclick = () => emit('startGame');
  $('#btn-leave-room').onclick = async () => {
    const ok = await askConfirm({
      icon: '🚪',
      title: '离开房间？',
      msg: `确定要离开房间 <b>${esc(S.room ? S.room.code : '')}</b> 并返回首页吗？`,
      okText: '离开房间',
      cancelText: '留在这里',
    });
    if (!ok) return;
    voice.leave();
    emit('leaveRoom').then(() => { S.room = null; S.game = null; render(); });
  };
  $('#btn-invite').onclick = async () => {
    const link = inviteLink();
    const ok = await copyText(`来玩唬牌！房间号 ${S.room.code}，点击加入：${link}`);
    toast(ok ? `已复制邀请链接：<br><small>${esc(link)}</small>` : `邀请链接：${esc(link)}`);
  };
  function inviteLink() {
    const c = S.config;
    const local = ['localhost', '127.0.0.1', '::1'].includes(location.hostname);
    if (local && c.publicUrl) return `${c.publicUrl}/?room=${S.room.code}`;
    if (local && c.lan && c.lan.length) {
      return c.httpsPort ? `https://${c.lan[0]}:${c.httpsPort}/?room=${S.room.code}` : `http://${c.lan[0]}:${c.httpPort}/?room=${S.room.code}`;
    }
    return `${location.origin}/?room=${S.room.code}`;
  }

  // =========================================================== 语音（开启语音 / 关闭自动播报 二选一）
  async function joinVoice() {
    if (voice.active) return;
    if (!window.isSecureContext) {
      const port = S.config.httpsPort;
      if (port) {
        const url = `https://${location.hostname}:${port}/?room=${S.room ? S.room.code : ''}`;
        const a = $('#https-link');
        a.href = url; a.textContent = url;
        showOverlay('ov-https', true);
      } else toast('语音需要 HTTPS 或 localhost 访问，已保持自动播报模式', 'err');
      return;
    }
    try {
      await voice.join();
      toast('🎙️ 已开启语音（你出牌由自己喊，AI与未开麦玩家仍会自动播报）');
      Sound.play('join');
    } catch (e) {
      updateVoiceButtons();
      toast('未开启麦克风，已自动切换为播报模式（' + esc(e.message || e.name) + '）', 'err');
    }
  }
  async function toggleVoice() {
    if (voice.active) {
      voice.leave();
      toast('🗣️ 已关闭语音，你出牌将自动播报');
      return;
    }
    await joinVoice();
  }
  $('#btn-va-yes').onclick = async () => {
    showOverlay('ov-voice-ask', false);
    await joinVoice();
  };
  $('#btn-va-no').onclick = () => {
    showOverlay('ov-voice-ask', false);
    updateVoiceButtons();
    toast('🗣️ 已进入自动播报模式（随时可点顶栏开启语音）');
  };
  function updateVoiceButtons() {
    $$('.js-voice-toggle').forEach((b) => {
      const tb = b.classList.contains('tb-btn');
      b.classList.toggle('on', voice.active);
      b.innerHTML = voice.active
        ? (tb ? '📴<span class="lbl">关语音</span>' : '📴 关闭语音（切播报）')
        : (tb ? '🎤<span class="lbl">开语音</span>' : '🎤 开启语音');
    });
    $$('.js-voice-mute').forEach((b) => {
      const tb = b.classList.contains('tb-btn');
      b.classList.toggle('hidden', !voice.active);
      b.classList.toggle('warn', voice.muted);
      b.innerHTML = voice.muted ? (tb ? '🔇<span class="lbl">已静音</span>' : '🔇 已静音') : (tb ? '🎙️<span class="lbl">静音</span>' : '🎙️ 静音');
    });
    const inVoice = S.room ? S.room.members.filter((m) => m.inVoice) : [];
    const hint = $('#voice-hint');
    if (hint) {
      if (voice.active) {
        hint.textContent = `🎙️ 语音模式（语音中：${inVoice.map((m) => m.name).join('、')}）· 跟牌时请自己喊“几个几”`;
      } else {
        const who = inVoice.length ? `语音中：${inVoice.map((m) => m.name).join('、')} · ` : '';
        hint.textContent = `${who}🗣️ 当前为自动播报模式（跟牌将随机播报 A~K，随时可开启语音）`;
      }
    }
  }
  $$('.js-voice-toggle').forEach((b) => (b.onclick = toggleVoice));
  $$('.js-voice-mute').forEach((b) => (b.onclick = () => voice.setMuted(!voice.muted)));
  function updateSpeaking() {
    if (!S.game) return;
    S.game.players.forEach((p, i) => {
      const el = i === S.game.me ? $('#me-seat') : $(`.seat[data-pi="${i}"]`);
      if (el) el.classList.toggle('speaking', i === S.game.me ? S.meSpeaking : S.speaking.has(p.id));
    });
  }

  // =========================================================== 游戏渲染
  function seatPositions(k) {
    // 我在底部；下家在右，逆时针排布
    return {
      1: [[50, 12]],
      2: [[84, 24], [16, 24]],
      3: [[88, 46], [50, 11], [12, 46]],
      4: [[89, 54], [69, 11], [31, 11], [11, 54]],
    }[k] || [];
  }

  function renderGame() {
    const g = S.game;
    $('#tb-room').textContent = `房间 ${S.room.code}`;
    $('#tb-round').textContent = `第 ${Math.max(1, g.round)} 轮`;
    $('#btn-auto').classList.toggle('on', g.players[g.me].autopilot);
    $('#btn-bgm').classList.toggle('on', Sound.bgmEnabled);
    $('#btn-bgm').innerHTML = Sound.bgmEnabled ? '🎵<span class="lbl">音乐</span>' : '🔇<span class="lbl">关乐</span>';
    $('#btn-sound').innerHTML = Sound.enabled ? '🔊<span class="lbl">音效</span>' : '🔈<span class="lbl">静音</span>';
    $('#log-panel').classList.toggle('closed', !S.logOpen);
    Sound.ensureBgm();

    renderSeats();
    renderCenter();
    renderMe();
    renderHand();
    renderActionBar();
    renderLog();
    renderEmotes();
    updateSpeaking();

    // 轮盘
    if (g.phase === 'roulette' && g.roulette && S.rouletteKey !== g.roulette.at) {
      S.rouletteKey = g.roulette.at;
      spinRoulette(g.roulette);
    } else if (g.phase !== 'roulette') {
      showOverlay('ov-roulette', false);
    }
    // 翻牌
    if (g.phase === 'reveal' && g.reveal && S.revealKey !== g.reveal.at) {
      S.revealKey = g.reveal.at;
      showReveal(g.reveal);
    } else if (g.phase !== 'reveal') {
      hideReveal();
    }
    // 结算
    if (g.phase === 'ended') {
      const key = S.room.code + ':' + g.round + ':' + g.winner + ':' + (g.log.length && g.log[g.log.length - 1].t);
      if (S.resultKey !== key) { S.resultKey = key; showResult(); } else renderResultActions();
    } else {
      showOverlay('ov-result', false);
      S.resultKey = null;
    }
  }

  // ---- 座位
  function renderSeats() {
    const g = S.game;
    const n = g.players.length;
    const key = g.players.map((p) => p.id).join(',') + '|' + g.me;
    const wrap = $('#seats');
    if (S.seatsKey !== key) {
      S.seatsKey = key;
      const pos = seatPositions(n - 1);
      let html = '';
      for (let j = 1; j < n; j++) {
        const pi = (g.me + j) % n;
        const [x, y] = pos[j - 1];
        const cls = ['seat'];
        if (y <= 26) cls.push('seat-top');
        if (x <= 18) cls.push('seat-left');
        else if (x >= 82) cls.push('seat-right');
        html += `<div class="${cls.join(' ')}" data-pi="${pi}" style="left:${x}%;top:${y}%">
          <div class="avatar-wrap"><div class="ring"></div><div class="avatar"></div><span class="mic-badge hidden"></span><span class="badge-tag hidden"></span></div>
          <div class="nm"></div>
          <div class="cnt"><div class="mini-fan"><div class="card back mini"></div><div class="card back mini"></div><div class="card back mini"></div></div><span class="cnt-num"></span></div>
          <div class="st"></div>
          <div class="bubble"></div>
        </div>`;
      }
      wrap.innerHTML = html;
    }
    for (const el of $$('.seat', wrap)) {
      const pi = Number(el.dataset.pi);
      const p = g.players[pi];
      const m = memberOf(p.id);
      $('.avatar', el).textContent = p.avatar;
      $('.nm', el).textContent = p.name;
      const cnt = $('.cnt-num', el);
      cnt.textContent = p.count;
      cnt.classList.toggle('low', p.count <= 3);
      const tag = $('.badge-tag', el);
      const tagText = !p.connected ? '离线' : p.autopilot ? '托管' : p.isBot ? 'AI' : '';
      tag.textContent = tagText;
      tag.className = 'badge-tag' + (!p.connected ? ' off' : p.autopilot ? ' auto' : '') + (tagText ? '' : ' hidden');
      const mic = $('.mic-badge', el);
      mic.classList.toggle('hidden', !(m && m.inVoice));
      mic.textContent = m && m.muted ? '🔇' : '🎙️';
      el.classList.toggle('offline', !p.connected);
      el.classList.toggle('active', isActive(pi));
      const st = $('.st', el);
      const s = seatStatus(pi);
      st.textContent = s.text;
      st.className = 'st ' + (s.cls || '');
    }
  }
  function isActive(pi) {
    const g = S.game;
    if (g.phase === 'turn') return g.turn === pi;
    if (g.phase === 'challenge') return g.lastPlay && pi !== g.lastPlay.pi && !g.players[pi].declined;
    return false;
  }
  function seatStatus(pi) {
    const g = S.game;
    if (g.phase === 'turn' && g.turn === pi) return { text: g.currentRank == null ? '出新牌中…' : '出牌中…', cls: 'think' };
    if (g.phase === 'challenge' && g.lastPlay) {
      if (pi === g.lastPlay.pi) return { text: '😐 等待审判', cls: '' };
      if (g.players[pi].declined) return { text: '不翻 ✋', cls: 'yes' };
      return { text: '考虑中…', cls: 'think' };
    }
    if (g.phase === 'ended' && g.winner === pi) return { text: '🏆 胜利', cls: 'yes' };
    return { text: '' };
  }

  // ---- 中央
  function renderCenter() {
    const g = S.game;
    const plate = $('#claim-plate');
    let plateHtml;
    if (g.currentRank != null && g.phase !== 'reveal') {
      plateHtml = `<div class="lbl">本轮打</div><div class="claim-rank" data-r="${g.currentRank}">${RL(g.currentRank)}</div>`;
    } else if (g.phase === 'roulette') {
      plateHtml = `<div class="waiting">🎯 轮盘转动中</div>`;
    } else if (g.phase === 'ended') {
      plateHtml = `<div class="waiting">🏁 对局结束</div>`;
    } else {
      plateHtml = `<div class="waiting">等待出新牌…</div>`;
    }
    if (plate.dataset.html !== plateHtml) { plate.innerHTML = plateHtml; plate.dataset.html = plateHtml; }
    renderPile();
    const info = $('#pile-info');
    const decks = g.settings.decks || 2;
    const limit = decks * 6;
    if (g.pileCount || g.currentRank != null) {
      const claimed = g.pileCount;
      let h = `牌堆 <b>${g.pileCount}</b> 张`;
      if (g.currentRank != null) h += ` · 本轮已声称 <b>${claimed}</b> 张「${RL(g.currentRank)}」`;
      if (g.currentRank != null && claimed > limit) h += `<span class="warn">⚠️ 超过理论上限 ${limit} 张，肯定有人在唬！</span>`;
      info.innerHTML = h;
      info.classList.remove('hidden');
    } else {
      info.innerHTML = g.discarded ? `已作废 ${g.discarded} 张` : '桌面空空如也';
    }
    const last = g.log[g.log.length - 1];
    $('#ticker').textContent = last ? last.text : '';
  }
  function renderPile() {
    const g = S.game;
    const pile = $('#pile');
    let count = g.pileCount;
    if (S.pileHold && now() < S.pileHold.until) count = S.pileHold.count;
    const show = Math.min(count, 26);
    const cur = pile.children.length;
    for (let i = cur; i < show; i++) {
      const el = Cards.backEl();
      const rnd = Cards.seeded(i + 1);
      const rnd2 = Cards.seeded(i + 101);
      const cw = cssPx('--cw');
      const ch = cssPx('--ch');
      el.style.transform = `translate(calc(-50% + ${(rnd - 0.5) * cw * 0.7}px), calc(-50% + ${(rnd2 - 0.5) * ch * 0.25}px)) rotate(${(rnd - 0.5) * 70}deg)`;
      el.style.zIndex = i;
      pile.appendChild(el);
    }
    while (pile.children.length > show) pile.lastChild.remove();
    // 高亮最后一手
    const lastCnt = g.lastPlay && g.phase !== 'reveal' ? Math.min(g.lastPlay.count, show) : 0;
    [...pile.children].forEach((el, i) => el.classList.toggle('last', i >= show - lastCnt));
  }

  // ---- 我
  function renderMe() {
    const g = S.game;
    const p = g.players[g.me];
    const el = $('#me-seat');
    if (!el.dataset.init) {
      el.dataset.init = 1;
      el.innerHTML = `<div class="avatar-wrap"><div class="ring"></div><div class="avatar"></div><span class="mic-badge hidden"></span></div>
        <div class="me-info"><div class="me-name"></div><div class="me-cnt"></div></div><div class="bubble"></div>`;
    }
    $('.avatar', el).textContent = p.avatar;
    $('.me-name', el).textContent = p.name + (p.autopilot ? '（托管中）' : '');
    $('.me-cnt', el).innerHTML = `手牌 <b>${p.count}</b> 张`;
    el.classList.toggle('active', g.phase === 'turn' && g.turn === g.me);
    const m = memberOf(p.id);
    const mic = $('.mic-badge', el);
    mic.classList.toggle('hidden', !(m && m.inVoice));
    mic.textContent = m && m.muted ? '🔇' : '🎙️';
  }

  // ---- 手牌
  function renderHand() {
    const g = S.game;
    const hand = g.hand;
    const box = $('#hand');
    const ids = new Set(hand.map((c) => c.id));
    // 新拿到的牌
    if (S.lastHandIds) {
      const fresh = hand.filter((c) => !S.lastHandIds.has(c.id));
      if (fresh.length) {
        fresh.forEach((c) => S.newIds.add(c.id));
        setTimeout(() => { fresh.forEach((c) => S.newIds.delete(c.id)); $$('#hand .card.new').forEach((e) => { if (!S.newIds.has(Number(e.dataset.id))) e.classList.remove('new'); }); }, 2500);
      }
    }
    S.lastHandIds = ids;
    for (const id of [...S.selected]) if (!ids.has(id)) S.selected.delete(id);

    const existing = new Map($$('.card', box).map((e) => [Number(e.dataset.id), e]));
    for (const [id, e] of existing) if (!ids.has(id)) { e.remove(); existing.delete(id); }
    hand.forEach((c) => {
      if (existing.has(c.id)) return;
      const el = Cards.faceEl(c);
      el.dataset.id = c.id;
      el.dataset.r = c.r;
      box.appendChild(el);
      existing.set(c.id, el);
    });
    layoutHand(hand, existing);
    let empty = $('.hand-empty', box);
    if (!hand.length) {
      if (!empty) { empty = document.createElement('div'); empty.className = 'hand-empty'; box.appendChild(empty); }
      empty.textContent = g.phase === 'ended' ? '' : '手牌已出完，等待判定…';
    } else if (empty) empty.remove();
  }
  function layoutHand(hand, map) {
    const box = $('#hand');
    const W = Math.min($('.bottom').clientWidth - 16, 1400);
    box.style.width = W + 'px';
    const cw = cssPx('--cw');
    const ch = cssPx('--ch');
    const n = hand.length;
    const minStep = cw * 0.34;
    const maxStep = cw * 0.78;
    const perRowMax = Math.max(1, Math.floor((W - cw) / minStep) + 1);
    const rows = Math.max(1, Math.ceil(n / perRowMax));
    const per = Math.ceil(n / rows);
    const rowGap = ch * 0.42;
    const top0 = 22;
    hand.forEach((c, i) => {
      const r = Math.floor(i / per);
      const k = Math.min(per, n - r * per);
      const j = i - r * per;
      const step = k > 1 ? Math.min(maxStep, (W - cw) / (k - 1)) : 0;
      const total = cw + step * (k - 1);
      const x = (W - total) / 2 + step * j;
      const el = map.get(c.id);
      el.style.left = x + 'px';
      el.style.top = top0 + r * rowGap + 'px';
      el.style.zIndex = i + 1;
      el.dataset.idx = i;
      el.dataset.row = r;
      el.classList.toggle('sel', S.selected.has(c.id));
      el.classList.toggle('new', S.newIds.has(c.id));
    });
    box.style.height = top0 + ch + (rows - 1) * rowGap + 6 + 'px';
  }

  // 支持按住手牌左右拖动区间多选，不松手往回拖自动取消（一直拖回第一张牌左半/左侧可全部放下）
  const dragSel = { active: false, pointerId: null, mode: 'add', startIdx: -1, startEl: null, curKey: '', dir: 0, base: null };
  function applyDragState(endIdx) {
    if (!S.game || dragSel.startIdx < 0) return;
    const key = endIdx == null ? 'none' : String(endIdx);
    if (key === dragSel.curKey) return;
    dragSel.curKey = key;
    const next = new Set(dragSel.base);
    if (endIdx != null) {
      const a = Math.min(dragSel.startIdx, endIdx);
      const b = Math.max(dragSel.startIdx, endIdx);
      for (let k = a; k <= b; k++) {
        const c = S.game.hand[k];
        if (!c) continue;
        if (dragSel.mode === 'add') next.add(c.id);
        else next.delete(c.id);
      }
    }
    S.selected = next;
    Sound.play('select');
    onSelectionChange();
  }
  function cardAtPoint(x, y) {
    const hit1 = document.elementFromPoint(x, y);
    const c1 = hit1 && hit1.closest && hit1.closest('#hand .card');
    if (c1) return c1;
    // 选中后的牌会向上抬起 20px，顺带探测上方 22px，往回拖时丝滑无死区
    const hit2 = document.elementFromPoint(x, y - 22);
    return hit2 && hit2.closest && hit2.closest('#hand .card');
  }
  $('#hand').addEventListener('dragstart', (e) => e.preventDefault());
  $('#hand').addEventListener('pointerdown', (e) => {
    if (e.button && e.button !== 0) return;
    const el = e.target.closest('.card');
    if (!el || !S.game) return;
    e.preventDefault();
    const id = Number(el.dataset.id);
    const idx = Number(el.dataset.idx);
    dragSel.active = true;
    dragSel.pointerId = e.pointerId;
    dragSel.base = new Set(S.selected);
    dragSel.mode = dragSel.base.has(id) ? 'remove' : 'add';
    dragSel.startIdx = idx;
    dragSel.startEl = el;
    dragSel.curKey = '';
    dragSel.dir = 0;
    applyDragState(idx);
  });
  window.addEventListener('pointermove', (e) => {
    if (!dragSel.active || e.pointerId !== dragSel.pointerId || !S.game) return;
    const startEl = dragSel.startEl;
    const el = cardAtPoint(e.clientX, e.clientY);
    if (el) {
      const idx = Number(el.dataset.idx);
      if (dragSel.dir === 0 && idx !== dragSel.startIdx) {
        dragSel.dir = idx > dragSel.startIdx ? 1 : -1;
      }
      if (dragSel.dir === 1) {
        // 先向右拖后往左拖回：超过起点牌或划到起点牌可见区左半边，连第一张牌一起放下
        if (idx < dragSel.startIdx) { applyDragState(null); return; }
        if (idx === dragSel.startIdx && startEl) {
          const r = startEl.getBoundingClientRect();
          const nextEl = $(`#hand .card[data-idx="${dragSel.startIdx + 1}"]`);
          const visRight = nextEl && Number(nextEl.dataset.row) === Number(startEl.dataset.row)
            ? nextEl.getBoundingClientRect().left
            : r.right;
          const mid = (r.left + Math.max(r.left + 12, visRight)) / 2;
          applyDragState(e.clientX < mid ? null : idx);
          return;
        }
      } else if (dragSel.dir === -1) {
        // 先向左拖后往右拖回：超过起点牌或划到起点牌右半边，连起点牌一起放下
        if (idx > dragSel.startIdx) { applyDragState(null); return; }
        if (idx === dragSel.startIdx && startEl) {
          const r = startEl.getBoundingClientRect();
          const nextEl = $(`#hand .card[data-idx="${dragSel.startIdx + 1}"]`);
          const visRight = nextEl && Number(nextEl.dataset.row) === Number(startEl.dataset.row)
            ? nextEl.getBoundingClientRect().left
            : r.right;
          const mid = (r.left + Math.max(r.left + 12, visRight)) / 2;
          applyDragState(e.clientX > mid ? null : idx);
          return;
        }
      }
      applyDragState(idx);
    } else if (startEl && dragSel.dir !== 0) {
      // 拖出了最左/最右边缘空白区，同样把起点牌一起放下
      const r = startEl.getBoundingClientRect();
      if (dragSel.dir === 1 && e.clientX < r.left + 10) applyDragState(null);
      else if (dragSel.dir === -1 && e.clientX > r.right - 10) applyDragState(null);
    }
  });
  function endDragSel(e) {
    if (!dragSel.active) return;
    if (e && e.pointerId != null && e.pointerId !== dragSel.pointerId) return;
    dragSel.active = false;
    dragSel.pointerId = null;
    dragSel.startIdx = -1;
    dragSel.startEl = null;
    dragSel.curKey = '';
    dragSel.dir = 0;
    dragSel.base = null;
  }
  window.addEventListener('pointerup', endDragSel);
  window.addEventListener('pointercancel', endDragSel);
  $('#hand').addEventListener('dblclick', (e) => {
    const el = e.target.closest('.card');
    if (!el || !S.game) return;
    const r = Number(el.dataset.r);
    // 选中所有该点数时，先清除之前已选的其他牌
    S.selected.clear();
    S.claimManual = false;
    S.game.hand.filter((c) => c.r === r).forEach((c) => S.selected.add(c.id));
    Sound.play('select');
    onSelectionChange();
  });

  // 连续点击牌桌背景两次，取消所有已选中的牌（同时支持鼠标与触屏）
  const bgTap = { t: 0, x: 0, y: 0 };
  $('#table').addEventListener('pointerdown', (e) => {
    if (S.screen !== 'game' || !S.selected.size) return;
    if (e.button && e.button !== 0) return;
    if (e.target.closest('#hand .card, #action-bar, button, input, a, .emote-bar, .me-seat, .log-panel')) return;
    const t = Date.now();
    const dx = e.clientX - bgTap.x;
    const dy = e.clientY - bgTap.y;
    if (t - bgTap.t < 420 && dx * dx + dy * dy < 2000) {
      bgTap.t = 0;
      S.selected.clear();
      Sound.play('select');
      onSelectionChange();
    } else {
      bgTap.t = t;
      bgTap.x = e.clientX;
      bgTap.y = e.clientY;
    }
  });
  function onSelectionChange() {
    const g = S.game;
    $$('#hand .card').forEach((e) => e.classList.toggle('sel', S.selected.has(Number(e.dataset.id))));
    // 出新牌时，自动推荐声称点数
    if (g && g.currentRank == null && !S.claimManual) {
      const rs = new Set(g.hand.filter((c) => S.selected.has(c.id) && c.r !== 0).map((c) => c.r));
      S.claim = rs.size === 1 ? [...rs][0] : S.claim;
    }
    renderActionBar();
  }
  window.addEventListener('resize', () => { if (S.screen === 'game' && S.game) { renderHand(); } });

  // ---- 操作栏
  function msg(main, sub) {
    return `<div class="act-msg">${main}${sub ? `<span class="sub">${sub}</span>` : ''}</div>`;
  }
  function renderActionBar() {
    const g = S.game;
    if (!g) return;
    const me = g.me;
    const bar = $('#action-bar');
    const nSel = S.selected.size;
    let html = '';
    let passive = true;
    const nameOf = (pi) => esc(g.players[pi].name);
    if (g.phase === 'roulette') {
      html = msg('🎯 轮盘转动中，看看谁先出牌…');
    } else if (g.phase === 'turn') {
      if (g.turn === me) {
        passive = false;
        if (g.currentRank == null) {
          const counts = {};
          g.hand.forEach((c) => { counts[c.r] = (counts[c.r] || 0) + 1; });
          const btns = [];
          for (let r = 1; r <= 13; r++) btns.push(`<button data-rank="${r}" class="${S.claim === r ? 'on' : ''}">${RL(r)}${counts[r] ? `<span class="have">${counts[r]}</span>` : ''}</button>`);
          const can = nSel > 0 && S.claim;
          html = `<div class="act-col">
            ${msg('🃏 <b>轮到你出新牌</b>：选好手牌，再选择要声称的点数', `蓝色角标是你手里真有的张数${counts[0] ? ` · 你有 ${counts[0]} 张王（赖子）` : ''}`)}
            <div class="rank-picker">${btns.join('')}</div>
            <div class="act-btns"><span class="timer-txt muted small"></span><button class="btn btn-gold btn-lg" id="btn-play" ${can ? '' : 'disabled'}>${can ? `出牌：${nSel} 张「${RL(S.claim)}」` : nSel ? '请选择声称的点数' : '请选择要出的牌'}</button></div>
          </div>`;
        } else {
          const R = g.currentRank;
          const real = g.hand.filter((c) => c.r === R).length;
          const jk = g.hand.filter((c) => c.r === 0).length;
          const modeTip = voice.active
            ? `🎙️ 语音模式：选牌出牌后请自己喊“几个几”（本轮按「${RL(R)}」判定）`
            : `🗣️ 自动播报：出牌后系统将随机播报 A~K（本轮按「${RL(R)}」判定）`;
          const playLabel = nSel
            ? (voice.active ? `出 ${nSel} 张牌` : `出 ${nSel} 张（随机播报）`)
            : '请选择要出的牌';
          html = `<div class="act-col">
            ${msg(`👉 <b>轮到你跟牌（本轮打「${RL(R)}」）</b>${g.canPass ? '，也可选择不出' : ''}`, `${modeTip} · 真牌 ${real} 张${jk ? `、王 ${jk} 张` : ''}`)}
            <div class="act-btns">
              <span class="timer-txt muted small"></span>
              ${real ? `<button class="btn btn-ghost btn-sm" id="btn-selr">选中所有「${RL(R)}」</button>` : ''}
              <button class="btn btn-gold btn-lg" id="btn-play" ${nSel ? '' : 'disabled'}>${playLabel}</button>
              ${g.canPass ? '<button class="btn btn-ghost" id="btn-pass">不出</button>' : ''}
            </div></div>`;
        }
      } else {
        html = msg(`⏳ 等待 <b>${nameOf(g.turn)}</b> ${g.currentRank == null ? '出新牌' : `跟牌（本轮打「${RL(g.currentRank)}」）`}…`);
      }
    } else if (g.phase === 'challenge' && g.lastPlay) {
      const lp = g.lastPlay;
      const who = g.players[lp.pi];
      const saidHtml = lp.byVoice && !lp.isLead
        ? `出了 <b>${lp.count}</b> 张（🎙️ 语音喊牌）`
        : lp.spokenRank && lp.spokenRank !== lp.claim
          ? `出了 <b>${lp.count}</b> 张，播报 <b>「${RL(lp.spokenRank)}」</b>`
          : `出了 <b>${lp.count}</b> 张，播报 <b>「${RL(lp.claim)}」</b>`;
      if (lp.pi === me) {
        const myTip = lp.byVoice && !lp.isLead
          ? `🎙️ 你出了 <b>${lp.count}</b> 张牌，请在语音里喊出“几个几”（本轮按「${RL(lp.claim)}」判定）`
          : lp.spokenRank && lp.spokenRank !== lp.claim
            ? `😐 你出了 <b>${lp.count}</b> 张，系统随机播报了 <b>「${RL(lp.spokenRank)}」</b>（本轮按「${RL(lp.claim)}」判定）`
            : `😐 你出了 <b>${lp.count}</b> 张「${RL(lp.claim)}」，等待其他人决定是否翻牌…`;
        html = msg(myTip);
      } else if (g.players[me].declined) {
        html = msg('✋ 你选择了不翻，等待其他人决定…');
      } else {
        passive = false;
        html = `<div class="act-col">
          ${msg(`<b>${esc(who.name)}</b> ${saidHtml}`, who.count === 0 ? '<span style="color:#ff9a9a;font-weight:700">⚠️ 这是TA最后的牌！不翻TA就赢了！</span>' : `本轮按「${RL(lp.claim)}」判定 · 牌堆 ${g.pileCount} 张，你手里有 ${g.hand.filter((c) => c.r === lp.claim).length} 张真「${RL(lp.claim)}」`)}
          <div class="act-btns"><button class="btn btn-red btn-challenge" id="btn-ch">🔍 翻牌！</button><button class="btn btn-ghost" id="btn-no">不翻</button></div>
          <div class="timebar"><i id="ch-bar"></i></div></div>`;
      }
    } else if (g.phase === 'reveal') {
      html = '';
    } else if (g.phase === 'ended') {
      html = '';
    }
    bar.classList.toggle('passive', passive);
    if (bar.dataset.html === html) return;
    bar.dataset.html = html;
    bar.innerHTML = html;
    $$('.rank-picker button', bar).forEach((b) => (b.onclick = () => {
      S.claim = Number(b.dataset.rank);
      S.claimManual = true;
      Sound.play('select');
      renderActionBar();
    }));
    const on = (id, fn) => { const b = $('#' + id, bar); if (b) b.onclick = fn; };
    on('btn-play', doPlay);
    on('btn-pass', () => emit('pass'));
    on('btn-ch', doChallenge);
    on('btn-no', doDecline);
    on('btn-selr', () => {
      S.selected.clear();
      g.hand.filter((c) => c.r === g.currentRank).forEach((c) => S.selected.add(c.id));
      Sound.play('select');
      onSelectionChange();
    });
  }
  async function doPlay() {
    const g = S.game;
    if (!g || g.phase !== 'turn' || g.turn !== g.me) return;
    if (!S.selected.size) return toast('先选择要出的牌', 'err');
    const claim = g.currentRank != null ? g.currentRank : S.claim;
    if (!claim) return toast('请选择要声称的点数（A~K）', 'err');
    const r = await emit('play', { cards: [...S.selected], claim });
    if (r.ok) { S.selected.clear(); S.claim = null; S.claimManual = false; }
  }
  function doChallenge() {
    const g = S.game;
    if (!g || g.phase !== 'challenge' || !g.lastPlay || g.lastPlay.pi === g.me) return;
    emit('challenge');
  }
  function doDecline() {
    const g = S.game;
    if (!g || g.phase !== 'challenge' || !g.lastPlay || g.lastPlay.pi === g.me) return;
    emit('decline');
  }
  function doPass() {
    const g = S.game;
    if (!g || !g.canPass) return;
    emit('pass');
  }
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !$('#ov-confirm').classList.contains('hidden')) { closeConfirm(false); return; }
    if (S.screen !== 'game' || e.target.tagName === 'INPUT') return;
    if (e.code === 'Space' || e.key === 'Enter') { e.preventDefault(); doPlay(); }
    else if (e.key === 'p' || e.key === 'P') doPass();
    else if (e.key === 'f' || e.key === 'F') doChallenge();
    else if (e.key === 'n' || e.key === 'N') doDecline();
    else if (e.key === 'Escape') { S.selected.clear(); onSelectionChange(); }
  });

  // ---- 记录
  let logSig = '';
  function renderLog(force) {
    const g = S.game;
    if (!g) return;
    const items = g.log.map((l) => ({ t: l.t, kind: l.kind, text: esc(l.text) })).concat(S.chat).sort((a, b) => a.t - b.t).slice(-80);
    const sig = items.length + ':' + (items.length && items[items.length - 1].t) + ':' + S.chat.length;
    if (!force && sig === logSig) return;
    logSig = sig;
    const list = $('#log-list');
    const atBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 40;
    list.innerHTML = items.map((i) => `<div class="log-item ${i.kind}">${i.text}</div>`).join('');
    if (atBottom || force) list.scrollTop = list.scrollHeight;
  }
  $('#btn-log').onclick = () => { S.logOpen = !S.logOpen; $('#log-panel').classList.toggle('closed', !S.logOpen); setTimeout(() => renderHand(), 50); };
  $('#btn-log-close').onclick = () => { S.logOpen = false; $('#log-panel').classList.add('closed'); setTimeout(() => renderHand(), 50); };
  $('#chat-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const t = $('#chat-input').value.trim();
    if (!t) return;
    socket.emit('emote', { text: t, kind: 'text' });
    $('#chat-input').value = '';
  });

  // ---- 表情
  let emoteInit = false;
  function renderEmotes() {
    if (emoteInit) return;
    emoteInit = true;
    const bar = $('#emote-bar');
    bar.innerHTML = EMOJIS.map((e) => `<button class="emo" data-t="${e}" data-k="emoji">${e}</button>`).join('') +
      PHRASES.map((p) => `<button class="phr" data-t="${p}" data-k="text">${p}</button>`).join('');
    bar.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      socket.emit('emote', { text: b.dataset.t, kind: b.dataset.k });
    });
  }

  // ---- 顶栏
  $('#btn-bgm').onclick = () => {
    const on = Sound.toggleBgm();
    toast(on ? '🎵 已开启背景音乐' : '🔇 已关闭背景音乐');
    renderGame();
  };
  $('#btn-sound').onclick = () => { Sound.toggle(); renderGame(); };
  $('#btn-auto').onclick = () => {
    const g = S.game;
    if (!g) return;
    const on = !g.players[g.me].autopilot;
    emit('autopilot', { on });
    toast(on ? '🤖 已开启托管，系统会帮你出牌' : '已取消托管');
  };
  $('#btn-rules').onclick = () => showOverlay('ov-rules', true);
  $('#btn-rules-home').onclick = () => showOverlay('ov-rules', true);
  $('#btn-quit').onclick = async () => {
    const g = S.game;
    const playing = g && g.phase !== 'ended';
    const ok = await askConfirm({
      icon: '🚪',
      title: '确定退出房间？',
      msg: playing
        ? '当前对局还在进行中，退出后你的座位将由<b>系统自动托管</b>。<br>确定要现在退出吗？'
        : '确定要离开当前房间并返回首页吗？',
      okText: '确认退出',
      cancelText: '再玩一会',
    });
    if (!ok) return;
    voice.leave();
    emit('leaveRoom').then(() => { S.room = null; S.game = null; render(); });
  };
  $$('[data-close]').forEach((b) => (b.onclick = () => showOverlay(b.dataset.close, false)));
  $$('.overlay').forEach((o) => o.addEventListener('click', (e) => {
    if (e.target !== o) return;
    if (o.id === 'ov-confirm') closeConfirm(false);
    else if (o.id === 'ov-rules' || o.id === 'ov-https') showOverlay(o.id, false);
  }));

  // =========================================================== 动画/特效
  function seatEl(pi) {
    if (!S.game) return null;
    return pi === S.game.me ? $('#me-seat') : $(`.seat[data-pi="${pi}"]`);
  }
  function showBubble(pi, html, cls, ms) {
    const el = seatEl(pi);
    if (!el) return;
    const b = $('.bubble', el);
    if (!b) return;
    b.innerHTML = html;
    b.className = 'bubble show ' + (cls || '');
    el.classList.add('has-bubble');
    clearTimeout(b._t);
    b._t = setTimeout(() => {
      b.classList.remove('show');
      el.classList.remove('has-bubble');
    }, ms || 2000);
  }
  function showBubbleByPid(pid, html, cls, ms) {
    if (!S.game) return;
    const pi = S.game.players.findIndex((p) => p.id === pid);
    if (pi >= 0) showBubble(pi, html, cls, ms);
  }
  function pointIn(el, table) {
    const r = el.getBoundingClientRect();
    const t = table.getBoundingClientRect();
    return { x: r.left + r.width / 2 - t.left, y: r.top + r.height / 2 - t.top };
  }
  function flyCards(fromPts, toPt, opts = {}) {
    const fx = $('#fx');
    const cw = cssPx('--cw');
    const ch = cssPx('--ch');
    fromPts.forEach((from, i) => {
      const el = Cards.backEl('fly');
      el.style.transform = `translate(${from.x - cw / 2}px, ${from.y - ch / 2}px) rotate(${opts.fromRot || 0}deg) scale(${opts.fromScale || 0.55})`;
      el.style.transitionDelay = i * (opts.stagger || 60) + 'ms';
      fx.appendChild(el);
      requestAnimationFrame(() => requestAnimationFrame(() => {
        const jx = (Math.random() - 0.5) * cw * 0.6;
        const jy = (Math.random() - 0.5) * ch * 0.2;
        el.style.transform = `translate(${toPt.x - cw / 2 + jx}px, ${toPt.y - ch / 2 + jy}px) rotate(${(Math.random() - 0.5) * 60}deg) scale(${opts.toScale || 1})`;
        if (opts.fade) el.style.opacity = '0.2';
      }));
      setTimeout(() => el.remove(), 650 + i * (opts.stagger || 60) + 80);
    });
  }

  function onGameEvent(e) {
    const g = S.game;
    if (!g) return;
    const table = $('#table');
    switch (e.type) {
      case 'turn':
        if (e.pi === g.me) {
          Sound.play('turn');
          if (e.lead) bigFx('轮到你出新牌');
        }
        break;
      case 'play': {
        const pileEl = $('#pile');
        const to = pointIn(pileEl, table);
        let froms = [];
        if (e.pi === g.me) {
          froms = $$('#hand .card.sel').map((c) => pointIn(c, table));
          $$('#hand .card.sel').forEach((c) => (c.style.visibility = 'hidden'));
        }
        if (!froms.length) {
          const se = seatEl(e.pi);
          const p = se ? pointIn($('.avatar', se) || se, table) : to;
          froms = Array.from({ length: Math.min(e.count, 8) }, () => p);
        }
        froms = froms.slice(0, 10);
        S.pileHold = { count: g.pileCount, until: now() + 600 };
        setTimeout(() => { S.pileHold = null; if (S.game) renderPile(); }, 620);
        flyCards(froms, to, { fromScale: e.pi === g.me ? 1 : 0.5 });
        Sound.play('cards', e.count);
        const actorAvatar = g.players[e.pi] ? g.players[e.pi].avatar : null;
        if (e.byVoice) {
          // 开了麦的真人自己口头喊，系统不抢话（先手气泡标明本轮打几）
          const bubble = e.isLead ? `🎙️ ${e.count} 张（打「${RL(e.claim)}」）` : `🎙️ 出了 ${e.count} 张`;
          showBubble(e.pi, bubble, '', 2600);
        } else {
          // AI 玩家与所有未开麦的玩家：无论本地有没有开麦，全桌都会听到按头像定制音色的自动播报！
          const disp = e.spokenRank || e.claim;
          Sound.announcePlay(e.count, disp, e.pi, actorAvatar);
          showBubble(e.pi, `${e.count} 个「${RL(disp)}」`, '', 2600);
        }
        if (e.left === 0) setTimeout(() => bigFx('最后一手！', true), 300);
        break;
      }
      case 'decline':
        showBubble(e.pi, '不翻 ✋', '', 1400);
        break;
      case 'pass':
        showBubble(e.pi, '不出 🙅', '', 1600);
        Sound.play('pass');
        if (!e.byVoice) {
          Sound.announcePass(e.pi, g.players[e.pi] ? g.players[e.pi].avatar : null);
        }
        break;
      case 'discard':
        toast(`🗑️ 全员不出，牌堆 ${e.count} 张作废`);
        break;
      case 'win':
        break;
      default:
        break;
    }
  }

  // ---- 翻牌揭晓
  let revealTimers = [];
  function showReveal(rv) {
    const g = S.game;
    revealTimers.forEach(clearTimeout);
    revealTimers = [];
    const T = (ms, fn) => revealTimers.push(setTimeout(fn, ms));
    const ch = g.players[rv.challenger];
    const tg = g.players[rv.target];
    const meCh = rv.challenger === g.me;
    const meTg = rv.target === g.me;
    $('#reveal-title').innerHTML = `🔍 <b>${meCh ? '你' : esc(ch.name)}</b> 翻开了 <b>${meTg ? '你' : esc(tg.name)}</b> 的牌！`;
    const spokenNote = rv.spokenRank && rv.spokenRank !== rv.claim ? `（播报为「${RL(rv.spokenRank)}」）` : rv.byVoice ? '（语音喊牌）' : '';
    $('#reveal-claim').innerHTML = `本轮按 <b>「${RL(rv.claim)}」</b> 判定 · 共 ${rv.cards.length} 张 ${spokenNote}`;
    const box = $('#reveal-cards');
    box.innerHTML = '';
    const flips = rv.cards.map((c) => {
      const f = document.createElement('div');
      f.className = 'flip';
      f.appendChild(Cards.backEl());
      f.appendChild(Cards.faceEl(c));
      f.dataset.ok = c.r === 0 || c.r === rv.claim ? '1' : '0';
      box.appendChild(f);
      return f;
    });
    const stamp = $('#reveal-stamp');
    stamp.className = 'stamp';
    stamp.textContent = '';
    const sub = $('#reveal-sub');
    sub.className = 'reveal-sub';
    sub.innerHTML = '';
    $('.reveal-box').classList.remove('shake');
    showOverlay('ov-reveal', true);
    Sound.play('challenge');
    Sound.announceChallenge(rv.challenger, ch ? ch.avatar : null);
    showBubble(rv.challenger, '翻！🔍', 'red', 1800);

    // 牌堆暂时保留，等揭晓后飞向收牌人
    S.pileHold = { count: rv.count, until: now() + 4000 };
    renderPile();

    const gap = Math.min(200, 1300 / Math.max(1, flips.length));
    flips.forEach((f, i) => T(700 + i * gap, () => {
      f.classList.add('open', f.dataset.ok === '1' ? 'ok' : 'bad');
      Sound.play('flip');
    }));
    const tStamp = 700 + flips.length * gap + 350;
    T(tStamp, () => {
      stamp.textContent = rv.truthful ? '真 牌' : '唬 牌！';
      stamp.className = 'stamp show ' + (rv.truthful ? 'truth' : 'lie');
      Sound.play(rv.truthful ? 'truth' : 'lie');
      Sound.announceRevealResult(rv.truthful);
      if (!rv.truthful) $('.reveal-box').classList.add('shake');
    });
    T(tStamp + 700, () => {
      const taker = g.players[rv.taker];
      const meTake = rv.taker === g.me;
      sub.innerHTML = rv.truthful
        ? `${meTake ? '你' : esc(taker.name)} 翻错了，收走 <b style="color:var(--gold)">${rv.count}</b> 张牌 😭`
        : `${meTake ? '你' : esc(taker.name)} 唬牌被抓，收走 <b style="color:var(--gold)">${rv.count}</b> 张牌 🤡`;
      sub.classList.add('show');
      // 牌堆飞向收牌人
      const table = $('#table');
      const pileEl = $('#pile');
      const se = seatEl(rv.taker);
      if (pileEl && se) {
        const from = pointIn(pileEl, table);
        const to = rv.taker === g.me ? pointIn($('#hand'), table) : pointIn($('.avatar', se) || se, table);
        flyCards(Array.from({ length: Math.min(rv.count, 12) }, () => from), to, { fromScale: 1, toScale: 0.4, stagger: 35, fade: true });
      }
      S.pileHold = null;
      renderPile();
      Sound.play('gulp');
      showBubble(rv.taker, rv.truthful ? '💢' : '😅', 'big', 2000);
      if (rv.truthful) showBubble(rv.target, '😏 我是老实人', '', 2000);
      else showBubble(rv.challenger, '🕵️ 抓到你了', 'green', 2000);
    });
  }
  function hideReveal() {
    if ($('#ov-reveal').classList.contains('hidden')) return;
    revealTimers.forEach(clearTimeout);
    revealTimers = [];
    showOverlay('ov-reveal', false);
    S.pileHold = null;
  }

  // ---- 轮盘
  function drawWheel(ctx, players, angle, hi) {
    const size = ctx.canvas.width;
    const R = size / 2;
    const n = players.length;
    const seg = (Math.PI * 2) / n;
    ctx.clearRect(0, 0, size, size);
    ctx.save();
    ctx.translate(R, R);
    ctx.rotate(angle);
    for (let i = 0; i < n; i++) {
      const a0 = -Math.PI / 2 + i * seg;
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.arc(0, 0, R - 4, a0, a0 + seg);
      ctx.closePath();
      const grd = ctx.createRadialGradient(0, 0, R * 0.2, 0, 0, R);
      grd.addColorStop(0, WHEEL_COLORS[i % 5]);
      grd.addColorStop(1, shade(WHEEL_COLORS[i % 5], -35));
      ctx.fillStyle = grd;
      ctx.fill();
      ctx.lineWidth = 4;
      ctx.strokeStyle = 'rgba(255,240,200,.85)';
      ctx.stroke();
      if (hi === i) { ctx.fillStyle = 'rgba(255,255,255,.28)'; ctx.fill(); }
      // 文字
      ctx.save();
      ctx.rotate(a0 + seg / 2);
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.font = `${Math.round(R * 0.2)}px sans-serif`;
      ctx.fillText(players[i].avatar, R * 0.66, 0);
      ctx.rotate(Math.PI / 2);
      ctx.restore();
      ctx.save();
      ctx.rotate(a0 + seg / 2);
      ctx.translate(R * 0.42, 0);
      ctx.rotate(Math.PI / 2);
      ctx.fillStyle = '#fff';
      ctx.font = `bold ${Math.round(R * 0.085)}px "Microsoft YaHei", sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.shadowColor = 'rgba(0,0,0,.6)';
      ctx.shadowBlur = 4;
      const nm = players[i].name.length > 5 ? players[i].name.slice(0, 5) + '…' : players[i].name;
      ctx.fillText(nm, 0, 0);
      ctx.restore();
    }
    // 外圈灯珠
    for (let i = 0; i < 24; i++) {
      const a = (i / 24) * Math.PI * 2;
      ctx.beginPath();
      ctx.arc(Math.cos(a) * (R - 12), Math.sin(a) * (R - 12), 5, 0, Math.PI * 2);
      ctx.fillStyle = i % 2 ? '#fff6d0' : '#f2c35b';
      ctx.fill();
    }
    ctx.restore();
  }
  function shade(hex, amt) {
    const n = parseInt(hex.slice(1), 16);
    const c = (v) => Math.max(0, Math.min(255, v + amt));
    return `rgb(${c(n >> 16)},${c((n >> 8) & 255)},${c(n & 255)})`;
  }
  function spinRoulette(rl) {
    const g = S.game;
    const players = g.players;
    const n = players.length;
    const seg = (Math.PI * 2) / n;
    const ctx = $('#wheel').getContext('2d');
    showOverlay('ov-roulette', true);
    $('#roulette-result').innerHTML = '';
    const elapsed = Math.max(0, now() - rl.at);
    const total = 4400;
    const dur = Math.max(600, total - elapsed);
    const jitter = (Cards.seeded(rl.at % 1000) - 0.5) * seg * 0.6;
    const final = Math.PI * 2 * rl.spins - (rl.target + 0.5) * seg + jitter;
    const t0 = performance.now();
    let lastSeg = -1;
    const ease = (t) => 1 - Math.pow(1 - t, 4);
    const key = rl.at;
    function frame(t) {
      if (S.rouletteKey !== key) return;
      const p = Math.min(1, (t - t0) / dur);
      const startP = elapsed > 0 ? Math.min(0.95, elapsed / total) : 0;
      const pp = startP + (1 - startP) * p;
      const ang = final * ease(pp);
      const cur = Math.floor((((-ang) % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2) / seg);
      if (cur !== lastSeg) { lastSeg = cur; if (p < 1) Sound.play('wheel'); }
      drawWheel(ctx, players, ang, p >= 1 ? rl.target : -1);
      if (p < 1) requestAnimationFrame(frame);
      else {
        const p2 = players[rl.target];
        $('#roulette-result').innerHTML = rl.target === g.me ? '🎉 <b>你</b> 先出牌！' : `🎉 <b>${esc(p2.avatar)} ${esc(p2.name)}</b> 先出牌！`;
        Sound.play('truth');
      }
    }
    requestAnimationFrame(frame);
  }

  // ---- 结算
  function computeAwards(g) {
    const P = g.players.map((p, i) => ({ ...p, i, ...g.final[i].stats }));
    const awards = [];
    const best = (fn, filter = () => true) => {
      const c = P.filter(filter);
      if (!c.length) return null;
      return c.reduce((a, b) => (fn(b) > fn(a) ? b : a));
    };
    const liar = best((p) => p.lies - p.caught, (p) => p.lies - p.caught > 0);
    if (liar) awards.push({ ic: '🎭', t: '唬王', p: liar, d: `唬了 ${liar.lies - liar.caught} 次没被抓` });
    const det = best((p) => p.catches, (p) => p.catches > 0);
    if (det) awards.push({ ic: '🕵️', t: '神探', p: det, d: `抓包 ${det.catches} 次` });
    const honest = best((p) => -(p.lies / p.plays), (p) => p.plays >= 3);
    if (honest) awards.push({ ic: '😇', t: '老实人', p: honest, d: `诚实率 ${Math.round((1 - honest.lies / honest.plays) * 100)}%` });
    const eater = best((p) => p.eaten, (p) => p.eaten > 0);
    if (eater) awards.push({ ic: '🍽️', t: '大胃王', p: eater, d: `一共吃下 ${eater.eaten} 张` });
    const wrong = best((p) => p.wrong, (p) => p.wrong > 0);
    if (wrong) awards.push({ ic: '🤡', t: '冤大头', p: wrong, d: `翻错 ${wrong.wrong} 次` });
    return { P, awards };
  }
  function showResult() {
    const g = S.game;
    if (!g.final) return;
    hideReveal();
    showOverlay('ov-roulette', false);
    const w = g.players[g.winner];
    const meWin = g.winner === g.me;
    $('#result-head').innerHTML = `<span class="crown">👑</span><div class="w-av">${esc(w.avatar)}</div>
      <div class="w-title">${meWin ? '你赢了！' : esc(w.name) + ' 赢了！'}</div>
      <div class="w-sub">${meWin ? '真真假假，尽在掌握 🎉' : '下一把一定能赢回来！'}</div>`;
    const { P, awards } = computeAwards(g);
    $('#result-awards').innerHTML = awards.map((a) => `<div class="award"><div class="a-ic">${a.ic}</div><div class="a-t">${a.t}</div><div class="a-n">${esc(a.p.avatar)} ${esc(a.p.name)}</div><div class="a-d">${a.d}</div></div>`).join('');
    const rows = P.slice().sort((a, b) => a.count - b.count);
    $('#result-table').innerHTML = `<tr><th>玩家</th><th>剩余</th><th>出牌</th><th>唬牌</th><th>被抓</th><th>抓包</th><th>翻错</th><th>吃牌</th></tr>` +
      rows.map((p) => {
        const hand = g.final[p.i].hand;
        const handHtml = hand.length ? `<div class="left-hand">${hand.slice(0, 40).map((c) => Cards.faceEl(c).outerHTML).join('')}${hand.length > 40 ? '…' : ''}</div>` : '';
        return `<tr class="${p.i === g.winner ? 'win' : ''} ${p.i === g.me ? 'me' : ''}"><td>${p.i === g.winner ? '🏆 ' : ''}${esc(p.avatar)} ${esc(p.name)}${handHtml}</td><td>${p.count}</td><td>${p.plays}</td><td>${p.lies}</td><td>${p.caught}</td><td>${p.catches}</td><td>${p.wrong}</td><td>${p.eaten}</td></tr>`;
      }).join('');
    renderResultActions();
    showOverlay('ov-result', true);
    Sound.play(meWin ? 'win' : 'lose');
    confetti(meWin ? 260 : 120);
  }
  function renderResultActions() {
    const box = $('#result-actions');
    const html = isHost()
      ? `<button class="btn btn-gold btn-lg" id="btn-again">🔄 再来一局</button><button class="btn btn-ghost" id="btn-back">返回房间</button>`
      : `<span class="muted">等待房主开始下一局…</span><button class="btn btn-ghost btn-sm" id="btn-leave2">离开房间</button>`;
    if (box.dataset.html === html) return;
    box.dataset.html = html;
    box.innerHTML = html;
    const a = $('#btn-again'); if (a) a.onclick = () => emit('startGame');
    const b = $('#btn-back'); if (b) b.onclick = () => emit('backToRoom');
    const c = $('#btn-leave2'); if (c) c.onclick = () => { voice.leave(); emit('leaveRoom').then(() => { S.room = null; S.game = null; render(); }); };
  }
  function confetti(count) {
    const cv = $('#confetti');
    const ctx = cv.getContext('2d');
    cv.width = innerWidth;
    cv.height = innerHeight;
    const colors = ['#f2c35b', '#ef4b55', '#31c878', '#4c7dff', '#a855f7', '#fff'];
    const ps = Array.from({ length: count }, () => ({
      x: Math.random() * cv.width, y: -20 - Math.random() * cv.height * 0.6,
      vx: (Math.random() - 0.5) * 3, vy: 2 + Math.random() * 3.5,
      r: 4 + Math.random() * 6, a: Math.random() * 6, va: (Math.random() - 0.5) * 0.3,
      c: colors[Math.floor(Math.random() * colors.length)],
    }));
    const t0 = performance.now();
    (function f(t) {
      ctx.clearRect(0, 0, cv.width, cv.height);
      ps.forEach((p) => {
        p.x += p.vx; p.y += p.vy; p.a += p.va; p.vy += 0.02;
        ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(p.a);
        ctx.fillStyle = p.c; ctx.fillRect(-p.r / 2, -p.r / 4, p.r, p.r / 2);
        ctx.restore();
      });
      if (t - t0 < 6000 && !$('#ov-result').classList.contains('hidden')) requestAnimationFrame(f);
      else ctx.clearRect(0, 0, cv.width, cv.height);
    })(t0);
  }

  // =========================================================== 计时循环
  function loop() {
    requestAnimationFrame(loop);
    const g = S.game;
    if (!g || S.screen !== 'game') return;
    const t = now();
    let frac = 0;
    let remain = 0;
    if (g.phase === 'turn') {
      remain = Math.max(0, g.deadline - t);
      frac = remain / (g.settings.turnSec * 1000);
    } else if (g.phase === 'challenge') {
      remain = Math.max(0, g.challengeDeadline - t);
      frac = remain / (g.settings.challengeSec * 1000);
    }
    const urgent = remain < 4000;
    $$('.seat.active, .me-seat.active').forEach((el) => {
      el.style.setProperty('--p', frac.toFixed(3));
      el.classList.toggle('urgent', urgent);
    });
    const bar = $('#ch-bar');
    if (bar) bar.style.transform = `scaleX(${frac.toFixed(3)})`;
    const tt = $('.timer-txt');
    if (tt) tt.textContent = `⏱ ${Math.ceil(remain / 1000)}s`;
    // 倒计时提示音
    const mine = (g.phase === 'turn' && g.turn === g.me) || (g.phase === 'challenge' && $('#btn-ch'));
    const sec = Math.ceil(remain / 1000);
    if (mine && sec <= 3 && sec > 0 && sec !== S.lastTick) { S.lastTick = sec; Sound.play('tick'); }
    if (sec > 3) S.lastTick = -1;
  }
  requestAnimationFrame(loop);
  // 保险：定期重绘座位状态（例如断线状态变化）
  setInterval(() => { if (S.screen === 'game' && S.game) { renderSeats(); renderPile(); } }, 1000);
})();
