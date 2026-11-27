/* 唬牌 · 视觉动效模块（轮盘 / 飞牌 / 3D 翻牌盖章 / 彩纸屑 / 气泡） */
(function () {
  const $ = (s, el = document) => el.querySelector(s);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const cssPx = (name) => parseFloat(getComputedStyle(document.documentElement).getPropertyValue(name)) || 0;
  const RL = (r) => Cards.rankLabel(r);
  const WHEEL_COLORS = ['#e5484d', '#f2a93b', '#31c878', '#4c7dff', '#a855f7'];

  function shade(hex, amt) {
    const n = parseInt(hex.slice(1), 16);
    const c = (v) => Math.max(0, Math.min(255, v + amt));
    return `rgb(${c(n >> 16)},${c((n >> 8) & 255)},${c(n & 255)})`;
  }

  function bigFx(text, red) {
    const el = document.createElement('div');
    el.className = 'big-fx' + (red ? ' red' : '');
    el.textContent = text;
    document.body.appendChild(el);
    setTimeout(() => el.remove(), 1400);
  }

  function pointIn(el, table) {
    const r = el.getBoundingClientRect();
    const t = table.getBoundingClientRect();
    return { x: r.left + r.width / 2 - t.left, y: r.top + r.height / 2 - t.top };
  }

  function flyCards(fromPts, toPt, opts = {}) {
    const fx = $('#fx');
    if (!fx) return;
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

  function showBubble(seatEl, html, cls, ms) {
    if (!seatEl) return;
    const b = $('.bubble', seatEl);
    if (!b) return;
    b.innerHTML = html;
    b.className = 'bubble show ' + (cls || '');
    seatEl.classList.add('has-bubble');
    clearTimeout(b._t);
    b._t = setTimeout(() => {
      b.classList.remove('show');
      seatEl.classList.remove('has-bubble');
    }, ms || 2000);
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
      ctx.save();
      ctx.rotate(a0 + seg / 2);
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.font = `${Math.round(R * 0.2)}px sans-serif`;
      ctx.fillText(players[i].avatar, R * 0.66, 0);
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
    for (let i = 0; i < 24; i++) {
      const a = (i / 24) * Math.PI * 2;
      ctx.beginPath();
      ctx.arc(Math.cos(a) * (R - 12), Math.sin(a) * (R - 12), 5, 0, Math.PI * 2);
      ctx.fillStyle = i % 2 ? '#fff6d0' : '#f2c35b';
      ctx.fill();
    }
    ctx.restore();
  }

  function spinRoulette({ game, rl, nowMs, getActiveKey, showOverlay }) {
    const players = game.players;
    const n = players.length;
    const seg = (Math.PI * 2) / n;
    const ctx = $('#wheel').getContext('2d');
    showOverlay('ov-roulette', true);
    $('#roulette-result').innerHTML = '';
    const elapsed = Math.max(0, nowMs() - rl.at);
    const total = 4400;
    const dur = Math.max(600, total - elapsed);
    const jitter = (Cards.seeded(rl.at % 1000) - 0.5) * seg * 0.6;
    const final = Math.PI * 2 * rl.spins - (rl.target + 0.5) * seg + jitter;
    const t0 = performance.now();
    let lastSeg = -1;
    const ease = (t) => 1 - Math.pow(1 - t, 4);
    const key = rl.at;

    function frame(t) {
      if (getActiveKey() !== key) return;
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
        $('#roulette-result').innerHTML = rl.target === game.me ? '🎉 <b>你</b> 先出牌！' : `🎉 <b>${esc(p2.avatar)} ${esc(p2.name)}</b> 先出牌！`;
        Sound.play('truth');
      }
    }
    requestAnimationFrame(frame);
  }

  // ---- 翻牌揭晓
  let revealTimers = [];
  function showReveal({ game, rv, seatElOf, showOverlay, onHoldPile, onReleasePile, onSpeakStart, onSpeakEnd }) {
    revealTimers.forEach(clearTimeout);
    revealTimers = [];
    const T = (ms, fn) => revealTimers.push(setTimeout(fn, ms));
    const ch = game.players[rv.challenger];
    const tg = game.players[rv.target];
    const meCh = rv.challenger === game.me;
    const meTg = rv.target === game.me;

    $('#reveal-title').innerHTML = `🔍 <b>${meCh ? '你' : esc(ch.name)}</b> 翻开了 <b>${meTg ? '你' : esc(tg.name)}</b> 的牌！`;
    const spokenNote = rv.spokenRank && rv.spokenRank !== rv.claim
      ? `（播报为「${RL(rv.spokenRank)}」）`
      : rv.byVoice ? '（语音喊牌）' : '';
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
    Sound.announceChallenge({
      speechText: rv.speechText,
      voiceProfile: rv.voiceProfile || (ch && ch.voiceProfile),
      avatar: ch && ch.avatar,
      seatIdx: rv.challenger,
      onStart: () => onSpeakStart && ch && onSpeakStart(ch.id),
      onEnd: () => onSpeakEnd && ch && onSpeakEnd(ch.id),
    });
    showBubble(seatElOf(rv.challenger), '翻！🔍', 'red', 1800);
    if (onHoldPile) onHoldPile(rv.count, 4000);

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
      const taker = game.players[rv.taker];
      const meTake = rv.taker === game.me;
      sub.innerHTML = rv.truthful
        ? `${meTake ? '你' : esc(taker.name)} 翻错了，收走 <b style="color:var(--gold)">${rv.count}</b> 张牌 😭`
        : `${meTake ? '你' : esc(taker.name)} 唬牌被抓，收走 <b style="color:var(--gold)">${rv.count}</b> 张牌 🤡`;
      sub.classList.add('show');
      const table = $('#table');
      const pileEl = $('#pile');
      const se = seatElOf(rv.taker);
      if (pileEl && se) {
        const from = pointIn(pileEl, table);
        const to = rv.taker === game.me ? pointIn($('#hand'), table) : pointIn($('.avatar', se) || se, table);
        flyCards(Array.from({ length: Math.min(rv.count, 12) }, () => from), to, { fromScale: 1, toScale: 0.4, stagger: 35, fade: true });
      }
      if (onReleasePile) onReleasePile();
      Sound.play('gulp');
      showBubble(seatElOf(rv.taker), rv.truthful ? '💢' : '😅', 'big', 2000);
      if (rv.truthful) showBubble(seatElOf(rv.target), '😏 我是老实人', '', 2000);
      else showBubble(seatElOf(rv.challenger), '🕵️ 抓到你了', 'green', 2000);
    });
  }

  function hideReveal(showOverlay) {
    if ($('#ov-reveal').classList.contains('hidden')) return;
    revealTimers.forEach(clearTimeout);
    revealTimers = [];
    showOverlay('ov-reveal', false);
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

  window.GameFX = { bigFx, pointIn, flyCards, showBubble, spinRoulette, showReveal, hideReveal, confetti };
})();
