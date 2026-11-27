'use strict';
/**
 * 微软 Edge Neural 真人神经语音合成服务
 *  - 支持多款逼真中文神经网络音色（含东北话/台湾腔/男女青中老年音色）
 *  - SHA1 磁盘缓存（cache/tts/*.mp3），同一句话后续 0ms 秒播
 *  - 并发去重（多人同时请求同一句 AI 台词，只合成一次）
 *  - 自动超时熔断，断网或接口波动时优雅返回 null 由前端无缝降级
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const CACHE_DIR = path.join(__dirname, '..', '..', 'cache', 'tts');

const ALLOWED_VOICES = new Set([
  'zh-CN-XiaoxiaoNeural',          // 温暖自然女声
  'zh-CN-XiaoyiNeural',            // 俏皮活泼女声
  'zh-CN-YunxiNeural',             // 阳光自然男声
  'zh-CN-YunjianNeural',           // 豪爽有力男声
  'zh-CN-YunyangNeural',           // 沉稳成熟男声
  'zh-CN-YunxiaNeural',            // 柔和少年男声
  'zh-CN-liaoning-XiaobeiNeural',  // 东北大妞风趣女声
  'zh-CN-shaanxi-XiaoniNeural',    // 陕西风味女声
  'zh-TW-HsiaoChenNeural',         // 温柔台湾女声
  'zh-TW-YunJheNeural',            // 随和台湾男声
]);

const DEFAULT_VOICE = 'zh-CN-XiaoxiaoNeural';

let MsEdgeTTS = null;
let OUTPUT_FORMAT = null;
try {
  ({ MsEdgeTTS, OUTPUT_FORMAT } = require('msedge-tts'));
} catch (e) {
  // 允许在未安装依赖的精简环境下优雅降级
}

function clampPct(v, min, max, fallback = '+0%') {
  const n = Number(String(v ?? '').replace('%', ''));
  if (!Number.isFinite(n)) return fallback;
  const c = Math.max(min, Math.min(max, Math.round(n)));
  return (c >= 0 ? '+' : '') + c + '%';
}

function clampHz(v, min, max, fallback = '+0Hz') {
  const n = Number(String(v ?? '').replace(/Hz/i, ''));
  if (!Number.isFinite(n)) return fallback;
  const c = Math.max(min, Math.min(max, Math.round(n)));
  return (c >= 0 ? '+' : '') + c + 'Hz';
}

function sanitizeText(text) {
  return String(text || '')
    .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE00}-\u{FE0F}]/gu, '')
    .replace(/[<>&"'`]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 60);
}

class TTSService {
  constructor(opts = {}) {
    this.cacheDir = opts.cacheDir || CACHE_DIR;
    this.timeoutMs = opts.timeoutMs || 6500;
    this.inFlight = new Map();
    this.disabledUntil = 0;
    this.failStreak = 0;
    this.enabled = !!MsEdgeTTS && process.env.DISABLE_NEURAL_TTS !== '1';
    if (this.enabled) fs.mkdirSync(this.cacheDir, { recursive: true });
  }

  normalize(params = {}) {
    const text = sanitizeText(params.text);
    const voice = ALLOWED_VOICES.has(params.voice) ? params.voice : DEFAULT_VOICE;
    const rate = clampPct(params.rate, -30, 40, '+0%');
    const pitch = clampHz(params.pitch, -20, 20, '+0Hz');
    return { text, voice, rate, pitch };
  }

  cacheKey({ text, voice, rate, pitch }) {
    return crypto.createHash('sha1').update(`${voice}|${rate}|${pitch}|${text}`).digest('hex');
  }

  cachePath(key) {
    return path.join(this.cacheDir, `${key}.mp3`);
  }

  /**
   * 合成或读取缓存的 MP3 音频 Buffer；不可用时返回 null
   */
  async synthesize(params) {
    if (!this.enabled) return null;
    const norm = this.normalize(params);
    if (!norm.text) return null;

    const key = this.cacheKey(norm);
    const file = this.cachePath(key);

    // 1. 命中磁盘缓存（即使上游临时熔断，已缓存音频依然秒返）
    try {
      if (fs.existsSync(file)) {
        const buf = await fs.promises.readFile(file);
        if (buf.length > 200) return buf;
      }
    } catch (e) { /* ignore */ }

    // 2. 熔断保护期（连续失败 3 次后静默冷却 30 秒，避免拖慢游戏）
    if (Date.now() < this.disabledUntil) return null;

    // 3. 并发去重
    if (this.inFlight.has(key)) return this.inFlight.get(key);

    const job = this._fetchFromEdge(norm, file).finally(() => {
      this.inFlight.delete(key);
    });
    this.inFlight.set(key, job);
    return job;
  }

  async _fetchFromEdge({ text, voice, rate, pitch }, file) {
    let tts = null;
    let timer = null;
    try {
      const buf = await new Promise((resolve, reject) => {
        timer = setTimeout(() => reject(new Error('TTS timeout')), this.timeoutMs);
        (async () => {
          tts = new MsEdgeTTS();
          await tts.setMetadata(voice, OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3);
          const { audioStream } = tts.toStream(text, { rate, pitch });
          const chunks = [];
          audioStream.on('data', (c) => chunks.push(c));
          audioStream.on('error', reject);
          audioStream.on('end', () => resolve(Buffer.concat(chunks)));
        })().catch(reject);
      });
      clearTimeout(timer);
      if (!buf || buf.length < 200) throw new Error('Empty TTS audio');
      this.failStreak = 0;
      // 异步写入磁盘缓存
      fs.promises.writeFile(file, buf).catch(() => {});
      return buf;
    } catch (e) {
      clearTimeout(timer);
      this.failStreak++;
      if (this.failStreak >= 3) {
        this.disabledUntil = Date.now() + 30000;
        this.failStreak = 0;
      }
      return null;
    } finally {
      if (tts && typeof tts.close === 'function') {
        try { tts.close(); } catch (e) { /* ignore */ }
      }
    }
  }

  /** 异步预热音频（不阻塞调用方） */
  prewarm(params) {
    if (!this.enabled) return;
    this.synthesize(params).catch(() => {});
  }
}

module.exports = { TTSService, ALLOWED_VOICES, DEFAULT_VOICE, sanitizeText };
