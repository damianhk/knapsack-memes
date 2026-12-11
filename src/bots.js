// Strategie. Każdy bot ma własne wirtualne konto i opisuje każdą decyzję po polsku.
import { atr } from './market.js';
import { usd, num, pfmt, mean, short } from './fmt.js';

class Bot {
  constructor(id, name, cfg, acc, m) { this.id = id; this.name = name; this.c = cfg; this.acc = acc; this.m = m; }
  active() { return this.acc.status === 'active' && this.c.enabled !== false; }
  mine(sym) { return this.acc.pos.filter(p => p.tag === this.id && (!sym || p.sym === sym)); }
  timeStop(p, candles, why) {
    if (Date.now() - p.t > candles * this.m.candleMs) this.acc.close(p, why);
  }
  stake() { return this.acc.equity() * this.c.stake; }
  toJSON() { return {}; }
  load() {}
}

// 1. Łowca rakiet: nagły skok ceny i wolumenu na świecy 1m, wybicie z 15 minut
export class Rocket extends Bot {
  desc() { const c = this.c; return `Skanuje na żywo najbardziej płynne rynki i monety, które właśnie ruszyły. Wchodzi, gdy świeca 1m ma wolumen ${num(c.volMult, 1)}× średniej z 30 minut, ruch co najmniej ${num(c.minRet * 100, 2)}% i wybija maksimum (minimum) 15 minut. Dźwignia ${c.lev}×, ${num(c.stake * 100, 0)}% kapitału na pozycję, stop kroczący ${num(c.trailAtr, 1)}×ATR, wyjście po ${c.timeStop} min bez rozwinięcia.`; }
  onCandle(sym, c) {
    const cs = this.m.get(sym).candles;
    if (cs.length < 40) return;
    const A = atr(cs, 14);
    for (const p of this.mine(sym)) {
      const k = this.c.trailAtr;
      if (p.side > 0) p.stop = Math.max(p.stop, c.c - k * A); else p.stop = Math.min(p.stop, c.c + k * A);
      this.timeStop(p, this.c.timeStop, `minęło ${this.c.timeStop} min, ruch wygasł`);
    }
    if (!this.active() || this.mine().length >= this.c.maxPos || this.mine(sym).length) return;
    const prev = cs.slice(-31, -1), avgV = mean(prev.map(x => x.v));
    if (!avgV) return;
    const volX = c.v / avgV, ret = c.c / c.o - 1;
    const w = cs.slice(-16, -1), hi = Math.max(...w.map(x => x.h)), lo = Math.min(...w.map(x => x.l));
    const n = this.stake() * this.c.lev;
    if (volX >= this.c.volMult && ret >= this.c.minRet && c.c > hi)
      this.acc.open(sym, 1, n, this.c.lev, { tag: this.id, stop: c.c - this.c.stopAtr * A, why: `świeca 1m ${num(ret * 100, 2)}% przy wolumenie ${num(volX, 1)}× średniej, wybicie ponad maksimum 15 min (${pfmt(hi)})` });
    else if (volX >= this.c.volMult && ret <= -this.c.minRet && c.c < lo)
      this.acc.open(sym, -1, n, this.c.lev, { tag: this.id, stop: c.c + this.c.stopAtr * A, why: `świeca 1m ${num(ret * 100, 2)}% przy wolumenie ${num(volX, 1)}× średniej, przebicie minimum 15 min (${pfmt(lo)})` });
  }
}

