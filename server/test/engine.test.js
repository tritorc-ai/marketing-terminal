// Run: node --test server/test
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { toDate, dayOf, num, delta, pchg, esc, inr, int, median, sValue, sCount, DAY } from '../util.js';
import { buildAll } from '../engine/index.js';
import { Findings, rankAcross, MAX_LIST_ROWS } from '../engine/findings.js';

const NOW = new Date('2026-12-04T06:30:00Z');
const TODAY = Math.floor(NOW.getTime() / DAY);
const ago = n => new Date((TODAY - n) * DAY).toISOString().slice(0, 10);
const rows = a => ({ total: a.length, rows: a });
const run = (crm, seo, soc) => buildAll({ crm, seo, soc }, { now: NOW, sourceStatus: {} });
const FX = rows([{ key: 'KWD|latest', rate: 280 }, { key: 'AED|latest', rate: 25 }, { key: 'USD|latest', rate: 90 }]);
const lead = (o = {}) => ({ id: 'L' + Math.random().toString(36).slice(2), 'Lead No': 'TT/' + Math.random().toString(36).slice(2, 6), 'Company Name': 'Acme', Salesperson: 'Asha', ...o });
const allText = r => JSON.stringify([r.tabs, Object.values(r.lists).map(l => l.r)]);

// ---------------------------------------------------------------- utilities
test('toDate: many shapes, garbage returns null', () => {
  assert.equal(dayOf('2026-12-04'), TODAY);
  assert.equal(dayOf('2026-12-04T23:59:59.000Z'), TODAY);
  assert.equal(dayOf('04/12/2026'), TODAY);              // day-first
  assert.equal(dayOf('12/31/2026'), dayOf('2026-12-31')); // impossible day-first month swaps
  assert.equal(dayOf(new Date('2026-12-04T10:00:00Z')), TODAY);
  for (const bad of [null, undefined, '', ' ', 'N/A', 'not a date', '2026-13-45x', '0000-00-00', '1970-01-01', 99, NaN, {}, [], '31/31/2026']) assert.equal(toDate(bad), null, String(bad));
});
test('num: messy cells', () => {
  assert.equal(num('1,234.5'), 1234.5); assert.equal(num('₹5,000'), 5000); assert.equal(num('(200)'), -200); assert.equal(num(' 12% '), 12); assert.equal(num(7), 7);
  for (const bad of ['', ' ', null, undefined, 'abc', '12abc', NaN, Infinity, true, {}, '--5']) assert.equal(num(bad), null, String(bad));
});
test('delta/pchg never divide by zero or print NaN', () => {
  assert.deepEqual(delta(5, 0), ['new', 1]); assert.deepEqual(delta(0, 0), ['', 1]);
  assert.deepEqual(delta(NaN, 3), ['', 1]); assert.deepEqual(delta(3, null), ['', 1]);
  assert.equal(pchg(5, 0), null); assert.equal(pchg(5, 3, 20), null); assert.equal(pchg(Infinity, 3), null);
  assert.equal(delta(120, 100)[0], '+20%'); assert.equal(delta(80, 100, { higherIsBetter: false })[1], 1);
  assert.equal(delta(0.12, 0.10, { points: true })[0], '+2.0 pts');
});
test('formatting helpers', () => {
  assert.equal(inr(12345678), '₹1.23 Cr'); assert.equal(inr(250000), '₹2.50 L'); assert.equal(inr(999), '₹999'); assert.equal(inr(null), '–'); assert.equal(inr(NaN), '–');
  assert.equal(int(1234567), '12,34,567'); assert.equal(esc('<a href="x">&\'</a>'), '&lt;a href=&quot;x&quot;&gt;&amp;&#39;&lt;/a&gt;');
  assert.equal(median([]), null); assert.equal(median([3, 1, 2]), 2); assert.equal(median([1, 2, 3, 4]), 2.5); assert.equal(median([1, NaN, 'x', 3]), 2);
  assert.ok(sValue(1e7) >= 9 && sValue(1e5) >= 4 && sValue(0) === 1 && sValue(-5) === 1); assert.ok(sCount(1000, 4) <= 10 && sCount(0) === 1);
});

