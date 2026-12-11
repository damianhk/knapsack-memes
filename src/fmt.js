export const num = (v, d = 2) => Number.isFinite(v) ? v.toLocaleString('pl-PL', { minimumFractionDigits: d, maximumFractionDigits: d }) : '–';
export const usd = v => num(v, 2) + ' $';
export const pct = v => (v >= 0 ? '+' : '') + num(v * 100, 2) + '%';
export const pfmt = v => !Number.isFinite(v) ? '–' : v >= 1000 ? num(v, 1) : v >= 1 ? num(v, 3) : v >= 0.01 ? num(v, 5) : num(v, 8);
export const utcDay = () => new Date().toISOString().slice(0, 10);
export const mean = a => a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0;
export const short = s => s.replace('USDT', '');