// 2. Fala likwidacji: po kaskadzie wymuszonych zamknięć gra odbicie
export class LiqWave extends Bot {
  constructor(...a) { super(...a); this.pend = {}; this.cool = {}; }
  desc() { const c = this.c; return `Śledzi wymuszone likwidacje na giełdzie. Gdy w ${c.windowSec} s zlikwidowano pozycje za co najmniej ${usd(c.minUsd)} (lub ${num(c.qvFrac * 100, 2)}% dziennego obrotu), czeka na odbicie o ${num(c.bounceAtr, 1)}×ATR i gra w przeciwną stronę niż kaskada. Stop tuż za ekstremum, cel ${num(c.tpAtr, 1)}×ATR. Dźwignia ${c.lev}×, ${num(c.stake * 100, 0)}% kapitału.`; }
  second(now) {
    for (const p of this.mine()) this.timeStop(p, this.c.timeStop, `minęło ${this.c.timeStop} min po wejściu`);
    if (!this.active()) return;
    for (const sym of this.m.watch) {
      const x = this.m.get(sym), price = this.m.price(sym);
      if (!price || this.mine(sym).length) { delete this.pend[sym]; continue; }
      const pd = this.pend[sym];
      if (!pd) {
        if (now - (this.cool[sym] || 0) < this.c.coolMin * this.m.candleMs) continue;
        const { L, S } = this.m.liqSum(sym, this.c.windowSec * 1000);
        const thr = Math.max(this.c.minUsd, x.qv * this.c.qvFrac);
        if (L >= thr) { this.pend[sym] = { dir: 1, ext: price, t: now, usd: L }; this.cool[sym] = now; }
        else if (S >= thr) { this.pend[sym] = { dir: -1, ext: price, t: now, usd: S }; this.cool[sym] = now; }
        continue;
      }
      if (now - pd.t > this.c.waitSec * 1000) { delete this.pend[sym]; continue; }
      const A = atr(x.candles, 14);
      if (!A) continue;
      if (pd.dir > 0) {
        pd.ext = Math.min(pd.ext, price);
        if (price >= pd.ext + this.c.bounceAtr * A && this.mine().length < this.c.maxPos) {
          delete this.pend[sym];
          this.acc.open(sym, 1, this.stake() * this.c.lev, this.c.lev, { tag: this.id, stop: pd.ext - 0.3 * A, tp: price + this.c.tpAtr * A,
            why: `zlikwidowano longi za ${usd(pd.usd)}, cena odbiła od ${pfmt(pd.ext)}` });
        }
      } else {
        pd.ext = Math.max(pd.ext, price);
        if (price <= pd.ext - this.c.bounceAtr * A && this.mine().length < this.c.maxPos) {
          delete this.pend[sym];
          this.acc.open(sym, -1, this.stake() * this.c.lev, this.c.lev, { tag: this.id, stop: pd.ext + 0.3 * A, tp: price - this.c.tpAtr * A,
            why: `zlikwidowano shorty za ${usd(pd.usd)}, cena cofnęła od ${pfmt(pd.ext)}` });
        }
      }
    }
  }
  toJSON() { return { cool: this.cool }; }
  load(o) { this.cool = o.cool || {}; }
}