// ---------------------------------------------------------------- engine resilience
test('no sources at all: every tab exists, nothing throws', () => {
  const r = run(null, null, null);
  for (const id of r.order) assert.ok(r.tabs[id], 'missing tab ' + id);
  assert.match(r.tabs.led.w[0][0], /could not be loaded/);
  assert.ok(Array.isArray(r.tabs.cmd.a));
});
test('empty collections / missing collections / garbage rows', () => {
  const empty = { leads: rows([]), prospects: rows([]), events: rows([]), exchangeRates: rows([]) };
  assert.doesNotThrow(() => run(empty, {}, {}));
  const junk = [null, undefined, 5, 'x', [], [1, 2], {}, { Date: {} }, { Date: [] }, { 'Quote Value INR': 'abc', Date: '2026-12-01' }];
  const r = run({ leads: rows(junk), prospects: rows(junk), events: rows(junk), brevoEmails: rows(junk), exchangeRates: rows(junk) },
    { gsc_daily: rows(junk), ga4_daily: rows(junk), queries: rows(junk), issues: rows(junk), page_audits: rows(junk), audit_runs: rows(junk), paid_rows: rows(junk), pages: rows(junk), sites: rows(junk), uptime_daily: rows(junk), cwv_field: rows(junk) },
    { posts: rows(junk), followers: rows(junk), website_daily: rows(junk), brevo_campaigns: rows(junk), accounts: rows(junk), targets: rows(junk), brevo_account: rows(junk) });
  assert.deepEqual(r.diag.errors, []);
  assert.doesNotMatch(allText(r), /NaN|Infinity|undefined/);
});
test('a failing rule block is isolated: other tabs still build', () => {
  const r = buildAll({ crm: { leads: { rows: 'not-an-array' }, exchangeRates: { rows: null } }, seo: null, soc: null }, { now: NOW });
  assert.ok(r.tabs.cmd && r.tabs.led);
});

