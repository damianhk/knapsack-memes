// Stan rynku na żywo: ceny, mark, finansowanie, arkusze, świece 1m, likwidacje.
import { EventEmitter } from 'node:events';

const STABLE = /^(USDC|FDUSD|TUSD|DAI|BUSD|USDP|USDE|USD1)USDT$/;

export class Market extends EventEmitter {
  constructor(candleMs = 60000) {
    super();
    this.setMaxListeners(50);
    this.s = new Map();
    this.watch = new Set();
    this.depthSet = new Set();
    this.lastMsg = 0;
    this.movers = [];
    this.liqFeed = [];
    this.candleMs = candleMs;
  }

  get(sym) {
    let x = this.s.get(sym);
    if (!x) {
      x = { sym, last: 0, o24: 0, qv: 0, mark: 0, index: 0, rate: 0, next: 0, bid: 0, bq: 0, ask: 0, aq: 0,
        bookT: 0, depth: null, depthT: 0, candles: [], cur: null, liqs: [], hist: [] };
      this.s.set(sym, x);
    }
    return x;
  }

  tradable(sym) { return sym.endsWith('USDT') && !STABLE.test(sym); }

  price(sym) {
    const x = this.s.get(sym);
    if (!x) return 0;
    if (x.bid && x.ask && Date.now() - x.bookT < 5000) return (x.bid + x.ask) / 2;
    return x.last || x.mark;
  }

  onMini(arr) {
    for (const d of arr) {
      if (!this.tradable(d.s)) continue;
      const x = this.get(d.s);
      const watched = this.watch.has(d.s);
      if (!watched || !x.last) x.last = +d.c;
      x.o24 = +d.o; x.qv = +d.q;
      if (!watched) this.emit('price', d.s, +d.c);
    }
  }

  onMark(arr) {
    for (const d of arr) {
      if (!this.tradable(d.s)) continue;
      const x = this.get(d.s);
      const T = +d.T;
      if (x.next && T > x.next && x.mark) this.emit('funding', d.s, x.rate, x.mark, x.next);
      x.mark = +d.p; x.index = +d.i || x.index; x.rate = +d.r; x.next = T;
      this.emit('mark', d.s, x.mark);
    }
  }

  onLiq(o) {
    if (!o || !this.tradable(o.s)) return;
    const price = +o.ap || +o.p;
    const usd = price * (+o.z || +o.q);
    const e = { t: +o.T || Date.now(), sym: o.s, side: o.S === 'SELL' ? 'long' : 'short', usd, price };
    const x = this.get(o.s);
    x.liqs.push(e);
    const cut = Date.now() - 10 * 60e3;
    while (x.liqs.length && x.liqs[0].t < cut) x.liqs.shift();
    this.liqFeed.unshift(e);
    if (this.liqFeed.length > 60) this.liqFeed.pop();
    this.emit('liq', e);
  }

  onBook(d) {
    const x = this.get(d.s);
    x.bid = +d.b; x.bq = +d.B; x.ask = +d.a; x.aq = +d.A; x.bookT = Date.now();
  }

  onDepth(sym, d) {
    const x = this.get(sym);
    x.depth = { b: (d.b || []).map(([p, q]) => [+p, +q]), a: (d.a || []).map(([p, q]) => [+p, +q]) };
    x.depthT = Date.now();
  }

  onKline(sym, k) {
    const x = this.get(sym);
    const c = { t: +k.t, o: +k.o, h: +k.h, l: +k.l, c: +k.c, v: +k.q };
    x.last = c.c;
    if (k.x) {
      const last = x.candles[x.candles.length - 1];
      if (last && last.t === c.t) x.candles[x.candles.length - 1] = c;
      else if (!last || c.t > last.t) x.candles.push(c);
      if (x.candles.length > 1100) x.candles.splice(0, x.candles.length - 1100);
      x.cur = null;
      this.emit('candle', sym, c);
    } else x.cur = c;
  }

  onTrade(sym, p, t) {
    const x = this.get(sym);
    x.last = p;
    this.emit('trade', sym, p, t);
  }

  setCandles(sym, arr) { this.get(sym).candles = arr.slice(-1100); }

  liqSum(sym, ms) {
    const x = this.s.get(sym); let L = 0, S = 0;
    if (!x) return { L, S };
    const now = Date.now();
    for (const e of x.liqs) if (now - e.t < ms) { if (e.side === 'long') L += e.usd; else S += e.usd; }
    return { L, S };
  }

  // co minutę: migawka cen do wykrywania rakiet (zmiana w 15 minut)
  minuteSnap(minQv) {
    const out = [];
    for (const x of this.s.values()) {
      if (!x.last) continue;
      x.hist.push(x.last);
      if (x.hist.length > 16) x.hist.shift();
      if (x.hist.length >= 6 && x.qv >= minQv) out.push({ sym: x.sym, chg: x.last / x.hist[0] - 1, qv: x.qv });
    }
    out.sort((a, b) => Math.abs(b.chg) - Math.abs(a.chg));
    this.movers = out.slice(0, 20);
  }
}

export function atr(cs, n = 14) {
  if (!cs || cs.length < n + 1) return 0;
  let s = 0;
  for (let i = cs.length - n; i < cs.length; i++) {
    const c = cs[i], p = cs[i - 1];
    s += Math.max(c.h - c.l, Math.abs(c.h - p.c), Math.abs(c.l - p.c));
  }
  return s / n;
}
