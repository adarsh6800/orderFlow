import { fmtQty } from '../render/chart.js';

const LEVELS = 14;
const esc = (s) => String(s);

export class BookPanel {
  constructor(el, app) {
    this.el = el;
    this.app = app;
    this.el.innerHTML = `
      <div class="panel-head">
        <div>
          <div class="eyebrow">Liquidity</div>
          <div class="panel-title">Order Book</div>
        </div>
        <label class="mini-select">Group <select id="bookGroup"></select></label>
      </div>
      <div class="imb">
        <span class="imb-b" id="imbB">50%</span>
        <div class="imb-bar"><div id="imbFill"></div></div>
        <span class="imb-a" id="imbA">50%</span>
      </div>
      <div class="book-cols"><span>Price</span><span>Size</span><span>Total</span></div>
      <div class="book-rows" id="asks"></div>
      <div class="spread" id="spread">—</div>
      <div class="book-rows" id="bids"></div>`;
    this.groupSel = el.querySelector('#bookGroup');
    this.groupSel.addEventListener('change', () => { app.settings.bookGroup = +this.groupSel.value; app.saveSettings(); this.update(); });
  }

  setInstrument(inst) {
    const g = this.app.settings.bookGroup && inst.bookGroups.includes(this.app.settings.bookGroup) ? this.app.settings.bookGroup : inst.defaultGroup;
    this.app.settings.bookGroup = g;
    this.groupSel.innerHTML = inst.bookGroups.map((v) => `<option value="${v}" ${v === g ? 'selected' : ''}>${v}</option>`).join('');
  }

  update() {
    const { book, inst, settings } = this.app;
    if (!book?.ready) return;
    const g = settings.bookGroup || inst.defaultGroup;
    const { bids, asks } = book.grouped(g, LEVELS);
    const dpG = Math.max(0, -Math.floor(Math.log10(g) + 1e-9));
    const dp = Math.min(inst.priceDp, dpG);
    const cum = (lv) => { let s = 0; return lv.map(([p, q]) => [p, q, (s += q)]); };
    const cb = cum(bids), ca = cum(asks);
    const maxT = Math.max(cb.at(-1)?.[2] || 0, ca.at(-1)?.[2] || 0) || 1;
    const maxQ = Math.max(...bids.map((l) => l[1]), ...asks.map((l) => l[1]), 1e-9);
    const row = ([p, q, t], side) => {
      const big = q >= maxQ * 0.6 ? ' big' : '';
      return `<div class="brow ${side}${big}"><i style="width:${((t / maxT) * 100).toFixed(1)}%"></i>
        <span class="p">${p.toFixed(dp)}</span><span>${q.toFixed(inst.qtyDp)}</span><span>${fmtQty(t)}</span></div>`;
    };
    this.el.querySelector('#asks').innerHTML = ca.slice().reverse().map((l) => row(l, 'ask')).join('');
    this.el.querySelector('#bids').innerHTML = cb.map((l) => row(l, 'bid')).join('');
    const bb = book.bestBid(), ba = book.bestAsk();
    const sp = ba - bb;
    this.el.querySelector('#spread').innerHTML =
      `<b>${((bb + ba) / 2).toFixed(inst.priceDp + 1)}</b><span>Spread ${sp.toFixed(inst.priceDp + 1)} (${((sp / ba) * 100).toFixed(4)}%)</span>`;
    const sb = cb.at(-1)?.[2] || 0, sa = ca.at(-1)?.[2] || 0;
    const pb = sb + sa ? (sb / (sb + sa)) * 100 : 50;
    this.el.querySelector('#imbB').textContent = `${pb.toFixed(0)}%`;
    this.el.querySelector('#imbA').textContent = `${(100 - pb).toFixed(0)}%`;
    this.el.querySelector('#imbFill').style.width = `${pb}%`;
  }
}

export class TapePanel {
  constructor(el, app) {
    this.el = el;
    this.app = app;
    this.rows = [];
    this.el.innerHTML = `
      <div class="panel-head">
        <div>
          <div class="eyebrow">Executions</div>
          <div class="panel-title">Time &amp; Sales</div>
        </div>
      </div>
      <div class="book-cols"><span>Time</span><span>Price</span><span>Size</span></div>
      <div class="tape-rows" id="tapeRows"></div>`;
    this.list = el.querySelector('#tapeRows');
  }

  push(tr) { this.rows.unshift(tr); if (this.rows.length > 80) this.rows.length = 80; this.dirty = true; }
  clear() { this.rows = []; this.dirty = true; }

  update() {
    if (!this.dirty) return;
    this.dirty = false;
    const { inst, settings } = this.app;
    this.list.innerHTML = this.rows.map((t) => {
      const d = new Date(t.t);
      const ts = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
      const big = t.q >= settings.big ? ' big' : '';
      return `<div class="trow ${t.buy ? 'bid' : 'ask'}${big}"><span>${ts}</span><span>${t.p.toFixed(inst.priceDp)}</span><span>${esc(t.q.toFixed(inst.qtyDp))}</span></div>`;
    }).join('');
  }
}