// ---------------------------------------------------------------- lead rules (known answers)
test('pending leads: age bands, dedupe, windows, boundaries, bad dates', () => {
  const L = [
    lead({ id: 'a', Date: ago(5), Disposition: 'Feedback Pending' }), lead({ id: 'b', Date: ago(10), Disposition: ' feedback  pending ' }), // case / spacing variants
    lead({ id: 'c', Date: ago(40), Disposition: 'Feedback Pending' }), lead({ id: 'd', Date: ago(200), Disposition: 'Feedback Pending' }),
    lead({ id: 'a', Date: ago(5), Disposition: 'Feedback Pending' }),               // exact duplicate id: counted once
    lead({ id: 'e', Date: ago(1), Disposition: 'Feedback Pending' }),               // too fresh to chase
    lead({ id: 'f', Date: 'garbage' }), lead({ id: 'g', Date: ago(-30) }),         // bad date, future date: ignored
    lead({ id: 'w', Date: ago(5), Disposition: 'Order Won' }),                      // closed, never "waiting"
  ];
  const r = run({ leads: rows(L), exchangeRates: FX });
  assert.equal(r.listCounts.led_noresp, 2);        // a, b (5 and 10 days)
  assert.equal(r.listCounts.led_stalepend, 1);     // c (40 days); d is beyond 180 and ignored
  assert.equal(r.diag.leadsBadDate, 1); assert.equal(r.diag.leadsFutureDated, 1);
  const k = Object.fromEntries(r.tabs.led.k.map(x => [x[0], x[1]]));
  assert.equal(k['Leads (last 30 days)'], '4');    // a, b, e, w: duplicate id, bad date, future date and the 40/200-day leads are excluded
});
test('30-day window boundaries are exact', () => {
  const L = [lead({ Date: ago(0) }), lead({ Date: ago(29) }), lead({ Date: ago(30) }), lead({ Date: ago(59) }), lead({ Date: ago(60) })];
  const r = run({ leads: rows(L), exchangeRates: FX });
  const k = r.tabs.led.k[0];
  assert.equal(k[1], '2');                          // day 0 and 29 are inside the current 30 days
  assert.equal(r.tabs.led.k[0][2], '+0');           // previous window has 2 (day 30 and 59); base < minBase so absolute change
});
test('quote currency conversion, missing FX, and open-quote value', () => {
  const L = [
    lead({ id: 'k', Date: ago(30), Disposition: 'Quotation Sent', 'Quotation Sent Date': ago(20), 'Quotation Value': 1000, 'Currency 1': 'KWD', 'Quote Value INR': '' }),
    lead({ id: 'x', Date: ago(30), Disposition: 'Quotation Sent', 'Quotation Sent Date': ago(20), 'Quotation Value': 500, 'Currency 1': 'XYZ', 'Quote Value INR': '' }),
    lead({ id: 'i', Date: ago(30), Disposition: 'Quotation Sent', 'Quotation Sent Date': ago(20), 'Quote Value INR': '1,00,000' }),   // Indian grouping parses as 100000
    lead({ id: 'n', Date: ago(30), Disposition: 'Quotation Sent', 'Quotation Sent Date': ago(20), 'Quote Value INR': 50000 }),
  ];
  const r = run({ leads: rows(L), exchangeRates: FX });
  const open = r.tabs.led.k.find(x => x[0].startsWith('Open quotes'));
  assert.equal(open[1], inr(280000 + 100000 + 50000)); // KWD converted at 280, "1,00,000" text parsed as 100000, unknown currency XYZ excluded
  assert.equal(r.diag.unpricedOpenQuotes, 1);
});
test('quote-to-order never exceeds 100% and handles zero quotes', () => {
  const none = run({ leads: rows([lead({ Date: ago(3) })]), exchangeRates: FX });
  assert.equal(none.tabs.led.k.find(x => x[0].startsWith('Quote to order'))[1], '–');
  const L = Array.from({ length: 4 }, (_, i) => lead({ Date: ago(20), Disposition: 'Order Won', 'Quotation Sent Date': ago(15), 'Booking Date': ago(2) }));
  const r = run({ leads: rows(L), exchangeRates: FX });
  assert.equal(r.tabs.led.k.find(x => x[0].startsWith('Quote to order'))[1], '100.0%');
});
test('data from the CRM is HTML-escaped in every list and tab', () => {
  const evil = '<img src=x onerror=alert(1)>';
  const L = [lead({ Date: ago(6), Disposition: 'Feedback Pending', 'Company Name': evil, Salesperson: '<b>x</b>' })];
  const P = [{ id: 'p1', 'Captured On': ago(30), Name: evil, 'Company Name': evil, Event: evil, Stage: 'New' }];
  const r = run({ leads: rows(L), prospects: rows(P), exchangeRates: FX });
  const txt = allText(r);
  assert.ok(!txt.includes('<img') && !txt.includes('<b>x'), 'unescaped markup reached the page');
  assert.ok(txt.includes('&lt;img'));
});
test('bulk / identical quotes are flagged and slow-quote median ignores negative gaps', () => {
  const L = Array.from({ length: 6 }, (_, i) => lead({ id: 'b' + i, Date: ago(40), Disposition: 'Quotation Sent', 'Quotation Sent Date': ago(30), 'Quote Value INR': 85600, Salesperson: 'Zed' }));
  const r = run({ leads: rows(L), exchangeRates: FX });
  assert.equal(r.listCounts.led_bulkquotes, 6);
  const bad = lead({ id: 'neg', Date: ago(10), 'Quotation Sent Date': ago(20), Disposition: 'Quotation Sent', 'Quote Value INR': 1 });
  assert.equal(run({ leads: rows([bad]), exchangeRates: FX }).listCounts.led_negturn, 1);
});
test('won orders without booking date are reported, not silently dropped', () => {
  const L = [lead({ Date: ago(50), Disposition: 'Order Won', 'Revenue INR': 100000 })];
  assert.equal(run({ leads: rows(L), exchangeRates: FX }).listCounts.led_nobook, 1);
});

// ---------------------------------------------------------------- prospects
test('prospects: boolean variants, never-contacted, fresh vs old', () => {
  const P = [
    { id: '1', 'Captured On': ago(40), Event: 'Expo', Stage: 'New', Called: 'false', 'Mail Sent': '' },
    { id: '2', 'Captured On': ago(40), Event: 'Expo', Stage: 'New', Called: 'TRUE' },
    { id: '3', 'Captured On': ago(40), Event: 'Expo', Stage: 'Contacted' },
    { id: '4', 'Captured On': ago(5), Event: 'Expo', Stage: 'New' },
    { id: '5', 'Captured On': 'bad', Event: 'Expo' },
  ];
  const r = run({ prospects: rows(P), leads: rows([]), exchangeRates: FX });
  assert.equal(r.listCounts.out_uncontacted, 1);
  assert.equal(r.listCounts.out_fresh, 1);
  assert.equal(r.diag.prospectsBadDate, 1);
});

