/* 唬牌 · 统一音频模块
 *  1. WebAudio 牌桌合成音效（出牌/翻牌/盖章/倒计时）
 *  2. 经典舒缓牌桌 Bossa Nova 轻爵士 BGM（进语音/播报时自动压低音量）
 *  3. 高拟真神经语音播报（优先播放服务端 /api/tts 微软神经语音 MP3 + 前端 Blob 缓存，失败无缝降级本地语音）
 */
(function () {
  let ctx = null;
  let enabled = localStorage.getItem('hupai_sound') !== 'off';
  let bgmEnabled = localStorage.getItem('hupai_bgm') !== 'off';
  let neuralEnabled = true;

  function ac() {
    if (!ctx) {
      const C = window.AudioContext || window.webkitAudioContext;
      if (!C) return null;
      ctx = new C();
    }
    if (ctx.state === 'suspended') ctx.resume();
    return ctx;
  }

  function unlock() {
    ac();
    if ('speechSynthesis' in window) {
      try { loadLocalVoices(); window.speechSynthesis.resume(); } catch (e) { /* ignore */ }
    }
    if (bgmEnabled) bgm.start();
  }
  ['pointerdown', 'keydown'].forEach((ev) => window.addEventListener(ev, unlock, { once: true }));

  // =========================================================== 1. 牌桌合成音效
  function tone(freq, dur, { type = 'sine', vol = 0.18, at = 0, slide = 0, attack = 0.005 } = {}) {
    const a = ac();
    if (!a) return;
    const t = a.currentTime + at;
    const o = a.createOscillator();
    const g = a.createGain();
    o.type = type;
    o.frequency.setValueAtTime(freq, t);
    if (slide) o.frequency.exponentialRampToValueAtTime(Math.max(30, freq + slide), t + dur);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(vol, t + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(a.destination);
    o.start(t);
    o.stop(t + dur + 0.02);
  }

  function noise(dur, { vol = 0.2, at = 0, freq = 2500, q = 1.2, type = 'bandpass' } = {}) {
    const a = ac();
    if (!a) return;
    const t = a.currentTime + at;
    const len = Math.floor(a.sampleRate * dur);
    const buf = a.createBuffer(1, len, a.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 2);
    const src = a.createBufferSource();
    src.buffer = buf;
    const f = a.createBiquadFilter();
    f.type = type;
    f.frequency.value = freq;
    f.Q.value = q;
    const g = a.createGain();
    g.gain.value = vol;
    src.connect(f).connect(g).connect(a.destination);
    src.start(t);
  }

  const SFX = {
    card() { noise(0.07, { freq: 3200, vol: 0.35 }); noise(0.05, { freq: 900, vol: 0.2, at: 0.02 }); },
    cards(n) { for (let i = 0; i < Math.min(n, 6); i++) noise(0.06, { freq: 2800 + Math.random() * 800, vol: 0.3, at: i * 0.06 }); },
    flip() { noise(0.04, { freq: 4000, vol: 0.3 }); tone(600, 0.06, { type: 'triangle', vol: 0.08, at: 0.02 }); },
    tick() { tone(1200, 0.04, { type: 'square', vol: 0.04 }); },
    wheel() { tone(1700, 0.025, { type: 'square', vol: 0.03 }); },
    turn() { tone(880, 0.18, { vol: 0.14 }); tone(1320, 0.3, { vol: 0.12, at: 0.12 }); },
    challenge() { tone(110, 0.35, { type: 'sawtooth', vol: 0.16, slide: -50 }); noise(0.25, { freq: 400, vol: 0.4, type: 'lowpass' }); },
    truth() { [523, 659, 784, 1046].forEach((f, i) => tone(f, 0.25, { type: 'triangle', vol: 0.13, at: i * 0.08 })); },
    lie() { tone(330, 0.22, { type: 'sawtooth', vol: 0.12, slide: -120 }); tone(220, 0.4, { type: 'sawtooth', vol: 0.12, at: 0.18, slide: -100 }); },
    gulp() { tone(300, 0.2, { vol: 0.15, slide: -180 }); tone(200, 0.25, { vol: 0.12, at: 0.15, slide: -120 }); },
    pop() { tone(700, 0.08, { vol: 0.1, slide: 400 }); },
    pass() { tone(500, 0.1, { type: 'triangle', vol: 0.08 }); tone(400, 0.12, { type: 'triangle', vol: 0.08, at: 0.08 }); },
    win() { [523, 659, 784, 1046, 784, 1046, 1318].forEach((f, i) => tone(f, 0.3, { type: 'triangle', vol: 0.14, at: i * 0.11 })); },
    lose() { [392, 349, 311, 262].forEach((f, i) => tone(f, 0.35, { type: 'triangle', vol: 0.12, at: i * 0.18 })); },
    select() { tone(1500, 0.03, { type: 'sine', vol: 0.05 }); },
    join() { tone(660, 0.12, { vol: 0.1 }); tone(990, 0.15, { vol: 0.1, at: 0.1 }); },
  };

  // =========================================================== 2. 经典牌桌轻爵士 BGM
  const midi = (m) => 440 * Math.pow(2, (m - 69) / 12);
  const PROG = [
    { bass: [41, 48], chord: [57, 60, 64, 67], mel: [[0, 72, 1.5], [2.5, 69, 1], [3.5, 67, 0.5]] },
    { bass: [41, 48], chord: [57, 60, 64, 67], mel: [[0.5, 69, 2], [3, 65, 1]] },
    { bass: [43, 50], chord: [58, 62, 65, 69], mel: [[0, 70, 1.5], [2, 69, 1], [3.5, 67, 0.5]] },
    { bass: [48, 43], chord: [58, 62, 64, 69], mel: [[0.5, 67, 2], [3, 64, 1]] },
    { bass: [45, 52], chord: [55, 60, 64, 67], mel: [[0, 72, 1.5], [2, 74, 1], [3.5, 72, 0.5]] },
    { bass: [50, 45], chord: [57, 60, 64, 69], mel: [[0.5, 69, 1.5], [2.5, 67, 1.5]] },
    { bass: [43, 50], chord: [58, 62, 65, 69], mel: [[0, 65, 1.5], [2, 67, 1], [3, 69, 1]] },
    { bass: [48, 43], chord: [58, 62, 64, 67], mel: [[0.5, 67, 2.5]] },
  ];

  const bgm = {
    playing: false,
    master: null,
    timer: null,
    step: 0,
    nextTime: 0,
    duckVoice: false,
    duckTts: false,
    baseVol: 0.20,

    _ensureBus() {
      const a = ac();
      if (!a) return null;
      if (!this.master) {
        this.master = a.createGain();
        this.master.gain.value = 0.0001;
        const lp = a.createBiquadFilter();
        lp.type = 'lowpass';
        lp.frequency.value = 2600;
        this.master.connect(lp).connect(a.destination);
      }
      return a;
    },

    _targetVol() {
      if (!this.playing || !bgmEnabled) return 0.0001;
      let v = this.baseVol;
      if (this.duckVoice) v *= 0.28;
      if (this.duckTts) v *= 0.42;
      return Math.max(0.0001, v);
    },

    _updateGain(fade = 0.32) {
      const a = ac();
      if (!a || !this.master) return;
      const t = a.currentTime;
      this.master.gain.cancelScheduledValues(t);
      this.master.gain.setValueAtTime(Math.max(0.0001, this.master.gain.value), t);
      this.master.gain.linearRampToValueAtTime(this._targetVol(), t + fade);
    },

    _epiano(a, freq, at, dur, vol) {
      const o1 = a.createOscillator();
      const o2 = a.createOscillator();
      const g = a.createGain();
      o1.type = 'sine';
      o2.type = 'triangle';
      o1.frequency.setValueAtTime(freq, at);
      o2.frequency.setValueAtTime(freq * 2, at);
      const g2 = a.createGain();
      g2.gain.setValueAtTime(0.16, at);
      g2.gain.exponentialRampToValueAtTime(0.01, at + Math.min(0.4, dur));
      g.gain.setValueAtTime(0.0001, at);
      g.gain.linearRampToValueAtTime(vol, at + 0.025);
      g.gain.exponentialRampToValueAtTime(0.0001, at + dur);
      o1.connect(g);
      o2.connect(g2).connect(g);
      g.connect(this.master);
      o1.start(at); o2.start(at);
      o1.stop(at + dur + 0.04); o2.stop(at + dur + 0.04);
    },

    _bass(a, freq, at, dur, vol) {
      const o = a.createOscillator();
      const lp = a.createBiquadFilter();
      const g = a.createGain();
      o.type = 'triangle';
      o.frequency.setValueAtTime(freq, at);
      lp.type = 'lowpass';
      lp.frequency.value = 340;
      g.gain.setValueAtTime(0.0001, at);
      g.gain.linearRampToValueAtTime(vol, at + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, at + dur);
      o.connect(lp).connect(g).connect(this.master);
      o.start(at);
      o.stop(at + dur + 0.04);
    },

    _brush(a, at, accent) {
      const dur = 0.045;
      const len = Math.floor(a.sampleRate * dur);
      const buf = a.createBuffer(1, len, a.sampleRate);
      const d = buf.getChannelData(0);
      for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / len);
      const src = a.createBufferSource();
      src.buffer = buf;
      const hp = a.createBiquadFilter();
      hp.type = 'highpass';
      hp.frequency.value = 5200;
      const g = a.createGain();
      g.gain.value = accent ? 0.05 : 0.025;
      src.connect(hp).connect(g).connect(this.master);
      src.start(at);
    },

    _scheduleBar(a, barIdx, t0, beat) {
      const bar = PROG[barIdx % PROG.length];
      const phraseB = Math.floor(barIdx / PROG.length) % 2 === 1;
      this._bass(a, midi(bar.bass[0]), t0, beat * 1.4, 0.34);
      this._bass(a, midi(bar.bass[1]), t0 + beat * 1.5, beat * 0.5, 0.22);
      this._bass(a, midi(bar.bass[1]), t0 + beat * 2.0, beat * 1.4, 0.3);
      this._bass(a, midi(bar.bass[0]), t0 + beat * 3.5, beat * 0.5, 0.2);

      const compBeats = barIdx % 2 === 0 ? [0, 1.5, 3] : [0.5, 2, 3.5];
      for (const cb of compBeats) {
        const at = t0 + cb * beat;
        bar.chord.forEach((m, idx) => this._epiano(a, midi(m), at + idx * 0.015, beat * 1.4, 0.09));
      }
      for (const [mb, note, len] of bar.mel) {
        if (phraseB && mb > 2 && barIdx % 2 === 1) continue;
        const n = phraseB && mb === 0 ? note + (barIdx % 4 === 0 ? 0 : -2) : note;
        this._epiano(a, midi(n), t0 + mb * beat, len * beat * 1.15, 0.12);
      }
      for (let i = 0; i < 8; i++) this._brush(a, t0 + i * (beat * 0.5), i % 2 === 0);
    },

    start() {
      if (!bgmEnabled || this.playing) return;
      const a = this._ensureBus();
      if (!a) return;
      this.playing = true;
      this.nextTime = a.currentTime + 0.08;
      this._updateGain(1.0);
      const beat = 60 / 88;
      const barDur = beat * 4;
      const tick = () => {
        if (!this.playing) return;
        const now = a.currentTime;
        if (this.nextTime < now - 0.5) this.nextTime = now + 0.05;
        while (this.nextTime < now + 1.2) {
          this._scheduleBar(a, this.step++, this.nextTime, beat);
          this.nextTime += barDur;
        }
      };
      tick();
      this.timer = setInterval(tick, 350);
    },

    stop() {
      if (!this.playing) return;
      this.playing = false;
      clearInterval(this.timer);
      this.timer = null;
      this._updateGain(0.35);
    },

    setDuckVoice(on) { this.duckVoice = !!on; this._updateGain(0.28); },
    setDuckTts(on) { this.duckTts = !!on; this._updateGain(0.2); },
  };

  // =========================================================== 3. 神经真人语音播报 + 本地降级
  const AVATAR_VOICE = {
    '😎': { voice: 'zh-CN-YunjianNeural', rate: '+2%', pitch: '-4Hz', g: 'm', p: 0.84, r: 1.04, s: 'boss' },
    '🤠': { voice: 'zh-CN-YunjianNeural', rate: '+5%', pitch: '-2Hz', g: 'm', p: 0.88, r: 1.10, s: 'boss' },
    '🐯': { voice: 'zh-CN-YunjianNeural', rate: '+4%', pitch: '-6Hz', g: 'm', p: 0.78, r: 1.08, s: 'boss' },
    '🐮': { voice: 'zh-CN-YunjianNeural', rate: '+0%', pitch: '-5Hz', g: 'm', p: 0.80, r: 1.04, s: 'boss' },
    '🗿': { voice: 'zh-CN-YunyangNeural', rate: '-4%', pitch: '-6Hz', g: 'm', p: 0.74, r: 0.96, s: 'calm' },
    '😈': { voice: 'zh-CN-YunyangNeural', rate: '+4%', pitch: '-2Hz', g: 'm', p: 0.86, r: 1.08, s: 'sly' },
    '🥸': { voice: 'zh-CN-YunxiaNeural',  rate: '+2%', pitch: '-2Hz', g: 'm', p: 0.94, r: 1.02, s: 'sly' },
    '🤡': { voice: 'zh-CN-YunxiaNeural',  rate: '+8%', pitch: '+6Hz', g: 'm', p: 1.20, r: 1.18, s: 'sly' },
    '🐵': { voice: 'zh-CN-YunxiaNeural',  rate: '+8%', pitch: '+4Hz', g: 'm', p: 1.18, r: 1.20, s: 'sly' },
    '😀': { voice: 'zh-CN-YunxiNeural',   rate: '+4%', pitch: '+0Hz', g: 'm', p: 1.02, r: 1.10, s: 'lively' },
    '🐶': { voice: 'zh-CN-YunxiNeural',   rate: '+6%', pitch: '+2Hz', g: 'm', p: 1.05, r: 1.12, s: 'lively' },
    '🐸': { voice: 'zh-TW-YunJheNeural',  rate: '+6%', pitch: '+4Hz', g: 'm', p: 1.14, r: 1.14, s: 'lively' },
    '🤓': { voice: 'zh-CN-YunyangNeural', rate: '+8%', pitch: '+2Hz', g: 'm', p: 1.06, r: 1.18, s: 'calm' },
    '🦊': { voice: 'zh-CN-liaoning-XiaobeiNeural', rate: '+5%', pitch: '+0Hz', g: 'f', p: 1.04, r: 1.14, s: 'sly' },
    '👻': { voice: 'zh-CN-liaoning-XiaobeiNeural', rate: '+4%', pitch: '+4Hz', g: 'f', p: 1.22, r: 1.05, s: 'sly' },
    '🐱': { voice: 'zh-CN-XiaoyiNeural',  rate: '+6%', pitch: '+4Hz', g: 'f2', p: 1.22, r: 1.14, s: 'cute' },
    '🐼': { voice: 'zh-TW-HsiaoChenNeural', rate: '-2%', pitch: '+0Hz', g: 'f2', p: 0.96, r: 0.96, s: 'cute' },
    '🐣': { voice: 'zh-CN-XiaoyiNeural',  rate: '+6%', pitch: '+8Hz', g: 'f2', p: 1.30, r: 1.16, s: 'cute' },
    '🐧': { voice: 'zh-CN-XiaoxiaoNeural', rate: '+4%', pitch: '+4Hz', g: 'f2', p: 1.14, r: 1.10, s: 'cute' },
    '🦉': { voice: 'zh-CN-XiaoxiaoNeural', rate: '-2%', pitch: '-4Hz', g: 'f', p: 0.90, r: 0.98, s: 'calm' },
  };

  function resolveVoiceProfile(voiceProfile, avatar, seatIdx = 0) {
    const av = (avatar && AVATAR_VOICE[avatar]) || { voice: 'zh-CN-XiaoxiaoNeural', rate: '+4%', pitch: '+0Hz', g: 'f', p: 1.05, r: 1.08, s: 'lively' };
    if (voiceProfile && voiceProfile.voice) {
      return {
        ...av,
        voice: voiceProfile.voice,
        rate: voiceProfile.rate || av.rate,
        pitch: voiceProfile.pitch || av.pitch,
        s: voiceProfile.style || av.s,
      };
    }
    return av;
  }

  // 本地 WebSpeech 降级池
  let localPools = { male: [], female: [], all: [] };
  function loadLocalVoices() {
    if (!('speechSynthesis' in window)) return;
    const list = window.speechSynthesis.getVoices() || [];
    const zh = list.filter((v) => /zh|cmn|chinese/i.test(v.lang) || /chinese|中文|普通话|huihui|yaoyao|kangkang|xiaoxiao/i.test(v.name));
    if (!zh.length) return;
    const localZh = zh.filter((v) => v.localService);
    const pool = localZh.length ? localZh : zh;
    pool.sort((a, b) => (/zh[-_]?CN/i.test(b.lang) ? 1 : 0) - (/zh[-_]?CN/i.test(a.lang) ? 1 : 0));
    const male = pool.filter((v) => /kangkang|yunxi|yunyang|male|男/i.test(v.name));
    localPools = { male, female: pool.filter((v) => !male.includes(v)), all: pool };
  }
  if ('speechSynthesis' in window) {
    loadLocalVoices();
    window.speechSynthesis.onvoiceschanged = loadLocalVoices;
  }

  const blobCache = new Map(); // url -> objectUrl
  let curAudio = null;
  let curCleanup = null;
  let speakSeq = 0;
  let activeUtterance = null;
  let fallbackDelay = null;
  let ttsTimer = null;

  function stopCurrentSpeech() {
    speakSeq++;
    clearTimeout(fallbackDelay);
    clearTimeout(ttsTimer);
    if (curCleanup) { curCleanup(); curCleanup = null; }
    if (curAudio) {
      try { curAudio.pause(); curAudio.src = ''; } catch (e) { /* ignore */ }
      curAudio = null;
    }
    if ('speechSynthesis' in window) {
      try { window.speechSynthesis.cancel(); } catch (e) { /* ignore */ }
    }
    activeUtterance = null;
    bgm.setDuckTts(false);
  }

  function cleanText(text) {
    return String(text || '')
      .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE00}-\u{FE0F}]/gu, '')
      .replace(/～+/g, '')
      .trim();
  }

  async function fetchNeuralBlob(text, vp) {
    const q = new URLSearchParams({
      text,
      voice: vp.voice || 'zh-CN-XiaoxiaoNeural',
      rate: vp.rate || '+4%',
      pitch: vp.pitch || '+0Hz',
    });
    const url = '/api/tts?' + q.toString();
    if (blobCache.has(url)) return blobCache.get(url);

    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 5500);
    try {
      const res = await fetch(url, { signal: ctrl.signal });
      clearTimeout(t);
      if (res.status !== 200) return null;
      const blob = await res.blob();
      if (!blob || blob.size < 200) return null;
      const objUrl = URL.createObjectURL(blob);
      if (blobCache.size > 160) {
        const firstKey = blobCache.keys().next().value;
        URL.revokeObjectURL(blobCache.get(firstKey));
        blobCache.delete(firstKey);
      }
      blobCache.set(url, objUrl);
      return objUrl;
    } catch (e) {
      clearTimeout(t);
      return null;
    }
  }

  function speakLocalFallback(text, vp, seatIdx, seq, onStart, onEnd) {
    if (!enabled || seq !== speakSeq || !('speechSynthesis' in window)) {
      if (onEnd) onEnd();
      return;
    }
    if (!localPools.all.length) loadLocalVoices();
    const synth = window.speechSynthesis;
    const go = () => {
      if (seq !== speakSeq) return;
      const u = new SpeechSynthesisUtterance(text);
      u.lang = 'zh-CN';
      const v = vp.g === 'm' && localPools.male.length
        ? localPools.male[Math.abs(seatIdx) % localPools.male.length]
        : localPools.female[0] || localPools.all[0] || null;
      if (v) u.voice = v;
      u.rate = Math.max(0.8, Math.min(1.4, vp.r || 1.08));
      u.pitch = Math.max(0.65, Math.min(1.45, vp.p || 1.0));
      u.volume = 1.0;
      activeUtterance = u;
      bgm.setDuckTts(true);
      let finished = false;
      const done = () => {
        if (finished) return;
        finished = true;
        if (activeUtterance === u) activeUtterance = null;
        clearTimeout(ttsTimer);
        bgm.setDuckTts(false);
        if (onEnd) onEnd();
      };
      curCleanup = done;
      u.onstart = () => { if (onStart) onStart(); };
      u.onend = done;
      u.onerror = done;
      ttsTimer = setTimeout(done, 4500);
      if (synth.paused) synth.resume();
      if (onStart) onStart();
      synth.speak(u);
    };
    if (synth.speaking || synth.pending) {
      synth.cancel();
      fallbackDelay = setTimeout(go, 45);
    } else {
      go();
    }
  }

  /**
   * 播放真人级神经语音（支持 onStart / onEnd 回调驱动头像说话光环）
   */
  async function speak(text, opts = {}) {
    if (!enabled) return;
    const clean = cleanText(text);
    if (!clean) return;
    stopCurrentSpeech();
    const seq = speakSeq;
    const vp = resolveVoiceProfile(opts.voiceProfile, opts.avatar, opts.seatIdx || 0);
    const onStart = typeof opts.onStart === 'function' ? opts.onStart : null;
    const onEnd = typeof opts.onEnd === 'function' ? opts.onEnd : null;

    if (neuralEnabled) {
      const objUrl = await fetchNeuralBlob(clean, vp);
      if (seq !== speakSeq || !enabled) return;
      if (objUrl) {
        const audio = new Audio(objUrl);
        audio.volume = 1.0;
        curAudio = audio;
        bgm.setDuckTts(true);
        let finished = false;
        const done = () => {
          if (finished) return;
          finished = true;
          clearTimeout(ttsTimer);
          if (curAudio === audio) curAudio = null;
          if (curCleanup === done) curCleanup = null;
          bgm.setDuckTts(false);
          if (onEnd) onEnd();
        };
        curCleanup = done;
        audio.onended = done;
        audio.onerror = () => {
          done();
          speakLocalFallback(clean, vp, opts.seatIdx || 0, seq, onStart, onEnd);
        };
        ttsTimer = setTimeout(done, 8000);
        if (onStart) onStart();
        try {
          await audio.play();
          return;
        } catch (e) {
          done();
          return;
        }
      }
    }
    speakLocalFallback(clean, vp, opts.seatIdx || 0, seq, onStart, onEnd);
  }

  const RANK_SPEAK = ['王', 'A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
  const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
  const countText = (n) => (n === 1 ? '一个' : n === 2 ? '两个' : `${n}个`);

  function announcePlay(count, rank, opts = {}) {
    const core = `${countText(count)}${RANK_SPEAK[rank] || rank}`;
    const text = opts.speechText || (count >= 4 ? pick([`看好了，${core}！`, `走你，${core}！`]) : pick([`${core}`, `来，${core}`, `跟个${core}`]));
    speak(text, opts);
  }

  function announcePass(opts = {}) {
    const text = opts.speechText || pick(['不出', '过啦', '先不出']);
    speak(text, opts);
  }

  function announceChallenge(opts = {}) {
    const text = opts.speechText || pick(['我不信，翻牌！', '翻开看看！', '翻他！']);
    speak(text, opts);
  }

  function announceRevealResult(truthful) {
    const text = truthful
      ? pick(['哈哈，真的是真牌！', '冤枉好人啦，是真的！'])
      : pick(['抓到了！果然在唬牌！', '哈哈，唬牌被抓现行！']);
    speak(text, { voiceProfile: { voice: 'zh-CN-XiaoxiaoNeural', rate: '+8%', pitch: '+2Hz' } });
  }

  window.Sound = {
    play(name, arg) {
      if (!enabled || !SFX[name]) return;
      try { SFX[name](arg); } catch (e) { /* ignore */ }
    },
    speak,
    announcePlay,
    announcePass,
    announceChallenge,
    announceRevealResult,
    setNeuralEnabled(on) { neuralEnabled = !!on; },
    get enabled() { return enabled; },
    toggle() {
      enabled = !enabled;
      localStorage.setItem('hupai_sound', enabled ? 'on' : 'off');
      if (!enabled) stopCurrentSpeech();
      return enabled;
    },
    get bgmEnabled() { return bgmEnabled; },
    toggleBgm() {
      bgmEnabled = !bgmEnabled;
      localStorage.setItem('hupai_bgm', bgmEnabled ? 'on' : 'off');
      if (bgmEnabled) bgm.start();
      else bgm.stop();
      return bgmEnabled;
    },
    setVoiceDuck(on) { bgm.setDuckVoice(on); },
    ensureBgm() { if (bgmEnabled) bgm.start(); },
    ctx: () => ac(),
  };
})();
