// Collects "right / wrong / next" findings for one tab and builds the tab object the terminal renders.
import { esc, clamp } from '../util.js';

export const MAX_LIST_ROWS = 1000;

export class Findings {
  constructor(tabId) { this.tab = tabId; this.items = []; this.lists = {}; }
  /**
   * kind: 'right' | 'wrong' | 'next'
   * text must already be safe (use esc() on data-derived pieces).
   * list: {t, why, c:[cols], r:[rows]} -> becomes a "View N" button; rows are capped, count stays true.
   */
  add(kind, id, text, score, list) {
    if (list && (!list.r || !list.r.length)) return; // a rule with nothing behind it does not fire
    let key = null, n = 0;
    if (list) {
      key = `${this.tab}_${id}`; n = list.r.length;
      const capped = list.r.length > MAX_LIST_ROWS;
      this.lists[key] = { t: list.t, why: capped ? `${list.why} Showing the first ${MAX_LIST_ROWS} of ${n}.` : list.why, c: list.c, r: capped ? list.r.slice(0, MAX_LIST_ROWS) : list.r, n };
    }
    this.items.push({ tab: this.tab, kind, id, text, score: clamp(score), key, n });
  }
  right(id, text, score, list) { this.add('right', id, text, score, list); }
  wrong(id, text, score, list) { this.add('wrong', id, text, score, list); }
  next(id, text, score, list) { this.add('next', id, text, score, list); }
}

const byScore = (a, b) => b.score - a.score;
/** Build the tab object in the shape the terminal already renders. */
export function makeTab(F, { n, d, k, t, custom, extraRight = [] }) {
  const rights = F.items.filter(i => i.kind === 'right').sort(byScore);
  const wrongs = F.items.filter(i => i.kind === 'wrong').sort(byScore);
  const nexts = F.items.filter(i => i.kind === 'next').sort(byScore);
  const worst = wrongs[0]?.score ?? 0;
  return {
    n, d, st: worst >= 8 ? 'b' : worst >= 5 ? 'w' : 'g', custom: custom || undefined,
    k: k || [], t: t || { title: '', c: [], r: [] },
    r: rights.slice(0, 4).map(i => [i.text, i.key]),
    w: wrongs.slice(0, 4).map(i => [i.text, i.key]),
    a: nexts.slice(0, 5).map(i => [i.text, i.score, i.key]),
  };
}

/** Rank across tabs for the Command Center. Max `perTab` per tab so one area cannot crowd out the rest. */
export function rankAcross(all, kind, limit, perTab = 2, weight = {}) {
  const seen = new Set(), count = {}, out = [];
  const rank = i => i.score * (weight[i.tab] ?? 1);
  for (const i of all.filter(x => x.kind === kind).sort((a, b) => rank(b) - rank(a) || b.score - a.score)) {
    const sig = i.key || i.text;
    if (seen.has(sig) || (count[i.tab] || 0) >= perTab) continue;
    seen.add(sig); count[i.tab] = (count[i.tab] || 0) + 1; out.push(i);
    if (out.length >= limit) break;
  }
  return out;
}
export const safe = esc;
