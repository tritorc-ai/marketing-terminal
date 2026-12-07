import test from 'node:test';
import assert from 'node:assert/strict';
import { parseRange, dayNum, dayStr } from '../range.js';
import { buildAll } from '../engine/index.js';
import { CFG } from '../config.js';

const NOW = new Date('2026-12-04T10:00:00Z'), TODAY = Math.floor(NOW.getTime() / 864e5);
const P = q => parseRange(new URLSearchParams(q), TODAY);
const iso = ago => new Date(NOW.getTime() - ago * 864e5).toISOString();
const lead = (id, ago, o = {}) => ({ id, received_at: iso(ago), company: 'Co ' + id, country: 'India', campaign_id: null, has_gclid: false, landing_path: '/in/en/hydraulic-torque-wrench', status: 'new', replies_count: 0, first_reply_at: null, is_test: false, ...o });
const web = rows => ({ leads: { total: rows.length, rows } });
const kpi = (st, label) => st.tabs.web.k.find(k => k[0].startsWith(label));

test('range parsing: presets, custom dates, defaults and every bad input', () => {
  assert.equal(P('').days, 30); assert.equal(P('').isDefault, true); assert.equal(P('').label, 'Past 30 days');
  assert.equal(P('days=7').days, 7); assert.equal(P('days=7').end, TODAY); assert.equal(P('days=365').label, 'Past 12 months');
  assert.match(P('days=8').error, /must be one of/); assert.match(P('days=abc').error, /must be one of/);
  const c = P('from=2026-11-01&to=2026-11-20'); assert.equal(c.days, 20); assert.equal(c.custom, true); assert.equal(c.end, dayNum('2026-11-20')); assert.equal(c.label, '2026-11-01 to 2026-11-20');
  assert.equal(P('from=2026-11-20&to=2026-11-20').days, 1);
  assert.equal(P('from=2026-11-01&to=2099-01-01').to, TODAY, 'end is clamped to today');
  assert.equal(P('from=2026-11-01').to, TODAY, 'a missing end means today');
  assert.match(P('from=2026-11-20&to=2026-11-01').error, /after the end/);
  assert.match(P('from=2099-01-01&to=2099-02-01').error, /future/);
  assert.match(P('from=2026-02-31&to=2026-03-05').error, /must look like/);
  assert.match(P('from=garbage&to=2026-03-05').error, /must look like/);
  assert.match(P('from=2010-01-01&to=2026-03-05').error, /too early/);
  assert.match(P('from=2020-01-01&to=2026-03-05').error, /two years/);
  assert.equal(dayStr(dayNum('2026-12-04')), '2026-12-04');
});

test('the default view is exactly what it was before the filter existed', () => {
  const src = { crm: null, seo: null, soc: null, web: web([lead(1, 3), lead(2, 9, { campaign_id: '5' }), lead(3, 40)]) };
  const a = buildAll(src, { now: NOW }), b = buildAll(src, { now: NOW, range: { days: 30, end: TODAY, isDefault: true } });
  assert.deepEqual(a.tabs, b.tabs); assert.deepEqual(a.listCounts, b.listCounts);
});

test('a shorter or custom period changes the counts and they match an independent recount', () => {
  const rows = Array.from({ length: 80 }, (_, i) => lead(i + 1, i, { campaign_id: i % 4 === 0 ? '9' : null }));
  const src = { crm: null, seo: null, soc: null, web: web(rows) };
  const count = (from, to) => rows.filter(r => { const d = Math.floor(new Date(r.received_at) / 864e5); return d >= from && d <= to; }).length;
  const w7 = buildAll(src, { now: NOW, range: { days: 7, end: TODAY } });
  assert.equal(kpi(w7, 'Website enquiries')[1], String(count(TODAY - 6, TODAY)));
  assert.match(w7.tabs.web.t.title, /last 7 days/); assert.match(kpi(w7, 'Website enquiries')[0], /7d/);
  const past = buildAll(src, { now: NOW, range: { days: 20, end: TODAY - 30 } });
  assert.equal(kpi(past, 'Website enquiries')[1], String(count(TODAY - 49, TODAY - 30)));
  assert.match(past.tabs.web.t.title, new RegExp(`${dayStr(TODAY - 49)} to ${dayStr(TODAY - 30)}`));
  const d90 = buildAll(src, { now: NOW, range: { days: 90, end: TODAY } });
  assert.equal(kpi(d90, 'Website enquiries')[1], String(count(TODAY - 89, TODAY)));
});

test('settings are always restored, even when the build throws, and results are repeatable', () => {
  const before = { win: CFG.win, seoWin: CFG.seoWin, rangeText: CFG.rangeText };
  assert.throws(() => buildAll({}, { now: {}, range: { days: 7, end: 1 } }));
  assert.deepEqual({ win: CFG.win, seoWin: CFG.seoWin, rangeText: CFG.rangeText }, before);
  const src = { crm: null, seo: null, soc: null, web: web([lead(1, 2)]) };
  buildAll(src, { now: NOW, range: { days: 7, end: TODAY - 10 } });
  assert.deepEqual({ win: CFG.win, seoWin: CFG.seoWin, rangeText: CFG.rangeText }, before);
  const x = buildAll(src, { now: NOW, range: { days: 14, end: TODAY } }), y = buildAll(src, { now: NOW, range: { days: 14, end: TODAY } });
  assert.deepEqual(x.tabs, y.tabs);
});

test('odd ranges never crash: before any data, a single day, a huge range, an end beyond today', () => {
  const src = { crm: null, seo: null, soc: null, web: web([lead(1, 5)]) };
  for (const range of [{ days: 7, end: TODAY - 2000 }, { days: 1, end: TODAY }, { days: 731, end: TODAY }, { days: 30, end: TODAY + 50 }, { days: 0, end: TODAY }, { days: NaN, end: NaN }]) {
    assert.doesNotThrow(() => buildAll(src, { now: NOW, range }), JSON.stringify(range));
  }
  assert.equal(kpi(buildAll(src, { now: NOW, range: { days: 7, end: TODAY - 2000 } }), 'Website enquiries')[1], '0');
});
