/* 唬牌 · 手牌排版与交互模块（独立解耦）
 *  - 响应 1~2 行自适应扇形排版
 *  - 按住左右拖动橡皮筋区间多选，往回拖自动取消（拖回第一张牌左半/左侧可全部放下）
 *  - 双击手牌仅选中该点数全部牌（清掉旧选择）
 *  - 双击牌桌背景一键取消所有已选牌（兼容鼠标与手机触屏）
 */
(function () {
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const cssPx = (name) => parseFloat(getComputedStyle(document.documentElement).getPropertyValue(name)) || 0;

  class HandUI {
    /**
     * @param {{
     *   handEl: HTMLElement,
     *   tableEl: HTMLElement,
     *   bottomEl: HTMLElement,
     *   getGame: () => object|null,
     *   isGameScreen: () => boolean,
     *   getSelected: () => Set<number>,
     *   setSelected: (next:Set<number>) => void,
     *   onChange: (opts?:{resetClaimManual?:boolean}) => void,
     * }} opts
     */
    constructor(opts) {
      this.handEl = opts.handEl;
      this.tableEl = opts.tableEl;
      this.bottomEl = opts.bottomEl;
      this.getGame = opts.getGame;
      this.isGameScreen = opts.isGameScreen;
      this.getSelected = opts.getSelected;
      this.setSelected = opts.setSelected;
      this.onChange = opts.onChange;

      this.drag = { active: false, pointerId: null, mode: 'add', startIdx: -1, startEl: null, curKey: '', dir: 0, base: null };
      this.bgTap = { t: 0, x: 0, y: 0 };
      this._bindEvents();
    }

    render(game, newIds) {
      const hand = game.hand;
      const box = this.handEl;
      const ids = new Set(hand.map((c) => c.id));
      const sel = this.getSelected();
      for (const id of [...sel]) if (!ids.has(id)) sel.delete(id);

      const existing = new Map($$('.card', box).map((e) => [Number(e.dataset.id), e]));
      for (const [id, e] of existing) {
        if (!ids.has(id)) { e.remove(); existing.delete(id); }
      }
      hand.forEach((c) => {
        if (existing.has(c.id)) return;
        const el = Cards.faceEl(c);
        el.dataset.id = c.id;
        el.dataset.r = c.r;
        box.appendChild(el);
        existing.set(c.id, el);
      });
      this._layout(hand, existing, newIds);

      let empty = $('.hand-empty', box);
      if (!hand.length) {
        if (!empty) {
          empty = document.createElement('div');
          empty.className = 'hand-empty';
          box.appendChild(empty);
        }
        empty.textContent = game.phase === 'ended' ? '' : '手牌已出完，等待判定…';
      } else if (empty) {
        empty.remove();
      }
    }

    syncSelectionClasses() {
      const sel = this.getSelected();
      $$('.card', this.handEl).forEach((e) => e.classList.toggle('sel', sel.has(Number(e.dataset.id))));
    }

    _layout(hand, map, newIds) {
      const box = this.handEl;
      const W = Math.min(this.bottomEl.clientWidth - 16, 1400);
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
      const sel = this.getSelected();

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
        el.classList.toggle('sel', sel.has(c.id));
        el.classList.toggle('new', !!(newIds && newIds.has(c.id)));
      });
      box.style.height = top0 + ch + (rows - 1) * rowGap + 6 + 'px';
    }

    _cardAtPoint(x, y) {
      const h1 = document.elementFromPoint(x, y);
      const c1 = h1 && h1.closest && h1.closest('#hand .card');
      if (c1) return c1;
      const h2 = document.elementFromPoint(x, y - 22);
      return h2 && h2.closest && h2.closest('#hand .card');
    }

    _applyDrag(endIdx) {
      const g = this.getGame();
      if (!g || this.drag.startIdx < 0) return;
      const key = endIdx == null ? 'none' : String(endIdx);
      if (key === this.drag.curKey) return;
      this.drag.curKey = key;
      const next = new Set(this.drag.base);
      if (endIdx != null) {
        const a = Math.min(this.drag.startIdx, endIdx);
        const b = Math.max(this.drag.startIdx, endIdx);
        for (let k = a; k <= b; k++) {
          const c = g.hand[k];
          if (!c) continue;
          if (this.drag.mode === 'add') next.add(c.id);
          else next.delete(c.id);
        }
      }
      this.setSelected(next);
      Sound.play('select');
      this.onChange();
    }

    _endDrag(e) {
      if (!this.drag.active) return;
      if (e && e.pointerId != null && e.pointerId !== this.drag.pointerId) return;
      this.drag.active = false;
      this.drag.pointerId = null;
      this.drag.startIdx = -1;
      this.drag.startEl = null;
      this.drag.curKey = '';
      this.drag.dir = 0;
      this.drag.base = null;
    }

    _bindEvents() {
      this.handEl.addEventListener('dragstart', (e) => e.preventDefault());

      this.handEl.addEventListener('pointerdown', (e) => {
        if (e.button && e.button !== 0) return;
        const el = e.target.closest('.card');
        if (!el || !this.getGame()) return;
        e.preventDefault();
        const id = Number(el.dataset.id);
        const idx = Number(el.dataset.idx);
        const curSel = this.getSelected();
        this.drag.active = true;
        this.drag.pointerId = e.pointerId;
        this.drag.base = new Set(curSel);
        this.drag.mode = this.drag.base.has(id) ? 'remove' : 'add';
        this.drag.startIdx = idx;
        this.drag.startEl = el;
        this.drag.curKey = '';
        this.drag.dir = 0;
        this._applyDrag(idx);
      });

      window.addEventListener('pointermove', (e) => {
        if (!this.drag.active || e.pointerId !== this.drag.pointerId || !this.getGame()) return;
        const startEl = this.drag.startEl;
        const el = this._cardAtPoint(e.clientX, e.clientY);
        if (el) {
          const idx = Number(el.dataset.idx);
          if (this.drag.dir === 0 && idx !== this.drag.startIdx) {
            this.drag.dir = idx > this.drag.startIdx ? 1 : -1;
          }
          if (this.drag.dir === 1) {
            if (idx < this.drag.startIdx) { this._applyDrag(null); return; }
            if (idx === this.drag.startIdx && startEl) {
              const r = startEl.getBoundingClientRect();
              const nextEl = $(`#hand .card[data-idx="${this.drag.startIdx + 1}"]`);
              const visRight = nextEl && Number(nextEl.dataset.row) === Number(startEl.dataset.row)
                ? nextEl.getBoundingClientRect().left
                : r.right;
              const mid = (r.left + Math.max(r.left + 12, visRight)) / 2;
              this._applyDrag(e.clientX < mid ? null : idx);
              return;
            }
          } else if (this.drag.dir === -1) {
            if (idx > this.drag.startIdx) { this._applyDrag(null); return; }
            if (idx === this.drag.startIdx && startEl) {
              const r = startEl.getBoundingClientRect();
              const nextEl = $(`#hand .card[data-idx="${this.drag.startIdx + 1}"]`);
              const visRight = nextEl && Number(nextEl.dataset.row) === Number(startEl.dataset.row)
                ? nextEl.getBoundingClientRect().left
                : r.right;
              const mid = (r.left + Math.max(r.left + 12, visRight)) / 2;
              this._applyDrag(e.clientX > mid ? null : idx);
              return;
            }
          }
          this._applyDrag(idx);
        } else if (startEl && this.drag.dir !== 0) {
          const r = startEl.getBoundingClientRect();
          if (this.drag.dir === 1 && e.clientX < r.left + 10) this._applyDrag(null);
          else if (this.drag.dir === -1 && e.clientX > r.right - 10) this._applyDrag(null);
        }
      });

      window.addEventListener('pointerup', (e) => this._endDrag(e));
      window.addEventListener('pointercancel', (e) => this._endDrag(e));

      // 双击某张牌：清空旧选择，仅选中该点数全部牌
      this.handEl.addEventListener('dblclick', (e) => {
        const el = e.target.closest('.card');
        const g = this.getGame();
        if (!el || !g) return;
        const r = Number(el.dataset.r);
        const next = new Set();
        g.hand.filter((c) => c.r === r).forEach((c) => next.add(c.id));
        this.setSelected(next);
        Sound.play('select');
        this.onChange({ resetClaimManual: true });
      });

      // 双击牌桌空白背景：取消所有已选牌
      this.tableEl.addEventListener('pointerdown', (e) => {
        if (!this.isGameScreen() || !this.getSelected().size) return;
        if (e.button && e.button !== 0) return;
        if (e.target.closest('#hand .card, #action-bar, button, input, a, .emote-bar, .me-seat, .log-panel')) return;
        const t = Date.now();
        const dx = e.clientX - this.bgTap.x;
        const dy = e.clientY - this.bgTap.y;
        if (t - this.bgTap.t < 420 && dx * dx + dy * dy < 2000) {
          this.bgTap.t = 0;
          this.setSelected(new Set());
          Sound.play('select');
          this.onChange();
        } else {
          this.bgTap.t = t;
          this.bgTap.x = e.clientX;
          this.bgTap.y = e.clientY;
        }
      });
    }
  }

  window.HandUI = HandUI;
})();