// ---------------------------------------------------------------- paid
test('paid: mixed currencies converted, duplicates collapsed, waste found, missing FX flagged', () => {
  const base = { platform: 'google', date: ago(2), clicks: 10, impressions: 100, conversions: 0 };
  const P = [
    { ...base, cid: '1', campaign: 'A', currency: 'AED', spend: 300 },           // 7,500 INR, zero conv => waste
    { ...base, cid: '1', campaign: 'A', currency: 'AED', spend: 300 },           // duplicate key: counted once
    { ...base, cid: '2', campaign: 'B', currency: 'INR', spend: '4,000', conversions: 3 },
    { ...base, cid: '3', campaign: 'C', currency: 'ZZZ', spend: 900 },           // no FX: excluded and reported
    { ...base, cid: '4', campaign: 'D', currency: 'INR', spend: 'n/a' },         // unparsable spend: ignored
  ];
  const r = run({ leads: rows([]), exchangeRates: FX }, { paid_rows: rows(P) }, {});
  assert.equal(r.tabs.ads.k[0][1], inr(7500 + 4000));
  assert.equal(r.listCounts.ads_waste, 1);
  assert.equal(r.diag.paidUnconverted, 1);
});
test('paid: lead-form conversions are not double counted', () => {
  const P = [{ platform: 'linkedin', cid: '1', campaign: 'L', date: ago(2), currency: 'INR', spend: 1000, clicks: 5, impressions: 50, conversions: 4, lead_form_submissions: 4 }];
  const r = run({ leads: rows([]), exchangeRates: FX }, { paid_rows: rows(P) }, {});
  assert.equal(r.tabs.ads.k[3][1], '4');
});

// ---------------------------------------------------------------- SEO
test('SEO: average position is impression-weighted and windows anchor to the last data day', () => {
  const G = [];
  for (let i = 0; i < 56; i++) G.push({ date: ago(3 + i) + 'T00:00:00.000Z', clicks: 10, impressions: 100, positionSum: 1000 }); // avg pos 10, ends 3 days ago
  const r = run({ leads: rows([]), exchangeRates: FX }, { gsc_daily: rows(G) }, {});
  const k = Object.fromEntries(r.tabs.seo.k.map(x => [x[0], x]));
  assert.equal(k['Clicks (28d)'][1], '280'); assert.equal(k['Average position'][1], '10.0'); assert.equal(k['CTR'][1], '10.0%');
});
test('SEO: search terms are merged case-insensitively and brand terms excluded from opportunities', () => {
  const Q = [
    { windowEnd: ago(1), windowDays: 28, query: 'Torque Wrench', path: '/a', clicks: 1, impressions: 40, position: 12 },
    { windowEnd: ago(1), windowDays: 28, query: 'torque wrench ', path: '/b', clicks: 1, impressions: 40, position: 12 },
    { windowEnd: ago(1), windowDays: 28, query: 'tritorc pumps', path: '/c', clicks: 5, impressions: 400, position: 12 },
    { windowEnd: ago(9), windowDays: 28, query: 'old snapshot', path: '/d', clicks: 5, impressions: 900, position: 12 },
  ];
  const r = run({ leads: rows([]), exchangeRates: FX }, { queries: rows(Q), sites: rows([{ brandTerms: 'tritorc' }]) }, {});
  assert.equal(r.listCounts.seo_page2, 1);
  assert.match(r.lists.seo_page2.r[0][0], /torque wrench/); assert.equal(r.lists.seo_page2.r[0][3], '80');
});
test('Technical: only issues still present in the latest crawl count; no-response is separated from real 404s', () => {
  const run1 = { runId: 'r1', startedAt: ago(1) + 'T05:00:00Z', pagesCrawled: 3 };
  const I = [
    { path: '/a', type: 'Page not reachable', severity: 'Critical', status: 'Open', lastSeen: ago(1), firstSeen: ago(1), evidence: 'Page returns 404 .' },
    { path: '/b', type: 'Page not reachable', severity: 'Critical', status: 'Open', lastSeen: ago(1), firstSeen: ago(1), evidence: 'Page returns 0 . If it loads in your browser' },
    { path: '/c', type: 'Missing H1', severity: 'Warning', status: 'Open', lastSeen: ago(20), firstSeen: ago(30) }, // stale: gone in latest crawl
    { path: '/d', type: 'Missing H1', severity: 'Warning', status: 'Resolved', lastSeen: ago(1) },
  ];
  const r = run({ leads: rows([]), exchangeRates: FX }, { audit_runs: rows([run1]), issues: rows(I), page_audits: rows([{ runId: 'r1', path: '/a', reachable: false }]) }, {});
  assert.equal(r.listCounts.tec_crit, 1);            // only the real 404
  assert.equal(r.listCounts.tec_noanswer, 1);
  assert.equal(r.diag.openIssuesInLatestCrawl, 2);
});

