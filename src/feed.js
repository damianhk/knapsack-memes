// Połączenie z Binance USDⓈ-M Futures: REST na start, WebSocket na żywo, automatyczne wznawianie.
const REST = 'https://fapi.binance.com';
const WS = 'wss://fstream.binance.com/stream?streams=';

export class BinanceFeed {
  constructor(market, cfg, log, required) {
    this.m = market; this.cfg = cfg; this.log = log; this.required = required;
    this.ws = {}; this.key = ''; this.perps = new Set();
  }

  async j(path) {
    const r = await fetch(REST + path);
    if (!r.ok) throw new Error(`${path.split('?')[0]} HTTP ${r.status}`);
    return r.json();
  }

  async start() {
    const info = await this.j('/fapi/v1/exchangeInfo');
    this.perps = new Set(info.symbols.filter(s => s.contractType === 'PERPETUAL' && s.status === 'TRADING' && s.quoteAsset === 'USDT').map(s => s.symbol));
    const t = await this.j('/fapi/v1/ticker/24hr');
    for (const x of t) if (this.perps.has(x.symbol) && this.m.tradable(x.symbol)) {
      const s = this.m.get(x.symbol); s.last = +x.lastPrice; s.qv = +x.quoteVolume; s.o24 = +x.openPrice;
    }
    const pi = await this.j('/fapi/v1/premiumIndex');
    for (const x of pi) if (this.perps.has(x.symbol) && this.m.tradable(x.symbol)) {
      const s = this.m.get(x.symbol); s.mark = +x.markPrice; s.index = +x.indexPrice; s.rate = +x.lastFundingRate; s.next = +x.nextFundingTime;
    }
    this.log('system', `Połączono z Binance Futures: ${this.perps.size} kontraktów perpetual na USDT.`);
    this.connAll();
    await this.refreshWatch();
    setInterval(() => this.refreshWatch().catch(e => this.log('system', 'Błąd odświeżania listy rynków: ' + e.message)), this.cfg.watchRefreshMin * 60e3);
  }

  pickWatch() {
    const all = [...this.m.s.values()].filter(x => this.perps.has(x.sym) && this.m.tradable(x.sym));
    const byVol = all.sort((a, b) => b.qv - a.qv);
    const top = byVol.slice(0, this.cfg.watchTop).map(x => x.sym);
    const movers = this.m.movers.map(x => x.sym).filter(s => this.perps.has(s) && !top.includes(s)).slice(0, this.cfg.moverSlots);
    const watch = [...new Set([...this.required(), ...top, ...movers])].filter(s => this.perps.has(s));
    const depth = byVol.slice(0, this.cfg.depthTop).map(x => x.sym);
    return { watch, depth };
  }

  async refreshWatch() {
    const { watch, depth } = this.pickWatch();
    const key = watch.join() + '|' + depth.join();
    if (key === this.key) return;
    this.key = key;
    for (const s of watch) if (this.m.get(s).candles.length < 300) {
      try { await this.backfill(s); } catch (e) { this.log('system', `Brak historii ${s}: ${e.message}`); }
    }
    this.m.watch = new Set(watch);
    this.m.depthSet = new Set(depth);
    this.connSym(watch, depth);
  }

  async backfill(sym) {
    const k = await this.j(`/fapi/v1/klines?symbol=${sym}&interval=1m&limit=1000`);
    const now = Date.now();
    this.m.setCandles(sym, k.filter(r => r[6] < now).map(r => ({ t: r[0], o: +r[1], h: +r[2], l: +r[3], c: +r[4], v: +r[7] })));
  }

  async klines(sym, start, end) {
    const k = await this.j(`/fapi/v1/klines?symbol=${sym}&interval=1m&startTime=${start}&endTime=${end}&limit=1500`);
    return k.map(r => ({ t: r[0], o: +r[1], h: +r[2], l: +r[3], c: +r[4], v: +r[7] }));
  }

  open(name, url, onMsg) {
    const prev = this.ws[name];
    this.ws[name] = null;
    if (prev) try { prev.close(); } catch {}
    let delay = 1000;
    const go = () => {
      const ws = new WebSocket(url);
      this.ws[name] = ws;
      ws.onopen = () => { delay = 1000; };
      ws.onmessage = e => {
        this.m.lastMsg = Date.now();
        try { onMsg(JSON.parse(e.data)); } catch (err) { /* pojedyncza zła wiadomość nie zatrzymuje bota */ }
      };
      ws.onerror = () => { try { ws.close(); } catch {} };
      ws.onclose = () => {
        if (this.ws[name] !== ws) return;
        this.log('system', `Strumień ${name} rozłączony, wznawiam za ${delay / 1000} s.`);
        setTimeout(() => { if (this.ws[name] === ws) go(); }, delay);
        delay = Math.min(delay * 2, 60000);
      };
    };
    go();
  }

  connAll() {
    this.urlAll = WS + '!miniTicker@arr/!markPrice@arr@1s/!forceOrder@arr';
    this.open('all', this.urlAll, msg => {
      const st = msg.stream, d = msg.data;
      if (st === '!miniTicker@arr') this.m.onMini(d);
      else if (st.startsWith('!markPrice')) this.m.onMark(d);
      else if (st === '!forceOrder@arr') this.m.onLiq(d.o);
    });
  }

  connSym(watch, depth) {
    const streams = [];
    for (const s of watch) { const l = s.toLowerCase(); streams.push(l + '@bookTicker', l + '@kline_1m', l + '@aggTrade'); }
    for (const s of depth) streams.push(s.toLowerCase() + '@depth20@500ms');
    this.urlSym = WS + streams.join('/');
    this.open('sym', this.urlSym, msg => {
      const [s0, type] = msg.stream.split('@');
      const sym = s0.toUpperCase(), d = msg.data;
      if (type === 'bookTicker') this.m.onBook(d);
      else if (type.startsWith('kline')) this.m.onKline(sym, d.k);
      else if (type === 'aggTrade') this.m.onTrade(sym, +d.p, d.T);
      else if (type.startsWith('depth')) this.m.onDepth(sym, d);
    });
  }

  reconnect() {
    this.log('system', 'Brak danych od ponad minuty, łączę od nowa.');
    if (this.urlAll) this.connAll();
    if (this.urlSym) { const k = this.key; this.key = ''; this.refreshWatch().catch(() => { this.key = k; }); }
  }
}
