// Udawana giełda do testów bez internetu (MOCK=1). Generuje losowe dane w tym samym formacie co Binance.
const SYMS = { BTCUSDT: 97000, ETHUSDT: 3600, SOLUSDT: 210, XRPUSDT: 2.3, DOGEUSDT: 0.38, BNBUSDT: 690, SUIUSDT: 4.1, PEPEUSDT: 0.000019, WIFUSDT: 2.6, LINKUSDT: 24 };

export class MockFeed {
  constructor(market, cfg, log) {
    this.m = market; this.cfg = cfg; this.log = log;
    let s = 12345; this.r = () => (s = s * 16807 % 2147483647) / 2147483647;
    this.st = {};
  }
  async start() {
    const now = Date.now(), per = this.m.candleMs;
    for (const [sym, p0] of Object.entries(SYMS)) {
      let p = p0; const cs = [];
      const t0 = Math.floor(now / per) * per - 1000 * per;
      for (let i = 0; i < 1000; i++) {
        const o = p; p = o * Math.exp((this.r() - 0.5) * 0.004);
        cs.push({ t: t0 + i * per, o, h: Math.max(o, p) * (1 + this.r() * 0.001), l: Math.min(o, p) * (1 - this.r() * 0.001), c: p, v: 2e5 + this.r() * 2e5 });
      }
      this.m.setCandles(sym, cs);
      const x = this.m.get(sym);
      x.last = p; x.mark = p; x.index = p * 0.9998; x.qv = 5e8; x.o24 = p; x.rate = sym === 'PEPEUSDT' ? 0.0009 : 0.0001; x.next = now + this.cfg.mockFundingMs;
      this.st[sym] = { p, mode: 0, left: 0, cur: null, imb: 0.5 };
    }
    this.m.watch = new Set(Object.keys(SYMS));
    this.m.depthSet = new Set(Object.keys(SYMS).slice(0, 5));
    this.log('system', 'Tryb MOCK: losowe dane testowe, nie prawdziwy rynek.');
    setInterval(() => this.tick(), 200);
    setInterval(() => this.second(), 1000);
    setInterval(() => this.depth(), 500);
  }
  tick() {
    const now = Date.now(), per = this.m.candleMs;
    this.m.lastMsg = now;
    for (const [sym, st] of Object.entries(this.st)) {
      if (!st.left && this.r() < 0.004) { st.mode = this.r() < 0.5 ? 1 : -1; st.left = 15 + Math.floor(this.r() * 20); }
      const drift = st.left ? st.mode * 0.0012 : 0;
      if (st.left) st.left--;
      st.p *= Math.exp(drift + (this.r() - 0.5) * 0.0016);
      const vol = (st.left ? 12 : 1) * (8e3 + this.r() * 8e3);
      const k = Math.floor(now / per) * per;
      if (!st.cur || st.cur.t !== k) {
        if (st.cur) this.m.onKline(sym, { ...st.cur, x: true });
        st.cur = { t: k, o: st.p, h: st.p, l: st.p, c: st.p, q: 0 };
      }
      const c = st.cur; c.h = Math.max(c.h, st.p); c.l = Math.min(c.l, st.p); c.c = st.p; c.q += vol;
      this.m.onKline(sym, { ...c, x: false });
      const sp = st.p * 0.00005;
      this.m.onBook({ s: sym, b: st.p - sp, B: 5e4 / st.p, a: st.p + sp, A: 5e4 / st.p });
      this.m.onTrade(sym, st.p + (this.r() - 0.5) * sp * 4, now);
      if (st.left && st.mode < 0 && this.r() < 0.25) this.m.onLiq({ s: sym, S: 'SELL', q: 3e5 / st.p, ap: st.p, z: 3e5 / st.p, T: now });
      if (st.left && st.mode > 0 && this.r() < 0.25) this.m.onLiq({ s: sym, S: 'BUY', q: 3e5 / st.p, ap: st.p, z: 3e5 / st.p, T: now });
    }
  }
  second() {
    const now = Date.now(), mini = [], mark = [];
    for (const [sym, st] of Object.entries(this.st)) {
      const x = this.m.get(sym);
      mini.push({ s: sym, c: st.p, o: x.o24, q: 5e8 });
      let T = x.next, r = x.rate;
      if (now >= T) T = now + this.cfg.mockFundingMs;
      if (sym === 'PEPEUSDT') r = 0.0006 + this.r() * 0.0006; else r = (this.r() - 0.4) * 0.0003;
      mark.push({ s: sym, p: st.p * (1 + (this.r() - 0.5) * 0.0002), i: st.p * 0.9998, r, T });
    }
    this.m.onMini(mini);
    this.m.onMark(mark);
  }
  depth() {
    for (const sym of this.m.depthSet) {
      const st = this.st[sym];
      if (this.r() < 0.05) st.imb = 0.15 + this.r() * 0.7;
      const b = [], a = [], tick = st.p * 0.00005;
      for (let i = 0; i < 20; i++) {
        b.push([st.p - tick * (i + 1), (2e4 * st.imb * 2) / st.p * (0.5 + this.r())]);
        a.push([st.p + tick * (i + 1), (2e4 * (1 - st.imb) * 2) / st.p * (0.5 + this.r())]);
      }
      this.m.onDepth(sym, { b, a });
    }
  }
  async klines() { return []; }
  reconnect() {}
}