// ---------------------------------------------------------------- social + email
test('social: source spellings merge per platform; formats compare only within a platform', () => {
  const W = ['facebook', 'fb', 'm.facebook.com', 'l.facebook.com', 'ig', 'l.instagram.com', 'meta'].map((s, i) => ({ date: ago(2), source: s, sessions: 10, keyEvents: 0 }));
  const r = run({ leads: rows([]), exchangeRates: FX }, {}, { website_daily: rows(W) });
  const t = Object.fromEntries(r.tabs.soc.t.r.map(x => [x[0], x[1]]));
  assert.equal(t.Facebook, '40'); assert.equal(t.Instagram, '20'); assert.equal(t['Meta ads'], '10');
  const mk = (plat, fmt, likes, n) => Array.from({ length: n }, (_, i) => ({ id: plat + fmt + i, platform: plat, format: fmt, likes, comments: 0, shares: 0, publishedAt: ago(10 + i), accountId: plat }));
  const P = [...mk('YouTube', 'Video', 3, 6), ...mk('Instagram', 'Reel', 100, 6), ...mk('Instagram', 'Image', 10, 6)];
  const r2 = run({ leads: rows([]), exchangeRates: FX }, {}, { posts: rows(P) });
  const fmt = r2.lists.soc_format; assert.ok(fmt); assert.ok(fmt.r.every(x => x[0] === 'Instagram' || x[0] === 'YouTube'));
  assert.match(r2.tabs.soc.a.map(x => x[0]).join(' '), /On Instagram, make more Reel/);
});
test('email: tiny samples do not produce rate deltas; sending collapse is flagged', () => {
  const C = (day, n, o = {}) => Array.from({ length: n }, (_, i) => ({ id: `${day}-${i}`, status: 'sent', date: ago(day), name: 'c', sent: 1000, delivered: 980, opens: 200, clickers: 40, hardBounces: 5, unsubscribes: 1, ...o }));
  const r = run({ leads: rows([]), exchangeRates: FX }, {}, { brevo_campaigns: rows([...C(5, 2), ...C(40, 10)]) });
  assert.match(r.tabs.eml.k.find(x => x[0] === 'Click rate')[2], /2 campaigns/);
  assert.ok(r.tabs.eml.w.some(x => /Email sending has dropped/.test(x[0])));
});

// ---------------------------------------------------------------- findings + ranking
test('Findings: a rule with no rows never fires; long lists are capped but the count stays true', () => {
  const F = new Findings('x');
  F.wrong('empty', 'nothing', 5, { t: 't', why: 'w', c: ['a'], r: [] });
  assert.equal(F.items.length, 0);
  F.wrong('big', 'lots', 5, { t: 't', why: 'w', c: ['a'], r: Array.from({ length: MAX_LIST_ROWS + 50 }, (_, i) => [i]) });
  assert.equal(F.lists.x_big.r.length, MAX_LIST_ROWS); assert.equal(F.lists.x_big.n, MAX_LIST_ROWS + 50); assert.match(F.lists.x_big.why, /first 1000 of 1050/);
});
test('rankAcross: per-area cap, de-duplication and weights', () => {
  const mk = (tab, id, score) => ({ tab, kind: 'next', id, text: id, score, key: `${tab}_${id}` });
  const items = [mk('a', '1', 10), mk('a', '2', 9), mk('a', '3', 8), mk('b', '1', 7), mk('c', '1', 6)];
  assert.deepEqual(rankAcross(items, 'next', 5, 2).map(i => i.id + i.tab), ['1a', '2a', '1b', '1c']);
  assert.equal(rankAcross([mk('a', '1', 5), mk('b', '1', 8)], 'next', 1, 2, { a: 2, b: 1 })[0].tab, 'a'); // weight 2*5=10 beats 8
  const dup = [{ ...mk('a', '1', 9), key: 'k' }, { ...mk('b', '1', 8), key: 'k' }];
  assert.equal(rankAcross(dup, 'next', 5).length, 1);
});

