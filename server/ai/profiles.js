'use strict';
/**
 * 拟人 AI 档案：三档水平配置 + 真人风格网名 + 微软神经真人音色绑定
 */

const TIERS = {
  rookie: {
    id: 'rookie',
    label: '不太会唬人',
    shortLabel: '萌新',
    bluffLead: 0.08,       // 先手夹带唬牌概率
    bluffFollow: 0.10,     // 跟牌主动唬牌概率
    passBias: 0.86,        // 没真牌时极倾向选“不出”，不太敢硬唬
    jokerKeep: 0.20,       // 保留大小王到残局的意识
    mathAccuracy: 0.50,    // 算牌/发现超上限的敏锐度
    suspicion: 0.78,       // 基础怀疑系数
    speakTargetProb: 0.88, // 跟牌时口头报本轮目标点数（如“3个4”）的概率（最高，偶尔紧张嘴瓢）
    tellRate: 0.55,        // 唬牌时流露犹豫/心虚的概率
    chattiness: 0.35,      // 闲聊/吐槽频率
  },
  regular: {
    id: 'regular',
    label: '稍微会唬人',
    shortLabel: '熟手',
    bluffLead: 0.24,
    bluffFollow: 0.30,
    passBias: 0.58,
    jokerKeep: 0.65,
    mathAccuracy: 0.82,
    suspicion: 0.92,
    speakTargetProb: 0.72, // 多数正常报目标点数，偶尔故意放烟雾弹
    tellRate: 0.18,
    chattiness: 0.48,
  },
  shark: {
    id: 'shark',
    label: '比较会唬人',
    shortLabel: '影帝',
    bluffLead: 0.52,
    bluffFollow: 0.56,
    passBias: 0.26,
    jokerKeep: 0.94,
    mathAccuracy: 0.98,
    suspicion: 0.96,       // 精准抓包而非盲目乱翻
    speakTargetProb: 0.55, // 最爱虚晃心理战，但报目标点数概率仍远大于其他任意点数
    tellRate: 0.0,         // 老油条不露馅，甚至反向演戏
    chattiness: 0.55,
  },
};

const TIER_LIST = ['rookie', 'regular', 'shark'];

// 角色音色与风格库（全部对应微软 Edge Neural 真人语音）
const VOICE_CAST = [
  { voice: 'zh-CN-YunxiNeural',            rate: '+4%',  pitch: '+0Hz', gender: 'm', style: 'lively', avatars: ['😀', '🐶', '🐸', '🤓'] },
  { voice: 'zh-CN-YunjianNeural',          rate: '+2%',  pitch: '-4Hz', gender: 'm', style: 'boss',   avatars: ['😎', '🤠', '🐯', '🐮'] },
  { voice: 'zh-CN-YunyangNeural',          rate: '-2%',  pitch: '-6Hz', gender: 'm', style: 'calm',   avatars: ['🗿', '🥸', '😈'] },
  { voice: 'zh-CN-YunxiaNeural',           rate: '+6%',  pitch: '+2Hz', gender: 'm', style: 'sly',    avatars: ['🐵', '🤡', '🦊'] },
  { voice: 'zh-TW-YunJheNeural',           rate: '+2%',  pitch: '+0Hz', gender: 'm', style: 'lively', avatars: ['😎', '😀', '🐶'] },
  { voice: 'zh-CN-XiaoxiaoNeural',         rate: '+4%',  pitch: '+0Hz', gender: 'f', style: 'lively', avatars: ['🐱', '🦉', '🐧', '🦊'] },
  { voice: 'zh-CN-XiaoyiNeural',           rate: '+6%',  pitch: '+4Hz', gender: 'f', style: 'cute',   avatars: ['🐣', '🐼', '🐱', '🐧'] },
  { voice: 'zh-CN-liaoning-XiaobeiNeural', rate: '+5%',  pitch: '+0Hz', gender: 'f', style: 'sly',    avatars: ['🦊', '😈', '👻', '🤡'] },
  { voice: 'zh-TW-HsiaoChenNeural',        rate: '+2%',  pitch: '+2Hz', gender: 'f', style: 'cute',   avatars: ['🐱', '🐼', '🐣'] },
];

// 极其接地气的真人网名池（分男女向，避免名字与音色违和）
const HUMAN_NAMES_M = [
  '阿杰', '小陈不加班', '老张', '大白', '摸鱼冠军', '可乐加冰', '阿明',
  '夜猫子', '土豆泥', '小周同学', '北极星', '老王隔壁', '风清扬', '熬夜选手',
  '豆浆油条', '石头', '阿凯', '西瓜太郎', '半杯美式', '林深',
];
const HUMAN_NAMES_F = [
  '芋泥波波', '七七', '晚风', '半糖去冰', '橘子汽水', '泡泡', '小桃子',
  '芝士奶盖', '绵绵冰', '阿梨', '睡不醒', '草莓酱', '糯米团子', '晴天',
  '糖炒栗子', '小鹿', '月半弯', '啵啵奶茶', '安安', '青提乌龙',
];

