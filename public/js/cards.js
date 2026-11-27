/* 唬牌 · 卡牌渲染 */
(function () {
  const SUIT = { S: '♠', H: '♥', C: '♣', D: '♦' };
  const RANKS = ['王', 'A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
  const FACE_CHAR = { 11: '侠', 12: '后', 13: '帝' };

  function rankLabel(r) { return RANKS[r] || '?'; }

  function faceEl(c) {
    const el = document.createElement('div');
    if (c.r === 0) {
      const big = c.s === 'RJ';
      el.className = `card face joker ${c.s}`;
      el.innerHTML =
        `<div class="jk-top">${big ? '大王' : '小王'}</div>` +
        `<span class="jk-star a">★</span><span class="jk-star b">★</span>` +
        `<div class="jk-char">赖</div>` +
        `<div class="jk-bot">JOKER</div>`;
      return el;
    }
    const red = c.s === 'H' || c.s === 'D';
    const rk = rankLabel(c.r);
    const st = SUIT[c.s];
    el.className = `card face ${red ? 'red' : 'black'} r${c.r === 1 ? 'A' : c.r >= 11 ? rk : 'N'}`;
    let center;
    if (c.r >= 11) center = `<div class="portrait" data-s="${st}">${FACE_CHAR[c.r]}</div>`;
    else if (c.r === 1) center = `<div class="center-pip">${st}</div>`;
    else center = `<div class="watermark">${rk}</div><div class="center-pip">${st}</div>`;
    el.innerHTML =
      `<div class="corner tl"><span class="rk">${rk}</span><span class="st">${st}</span></div>` +
      center +
      `<div class="corner br"><span class="rk">${rk}</span><span class="st">${st}</span></div>`;
    return el;
  }

  function backEl(extra) {
    const el = document.createElement('div');
    el.className = 'card back' + (extra ? ' ' + extra : '');
    return el;
  }

  // 稳定的伪随机（让牌堆里每张牌的角度固定）
  function seeded(i) {
    const x = Math.sin(i * 9301 + 49297) * 233280;
    return x - Math.floor(x);
  }

  window.Cards = { faceEl, backEl, rankLabel, seeded, SUIT, RANKS };
})();