// 3. Polowanie na finansowanie: long spot + short perpetual, zbiera finansowanie bez ryzyka kierunku
export class Funding extends Bot {
  constructor(...a) { super(...a); this.last = 0; }
  desc() { const c = this.c; return `Gdy stawka finansowania jest wysoka (od ${num(c.entryRate * 100, 3)}% na 8 h, czyli ok. ${num(c.entryRate * 3 * 365 * 100, 0)}% w skali roku), kupuje monetę na spot i jednocześnie zajmuje short na kontrakcie. Ruch ceny się znosi, a short co 8 h dostaje finansowanie. Wychodzi, gdy stawka spadnie poniżej ${num(c.exitRate * 100, 3)}% albo po ${c.maxHoldH} h. Do ${c.maxPairs} par, ${num(c.stake * 100, 0)}% kapitału na parę.`; }
  pairs() { const g = {}; for (const p of this.mine()) (g[p.pair] = g[p.pair] || []).push(p); return Object.values(g); }
  second(now) {
    if (now - this.last < 30000) return;
    this.last = now;
    for (const pr of this.pairs()) {
      const perp = pr.find(p => p.kind === 'perp'), x = this.m.get(pr[0].sym);
      let why = '';
      if (!perp) why = 'brak drugiej nogi';
      else if (x.rate < this.c.exitRate && perp.fund > 0) why = `stawka spadła do ${num(x.rate * 100, 4)}%`;
      else if (now - perp.t > this.c.maxHoldH * 3600e3) why = `minęło ${this.c.maxHoldH} h`;
      else if (x.mark >= perp.entry * (1 + this.c.maxAdverse)) why = `cena wzrosła o ${num(this.c.maxAdverse * 100, 0)}%, ochrona shorta przed likwidacją`;
      if (why) {
        let net = 0;
        for (const p of pr) { const r = this.acc.close(p, why); if (r) net += r.net; }
        if (net > 0) this.acc.st.wins++;
        this.acc.log(`Para ${short(pr[0].sym)} zamknięta, wynik łączny <b class="${net >= 0 ? 'up' : 'dn'}">${net >= 0 ? '+' : ''}${usd(net)}</b>.`);
      }
    }
    if (!this.active() || this.pairs().length >= this.c.maxPairs) return;
    const held = new Set(this.mine().map(p => p.sym));
    const cand = [...this.m.s.values()].filter(x => x.rate >= this.c.entryRate && x.qv >= this.c.minQv && x.index > 0 && x.mark > 0 && !held.has(x.sym) && this.m.tradable(x.sym))
      .sort((a, b) => b.rate - a.rate)[0];
    if (!cand) return;
    const alloc = this.stake(), N = alloc / (1 + 1 / this.c.lev), pair = 'f' + now;
    const why = `finansowanie ${num(cand.rate * 100, 4)}% na 8 h (ok. ${num(cand.rate * 3 * 365 * 100, 0)}% rocznie), następna wypłata za ${num((cand.next - now) / 3600e3, 1)} h`;
    const s = this.acc.open(cand.sym, 1, N, 1, { kind: 'spot', tag: this.id, pair, noCount: true, why: 'noga spot do pary z shortem' });
    if (!s) return;
    const f = this.acc.open(cand.sym, -1, N, this.c.lev, { tag: this.id, pair, why });
    if (!f) this.acc.close(s, 'nie udało się otworzyć shorta');
  }
  toJSON() { return {}; }
}

// 4. Scalper arkusza: przewaga kupujących/sprzedających w arkuszu, wejście i wyjście zleceniami z limitem
export class Book extends Bot {
  desc() { const c = this.c; return `Patrzy na 10 najlepszych poziomów arkusza zleceń na największych rynkach. Gdy po jednej stronie stoi co najmniej ${num(c.imb * 100, 0)}% wartości, a spread jest wąski, wystawia zlecenie z limitem po najlepszej cenie (niższa prowizja maker, wykonanie dopiero gdy rynek przejdzie przez tę cenę). Cel +${num(c.tpPct * 100, 2)}%, stop −${num(c.stopPct * 100, 2)}%, wyjście po ${c.timeStop} min. Dźwignia ${c.lev}×.`; }
  second(now) {
    for (const p of this.mine()) this.timeStop(p, this.c.timeStop, `minęło ${this.c.timeStop} min`);
    if (!this.active()) return;
    for (const sym of this.m.depthSet) {
      if (this.mine().length + this.acc.orders.length >= this.c.maxPos) return;
      const x = this.m.get(sym);
      if (!x.depth || now - x.depthT > 3000 || this.mine(sym).length || this.acc.orders.some(o => o.sym === sym)) continue;
      const b = x.depth.b.slice(0, 10), a = x.depth.a.slice(0, 10);
      if (!b.length || !a.length) continue;
      const bn = b.reduce((s, [p, q]) => s + p * q, 0), an = a.reduce((s, [p, q]) => s + p * q, 0), imb = bn / (bn + an);
      const bid = b[0][0], ask = a[0][0], spread = (ask - bid) / ((ask + bid) / 2);
      if (spread > this.c.maxSpread) continue;
      const side = imb >= this.c.imb ? 1 : imb <= 1 - this.c.imb ? -1 : 0;
      if (!side) continue;
      this.acc.limit(sym, side, side > 0 ? bid : ask, this.stake() * this.c.lev, this.c.lev, { ttl: this.c.ttlSec * 1000, tag: this.id,
        stopOff: this.c.stopPct, tpOff: this.c.tpPct, why: `w arkuszu ${num((side > 0 ? imb : 1 - imb) * 100, 0)}% wartości po stronie ${side > 0 ? 'kupujących' : 'sprzedających'}, spread ${num(spread * 100, 3)}%` });
    }
  }
}

