// Shared helpers. Everything here is defensive: bad input returns null, never throws.
export const DAY = 864e5;

/** Parse many date shapes -> Date (UTC) or null. Accepts ISO, ISO+time, dd/mm/yyyy, Excel serial, epoch. */
export function toDate(v) {
  if (v == null || v === '') return null;
  let d = null;
  if (v instanceof Date) d = v;
  else if (typeof v === 'number') {
    if (!isFinite(v)) return null;
    if (v > 1e11) d = new Date(v);
    else if (v > 1e9) d = new Date(v * 1000);
    else if (v > 20000 && v < 80000) d = new Date(Date.UTC(1899, 11, 30) + v * DAY);
    else return null;
  } else {
    const s = String(v).trim();
    if (!s) return null;
    let m;
    if ((m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s))) d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
    else if (/^\d{4}-\d{2}-\d{2}[T ]/.test(s)) d = new Date(s.replace(' ', 'T'));
    else if ((m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(s))) {
      let a = +m[1], b = +m[2]; // day-first (India); swap if impossible
      if (b > 12 && a <= 12) [a, b] = [b, a];
      if (b > 12 || a > 31) return null;
      d = new Date(Date.UTC(+m[3], b - 1, a));
    } else if (/^\d{4}-\d{2}$/.test(s)) d = new Date(s + '-01T00:00:00Z');
    else return null;
  }
  if (!d || isNaN(d.getTime())) return null;
  const y = d.getUTCFullYear();
  return y < 2000 || y > 2100 ? null : d;
}
/** Day number (days since epoch, UTC) or null. */
export const dayOf = v => { const d = toDate(v); return d ? Math.floor(d.getTime() / DAY) : null; };
export const dayKey = n => (n == null ? '' : new Date(n * DAY).toISOString().slice(0, 10));

/** Parse numbers from messy cells: "", null, "1,234.5", "₹5,000", "(200)", "12%" -> number | null. */
export function num(v) {
  if (v == null || v === '' || typeof v === 'boolean') return null;
  if (typeof v === 'number') return isFinite(v) ? v : null;
  let s = String(v).trim();
  if (!s) return null;
  const paren = /^\(.*\)$/.test(s);
  s = s.replace(/[₹$€£,%\s()]|INR|USD|AED|EUR|Rs\.?/gi, '');
  if (!/^-?\d*\.?\d+(e[+-]?\d+)?$/i.test(s)) return null;
  const n = Number(s);
  if (!isFinite(n)) return null;
  return paren ? -Math.abs(n) : n;
}
export const n0 = v => num(v) ?? 0;
export const sum = (rows, f) => { let t = 0; for (const r of rows) t += n0(typeof f === 'function' ? f(r) : r[f]); return t; };
export const ratio = (a, b) => (b > 0 && isFinite(a) ? a / b : null);
export function median(a) {
  const x = a.filter(v => typeof v === 'number' && isFinite(v)).sort((p, q) => p - q);
  if (!x.length) return null;
  const m = x.length >> 1;
  return x.length % 2 ? x[m] : (x[m - 1] + x[m]) / 2;
}
export const norm = s => String(s ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
export const truthy = v => v === true || ['true', 'yes', 'y', '1', 'done', 'sent'].includes(String(v ?? '').trim().toLowerCase());
export const clamp = (n, a = 1, b = 10) => (isFinite(n) ? Math.max(a, Math.min(b, Math.round(n))) : a);

/** Escape for innerHTML. All data-derived strings must pass through this. */
export const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// ---------- number formatting (Indian grouping) ----------
export const int = n => (n == null || !isFinite(n) ? '–' : Math.round(n).toLocaleString('en-IN'));
export function inr(n) {
  if (n == null || !isFinite(n)) return '–';
  const a = Math.abs(n), s = n < 0 ? '-' : '';
  if (a >= 1e7) return `${s}₹${(a / 1e7).toFixed(2)} Cr`;
  if (a >= 1e5) return `${s}₹${(a / 1e5).toFixed(a >= 1e6 ? 1 : 2)} L`;
  return `${s}₹${Math.round(a).toLocaleString('en-IN')}`;
}
export const pl = (n, w, p) => `${int(n)} ${n === 1 ? w : p || w + 's'}`;
export const pct = (x, d = 1) => (x == null || !isFinite(x) ? '–' : `${(x * 100).toFixed(d)}%`);
export const dec = (x, d = 1) => (x == null || !isFinite(x) ? '–' : x.toFixed(d));

/** Change vs previous period -> [text, good(1|0)]. Never divides by zero; tiny bases say "new" or nothing. */
export function delta(cur, prev, { higherIsBetter = true, minBase = 1, points = false, d = 0 } = {}) {
  if (cur == null || !isFinite(cur) || prev == null || !isFinite(prev)) return ['', 1];
  if (points) { const p = (cur - prev) * 100; return [`${p >= 0 ? '+' : ''}${p.toFixed(1)} pts`, (p >= 0) === higherIsBetter ? 1 : 0]; }
  if (prev === 0) return cur > 0 ? ['new', higherIsBetter ? 1 : 0] : ['', 1];
  if (Math.abs(prev) < minBase) { const a = cur - prev; return [`${a >= 0 ? '+' : ''}${a.toFixed(d)}`, (a >= 0) === higherIsBetter ? 1 : 0]; }
  const p = ((cur - prev) / Math.abs(prev)) * 100;
  return [`${p >= 0 ? '+' : ''}${p.toFixed(Math.abs(p) < 10 ? 1 : 0)}%`, (p >= 0) === higherIsBetter ? 1 : 0];
}
/** Percentage change as a fraction, or null when it cannot be stated honestly. */
export const pchg = (cur, prev, minBase = 1) => (prev == null || cur == null || !isFinite(prev) || !isFinite(cur) || Math.abs(prev) < minBase ? null : (cur - prev) / Math.abs(prev));

// ---------- scoring (1..10) ----------
/** Value at stake in INR -> score. 1L≈5, 10L≈7, 1Cr≈9, 10Cr=10. */
export const sValue = v => (v > 0 ? clamp(2.2 * Math.log10(v) - 6.5) : 1);
/** Record count -> score, with a base for how important the type of problem is. */
export const sCount = (n, base = 4) => (n > 0 ? clamp(base + 1.5 * Math.log10(n)) : 1);

// ---------- windows ----------
export const inWin = (day, end, days) => day != null && day <= end && day > end - days;
export function split(rows, dayFn, end, days) {
  const cur = [], prev = [];
  for (const r of rows) { const d = dayFn(r); if (d == null) continue; if (inWin(d, end, days)) cur.push(r); else if (inWin(d, end - days, days)) prev.push(r); }
  return { cur, prev };
}
export const groupBy = (rows, f) => { const m = new Map(); for (const r of rows) { const k = f(r); (m.get(k) ?? m.set(k, []).get(k)).push(r); } return m; };
export const topN = (arr, n, by) => [...arr].sort((a, b) => by(b) - by(a)).slice(0, n);
/** Rows of a collection. Anything that is not a plain object (null, numbers, strings, nested arrays) is dropped so one bad row can never break a tab. */
export const rowsOf = (data, name) => {
  const raw = Array.isArray(data?.[name]?.rows) ? data[name].rows : Array.isArray(data?.[name]) ? data[name] : [];
  return raw.filter(r => r && typeof r === 'object' && !Array.isArray(r));
};
