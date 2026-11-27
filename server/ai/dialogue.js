'use strict';
/**
 * 拟人台词与临场情绪反应生成器
 *  - 根据 AI 档次、说话性格、当前是否真在唬牌，生成极具活人感的自然口语
 *  - 出牌台词始终清晰保留“几个几”，确保听感自然又不影响游戏信息传达
 */
const { RANK_NAMES } = require('../game/deck');

const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];

function countText(n) {
  if (n === 1) return '一个';
  if (n === 2) return '两个';
  return `${n}个`;
}

function rankSpeak(r) {
  return RANK_NAMES[r] || String(r);
}

/**
 * 出牌语音台词
 */
function buildPlayLine({ count, spokenRank, isLead, lie, tier, persona, tell }) {
  const style = (persona && persona.style) || 'lively';
  const core = `${countText(count)}${rankSpeak(spokenRank)}`;

  // 萌新唬牌且触发“露馅微表情”：带一点点迟疑/嘴硬感，非常真实！
  if (lie && tell) {
    return pick([
      `呃，${core}吧`,
      `那个，${core}，真的`,
      `嗯，我出${core}`,
      `${core}，别翻我啊`,
    ]);
  }

  // 先手定点数
  if (isLead) {
    if (style === 'boss') return pick([`这轮打${rankSpeak(spokenRank)}，来，${core}！`, `先出${core}！`, `走你，${core}！`]);
    if (style === 'cute') return pick([`我先来哦，${core}！`, `这把打${rankSpeak(spokenRank)}吧，${core}`, `先出个${core}呀`]);
    if (style === 'calm') return pick([`先出${core}`, `打${rankSpeak(spokenRank)}，${core}`]);
    if (style === 'sly') return pick([`嘿嘿，先来${core}`, `打${rankSpeak(spokenRank)}哈，${core}`]);
    return pick([`我先出${core}`, `来，这轮${core}`]);
  }

  // 一次出 4 张及以上大牌：带气势或演戏台词
  if (count >= 4) {
    if (tier === 'shark') return pick([`稳得很，${core}，随便翻！`, `看好了，${core}！`, `直接${core}，不信你开`]);
    if (style === 'cute') return pick([`哇我出${core}哦！`, `来个大的，${core}！`]);
    return pick([`走你，${core}！`, `看好了，${core}！`, `直接来${core}`]);
  }

  // 影帝真牌/唬牌都爱偶尔加一点心理战台词
  if (tier === 'shark' && Math.random() < 0.35) {
    return pick([`${core}，不信你翻`, `全是真货，${core}`, `${core}，稳的`, `来，${core}，敢翻吗`]);
  }

  // 日常自然口吻（按性格区分）
  const byStyle = {
    boss: [`来，${core}！`, `${core}！`, `跟${core}`, `走你，${core}`],
    sly: [`嘿嘿，${core}`, `嗯，${core}吧`, `我跟${core}`, `${core}哈`],
    cute: [`我出${core}哦`, `${core}呀`, `跟个${core}`, `来个${core}`],
    calm: [`${core}`, `跟${core}`, `出${core}`],
    lively: [`来，${core}`, `跟个${core}`, `${core}！`, `我也出${core}`],
  };
  return pick(byStyle[style] || byStyle.lively);
}

function buildPassLine({ persona }) {
  const style = (persona && persona.style) || 'lively';
  const map = {
    boss: ['不出', '过了过了', '让你们先出'],
    sly: ['算了，不出', '先不出，看看戏', '我先过'],
    cute: ['不出啦', '没有呀，不出', '过过过'],
    calm: ['不出', '过'],
    lively: ['不出', '要不起，过啦', '我也过'],
  };
  return pick(map[style] || map.lively);
}

function buildChallengeLine({ persona, pileCount, targetLeft }) {
  if (targetLeft === 0) {
    return pick(['最后一张肯定翻！', '别想跑，翻牌！', '翻了翻了，不能让你赢！']);
  }
  if (pileCount >= 12) {
    return pick(['这也太多了吧，翻他！', '肯定有人玩赖，翻牌！', '我不信还有这么多，开牌！']);
  }
  const style = (persona && persona.style) || 'lively';
  const map = {
    boss: ['我不信，翻牌！', '开牌看看！', '翻了！'],
    sly: ['感觉你在演我，翻他！', '嘿嘿，翻开看看！', '抓你！翻牌！'],
    cute: ['我不信呀，翻牌！', '真的假的，翻开看看！'],
    calm: ['翻牌', '开牌吧'],
    lively: ['翻他！', '不信，翻牌！', '抓包！翻开！'],
  };
  return pick(map[style] || map.lively);
}

/**
 * 翻牌揭晓后的自然闲聊反应（返回 { text, kind } 或 null）
 */
function buildRevealReaction({ role, rv, persona }) {
  const style = (persona && persona.style) || 'lively';
  if (role === 'caught_liar') {
    // 自己唬牌被抓
    if (Math.random() < 0.35) return { text: pick(['😅', '😭', '🤡']), kind: 'emoji' };
    return {
      text: pick(
        style === 'cute'
          ? ['哎呀被看穿了😭', '呜呜演技不行', '被抓现行了哈哈哈']
          : ['哎呀被看穿了哈哈', '失策失策，收牌了', '行吧，演技露馅了', '这都能被你抓到']
      ),
      kind: 'text',
    };
  }
  if (role === 'good_catch') {
    // 自己成功抓包
    if (Math.random() < 0.3) return { text: pick(['😏', '👏', '😂']), kind: 'emoji' };
    return {
      text: pick(['哈哈就知道你在唬！', '抓到了吧，想骗我？', '演技还差了点哦', '果然混牌了哈哈']),
      kind: 'text',
    };
  }
  if (role === 'wrong_challenger') {
    // 自己翻错吃牌
    if (Math.random() < 0.3) return { text: pick(['😱', '💢', '🙏']), kind: 'emoji' };
    return {
      text: pick(
        rv.count >= 8
          ? ['完了吃一大把，血亏！', '竟然是真的，吃撑了😭', '早知道不翻了！']
          : ['居然是真的啊！', '对不起冤枉好人了', '服了，老实人还真多']
      ),
      kind: 'text',
    };
  }
  if (role === 'vindicated_target') {
    // 自己出真牌被翻（对手吃牌）
    if (Math.random() < 0.35) return { text: pick(['😏', '😂']), kind: 'emoji' };
    return {
      text: pick(['说了是真的嘛，不信我', '我是老实人啊哈哈', '谢谢老板收牌😏', '我就从来不骗人']),
      kind: 'text',
    };
  }
  // 旁观者吃瓜
  if (rv.count >= 10 && Math.random() < 0.5) {
    return { text: pick(['哈哈哈哈吃爽了', '这一大把太惨了😂', '😂']), kind: Math.random() < 0.35 ? 'emoji' : 'text' };
  }
  return null;
}

/**
 * 对局过程中的偶发围观/提醒语
 */
function buildAmbientLine({ reason }) {
  if (reason === 'low_cards') {
    return pick(['快拦住他，要赢了！', '只剩一两张了，小心点！', '别让他跑了啊']);
  }
  if (reason === 'huge_pile') {
    return pick(['这都十几张了，肯定有人在唬', '谁敢翻一下试试？', '牌堆越来越吓人了']);
  }
  return null;
}

module.exports = {
  buildPlayLine,
  buildPassLine,
  buildChallengeLine,
  buildRevealReaction,
  buildAmbientLine,
};
