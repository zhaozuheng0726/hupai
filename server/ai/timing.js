'use strict';
/**
 * 拟人思考节奏模型
 *  - 真人不是均匀随机出牌：手顺/真牌快，纠结/唬牌慢，老油条还会刻意演节奏
 */

function randRange(a, b) {
  return a + Math.random() * (b - a);
}

/**
 * 计算出牌/不出的拟人思考毫秒数
 */
function playDelayMs({ isBot, tier, persona, intent, handSize, fast }) {
  if (fast) return randRange(1, 3);
  if (!isBot) return randRange(700, 1400); // 真人托管出牌快一些

  const speed = (persona && persona.speedScale) || 1;
  let min = 1300;
  let max = 2900;

  if (intent === 'finish') {
    // 能赢了！自然兴奋快出
    min = 750; max = 1450;
  } else if (intent === 'desperate' || (intent === 'bluff' && tier === 'rookie')) {
    // 萌新被迫唬牌：明显多犹豫一下
    min = 2400; max = 4900;
  } else if (intent === 'bluff' && tier === 'regular') {
    min = 1900; max = 3800;
  } else if (intent === 'bluff' && tier === 'shark') {
    // 影帝演戏：一半概率故意秒出装胸有成竹，一半正常思考
    if (Math.random() < 0.45) { min = 950; max = 1750; }
    else { min = 1600; max = 3100; }
  } else if (intent === 'bait') {
    // 影帝真牌钓鱼：故意停顿一会儿装作在编谎！
    min = 2400; max = 4200;
  } else if (handSize >= 20) {
    // 手牌很多时挑牌稍慢一点
    min = 1500; max = 3400;
  }

  return Math.round(randRange(min, max) * speed);
}

/**
 * 计算翻牌/不翻决策的拟人延迟
 */
function challengeDelayMs({ wants, confidence, tier, limitMs, fast }) {
  if (fast) return Math.min(limitMs, randRange(1, 3));

  let ms;
  if (wants) {
    // 把握极大（数学超上限/最后一张）会更快拍案翻牌
    if (confidence >= 0.85) ms = randRange(950, 2100);
    else if (tier === 'shark') ms = randRange(1600, 3600); // 沉住气看两秒再翻
    else ms = randRange(1300, 3200);
  } else {
    // 不翻：错落有致地点“不翻”，不像机器人整齐划一
    ms = randRange(900, 3400);
  }
  return Math.min(Math.max(400, limitMs), Math.round(ms));
}

module.exports = { playDelayMs, challengeDelayMs };
