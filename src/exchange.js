// Wirtualne konto jednego bota. Zlecenia wykonywane wobec prawdziwego arkusza zleceń z Binance.
import { usd, num, pfmt, utcDay } from './fmt.js';

export class Account {
  constructor(id, name, cfg, market, logger, hooks = {}) {
    this.id = id; this.name = name; this.cfg = cfg; this.m = market; this.L = logger; this.hooks = hooks;
    this.reset();
  }

  reset() {
    const d = this.cfg.deposit;
    this.deposits = 1; this.cash = d; this.pos = []; this.orders = []; this.closed = [];
    this.st = { trades: 0, wins: 0, fees: 0, slip: 0, fund: 0, liqs: 0, liqLoss: 0, realized: 0 };
    this.hist = []; this.day = { d: utcDay(), eq: d }; this.peak = d; this.mdd = 0;
    this.status = 'active'; this.bustT = 0; this.seq = 1;
  }

  log(html) { this.L(this.id, html); }
  invested() { return this.deposits * this.cfg.deposit; }

  spotPx(sym) { const x = this.m.get(sym); return x.index || this.m.price(sym); }
  px(p) { return p.kind === 'spot' ? this.spotPx(p.sym) : this.m.price(p.sym); }
  upnl(p) { const pr = this.px(p); return pr ? p.side * p.qty * (pr - p.entry) : 0; }
  equity() { return this.cash + this.pos.reduce((a, p) => a + this.upnl(p), 0); }
  used() { return this.pos.reduce((a, p) => a + p.margin, 0) + this.orders.reduce((a, o) => a + (o.posId ? 0 : o.margin), 0); }
  free() { return this.equity() - this.used(); }
  mmr(sym) { return /^(BTC|ETH)USDT$/.test(sym) ? 0.004 : 0.01; }

  // cena wykonania zlecenia rynkowego: zjadanie arkusza (depth20), inaczej najlepsza oferta + model poślizgu
  fillPrice(sym, side, qty) {
    const x = this.m.get(sym), now = Date.now();
    if (x.depth && now - x.depthT < 3000) {
      const lv = side > 0 ? x.depth.a : x.depth.b;
      if (lv.length) {
        let rem = qty, cost = 0;
        for (const [p, q] of lv) { const take = Math.min(rem, q); cost += take * p; rem -= take; if (rem <= 0) break; }
        if (rem > 0) cost += rem * lv[lv.length - 1][0] * (1 + side * 0.003);
        return cost / qty;
      }
    }
    if (x.bid && x.ask && now - x.bookT < 5000) {
      const best = side > 0 ? x.ask : x.bid, bq = side > 0 ? x.aq : x.bq;
      const ratio = qty / Math.max(bq, 1e-12);
      return best * (1 + side * Math.min(0.01, 0.0003 * Math.max(0, ratio - 1)));
    }
    return this.m.price(sym) * (1 + side * this.cfg.fallbackSlip);
  }

  open(sym, side, notional, lev, o = {}) {
    if (this.status !== 'active') return null;
    const kind = o.kind || 'perp';
    const mid = kind === 'spot' ? this.spotPx(sym) : this.m.price(sym);
    if (!mid) return null;
    const perUnitMargin = kind === 'spot' ? 1 : 1 / lev;
    const free = Math.max(0, this.free()) * 0.98;
    if (notional * perUnitMargin > free) notional = free / perUnitMargin;
    if (notional < this.cfg.minNotional) return null;
    let fill;
    if (o.price) fill = o.price;
    else if (kind === 'spot') fill = mid * (1 + side * this.cfg.spotSlip);
    else fill = this.fillPrice(sym, side, notional / mid);
    const qty = notional / fill;
    const rate = o.maker ? this.cfg.fees.maker : kind === 'spot' ? this.cfg.fees.spot : this.cfg.fees.taker;
    const fee = qty * fill * rate, slip = o.price ? 0 : Math.abs(fill - mid) * qty;
    this.cash -= fee; this.st.fees += fee; this.st.slip += slip;
    const L = kind === 'spot' ? 1 : lev, mm = this.mmr(sym);
    const liq = kind === 'spot' ? null : side > 0 ? fill * (1 - 1 / L + mm) : fill * (1 + 1 / L - mm);
    const p = { id: this.seq++, sym, side, qty, entry: fill, lev: L, margin: qty * fill / L, liq, kind,
      stop: o.stop ?? null, tp: o.tp ?? null, t: Date.now(), tag: o.tag || '', pair: o.pair || null, fees: fee, fund: 0, ext: fill };
    if (o.stopOff) p.stop = fill * (1 - side * o.stopOff);
    if (o.tpOff) p.tp = fill * (1 + side * o.tpOff);
    this.pos.push(p);
    if (!o.noCount) this.st.trades++;
    const what = kind === 'spot' ? `<b>KUPNO SPOT</b> ${sym.replace('USDT', '')}` : `<b>${side > 0 ? 'LONG' : 'SHORT'} ${L}×</b> ${sym.replace('USDT', '')}`;
    this.log(`${what} po ${pfmt(fill)}${o.maker ? ' (zlecenie z limitem, prowizja maker)' : ''}. Pozycja ${usd(qty * fill)}, wkład ${usd(p.margin)}. Prowizja ${usd(fee)}${slip > 0.005 ? `, poślizg ${usd(slip)}` : ''}.${liq ? ` Likwidacja przy ${pfmt(liq)}.` : ''}${p.stop ? ` Stop ${pfmt(p.stop)}.` : ''}${p.tp ? ` Cel ${pfmt(p.tp)}.` : ''}${o.why ? ` <em>Powód: ${o.why}</em>` : ''}`);
    return p;
  }