// 5. Trend: wybicie z kanału na świecach 15m, ustawienia do wpisania z optymalizatora
export class Trend extends Bot {
  desc() { const c = this.c; return `Wybicie z kanału Donchiana (${c.n} świec ${c.tf}-minutowych) na ${c.symbols.map(short).join(', ')}. Odwraca pozycję przy przeciwnym wybiciu, stop kroczący ${num(c.trailAtr, 1)}×ATR. Dźwignia ${c.lev}×, ${num(c.stake * 100, 0)}% kapitału na rynek. Parametry można zmienić w config.json, np. na zwycięzcę z optymalizatora.`; }
  bars(cs) {
    const per = this.m.candleMs * this.c.tf, out = [];
    for (const c of cs) {
      const k = Math.floor(c.t / per), b = out[out.length - 1];
      if (b && b.k === k) { b.h = Math.max(b.h, c.h); b.l = Math.min(b.l, c.l); b.c = c.c; b.n++; }
      else out.push({ k, o: c.o, h: c.h, l: c.l, c: c.c, n: 1 });
    }
    return out;
  }
  onCandle(sym, c) {
    if (!this.c.symbols.includes(sym)) return;
    const per = this.m.candleMs * this.c.tf;
    if ((c.t + this.m.candleMs) % per !== 0) return;
    const bars = this.bars(this.m.get(sym).candles);
    if (bars.length < this.c.n + 15) return;
    const last = bars[bars.length - 1], A = atr(bars, 14), w = bars.slice(-this.c.n - 1, -1);
    const hi = Math.max(...w.map(b => b.h)), lo = Math.min(...w.map(b => b.l));
    const p = this.mine(sym)[0], k = this.c.trailAtr, n = this.stake() * this.c.lev;
    if (p) {
      if (p.side > 0) p.stop = Math.max(p.stop, last.c - k * A); else p.stop = Math.min(p.stop, last.c + k * A);
      if (p.side > 0 && last.c < lo) { this.acc.close(p, `zamknięcie pod minimum ${this.c.n} świec`); if (this.active()) this.acc.open(sym, -1, this.stake() * this.c.lev, this.c.lev, { tag: this.id, stop: last.c + k * A, why: `wybicie w dół z kanału ${this.c.n} świec ${this.c.tf}m` }); }
      else if (p.side < 0 && last.c > hi) { this.acc.close(p, `zamknięcie nad maksimum ${this.c.n} świec`); if (this.active()) this.acc.open(sym, 1, this.stake() * this.c.lev, this.c.lev, { tag: this.id, stop: last.c - k * A, why: `wybicie w górę z kanału ${this.c.n} świec ${this.c.tf}m` }); }
      return;
    }
    if (!this.active()) return;
    if (last.c > hi) this.acc.open(sym, 1, n, this.c.lev, { tag: this.id, stop: last.c - k * A, why: `zamknięcie ${pfmt(last.c)} nad maksimum ${this.c.n} świec ${this.c.tf}m (${pfmt(hi)})` });
    else if (last.c < lo) this.acc.open(sym, -1, n, this.c.lev, { tag: this.id, stop: last.c + k * A, why: `zamknięcie ${pfmt(last.c)} pod minimum ${this.c.n} świec ${this.c.tf}m (${pfmt(lo)})` });
  }
}