// 头像 -> 真人玩家默认神经音色（给未开麦的真人玩家使用）
const AVATAR_VOICE_MAP = {
  '😎': { voice: 'zh-CN-YunjianNeural',          rate: '+2%', pitch: '-4Hz', style: 'boss' },
  '🤠': { voice: 'zh-CN-YunjianNeural',          rate: '+5%', pitch: '-2Hz', style: 'boss' },
  '🐯': { voice: 'zh-CN-YunjianNeural',          rate: '+4%', pitch: '-6Hz', style: 'boss' },
  '🐮': { voice: 'zh-CN-YunjianNeural',          rate: '+0%', pitch: '-5Hz', style: 'boss' },
  '🗿': { voice: 'zh-CN-YunyangNeural',          rate: '-4%', pitch: '-6Hz', style: 'calm' },
  '😈': { voice: 'zh-CN-YunyangNeural',          rate: '+4%', pitch: '-2Hz', style: 'sly' },
  '🥸': { voice: 'zh-CN-YunxiaNeural',           rate: '+2%', pitch: '-2Hz', style: 'sly' },
  '🤡': { voice: 'zh-CN-YunxiaNeural',           rate: '+8%', pitch: '+6Hz', style: 'sly' },
  '🐵': { voice: 'zh-CN-YunxiaNeural',           rate: '+8%', pitch: '+4Hz', style: 'sly' },
  '😀': { voice: 'zh-CN-YunxiNeural',            rate: '+4%', pitch: '+0Hz', style: 'lively' },
  '🐶': { voice: 'zh-CN-YunxiNeural',            rate: '+6%', pitch: '+2Hz', style: 'lively' },
  '🐸': { voice: 'zh-TW-YunJheNeural',           rate: '+6%', pitch: '+4Hz', style: 'lively' },
  '🤓': { voice: 'zh-CN-YunyangNeural',          rate: '+8%', pitch: '+2Hz', style: 'calm' },
  '🦊': { voice: 'zh-CN-liaoning-XiaobeiNeural', rate: '+5%', pitch: '+0Hz', style: 'sly' },
  '👻': { voice: 'zh-CN-liaoning-XiaobeiNeural', rate: '+4%', pitch: '+4Hz', style: 'sly' },
  '🐱': { voice: 'zh-CN-XiaoyiNeural',           rate: '+6%', pitch: '+4Hz', style: 'cute' },
  '🐼': { voice: 'zh-TW-HsiaoChenNeural',        rate: '-2%', pitch: '+0Hz', style: 'cute' },
  '🐣': { voice: 'zh-CN-XiaoyiNeural',           rate: '+6%', pitch: '+8Hz', style: 'cute' },
  '🐧': { voice: 'zh-CN-XiaoxiaoNeural',         rate: '+4%', pitch: '+4Hz', style: 'cute' },
  '🦉': { voice: 'zh-CN-XiaoxiaoNeural',         rate: '-2%', pitch: '-4Hz', style: 'calm' },
};

function pick(arr) {
  return arr[Math.floor(Math.random() * arr.length)];
}

function voiceProfileForAvatar(avatar) {
  const base = AVATAR_VOICE_MAP[avatar] || { voice: 'zh-CN-XiaoxiaoNeural', rate: '+4%', pitch: '+0Hz', style: 'lively' };
  return { ...base };
}

/**
 * 生成一个拟人 AI 身份（确保名字和音色尽量不与桌上已有成员重复）
 * @param {Set<string>} usedNames
 * @param {Set<string>} usedVoices
 * @param {'random'|'rookie'|'regular'|'shark'} tierChoice
 */
function createBotIdentity(usedNames = new Set(), usedVoices = new Set(), tierChoice = 'random') {
  const tier = TIERS[tierChoice] ? tierChoice : pick(TIER_LIST);
  const unusedVoices = VOICE_CAST.filter((v) => !usedVoices.has(v.voice));
  const cast = pick(unusedVoices.length ? unusedVoices : VOICE_CAST);
  const namePool = (cast.gender === 'm' ? HUMAN_NAMES_M : HUMAN_NAMES_F).filter((n) => !usedNames.has(n));
  const name = namePool.length ? pick(namePool) : `牌友${Math.floor(10 + Math.random() * 89)}`;
  const avatar = pick(cast.avatars);

  // 在同档位基础上叠加轻微个体差异，让两个同档 AI 也有不同个性
  const jitter = () => 0.88 + Math.random() * 0.24;
  const baseTier = TIERS[tier];
  const persona = {
    style: cast.style,
    gender: cast.gender,
    tier,
    bluffScale: jitter(),
    suspicionScale: jitter(),
    speedScale: 0.85 + Math.random() * 0.3,
    chattiness: Math.min(0.85, baseTier.chattiness * jitter()),
  };
  const voiceProfile = {
    voice: cast.voice,
    rate: cast.rate,
    pitch: cast.pitch,
    style: cast.style,
  };
  return { name, avatar, tier, persona, voiceProfile };
}

module.exports = { TIERS, TIER_LIST, VOICE_CAST, createBotIdentity, voiceProfileForAvatar };