  close(p, why, o = {}) {
    const i = this.pos.indexOf(p);
    if (i < 0) return null;
    const mid = this.px(p);
    let fill, fee = 0, slip = 0, pnl;
    if (o.liq) {
      fill = o.price ?? p.liq; pnl = -p.margin;
      this.st.liqs++; this.st.liqLoss += p.margin;
    } else {
      if (o.price) fill = o.price;
      else if (p.kind === 'spot') fill = mid * (1 - p.side * this.cfg.spotSlip);
      else fill = this.fillPrice(p.sym, -p.side, p.qty);
      const rate = o.maker ? this.cfg.fees.maker : p.kind === 'spot' ? this.cfg.fees.spot : this.cfg.fees.taker;
      fee = p.qty * fill * rate; slip = o.price ? 0 : Math.abs(fill - mid) * p.qty;
      pnl = p.side * p.qty * (fill - p.entry);
    }
    this.pos.splice(i, 1);
    this.orders = this.orders.filter(x => x.posId !== p.id);
    this.cash += pnl - fee;
    this.st.fees += fee; this.st.slip += slip; this.st.realized += pnl - fee;
    const net = pnl - fee - p.fees + p.fund;
    if (!p.pair && net > 0) this.st.wins++;
    this.closed.unshift({ t: Date.now(), sym: p.sym, side: p.side, lev: p.lev, kind: p.kind, entry: p.entry, exit: fill, net, why, held: Date.now() - p.t });
    if (this.closed.length > 60) this.closed.pop();
    const name = p.kind === 'spot' ? `spot ${p.sym.replace('USDT', '')}` : `${p.side > 0 ? 'long' : 'short'} ${p.lev}× ${p.sym.replace('USDT', '')}`;
    if (o.liq) this.log(`<b class="dn">LIKWIDACJA</b> ${name} przy ${pfmt(fill)}. Przepada wkład ${usd(p.margin)}.${why ? ` <em>${why}</em>` : ''}`);
    else this.log(`<b>Zamyka</b> ${name} po ${pfmt(fill)}: <b class="${net >= 0 ? 'up' : 'dn'}">${net >= 0 ? '+' : ''}${usd(net)}</b> netto po wszystkich kosztach${p.fund ? ` (finansowanie ${p.fund >= 0 ? '+' : ''}${usd(p.fund)})` : ''}. <em>Powód: ${why}</em>`);
    return { pnl, fee, net, fill };
  }

  closeAll(why) { for (const p of [...this.pos]) this.close(p, why); this.orders = []; }

  // zlecenie z limitem: wykonane dopiero, gdy transakcja na giełdzie przejdzie przez naszą cenę
  limit(sym, side, price, notional, lev, o = {}) {
    if (this.status !== 'active') return null;
    const margin = notional / lev;
    if (margin > Math.max(0, this.free()) * 0.98 || notional < this.cfg.minNotional) return null;
    const ord = { id: this.seq++, sym, side, price, qty: notional / price, lev, margin, t: Date.now(), ttl: o.ttl || 0, tag: o.tag || '',
      why: o.why || '', stopOff: o.stopOff, tpOff: o.tpOff };
    this.orders.push(ord);
    return ord;
  }

  onTrade(sym, price) {
    if (!this.orders.length) return;
    for (const o of [...this.orders]) {
      if (o.sym !== sym) continue;
      if (o.side > 0 ? price < o.price : price > o.price) {
        this.orders.splice(this.orders.indexOf(o), 1);
        this.open(sym, o.side, o.qty * o.price, o.lev, { price: o.price, maker: true, tag: o.tag, why: o.why, stopOff: o.stopOff, tpOff: o.tpOff });
      }
    }
  }