// Szef: wirtualny portfel złożony z botów, co godzinę przesuwa kapitał do tych, którym idzie najlepiej
export class Boss {
  constructor(cfg, bots, log) {
    this.c = cfg; this.bots = bots; this.L = log;
    this.E = cfg.deposit; this.w = bots.map(() => 1 / bots.length); this.base = bots.map(b => b.acc.equity());
    this.lastReb = Date.now(); this.hist = []; this.costs = 0; this.cash = 0;
  }
  value() {
    let v = this.cash;
    this.bots.forEach((b, i) => { if (this.w[i] > 0 && this.base[i] > 0) v += this.E * this.w[i] * b.acc.equity() / this.base[i]; });
    return v;
  }
  onRefill(acc, oldEq, newEq) { const i = this.bots.findIndex(b => b.acc === acc); if (i >= 0) this.base[i] *= newEq / Math.max(oldEq, 1e-9); }
  second(now) {
    if (now - this.lastReb < this.c.intervalMin * this.c.minuteMs) return;
    this.lastReb = now;
    const V = this.value(), look = this.c.lookbackH * 60 * this.c.minuteMs;
    const sc = this.bots.map(b => {
      if (b.acc.status !== 'active' || b.c.enabled === false) return null;
      const h = b.acc.hist, then = h.find(x => x[0] >= now - look);
      if (!then || then[2] !== b.acc.deposits) return 0;
      return then[1] > 0 ? b.acc.equity() / then[1] - 1 : 0;
    });
    const ok = sc.map(s => s !== null);
    let raw = sc.map(s => s === null ? 0 : Math.exp(this.c.k * Math.max(-0.5, Math.min(0.5, s))));
    const tot = raw.reduce((a, b) => a + b, 0);
    let nw = tot ? raw.map(r => r / tot) : this.bots.map(() => 0);
    nw = nw.map((w, i) => ok[i] ? Math.min(this.c.maxW, Math.max(this.c.minW, w)) : 0);
    const t2 = nw.reduce((a, b) => a + b, 0);
    nw = t2 ? nw.map(w => w / t2) : nw;
    const drift = this.bots.map((b, i) => this.base[i] > 0 ? this.E * this.w[i] * b.acc.equity() / this.base[i] / Math.max(V, 1e-9) : 0);
    const cashW = this.cash / Math.max(V, 1e-9);
    const turnover = (nw.reduce((a, w, i) => a + Math.abs(w - drift[i]), 0) + (t2 ? cashW : 1 - cashW)) / 2;
    const cost = V * turnover * this.c.cost;
    this.costs += cost;
    this.E = V - cost; this.cash = t2 ? 0 : this.E;
    this.w = nw; this.base = this.bots.map(b => b.acc.equity());
    this.L('boss', t2 ? `<b>Szef przesuwa kapitał</b> (koszt ${usd(cost)}): ` + this.bots.map((b, i) => `${b.name} ${num(nw[i] * 100, 0)}%${sc[i] !== null ? ` (${sc[i] >= 0 ? '+' : ''}${num(sc[i] * 100, 1)}% w ${num(this.c.lookbackH, 1)} h)` : ' (wyłączony)'}`).join(', ') + '.'
      : '<b>Szef trzyma gotówkę:</b> żaden bot nie jest aktywny.');
  }
  toJSON() { const { E, w, base, lastReb, hist, costs, cash } = this; return { E, w, base, lastReb, hist, costs, cash }; }
  load(o) { for (const k of ['E', 'w', 'base', 'lastReb', 'hist', 'costs', 'cash']) if (o[k] !== undefined) this[k] = o[k]; if (this.w.length !== this.bots.length) { this.w = this.bots.map(() => 1 / this.bots.length); this.base = this.bots.map(b => b.acc.equity()); } }
}
