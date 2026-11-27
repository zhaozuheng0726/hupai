/* 唬牌 · 客户端主控制器（精简编排层）
 *  依赖模块：Cards, Sound (audio.js), Voice (voice.js), HandUI (hand.js), GameFX (fx.js)
 */
(function () {
  'use strict';
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const RL = (r) => Cards.rankLabel(r);
  const cssPx = (name) => parseFloat(getComputedStyle(document.documentElement).getPropertyValue(name)) || 0;

  const AVATARS = ['😀', '😎', '🤠', '🥸', '😈', '👻', '🤡', '🤓', '🐶', '🐱', '🐼', '🦊', '🐯', '🐸', '🐵', '🐧'];
  const EMOJIS = ['😂', '🤔', '😱', '🤥', '😏', '👏', '🙏', '💢'];
  const PHRASES = ['你在唬我吧？', '我发誓是真的！', '翻他！', '快点出啦～', '这把稳了', '手下留情🙏'];
  const TIER_META = {
    rookie:  { label: '萌新', icon: '🐣', next: 'regular', title: '不太会唬人（点击切换档次）' },
    regular: { label: '熟手', icon: '😎', next: 'shark',   title: '稍微会唬人（点击切换档次）' },
    shark:   { label: '影帝', icon: '🎭', next: 'rookie',  title: '比较会唬人（点击切换档次）' },
  };

  const store = {
    get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* ignore */ } },
  };

  const S = {
    token: store.get('hupai_token'),
    name: store.get('hupai_name') || '',
    avatar: store.get('hupai_avatar') || AVATARS[Math.floor(Math.random() * AVATARS.length)],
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
    speaking: new Set(),     // WebRTC 实时说话中的 pid
    ttsSpeaking: new Set(),  // 神经语音播报中的 pid（让 AI 说话时头像同样亮绿环！）
    meSpeaking: false,
    logOpen: window.innerWidth > 1100,
    chat: [],
    seatsKey: '',
    rouletteKey: null,
    revealKey: null,
    resultKey: null,
    pileHold: null,
    lastTick: -1,
    screen: 'home',
    askedVoiceRoom: null,
    busyAct: false,
  };

  // 使用默认 polling -> websocket 自动升级，在手机 4G/弱网/隧道穿透下重连更稳定
  const socket = io({
    reconnection: true,
    reconnectionAttempts: Infinity,
    reconnectionDelay: 600,
    reconnectionDelayMax: 3000,
    timeout: 12000,
  });
  const voice = new Voice();
  voice.bind(socket);

  const handUI = new HandUI({
    handEl: $('#hand'),
    tableEl: $('#table'),
    bottomEl: $('.bottom'),
    getGame: () => S.game,
    isGameScreen: () => S.screen === 'game',
    getSelected: () => S.selected,
    setSelected: (next) => { S.selected = next; },
    onChange: (opts) => {
      if (opts && opts.resetClaimManual) S.claimManual = false;
      onSelectionChange();
    },
  });

  // =========================================================== 工具与确认弹窗
  function toast(text, type) {
    const el = document.createElement('div');
    el.className = 'toast' + (type === 'err' ? ' err' : '');
    el.innerHTML = text;
    $('#toasts').appendChild(el);
    setTimeout(() => { el.style.transition = 'opacity .3s'; el.style.opacity = '0'; }, 2600);
    setTimeout(() => el.remove(), 3000);
  }
  const now = () => Date.now() + S.offset;
  function emit(ev, data = {}) {
    if (!socket.connected) {
      toast('⚠️ 正在重连服务器，请稍候再试…', 'err');
      socket.connect();
      return Promise.resolve({ error: '连接已断开' });
    }
    return new Promise((resolve) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        toast('⚠️ 网络响应超时，正在同步状态…', 'err');
        socket.emit('sync', {});
        resolve({ error: '请求超时' });
      }, 4500);
      socket.emit(ev, data ?? {}, (r) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (r && r.error) toast(r.error, 'err');
        resolve(r || {});
      });
    });
  }
  function memberOf(pid) { return S.room ? S.room.members.find((m) => m.pid === pid) : null; }
  function isHost() { return S.room && S.room.hostPid === S.you; }
  function showOverlay(id, on) { $('#' + id).classList.toggle('hidden', !on); }
  function seatEl(pi) {
    if (!S.game) return null;
    return pi === S.game.me ? $('#me-seat') : $(`.seat[data-pi="${pi}"]`);
  }
  function setTtsSpeaking(pid, on) {
    if (!pid) return;
    if (on) S.ttsSpeaking.add(pid); else S.ttsSpeaking.delete(pid);
    updateSpeaking();
  }
  async function copyText(t) {
    try { await navigator.clipboard.writeText(t); return true; } catch (e) {
      const ta = document.createElement('textarea');
      ta.value = t; document.body.appendChild(ta); ta.select();
      let ok = false; try { ok = document.execCommand('copy'); } catch (e2) { /* ignore */ }
      ta.remove(); return ok;
    }
  }

  let confirmResolve = null;
  function askConfirm({ icon = '🚪', title = '确认操作', msg = '', okText = '确认退出', cancelText = '取消' }) {
    $('#cf-icon').textContent = icon;
    $('#cf-title').textContent = title;
    $('#cf-msg').innerHTML = msg;
    $('#cf-ok').textContent = okText;
    $('#cf-cancel').textContent = cancelText;
    showOverlay('ov-confirm', true);
    return new Promise((resolve) => { confirmResolve = resolve; });
  }
  function closeConfirm(val) {
    showOverlay('ov-confirm', false);
    if (confirmResolve) { const fn = confirmResolve; confirmResolve = null; fn(val); }
  }
  $('#cf-ok').onclick = () => closeConfirm(true);
  $('#cf-cancel').onclick = () => closeConfirm(false);

  // =========================================================== Socket 连接与移动端后台恢复
  let connBannerTimer = null;
  function showConnBanner(on) {
    clearTimeout(connBannerTimer);
    if (!on) { $('#conn-banner').classList.add('hidden'); return; }
    connBannerTimer = setTimeout(() => {
      if (!socket.connected) $('#conn-banner').classList.remove('hidden');
    }, 1500);
  }
  function doHello() {
    socket.emit('hello', { token: S.token, name: S.name, avatar: S.avatar }, (r) => {
      if (!r) { render(); return; }
      if (r.token) { S.token = r.token; store.set('hupai_token', r.token); }
      if (!r.room) { S.room = null; S.game = null; render(); }
    });
  }
  socket.on('connect', () => {
    showConnBanner(false);
    doHello();
  });
  socket.on('disconnect', () => {
    showConnBanner(true);
    toast('⚠️ 与服务器断开，正在重连…', 'err');
    showOverlay('ov-match', false);
    voice.reset();
  });
  socket.on('connect_error', () => showConnBanner(true));

  // 手机切后台/锁屏/切微信返回前台时，主动检查连接并拉取最新状态，防止黑屏或假死
  function recoverOnForeground() {
    if (document.visibilityState === 'hidden') return;
    if (!socket.connected) {
      showConnBanner(true);
      socket.connect();
    } else {
      socket.emit('sync', {}, (r) => {
        if (r && !r.inRoom && S.room) doHello();
      });
    }
    // 兜底确保始终有可见画面（绝不会只剩纯背景）
    if (!$$('.screen.active').length) render();
  }
  document.addEventListener('visibilitychange', recoverOnForeground);
  window.addEventListener('pageshow', recoverOnForeground);
  window.addEventListener('online', recoverOnForeground);
  socket.on('matchStatus', (d) => {
    if (!d || !d.searching) {
      showOverlay('ov-match', false);
      if (d && d.matched) Sound.play('join');
      return;
    }
    showOverlay('ov-match', true);
    $('#match-sub').textContent = `已找到牌友 ${d.found} / ${d.target}，马上开局…`;
    const slots = [];
    for (let i = 0; i < d.target; i++) {
      const p = d.players && d.players[i];
      if (p) {
        slots.push(`<div class="m-slot ready"><div class="av">${esc(p.avatar)}</div><div class="nm">${esc(p.name)}</div></div>`);
      } else {
        slots.push('<div class="m-slot wait"><div class="av">👤</div><div class="nm muted">匹配中…</div></div>');
      }
    }
    $('#match-slots').innerHTML = slots.join('');
    Sound.play('pop');
  });
  socket.on('config', (c) => {
    S.config = c;
    voice.iceServers = c.iceServers || [];
    if (typeof c.neuralTts === 'boolean') Sound.setNeuralEnabled(c.neuralTts);
  });
  socket.on('kicked', (msg) => { toast(msg, 'err'); voice.leave(); S.room = null; S.game = null; render(); });
  socket.on('toast', (d) => { toast(esc(d.text)); Sound.play('join'); });

  socket.on('state', (d) => {
    const prevGame = S.game;
    S.room = d.room;
    S.you = d.you;
    S.game = d.game || null;
    if (S.game) S.offset = S.game.now - Date.now();
    if (!S.game) {
      S.lastHandIds = null; S.selected.clear(); S.claim = null; S.claimManual = false; S.newIds.clear();
      S.chat = S.chat.slice(-20);
    } else if (!prevGame || (prevGame.phase === 'ended' && S.game.phase === 'roulette')) {
      S.lastHandIds = null; S.selected.clear(); S.claim = null; S.claimManual = false; S.newIds.clear();
    }
    render();
  });

  socket.on('gameEvent', onGameEvent);
  socket.on('emote', ({ pid, text, kind, voiceProfile }) => {
    const m = memberOf(pid);
    const pi = S.game ? S.game.players.findIndex((p) => p.id === pid) : -1;
    if (pi >= 0) GameFX.showBubble(seatEl(pi), esc(text), kind === 'emoji' ? 'big' : '', 2800);
    if (m) S.chat.push({ t: now(), kind: 'chat', text: `<span class="who">${esc(m.avatar)} ${esc(m.name)}</span>：${esc(text)}` });
    if (kind === 'emoji') {
      Sound.play('pop');
    } else {
      Sound.speak(text, {
        voiceProfile: voiceProfile || (m && m.voiceProfile),
        avatar: m && m.avatar,
        seatIdx: pi >= 0 ? pi : 0,
        onStart: () => setTtsSpeaking(pid, true),
        onEnd: () => setTtsSpeaking(pid, false),
      });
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

  // =========================================================== 页面路由
  function setScreen(name) {
    S.screen = name;
    $$('.screen').forEach((s) => s.classList.toggle('active', s.id === 'screen-' + name));
  }

  function render() {
    try {
      if (!S.room) {
        S.askedVoiceRoom = null;
        setScreen('home');
        renderHome();
        ['ov-roulette', 'ov-reveal', 'ov-result', 'ov-voice-ask', 'ov-confirm'].forEach((id) => showOverlay(id, false));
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
      if (S.askedVoiceRoom !== S.room.code) {
        S.askedVoiceRoom = S.room.code;
        if (!voice.active) showOverlay('ov-voice-ask', true);
      }
      updateVoiceButtons();
    } catch (err) {
      console.error('render error:', err);
      if (!$$('.screen.active').length) setScreen(S.room ? (S.game ? 'game' : 'room') : 'home');
    }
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
        store.set('hupai_avatar', S.avatar);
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
    store.set('hupai_name', n);
    return true;
  }
  $('#btn-quick').onclick = async () => {
    if (!saveName()) return;
    Sound.play('select');
    await emit('quickMatch', { name: S.name, avatar: S.avatar });
  };
  $('#btn-cancel-match').onclick = async () => {
    await emit('cancelMatch', {});
    showOverlay('ov-match', false);
  };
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

  // =========================================================== 房间大厅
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
        if (m.isBot) {
          const tm = TIER_META[m.tier] || TIER_META.regular;
          if (host) {
            tags.push(`<button class="tag bot tier-btn" data-tier-pid="${m.pid}" data-next="${tm.next}" title="${tm.title}">${tm.icon} ${tm.label} ↻</button>`);
          } else {
            tags.push(`<span class="tag bot">${tm.icon} ${tm.label}</span>`);
          }
        }
        if (!m.connected) tags.push('<span class="tag off">离线</span>');
        if (m.inVoice) tags.push(`<span class="tag voice">${m.muted ? '🔇' : '🎙️'} 语音</span>`);
        const kick = host && m.pid !== S.you ? `<button class="kick" data-kick="${m.pid}" title="移出">✕</button>` : '';
        seats.push(`<div class="r-seat ${m.pid === S.you ? 'me' : ''}" data-pid="${m.pid}">${kick}
          <div class="av">${esc(m.avatar)}</div><div class="nm">${esc(m.name)}</div><div class="tags">${tags.join('')}</div></div>`);
      } else {
        seats.push(`<div class="r-seat empty ${host ? 'can-add' : ''}" ${host ? 'data-addbot="1"' : ''}>
          <div class="plus">＋</div><div class="small">${host ? '添加拟人 AI（随机档次）' : '等待加入'}</div></div>`);
      }
    }
    $('#room-seats').innerHTML = seats.join('');
    $$('#room-seats [data-kick]').forEach((b) => (b.onclick = (e) => { e.stopPropagation(); emit('kick', { pid: b.dataset.kick }); }));
    $$('#room-seats [data-addbot]').forEach((b) => (b.onclick = () => { emit('addBot', { tier: 'random' }); Sound.play('pop'); }));
    $$('#room-seats [data-tier-pid]').forEach((b) => (b.onclick = (e) => {
      e.stopPropagation();
      emit('setBotTier', { pid: b.dataset.tierPid, tier: b.dataset.next });
      Sound.play('select');
    }));

    $$('.room-settings .seg').forEach((seg) => {
      const key = seg.dataset.key;
      seg.classList.toggle('locked', !host);
      $$('button', seg).forEach((b) => b.classList.toggle('on', String(r.settings[key]) === b.dataset.v));
    });
    $('#settings-hint').textContent = host ? '（点 AI 档次标签可切换 萌新/熟手/影帝）' : '（仅房主可修改）';

    const enough = r.members.length >= 3;
    $('#btn-start').classList.toggle('hidden', !host);
    $('#btn-start').disabled = !enough;
    $('#btn-start').textContent = enough ? '开 始 游 戏' : `还差 ${3 - r.members.length} 人（可加 AI 补位）`;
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

  // =========================================================== 语音控制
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
      toast('🎙️ 已开启语音（你出牌由自己喊，未开麦玩家与 AI 仍自动播报）');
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
  $('#btn-va-yes').onclick = async () => { showOverlay('ov-voice-ask', false); await joinVoice(); };
  $('#btn-va-no').onclick = () => { showOverlay('ov-voice-ask', false); updateVoiceButtons(); toast('🗣️ 已进入自动播报模式（随时可点顶栏开启语音）'); };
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
        hint.textContent = `${who}🗣️ 自动播报模式（采用真人神经语音，随时可开麦）`;
      }
    }
  }
  $$('.js-voice-toggle').forEach((b) => (b.onclick = toggleVoice));
  $$('.js-voice-mute').forEach((b) => (b.onclick = () => voice.setMuted(!voice.muted)));
  function updateSpeaking() {
    if (!S.game) return;
    S.game.players.forEach((p, i) => {
      const el = i === S.game.me ? $('#me-seat') : $(`.seat[data-pi="${i}"]`);
      if (!el) return;
      const isSpk = (i === S.game.me ? S.meSpeaking : S.speaking.has(p.id)) || S.ttsSpeaking.has(p.id);
      el.classList.toggle('speaking', isSpk);
    });
  }

  // =========================================================== 游戏主渲染
  function seatPositions(k) {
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

    if (g.phase === 'roulette' && g.roulette && S.rouletteKey !== g.roulette.at) {
      S.rouletteKey = g.roulette.at;
      GameFX.spinRoulette({ game: g, rl: g.roulette, nowMs: now, getActiveKey: () => S.rouletteKey, showOverlay });
    } else if (g.phase !== 'roulette') {
      showOverlay('ov-roulette', false);
    }

    if (g.phase === 'reveal' && g.reveal && S.revealKey !== g.reveal.at) {
      S.revealKey = g.reveal.at;
      GameFX.showReveal({
        game: g,
        rv: g.reveal,
        seatElOf: seatEl,
        showOverlay,
        onHoldPile: (count, ms) => { S.pileHold = { count, until: now() + ms }; renderPile(); },
        onReleasePile: () => { S.pileHold = null; renderPile(); },
        onSpeakStart: (pid) => setTtsSpeaking(pid, true),
        onSpeakEnd: (pid) => setTtsSpeaking(pid, false),
      });
    } else if (g.phase !== 'reveal') {
      GameFX.hideReveal(showOverlay);
      S.pileHold = null;
    }

    if (g.phase === 'ended') {
      const key = S.room.code + ':' + g.round + ':' + g.winner + ':' + (g.log.length && g.log[g.log.length - 1].t);
      if (S.resultKey !== key) { S.resultKey = key; showResult(); } else renderResultActions();
    } else {
      showOverlay('ov-result', false);
      S.resultKey = null;
    }
  }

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
      if (!p) continue;
      const m = memberOf(p.id);
      $('.avatar', el).textContent = p.avatar;
      $('.nm', el).textContent = p.name;
      const cnt = $('.cnt-num', el);
      cnt.textContent = p.count;
      cnt.classList.toggle('low', p.count <= 3);
      const tag = $('.badge-tag', el);
      const tm = p.tier && TIER_META[p.tier];
      const tagText = !p.connected ? '离线' : p.autopilot ? '托管' : p.isBot ? (tm ? tm.label : 'AI') : '';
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
      let h = `牌堆 <b>${g.pileCount}</b> 张`;
      if (g.currentRank != null) h += ` · 本轮已声称 <b>${g.pileCount}</b> 张「${RL(g.currentRank)}」`;
      if (g.currentRank != null && g.pileCount > limit) h += `<span class="warn">⚠️ 超过理论上限 ${limit} 张，肯定有人在唬！</span>`;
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
    const lastCnt = g.lastPlay && g.phase !== 'reveal' ? Math.min(g.lastPlay.count, show) : 0;
    [...pile.children].forEach((el, i) => el.classList.toggle('last', i >= show - lastCnt));
  }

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

  function renderHand() {
    const g = S.game;
    const hand = g.hand;
    const ids = new Set(hand.map((c) => c.id));
    if (S.lastHandIds) {
      const fresh = hand.filter((c) => !S.lastHandIds.has(c.id));
      if (fresh.length) {
        fresh.forEach((c) => S.newIds.add(c.id));
        setTimeout(() => {
          fresh.forEach((c) => S.newIds.delete(c.id));
          $$('#hand .card.new').forEach((e) => { if (!S.newIds.has(Number(e.dataset.id))) e.classList.remove('new'); });
        }, 2500);
      }
    }
    S.lastHandIds = ids;
    handUI.render(g, S.newIds);
  }
  function onSelectionChange() {
    const g = S.game;
    handUI.syncSelectionClasses();
    if (g && g.currentRank == null && !S.claimManual) {
      const rs = new Set(g.hand.filter((c) => S.selected.has(c.id) && c.r !== 0).map((c) => c.r));
      S.claim = rs.size === 1 ? [...rs][0] : S.claim;
    }
    renderActionBar();
  }
  window.addEventListener('resize', () => { if (S.screen === 'game' && S.game) renderHand(); });

  // =========================================================== 悬浮操作栏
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
            ${msg('🃏 <b>轮到你出新牌</b>：选好手牌，再选择本轮打几', `蓝色角标是你手里真有的张数${counts[0] ? ` · 你有 ${counts[0]} 张王（赖子）` : ''}`)}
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
          const playLabel = nSel ? (voice.active ? `出 ${nSel} 张牌` : `出 ${nSel} 张（随机播报）`) : '请选择要出的牌';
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
    }

    bar.classList.toggle('passive', passive);
    if (bar.dataset.html === html) return;
    bar.dataset.html = html;
    bar.innerHTML = html;
  }

  // 事件委托绑定在 #action-bar 上，避免状态刷新重建按钮时吞掉移动端点击！
  $('#action-bar').addEventListener('click', (e) => {
    const btn = e.target.closest('button');
    if (!btn || btn.disabled) return;
    const g = S.game;
    if (!g) return;
    if (btn.dataset.rank) {
      S.claim = Number(btn.dataset.rank);
      S.claimManual = true;
      Sound.play('select');
      renderActionBar();
      return;
    }
    if (btn.id === 'btn-play') doPlay();
    else if (btn.id === 'btn-pass') doPass();
    else if (btn.id === 'btn-ch') doChallenge(btn);
    else if (btn.id === 'btn-no') doDecline(btn);
    else if (btn.id === 'btn-selr') {
      S.selected.clear();
      g.hand.filter((c) => c.r === g.currentRank).forEach((c) => S.selected.add(c.id));
      Sound.play('select');
      onSelectionChange();
    }
  });

  async function doPlay() {
    const g = S.game;
    if (!g || g.phase !== 'turn' || g.turn !== g.me || S.busyAct) return;
    if (!S.selected.size) return toast('先选择要出的牌', 'err');
    const claim = g.currentRank != null ? g.currentRank : S.claim;
    if (!claim) return toast('请选择要声称的点数（A~K）', 'err');
    S.busyAct = true;
    try {
      const r = await emit('play', { cards: [...S.selected], claim });
      if (r.ok) { S.selected.clear(); S.claim = null; S.claimManual = false; }
    } finally {
      S.busyAct = false;
    }
  }
  async function doChallenge(btn) {
    const g = S.game;
    if (!g || g.phase !== 'challenge' || !g.lastPlay || g.lastPlay.pi === g.me || S.busyAct) return;
    S.busyAct = true;
    if (btn) { btn.disabled = true; btn.textContent = '🔍 翻牌中…'; }
    try {
      const r = await emit('challenge', {});
      if (!r.ok && btn && btn.isConnected) { btn.disabled = false; btn.textContent = '🔍 翻牌！'; }
    } finally {
      S.busyAct = false;
    }
  }
  async function doDecline(btn) {
    const g = S.game;
    if (!g || g.phase !== 'challenge' || !g.lastPlay || g.lastPlay.pi === g.me || S.busyAct) return;
    S.busyAct = true;
    if (btn) btn.disabled = true;
    try {
      const r = await emit('decline', {});
      if (!r.ok && btn && btn.isConnected) btn.disabled = false;
    } finally {
      S.busyAct = false;
    }
  }
  async function doPass() {
    const g = S.game;
    if (!g || !g.canPass || S.busyAct) return;
    S.busyAct = true;
    try {
      await emit('pass', {});
    } finally {
      S.busyAct = false;
    }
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

  // =========================================================== 对局记录 / 聊天 / 顶栏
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

  $('#btn-bgm').onclick = () => { const on = Sound.toggleBgm(); toast(on ? '🎵 已开启背景音乐' : '🔇 已关闭背景音乐'); renderGame(); };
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
      msg: playing ? '当前对局还在进行中，退出后你的座位将由<b>系统自动托管</b>。<br>确定要现在退出吗？' : '确定要离开当前房间并返回首页吗？',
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

  // =========================================================== 游戏事件响应
  function onGameEvent(e) {
    const g = S.game;
    if (!g) return;
    const table = $('#table');
    switch (e.type) {
      case 'turn':
        if (e.pi === g.me) {
          Sound.play('turn');
          if (e.lead) GameFX.bigFx('轮到你出新牌');
        }
        break;
      case 'play': {
        const pileEl = $('#pile');
        const to = GameFX.pointIn(pileEl, table);
        let froms = [];
        if (e.pi === g.me) {
          froms = $$('#hand .card.sel').map((c) => GameFX.pointIn(c, table));
          $$('#hand .card.sel').forEach((c) => (c.style.visibility = 'hidden'));
        }
        if (!froms.length) {
          const se = seatEl(e.pi);
          const p = se ? GameFX.pointIn($('.avatar', se) || se, table) : to;
          froms = Array.from({ length: Math.min(e.count, 8) }, () => p);
        }
        froms = froms.slice(0, 10);
        S.pileHold = { count: g.pileCount, until: now() + 600 };
        setTimeout(() => { S.pileHold = null; if (S.game) renderPile(); }, 620);
        GameFX.flyCards(froms, to, { fromScale: e.pi === g.me ? 1 : 0.5 });
        Sound.play('cards', e.count);

        const actor = g.players[e.pi];
        if (e.byVoice) {
          const bubble = e.isLead ? `🎙️ ${e.count} 张（打「${RL(e.claim)}」）` : `🎙️ 出了 ${e.count} 张`;
          GameFX.showBubble(seatEl(e.pi), bubble, '', 2600);
        } else {
          const disp = e.spokenRank || e.claim;
          Sound.announcePlay(e.count, disp, {
            speechText: e.speechText,
            voiceProfile: e.voiceProfile || (actor && actor.voiceProfile),
            avatar: actor && actor.avatar,
            seatIdx: e.pi,
            onStart: () => actor && setTtsSpeaking(actor.id, true),
            onEnd: () => actor && setTtsSpeaking(actor.id, false),
          });
          GameFX.showBubble(seatEl(e.pi), `${e.count} 个「${RL(disp)}」`, '', 2600);
        }
        if (e.left === 0) setTimeout(() => GameFX.bigFx('最后一手！', true), 300);
        break;
      }
      case 'decline':
        GameFX.showBubble(seatEl(e.pi), '不翻 ✋', '', 1400);
        break;
      case 'pass': {
        GameFX.showBubble(seatEl(e.pi), '不出 🙅', '', 1600);
        Sound.play('pass');
        const actor = g.players[e.pi];
        if (!e.byVoice) {
          Sound.announcePass({
            speechText: e.speechText,
            voiceProfile: e.voiceProfile || (actor && actor.voiceProfile),
            avatar: actor && actor.avatar,
            seatIdx: e.pi,
            onStart: () => actor && setTtsSpeaking(actor.id, true),
            onEnd: () => actor && setTtsSpeaking(actor.id, false),
          });
        }
        break;
      }
      case 'discard':
        toast(`🗑️ 全员不出，牌堆 ${e.count} 张作废`);
        break;
      default:
        break;
    }
  }

  // =========================================================== 结算
  function computeAwards(g) {
    const P = g.players.map((p, i) => ({ ...p, i, ...g.final[i].stats, realBot: g.final[i].isBot, realTier: g.final[i].tier }));
    const awards = [];
    const best = (fn, filter = () => true) => {
      const c = P.filter(filter);
      return c.length ? c.reduce((a, b) => (fn(b) > fn(a) ? b : a)) : null;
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
    GameFX.hideReveal(showOverlay);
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
        const tm = p.realBot && TIER_META[p.realTier];
        const idTag = p.realBot ? ` <span class="tag bot">${tm ? tm.icon + ' ' + tm.label + 'AI' : 'AI'}</span>` : '';
        return `<tr class="${p.i === g.winner ? 'win' : ''} ${p.i === g.me ? 'me' : ''}"><td>${p.i === g.winner ? '🏆 ' : ''}${esc(p.avatar)} ${esc(p.name)}${idTag}${handHtml}</td><td>${p.count}</td><td>${p.plays}</td><td>${p.lies}</td><td>${p.caught}</td><td>${p.catches}</td><td>${p.wrong}</td><td>${p.eaten}</td></tr>`;
      }).join('');
    renderResultActions();
    showOverlay('ov-result', true);
    Sound.play(meWin ? 'win' : 'lose');
    GameFX.confetti(meWin ? 260 : 120);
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
    const mine = (g.phase === 'turn' && g.turn === g.me) || (g.phase === 'challenge' && $('#btn-ch'));
    const sec = Math.ceil(remain / 1000);
    if (mine && sec <= 3 && sec > 0 && sec !== S.lastTick) { S.lastTick = sec; Sound.play('tick'); }
    if (sec > 3) S.lastTick = -1;
  }
  // 首屏立即渲染，绝不因网络慢而卡在空白背景
  render();
  requestAnimationFrame(loop);
  setInterval(() => { if (S.screen === 'game' && S.game) { renderSeats(); renderPile(); } }, 1000);
})();