  check(sym, price) {
    for (const p of [...this.pos]) {
      if (p.sym !== sym || p.kind === 'spot') continue;
      p.ext = p.side > 0 ? Math.max(p.ext, price) : Math.min(p.ext, price);
      if (p.stop && (p.side > 0 ? price <= p.stop : price >= p.stop)) this.close(p, `cena dotknęła stopu ${pfmt(p.stop)}`);
      else if (p.tp && (p.side > 0 ? price > p.tp : price < p.tp)) this.close(p, `osiągnięty cel ${pfmt(p.tp)}`, { price: p.tp, maker: true });
    }
  }

  checkLiq(sym, mark) {
    for (const p of [...this.pos]) {
      if (p.sym === sym && p.liq && (p.side > 0 ? mark <= p.liq : mark >= p.liq))
        this.close(p, `cena mark ${pfmt(mark)} przekroczyła poziom likwidacji`, { liq: true, price: p.liq });
    }
  }

  funding(sym, rate, mark) {
    for (const p of this.pos) {
      if (p.sym !== sym || p.kind !== 'perp') continue;
      const pay = p.side * p.qty * mark * rate;
      this.cash -= pay; this.st.fund -= pay; p.fund -= pay;
      if (Math.abs(pay) >= 0.01) this.log(`Finansowanie ${sym.replace('USDT', '')} ${num(rate * 100, 4)}%: ${pay > 0 ? 'płaci' : 'dostaje'} <b class="${pay > 0 ? 'dn' : 'up'}">${usd(Math.abs(pay))}</b>.`);
    }
  }

  second(now) {
    if (this.orders.length) this.orders = this.orders.filter(o => !o.ttl || now - o.t < o.ttl);
    const eq = this.equity();
    const d = utcDay();
    if (d !== this.day.d) { this.day = { d, eq }; if (this.status === 'daily') { this.status = 'active'; this.log('Nowy dzień: bot wraca do gry.'); } }
    this.peak = Math.max(this.peak, eq);
    this.mdd = Math.max(this.mdd, this.peak > 0 ? 1 - eq / this.peak : 0);
    if (this.status === 'active') {
      if (eq < this.cfg.deposit * this.cfg.bustAt) {
        this.closeAll('bankructwo konta');
        this.status = 'busted'; this.bustT = now;
        this.log(`<b class="dn">BANKRUCTWO.</b> Zostało ${usd(this.equity())}. ${this.cfg.autoRefillH > 0 ? `Nowa wpłata ${usd(this.cfg.deposit)} za ${num(this.cfg.autoRefillH, 2)} h.` : 'Bot stoi do ręcznego resetu.'}`);
      } else if (eq <= this.day.eq * (1 - this.cfg.dailyLoss)) {
        this.closeAll(`dzienny limit straty ${num(this.cfg.dailyLoss * 100, 0)}%`);
        this.status = 'daily';
        this.log(`<b class="dn">Dzienny limit straty.</b> Bot stracił dziś ${num((1 - eq / this.day.eq) * 100, 1)}% i pauzuje do północy UTC.`);
      }
    }
    if (this.status === 'busted' && this.cfg.autoRefillH > 0 && now - this.bustT > this.cfg.autoRefillH * 3600e3) {
      const old = this.equity();
      this.cash += this.cfg.deposit; this.deposits++; this.status = 'active';
      this.peak = this.equity(); this.day = { d, eq: this.equity() };
      this.hooks.onRefill?.(this, old, this.equity());
      this.log(`Doładowanie nr ${this.deposits - 1}: nowa wpłata ${usd(this.cfg.deposit)}. Łącznie wpłacono ${usd(this.invested())}.`);
    }
  }

  snapHist(now) { this.hist.push([now, +this.equity().toFixed(2), this.deposits]); if (this.hist.length > 9000) this.hist.shift(); }

  toJSON() {
    const { id, deposits, cash, pos, closed, st, hist, day, peak, mdd, status, bustT, seq } = this;
    return { id, deposits, cash, pos, closed, st, hist, day, peak, mdd, status, bustT, seq };
  }
  load(o) {
    for (const k of ['deposits', 'cash', 'pos', 'closed', 'st', 'hist', 'day', 'peak', 'mdd', 'status', 'bustT', 'seq']) if (o[k] !== undefined) this[k] = o[k];
    this.orders = [];
  }
}