// ---------------------------------------------------------------- reconciliation against the real cached data (skipped if no cache)
const cacheDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '.cache');
const loadCache = id => { try { return JSON.parse(fs.readFileSync(path.join(cacheDir, id + '.json'), 'utf8')).data; } catch { return null; } };
const live = { crm: loadCache('crm'), seo: loadCache('seo'), soc: loadCache('soc') };
const haveLive = live.crm && live.seo && live.soc;
test('LIVE data: structural invariants', { skip: !haveLive }, () => {
  const r = buildAll(live, { now: new Date() });
  assert.deepEqual(r.diag.errors, []);
  assert.doesNotMatch(allText(r), /NaN|Infinity|undefined|\[object/);
  const keys = new Set(Object.keys(r.lists));
  for (const id of r.order) {
    const t = r.tabs[id]; assert.ok(t, id);
    for (const [, key] of [...t.r, ...t.w]) if (key) assert.ok(keys.has(key), `${id}: dangling list ${key}`);
    for (const [, score, key] of t.a) { assert.ok(score >= 1 && score <= 10); if (key) assert.ok(keys.has(key)); }
    for (const kpi of t.k) { assert.equal(kpi.length, 4, `${id} KPI shape`); assert.ok([0, 1].includes(kpi[3])); }
  }
  for (const [k, l] of Object.entries(r.lists)) { assert.ok(l.r.length > 0 && l.r.length <= l.n, k); assert.ok(l.r.every(row => row.length === l.c.length), `${k}: row width != header width`); assert.equal(r.listCounts[k], l.n); }
  assert.equal(r.tabs.cmd.a.length <= 5 && r.tabs.cmd.w.length <= 3 && r.tabs.cmd.r.length <= 3, true);
});
test('LIVE data: headline numbers match an independent recount', { skip: !haveLive }, () => {
  const now = new Date(); const r = buildAll(live, { now }); const today = Math.floor(now.getTime() / DAY);
  const L = live.crm.leads.rows; const ids = new Set(); let n30 = 0, p30 = 0, pend = 0;
  for (const l of L) {
    if (ids.has(l.id)) continue; ids.add(l.id);
    const d = dayOf(l.Date); if (d == null || d > today + 1) continue;
    if (d > today - 30 && d <= today) n30++; else if (d > today - 60 && d <= today - 30) p30++;
    const disp = String(l.Disposition ?? '').toLowerCase().trim();
    if ((disp === 'feedback pending' || disp === '') && today - d >= 3 && today - d <= 30) pend++;
  }
  assert.equal(r.tabs.led.k[0][1], int(n30));
  assert.equal(r.listCounts.led_noresp ?? 0, pend);
  // open quote value recount
  let v = 0, c = 0; const fx = { INR: 1 }; for (const e of live.crm.exchangeRates.rows) if (String(e.key).endsWith('|latest')) fx[e.key.split('|')[0]] = e.rate;
  for (const l of L) { if (String(l.Disposition ?? '').toLowerCase().trim() !== 'quotation sent') continue; const sd = dayOf(l['Quotation Sent Date']) ?? dayOf(l.Date); if (sd == null || today - sd > 180) continue; c++; let q = num(l['Quote Value INR']); if (!(q > 0)) { const a = num(l['Quotation Value']), k = fx[String(l['Currency 1'] || 'INR').toUpperCase()]; q = a > 0 && k ? a * k : 0; } v += q || 0; }
  assert.equal(r.tabs.led.k.find(x => x[0].startsWith('Open quotes'))[1], inr(v)); assert.match(r.tabs.led.k.find(x => x[0].startsWith('Open quotes'))[2], new RegExp('^' + int(c) + ' quotes'));
  // paid spend recount: INR + AED*rate over the 30 days ending at the last paid date
  const pr = live.seo.paid_rows.rows, last = Math.max(...pr.map(x => dayOf(x.date)).filter(Boolean)); let sp = 0;
  const seen = new Set(); for (const x of pr) { const key = [x.platform, x.cid, x.date].join('|'); if (seen.has(key)) continue; seen.add(key); const d = dayOf(x.date); if (d > last - 30 && d <= last) { const k = (x.currency || 'INR') === 'INR' ? 1 : fx[x.currency]; if (k) sp += (num(x.spend) || 0) * k; } }
  assert.equal(r.tabs.ads.k[0][1], inr(sp));
});
