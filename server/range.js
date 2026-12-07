// Parses and validates the period chosen in the page: ?days=7|14|30|90|180|365  or  ?from=YYYY-MM-DD&to=YYYY-MM-DD. Pure functions.
export const DAYMS = 86_400_000;
export const PRESETS = [7, 14, 30, 90, 180, 365];
export const DEFAULT_DAYS = 30, MAX_DAYS = 731, EARLIEST = '2015-01-01';

export const dayNum = s => {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return NaN;
  const t = Date.parse(s + 'T00:00:00Z');
  if (!Number.isFinite(t)) return NaN;
  const n = Math.floor(t / DAYMS);
  return new Date(n * DAYMS).toISOString().slice(0, 10) === s ? n : NaN; // rejects 2026-02-31 style dates
};
export const dayStr = n => new Date(n * DAYMS).toISOString().slice(0, 10);

/** @returns {{key,days,end,from,to,custom,isDefault,label}|{error:string}} */
export function parseRange(params, todayN) {
  const has = k => params.has(k) && params.get(k) !== '';
  if (has('from') || has('to')) {
    const from = dayNum(params.get('from') ?? ''); let to = has('to') ? dayNum(params.get('to')) : todayN;
    if (!Number.isFinite(from) || !Number.isFinite(to)) return { error: 'Dates must look like 2026-11-30' };
    if (to > todayN) to = todayN; // the future has no data
    if (from > todayN) return { error: 'The start date is in the future' };
    if (from > to) return { error: 'The start date is after the end date' };
    if (from < dayNum(EARLIEST)) return { error: 'The start date is too early' };
    const days = to - from + 1;
    if (days > MAX_DAYS) return { error: 'Pick a period of two years or less' };
    return { key: `${from}_${to}`, days, end: to, from, to, custom: true, isDefault: false, label: from === to ? dayStr(to) : `${dayStr(from)} to ${dayStr(to)}` };
  }
  if (has('days')) {
    const d = Number(params.get('days'));
    if (!PRESETS.includes(d)) return { error: `days must be one of ${PRESETS.join(', ')}` };
    return mk(d, todayN);
  }
  return mk(DEFAULT_DAYS, todayN);
}
function mk(days, todayN) {
  return { key: String(days), days, end: todayN, from: todayN - days + 1, to: todayN, custom: false, isDefault: days === DEFAULT_DAYS, label: days === 365 ? 'Past 12 months' : `Past ${days} days` };
}
