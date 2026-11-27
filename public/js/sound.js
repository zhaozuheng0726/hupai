/* 唬牌 · 合成音效 + 经典牌桌背景音乐 + 中文语音播报 */
(function () {
  let ctx = null;
  let enabled = localStorage.getItem('hupai_sound') !== 'off';
  let bgmEnabled = localStorage.getItem('hupai_bgm') !== 'off';

  function ac() {
    if (!ctx) {
      const C = window.AudioContext || window.webkitAudioContext;
      if (!C) return null;
      ctx = new C();
    }
    if (ctx.state === 'suspended') ctx.resume();
    return ctx;
  }

  // 首次用户交互后解锁音频、预热语音引擎并按需启动背景音乐
  function unlock() {
    ac();
    if ('speechSynthesis' in window) {
      try {
        loadVoices();
        window.speechSynthesis.resume();
      } catch (e) { /* ignore */ }
    }
    if (bgmEnabled) bgm.start();
  }
  ['pointerdown', 'keydown'].forEach((ev) => window.addEventListener(ev, unlock, { once: true }));

  // =========================================================== 基础音效合成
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

  const S = {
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

  // =========================================================== 经典舒缓牌桌 BGM（Bossa Lounge 轻爵士）
  const midi = (m) => 440 * Math.pow(2, (m - 69) / 12);

  // 8 小节温暖的牌桌轻爵士和声（F 大调 Bossa Nova，类似经典棋牌室轻音乐）
  const PROG = [
    // Fmaj7 | Fmaj7 | Gm7 | C9 | Am7 | Dm7 | Gm7 | C13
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
    baseVol: 0.22,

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
      if (this.duckTts) v *= 0.45;
      return Math.max(0.0001, v);
    },

    _updateGain(fade = 0.35) {
      const a = ac();
      if (!a || !this.master) return;
      const t = a.currentTime;
      this.master.gain.cancelScheduledValues(t);
      this.master.gain.setValueAtTime(Math.max(0.0001, this.master.gain.value), t);
      this.master.gain.linearRampToValueAtTime(this._targetVol(), t + fade);
    },

    _epiano(a, freq, at, dur, vol) {
      // 温暖电钢琴（基音 + 轻微二倍泛音）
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
      g.gain.value = accent ? 0.055 : 0.028;
      src.connect(hp).connect(g).connect(this.master);
      src.start(at);
    },

    _scheduleBar(a, barIdx, t0, beat) {
      const bar = PROG[barIdx % PROG.length];
      const phraseB = Math.floor(barIdx / PROG.length) % 2 === 1;
      // Bossa 贝斯律动：第1拍、第2.5拍、第3拍、第4.5拍
      this._bass(a, midi(bar.bass[0]), t0, beat * 1.4, 0.34);
      this._bass(a, midi(bar.bass[1]), t0 + beat * 1.5, beat * 0.5, 0.22);
      this._bass(a, midi(bar.bass[1]), t0 + beat * 2.0, beat * 1.4, 0.3);
      this._bass(a, midi(bar.bass[0]), t0 + beat * 3.5, beat * 0.5, 0.2);

      // 柔和电钢琴和弦切分伴奏
      const compBeats = barIdx % 2 === 0 ? [0, 1.5, 3] : [0.5, 2, 3.5];
      for (const cb of compBeats) {
        const at = t0 + cb * beat;
        bar.chord.forEach((m, idx) => {
          this._epiano(a, midi(m), at + idx * 0.015, beat * 1.4, 0.095);
        });
      }

      // 轻柔旋律（A 段正常演奏，B 段适度留白与变化，耐听不吵）
      for (const [mb, note, len] of bar.mel) {
        if (phraseB && mb > 2 && barIdx % 2 === 1) continue;
        const n = phraseB && mb === 0 ? note + (barIdx % 4 === 0 ? 0 : -2) : note;
        this._epiano(a, midi(n), t0 + mb * beat, len * beat * 1.15, 0.13);
      }

      // 极轻柔爵士沙锤
      for (let i = 0; i < 8; i++) {
        this._brush(a, t0 + i * (beat * 0.5), i % 2 === 0);
      }
    },

    start() {
      if (!bgmEnabled || this.playing) return;
      const a = this._ensureBus();
      if (!a) return;
      this.playing = true;
      this.nextTime = a.currentTime + 0.08;
      this._updateGain(1.0);
      const beat = 60 / 88; // 88 BPM 舒缓节奏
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

    setDuckVoice(on) {
      this.duckVoice = !!on;
      this._updateGain(0.3);
    },

    setDuckTts(on) {
      this.duckTts = !!on;
      this._updateGain(0.2);
    },
  };

  // =========================================================== 中文语音播报（按头像定制音色 + 语气）
  let voicePools = { male: [], female: [], all: [] };

  function loadVoices() {
    if (!('speechSynthesis' in window)) return;
    const list = window.speechSynthesis.getVoices() || [];
    if (!list.length) return;
    const zh = list.filter(
      (v) => /zh|cmn|chinese/i.test(v.lang) || /chinese|中文|普通话|huihui|yaoyao|kangkang|xiaoxiao|yunxi|yunyang/i.test(v.name)
    );
    if (!zh.length) return;
    // 优先使用本机离线中文语音（localService === true），彻底避免在线语音超时卡顿
    const localZh = zh.filter((v) => v.localService);
    const pool = localZh.length ? localZh : zh;
    // 尽量把 zh-CN 排在前面
    pool.sort((a, b) => (/zh[-_]?CN/i.test(b.lang) ? 1 : 0) - (/zh[-_]?CN/i.test(a.lang) ? 1 : 0));
    const male = pool.filter((v) => /kangkang|yunxi|yunyang|yunjian|yunze|male|男/i.test(v.name));
    const female = pool.filter((v) => !male.includes(v));
    voicePools = { male, female, all: pool };
  }
  if ('speechSynthesis' in window) {
    loadVoices();
    window.speechSynthesis.onvoiceschanged = loadVoices;
  }

  // 每个头像对应的专属音色与说话性格：
  //   g: 'm'(偏男声/低沉) | 'f'(偏女声/清亮) | 'f2'(第二女声/软萌)
  //   p: 音高(0.72~1.34)   r: 语速(0.95~1.22)
  //   s: 性格风格 'boss'(霸气) | 'sly'(狡黠) | 'cute'(俏皮软萌) | 'calm'(沉稳冷静) | 'lively'(活泼)
  const AVATAR_PROFILES = {
    '😎': { g: 'm',  p: 0.84, r: 1.04, s: 'boss' },   // 赌神/酷哥：低沉稳重
    '🤠': { g: 'm',  p: 0.88, r: 1.12, s: 'boss' },   // 牛仔：豪爽
    '🗿': { g: 'm',  p: 0.74, r: 0.96, s: 'calm' },   // 扑克脸：超低沉冷静
    '🐯': { g: 'm',  p: 0.78, r: 1.10, s: 'boss' },   // 铁头娃：粗犷有力
    '🐮': { g: 'm',  p: 0.80, r: 1.06, s: 'boss' },   // 吹牛大王：浑厚豪迈
    '😈': { g: 'm',  p: 0.86, r: 1.08, s: 'sly' },    // 坏笑：低沉狡黠
    '🥸': { g: 'm',  p: 0.94, r: 1.02, s: 'sly' },    // 伪装者：戏谑
    '🦊': { g: 'f',  p: 1.04, r: 1.16, s: 'sly' },    // 老狐狸：轻快狡猾
    '🤡': { g: 'm',  p: 1.20, r: 1.20, s: 'sly' },    // 小丑：夸张跳脱
    '🤓': { g: 'm',  p: 1.06, r: 1.20, s: 'calm' },   // 算盘精：语速快机灵
    '🦉': { g: 'f',  p: 0.90, r: 0.98, s: 'calm' },   // 猫头鹰：沉稳知性
    '😀': { g: 'm',  p: 1.02, r: 1.10, s: 'lively' }, // 阳光
    '🐶': { g: 'm',  p: 1.05, r: 1.14, s: 'lively' }, // 爽朗
    '🐸': { g: 'm',  p: 1.14, r: 1.15, s: 'lively' }, // 幽默轻快
    '🐵': { g: 'm',  p: 1.18, r: 1.22, s: 'sly' },    // 笑面虎：调皮机敏
    '🐱': { g: 'f2', p: 1.22, r: 1.14, s: 'cute' },   // 戏精小美：俏皮甜美
    '🐼': { g: 'f2', p: 0.96, r: 0.96, s: 'cute' },   // 诚实的阿宝：软糯慢悠悠
    '🐣': { g: 'f2', p: 1.32, r: 1.16, s: 'cute' },   // 小迷糊：清脆可爱
    '🐧': { g: 'f2', p: 1.16, r: 1.10, s: 'cute' },   // 企鹅：呆萌俏皮
    '👻': { g: 'f',  p: 1.26, r: 1.05, s: 'sly' },    // 幽灵：飘忽神秘
  };

  function getProfile(avatar, seatIdx = 0) {
    if (avatar && AVATAR_PROFILES[avatar]) return AVATAR_PROFILES[avatar];
    const fallback = [
      { g: 'm',  p: 0.88, r: 1.08, s: 'lively' },
      { g: 'f',  p: 1.14, r: 1.12, s: 'cute' },
      { g: 'm',  p: 0.78, r: 1.02, s: 'boss' },
      { g: 'f2', p: 1.24, r: 1.15, s: 'sly' },
      { g: 'm',  p: 1.04, r: 1.06, s: 'calm' },
    ];
    return fallback[Math.abs(seatIdx) % fallback.length];
  }

  function pickVoiceFor(profile, seatIdx = 0) {
    if (!voicePools.all.length) loadVoices();
    const { male, female, all } = voicePools;
    if (!all.length) return null;
    if (profile.g === 'm' && male.length) return male[Math.abs(seatIdx) % male.length];
    if (profile.g === 'f2' && female.length > 1) return female[1];
    if ((profile.g === 'f' || profile.g === 'f2') && female.length) return female[0];
    return all[Math.abs(seatIdx) % all.length];
  }

  const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

  let ttsTimer = null;
  let speakDelayTimer = null;
  let activeUtterance = null; // 防止 Chrome GC 回收正在朗读的 Utterance

  function speak(text, { rate = 1.08, pitch = 1.0, vol = 1.0, interrupt = true, avatar = null, seatIdx = 0 } = {}) {
    if (!enabled || !text || !('speechSynthesis' in window)) return;
    try {
      const synth = window.speechSynthesis;
      clearTimeout(speakDelayTimer);
      const prof = avatar ? getProfile(avatar, seatIdx) : null;

      const doSpeak = (useVoice) => {
        const u = new SpeechSynthesisUtterance(text);
        u.lang = 'zh-CN';
        const v = useVoice ? (prof ? pickVoiceFor(prof, seatIdx) : pickVoiceFor({ g: 'f' }, seatIdx)) : null;
        if (v) u.voice = v;
        u.rate = clamp(rate, 0.75, 1.5);
        u.pitch = clamp(pitch, 0.6, 1.55);
        u.volume = vol;
        activeUtterance = u;
        clearTimeout(ttsTimer);
        bgm.setDuckTts(true);
        const done = () => {
          if (activeUtterance === u) activeUtterance = null;
          clearTimeout(ttsTimer);
          bgm.setDuckTts(false);
        };
        u.onend = done;
        u.onerror = () => {
          if (useVoice && v && !v.localService) {
            doSpeak(false);
          } else {
            done();
          }
        };
        ttsTimer = setTimeout(done, 4500);
        if (synth.paused) synth.resume();
        synth.speak(u);
      };

      // Chrome/Edge 经典坑：刚 cancel() 完同一 tick 立刻 speak() 容易被静默吞掉，延迟 45ms 再播
      if (interrupt && (synth.speaking || synth.pending)) {
        synth.cancel();
        speakDelayTimer = setTimeout(() => doSpeak(true), 45);
      } else {
        doSpeak(true);
      }
    } catch (e) { /* ignore */ }
  }

  const RANK_SPEAK = ['王', 'A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];

  function countText(n) {
    if (n === 1) return '一个';
    if (n === 2) return '两个';
    return `${n}个`;
  }

  function announcePlay(count, rank, seatIdx = 0, avatar = null) {
    const prof = getProfile(avatar, seatIdx);
    const core = `${countText(count)}${RANK_SPEAK[rank] || rank}`;
    let line = core;
    if (count >= 4) {
      line = pick([`看好了，${core}！`, `走你，${core}！`, `直接来，${core}！`]);
    } else if (prof.s === 'boss') {
      line = pick([`来，${core}！`, `${core}！`, `走你，${core}！`]);
    } else if (prof.s === 'sly') {
      line = pick([`嘿嘿，${core}！`, `嗯，${core}吧！`, `${core}～`]);
    } else if (prof.s === 'cute') {
      line = pick([`我出${core}哦！`, `${core}呀！`, `来个${core}～`]);
    } else if (prof.s === 'calm') {
      line = pick([`${core}。`, `出，${core}。`]);
    } else {
      line = pick([`${core}！`, `出个${core}！`, `来，${core}！`]);
    }
    // 每次带一点极轻微自然起伏，听起来更像活人
    const jitter = (Math.random() - 0.5) * 0.06;
    speak(line, { rate: prof.r + (count >= 4 ? 0.05 : 0), pitch: prof.p + jitter, avatar, seatIdx });
  }

  function announcePass(seatIdx = 0, avatar = null) {
    const prof = getProfile(avatar, seatIdx);
    const lines = {
      boss: ['不出！', '过了！', '让你们先出！'],
      sly: ['算了，不出～', '先不出，看看情况', '过啦～'],
      cute: ['不出啦～', '人家不出哦', '过过过！'],
      calm: ['不出。', '过。'],
      lively: ['不出！', '过啦！', '要不起，不出！'],
    };
    speak(pick(lines[prof.s] || lines.lively), { rate: prof.r, pitch: prof.p - 0.03, avatar, seatIdx });
  }

  function announceChallenge(seatIdx = 0, avatar = null) {
    const prof = getProfile(avatar, seatIdx);
    const lines = {
      boss: ['我不信，翻牌！', '翻了！'],
      sly: ['肯定在唬，翻他！', '哈哈，翻牌！'],
      cute: ['我不信呀，翻牌！', '翻开看看！'],
      calm: ['翻牌。', '开牌看看。'],
      lively: ['翻牌！', '抓你！翻开！'],
    };
    speak(pick(lines[prof.s] || lines.lively), { rate: prof.r + 0.1, pitch: prof.p + 0.08, avatar, seatIdx });
  }

  function announceRevealResult(truthful) {
    const line = truthful
      ? pick(['哈哈，是真的！', '真牌！冤枉人家啦！'])
      : pick(['抓到了！果然在唬牌！', '哈哈，唬牌被抓现行！']);
    speak(line, { rate: 1.12, pitch: truthful ? 1.12 : 0.96 });
  }

  function announcePhrase(text, seatIdx = 0, avatar = null) {
    const clean = String(text || '')
      .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE00}-\u{FE0F}]/gu, '')
      .replace(/～+/g, '')
      .trim();
    if (!clean) return;
    const prof = getProfile(avatar, seatIdx);
    let rate = prof.r;
    let pitch = prof.p;
    if (/翻他|抓/.test(clean)) { rate += 0.12; pitch += 0.08; }
    else if (/唬我|真的吗|假的/.test(clean)) { rate -= 0.02; pitch += 0.06; }
    else if (/快点/.test(clean)) { rate += 0.1; pitch += 0.04; }
    else if (/手下留情/.test(clean)) { rate -= 0.06; pitch -= 0.04; }
    speak(clean, { rate, pitch, avatar, seatIdx });
  }

  window.Sound = {
    play(name, arg) {
      if (!enabled || !S[name]) return;
      try { S[name](arg); } catch (e) { /* ignore */ }
    },
    speak,
    announcePlay,
    announcePass,
    announceChallenge,
    announceRevealResult,
    announcePhrase,
    get enabled() { return enabled; },
    toggle() {
      enabled = !enabled;
      localStorage.setItem('hupai_sound', enabled ? 'on' : 'off');
      if (!enabled) {
        clearTimeout(speakDelayTimer);
        clearTimeout(ttsTimer);
        bgm.setDuckTts(false);
        if ('speechSynthesis' in window) window.speechSynthesis.cancel();
      }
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
