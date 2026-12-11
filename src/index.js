// Trader na żywo: wirtualne pieniądze, prawdziwy rynek Binance Futures, 24/7.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Market } from './market.js';
import { BinanceFeed } from './feed.js';
import { MockFeed } from './mock.js';
import { Account } from './exchange.js';
import { Rocket, LiqWave, Funding, Book, Trend, Boss } from './bots.js';
import { usd, num, pfmt, utcDay } from './fmt.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));
const MOCK = process.env.MOCK === '1';
const PORT = +process.env.PORT || 8080;
const DATA = process.env.DATA_DIR || path.join(ROOT, 'data');
const ADMIN = process.env.ADMIN_PASSWORD || '';
const VIEW = process.env.VIEW_PASSWORD || '';
if (process.env.DEPOSIT) cfg.deposit = +process.env.DEPOSIT;
const candleMs = MOCK ? (+process.env.MOCK_CANDLE_MS || 3000) : 60000;
if (MOCK) { cfg.mockFundingMs = 20 * candleMs; cfg.autoRefillH = 30 * candleMs / 3600e3; }
cfg.boss.deposit = cfg.deposit; cfg.boss.minuteMs = candleMs;
fs.mkdirSync(DATA, { recursive: true });
const STATE = path.join(DATA, MOCK ? 'state-mock.json' : 'state.json');

// dziennik decyzji
let LOG = [];
function log(bot, html) {
  LOG.push({ t: Date.now(), bot, html });
  if (LOG.length > 1500) LOG.splice(0, LOG.length - 1500);
  if (bot === 'system') console.log(new Date().toISOString(), html.replace(/<[^>]+>/g, ''));
}

const market = new Market(candleMs);
const hooks = { onRefill: (a, o, n) => boss.onRefill(a, o, n) };
const mk = (id, name) => new Account(id, name, cfg, market, log, hooks);
const bots = [
  new Rocket('rak', 'Łowca rakiet', cfg.bots.rak, mk('rak', 'Łowca rakiet'), market),
  new LiqWave('liq', 'Fala likwidacji', cfg.bots.liq, mk('liq', 'Fala likwidacji'), market),
  new Funding('fund', 'Polowanie na finansowanie', cfg.bots.fund, mk('fund', 'Polowanie na finansowanie'), market),
  new Book('ob', 'Scalper arkusza', cfg.bots.ob, mk('ob', 'Scalper arkusza'), market),
  new Trend('trend', 'Trend 15m', cfg.bots.trend, mk('trend', 'Trend 15m'), market)
];
const boss = new Boss(cfg.boss, bots, log);
let startedAt = Date.now(), savedAt = 0;

// wczytanie zapisanego stanu
try {
  const s = JSON.parse(fs.readFileSync(STATE, 'utf8'));
  startedAt = s.startedAt || startedAt; savedAt = s.savedAt || 0;
  for (const b of bots) { const a = s.accounts?.find(x => x.id === b.id); if (a) b.acc.load(a); if (s.bots?.[b.id]) b.load(s.bots[b.id]); }
  if (s.boss) boss.load(s.boss);
  LOG = s.log || [];
  log('system', `Wczytano zapisany stan z ${new Date(savedAt).toLocaleString('pl-PL')}.`);
} catch { log('system', `Start od zera: każdy bot dostaje ${usd(cfg.deposit)} wirtualnych pieniędzy.`); }

function save() {
  try {
    const s = { startedAt, savedAt: Date.now(), accounts: bots.map(b => b.acc.toJSON()), bots: Object.fromEntries(bots.map(b => [b.id, b.toJSON()])), boss: boss.toJSON(), log: LOG.slice(-400) };
    fs.writeFileSync(STATE + '.tmp', JSON.stringify(s));
    fs.renameSync(STATE + '.tmp', STATE);
  } catch (e) { console.error('Zapis stanu nie powiódł się:', e.message); }
}

const required = () => [...new Set([...cfg.bots.trend.symbols, ...bots.flatMap(b => b.acc.pos.map(p => p.sym))])];
const feed = MOCK ? new MockFeed(market, cfg, log) : new BinanceFeed(market, cfg, log, required);

// po restarcie: sprawdź na świecach 1m, czy w czasie przerwy któraś pozycja nie trafiła w stop, cel albo likwidację
async function catchUp() {
  if (!savedAt || MOCK) return;
  const gapMin = (Date.now() - savedAt) / 60e3;
  if (gapMin < 1) return;
  log('system', `Przerwa w działaniu: ${num(gapMin, 0)} min. Sprawdzam otwarte pozycje na świecach 1m.`);
  for (const b of bots) for (const p of [...b.acc.pos]) {
    if (p.kind === 'spot') continue;
    try {
      const ks = await feed.klines(p.sym, savedAt, Date.now());
      for (const k of ks) {
        const adv = p.side > 0 ? k.l : k.h, fav = p.side > 0 ? k.h : k.l;
        if (p.liq && (p.side > 0 ? adv <= p.liq : adv >= p.liq)) { b.acc.close(p, 'podczas przerwy w działaniu', { liq: true, price: p.liq }); break; }
        if (p.stop && (p.side > 0 ? adv <= p.stop : adv >= p.stop)) { b.acc.close(p, `stop ${pfmt(p.stop)} trafiony podczas przerwy`, { price: p.side > 0 ? Math.min(p.stop, k.o) : Math.max(p.stop, k.o) }); break; }
        if (p.tp && (p.side > 0 ? fav > p.tp : fav < p.tp)) { b.acc.close(p, `cel ${pfmt(p.tp)} osiągnięty podczas przerwy`, { price: p.tp, maker: true }); break; }
      }
    } catch (e) { log('system', `Nie udało się nadrobić ${p.sym}: ${e.message}`); }
  }
}

// zdarzenia rynkowe → konta i boty
const accs = bots.map(b => b.acc);
market.on('trade', (sym, p) => { for (const a of accs) { a.onTrade(sym, p); a.check(sym, p); } });
market.on('price', (sym, p) => { for (const a of accs) { a.onTrade(sym, p); a.check(sym, p); } });
market.on('mark', (sym, mk) => { for (const a of accs) a.checkLiq(sym, mk); });
market.on('funding', (sym, rate, mk) => { for (const a of accs) a.funding(sym, rate, mk); });
market.on('candle', (sym, c) => { for (const b of bots) try { b.onCandle?.(sym, c); } catch (e) { console.error(b.id, e); } });

let lastMin = 0, lastHist = 0;
setInterval(() => {
  const now = Date.now();
  for (const b of bots) try { b.second?.(now); b.acc.second(now); } catch (e) { console.error(b.id, e); }
  boss.second(now);
  if (now - lastMin >= candleMs) { lastMin = now; market.minuteSnap(MOCK ? 0 : cfg.moverMinQv); }
  if (now - lastHist >= 5 * candleMs) {
    lastHist = now;
    for (const a of accs) a.snapHist(now);
    boss.hist.push([now, +boss.value().toFixed(2)]); if (boss.hist.length > 9000) boss.hist.shift();
  }
  if (market.lastMsg && now - market.lastMsg > 60000) { market.lastMsg = now; feed.reconnect(); }
}, 1000);
setInterval(save, 15000);
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => { save(); process.exit(0); });

// --- API i pulpit ---
function ds(h, n = 300) { if (h.length <= n) return h; const st = h.length / n, o = []; for (let i = 0; i < n; i++) o.push(h[Math.floor(i * st)]); o.push(h[h.length - 1]); return o; }
function snapshot() {
  const now = Date.now(), bv = boss.value();
  return {
    now, startedAt, mock: MOCK, deposit: cfg.deposit, fees: cfg.fees,
    conn: { lastMsg: market.lastMsg, watch: [...market.watch], depth: [...market.depthSet], symbols: market.s.size },
    boss: { eq: bv, ret: bv / cfg.deposit - 1, w: Object.fromEntries(bots.map((b, i) => [b.id, boss.w[i]])), lastReb: boss.lastReb, next: boss.lastReb + cfg.boss.intervalMin * candleMs, costs: boss.costs, hist: ds(boss.hist) },
    bots: bots.map(b => {
      const a = b.acc, eq = a.equity();
      return {
        id: b.id, name: b.name, desc: b.desc(), status: a.status, eq, invested: a.invested(), deposits: a.deposits,
        ret: eq / a.invested() - 1, today: eq / a.day.eq - 1, mdd: a.mdd, st: a.st, free: a.free(),
        pos: a.pos.map(p => ({ ...p, px: a.px(p), upnl: a.upnl(p) })), orders: a.orders.map(o => ({ sym: o.sym, side: o.side, price: o.price, qty: o.qty, t: o.t })),
        closed: a.closed.slice(0, 20), hist: ds(a.hist)
      };
    }),
    log: LOG.slice(-250),
    radar: {
      movers: market.movers.slice(0, 10),
      liqs: market.liqFeed.slice(0, 15),
      funding: [...market.s.values()].filter(x => x.mark && x.qv >= (MOCK ? 0 : cfg.moverMinQv)).sort((a, b) => Math.abs(b.rate) - Math.abs(a.rate)).slice(0, 8).map(x => ({ sym: x.sym, rate: x.rate, next: x.next }))
    }
  };
}

function authOk(req, pass) {
  if (!pass) return true;
  const h = req.headers.authorization || '';
  const [, b64] = h.split(' ');
  const pw = b64 ? Buffer.from(b64, 'base64').toString().split(':').slice(1).join(':') : '';
  return pw === pass;
}

const html = () => fs.readFileSync(path.join(ROOT, 'public', 'index.html'));
http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  if (!authOk(req, VIEW)) { res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="trader"' }); return res.end('Podaj hasło'); }
  if (url.pathname === '/' || url.pathname === '/index.html') { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' }); return res.end(html()); }
  if (url.pathname === '/api/state') { res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); return res.end(JSON.stringify(snapshot())); }
  if (url.pathname === '/health') { res.writeHead(200); return res.end('ok'); }
  if (url.pathname === '/api/admin' && req.method === 'POST') {
    let body = '';
    req.on('data', d => { body += d; if (body.length > 1e4) req.destroy(); });
    req.on('end', () => {
      let j = {}; try { j = JSON.parse(body); } catch {}
      if (!ADMIN || j.password !== ADMIN) { res.writeHead(403); return res.end(ADMIN ? 'Złe hasło' : 'Ustaw ADMIN_PASSWORD na serwerze'); }
      const targets = j.bot === 'all' ? bots : bots.filter(b => b.id === j.bot);
      for (const b of targets) {
        if (j.action === 'reset') { b.acc.reset(); log(b.id, '<b>Reset ręczny:</b> bot zaczyna od nowa.'); }
        if (j.action === 'pause') { b.c.enabled = false; log(b.id, 'Wstrzymany ręcznie: nie otwiera nowych pozycji.'); }
        if (j.action === 'resume') { b.c.enabled = true; log(b.id, 'Wznowiony ręcznie.'); }
      }
      if (j.action === 'reset' && j.bot === 'all') { boss.E = cfg.deposit; boss.cash = 0; boss.w = bots.map(() => 1 / bots.length); boss.base = bots.map(b => b.acc.equity()); boss.hist = []; boss.costs = 0; startedAt = Date.now(); }
      save(); res.writeHead(200); res.end('ok');
    });
    return;
  }
  res.writeHead(404); res.end('nie ma');
}).listen(PORT, () => log('system', `Pulpit działa na porcie ${PORT}.`));

(async () => {
  for (let i = 0; ; i++) {
    try { await feed.start(); break; }
    catch (e) {
      log('system', `Nie mogę połączyć się z Binance (${e.message}). ${/451|403/.test(e.message) ? 'Serwer jest prawdopodobnie w kraju zablokowanym przez Binance (np. USA): zmień region na Europę. ' : ''}Próba ponownie za 30 s.`);
      await new Promise(r => setTimeout(r, 30000));
    }
  }
  await catchUp();
})();
