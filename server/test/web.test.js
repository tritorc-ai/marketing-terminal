import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { WebSource, slim } from '../websource.js';
import { buildWeb, parsePath } from '../engine/web.js';
import { buildAll } from '../engine/index.js';

const KEY = 'w'.repeat(64);
const NOW = new Date('2026-12-04T10:00:00Z'), TODAY = Math.floor(NOW.getTime() / 864e5);
const iso = ago => new Date(NOW.getTime() - ago * 864e5).toISOString();
const lead = (id, ago, o = {}) => ({ id, received_at: iso(ago), name: 'Secret Name', company: 'Co ' + id, email: 'x@y.com', phone: '+971500000000', message: 'private text', location: 'Pune', country: 'India', country_code: '+91', campaign_id: null, has_gclid: false, landing_path: '/in/en/hydraulic-torque-wrench', referrer: null, status: 'new', replies_count: 0, first_reply_at: null, owner: null, is_test: false, ...o });
const mk = rows => ({ leads: { total: rows.length, rows } });
const tmp = () => fs.mkdtemp(path.join(os.tmpdir(), 'tt-web-'));
const res = (status, body) => ({ status, ok: status >= 200 && status < 300, json: async () => body });

test('personal data and test entries are dropped on arrival and never cached', async () => {
  const rows = [lead(1, 1), lead(2, 2, { is_test: true })];
  const dir = await tmp();
  const s = new WebSource({ id: 'web', label: 'Website enquiries', url: 'https://x.test/leads', key: KEY, cacheDir: dir, fetchImpl: async () => res(200, { leads: rows, next_cursor: null, total: 2 }) });
  const st = await s.refresh();
  assert.equal(st.ok, true); assert.equal(s.data.leads.rows.length, 1);
  const stored = JSON.stringify(s.data) + await fs.readFile(path.join(dir, 'web.json'), 'utf8');
  for (const bad of ['Secret Name', 'x@y.com', '+971500000000', 'private text', 'Pune']) assert.ok(!stored.includes(bad), bad + ' must not be stored');
});

test('uses Bearer auth, follows the cursor, and cannot loop forever', async () => {
  const seen = [];
  const s = new WebSource({ id: 'web', label: 'W', url: 'https://x.test/leads', key: KEY, cacheDir: await tmp(), fetchImpl: async (url, o) => { seen.push({ url, h: o.headers }); const c = new URL(url).searchParams.get('cursor'); return res(200, c ? { leads: [lead(3, 3)], next_cursor: 5, total: 2 } : { leads: [lead(1, 1), lead(2, 2)], next_cursor: 5, total: 3 }); } });
  await s.refresh();
  assert.ok(seen.every(x => x.h.authorization === `Bearer ${KEY}` && !x.h['x-api-key'] && !x.url.includes(KEY)));
  assert.ok(seen.length <= 3, 'repeated cursor stops the loop');
});

test('wrong key, bad shape and outage are handled; last good copy is kept as stale', async () => {
  let mode = 'ok';
  const s = new WebSource({ id: 'web', label: 'W', url: 'https://x.test/leads', key: KEY, cacheDir: await tmp(), fetchImpl: async () => mode === 'ok' ? res(200, { leads: [lead(1, 1)], next_cursor: null, total: 1 }) : mode === '401' ? res(401, {}) : mode === 'shape' ? res(200, { nope: 1 }) : res(503, {}) });
  await s.refresh(); assert.equal(s.status().stale, false);
  mode = '401'; let st = await s.refresh(); assert.equal(st.stale, true); assert.match(st.err, /key was rejected/); assert.ok(!st.err.includes(KEY));
  mode = 'shape'; st = await s.refresh(); assert.match(st.err, /unexpected response shape/);
  mode = '503'; st = await s.refresh(); assert.equal(st.ok, true); assert.equal(st.stale, true);
});

test('product, service and region are read from the landing path', () => {
  assert.deepEqual(parsePath('/gcc/en/hydraulic-torque-wrench'), { region: 'GCC', lang: 'en', kind: 'Product', item: 'Hydraulic torque wrench' });
  assert.equal(parsePath('/in/en/services/calibration').kind, 'Service');
  assert.equal(parsePath('/in/en/services/calibration').item, 'Calibration');
  assert.equal(parsePath('/in/en/').kind, 'General');
  assert.equal(parsePath(null).kind, 'General'); assert.equal(parsePath('').region, 'Unknown');
  assert.equal(parsePath('/tsl-square-drive?x=1#y').item, 'Tsl square drive');
});

test('counts, paid split, waiting list and test-entry exclusion are correct against an independent recount', () => {
  const rows = [
    ...Array.from({ length: 30 }, (_, i) => lead(100 + i, 1 + i, { campaign_id: i % 3 === 0 ? '123' : null, status: i < 10 ? 'new' : 'contacted', replies_count: i < 10 ? 0 : 1 })),
    ...Array.from({ length: 25 }, (_, i) => lead(200 + i, 31 + i)),
    lead(999, 1, { is_test: true }), lead(998, 5, { received_at: 'garbage' }), lead(997, -9),
  ];
  const r = buildWeb(mk(rows), { today: TODAY });
  const cur = rows.filter(x => !x.is_test && x.received_at.length > 8 && (TODAY - Math.floor(new Date(x.received_at) / 864e5)) < 30 && new Date(x.received_at) <= NOW);
  assert.equal(r.tab.k[0][1], String(cur.length), 'enquiries in last 30 days');
  assert.equal(r.summary.paid, cur.filter(x => x.campaign_id).length);
  const waiting = rows.filter(x => !x.is_test && x.status === 'new' && !x.replies_count && !isNaN(new Date(x.received_at)) && TODAY - Math.floor(new Date(x.received_at) / 864e5) >= 3 && TODAY - Math.floor(new Date(x.received_at) / 864e5) <= 30);
  assert.equal(r.summary.waiting, waiting.length);
  assert.equal(r.diag.webBadDate, 1); assert.equal(r.diag.webFuture, 1);
  assert.ok(r.F.lists.web_noreply && r.F.lists.web_noreply.n === waiting.length);
  const txt = JSON.stringify(r.tab);
  for (const bad of ['Secret Name', 'x@y.com', '+971500000000', 'private text']) assert.ok(!txt.includes(bad));
});

test('a silent form, empty data, odd rows and HTML in company names never crash or inject', () => {
  assert.doesNotThrow(() => buildWeb(mk([]), { today: TODAY }));
  assert.doesNotThrow(() => buildWeb({ leads: { rows: [null, 5, 'x', {}, { id: 1 }] } }, { today: TODAY }));
  const quiet = buildWeb(mk(Array.from({ length: 25 }, (_, i) => lead(i, 20 + i))), { today: TODAY });
  assert.ok(quiet.tab.w.some(w => /No website enquiries for/.test(w[0])));
  const xss = buildWeb(mk([lead(1, 10, { company: '<img src=x onerror=alert(1)>' })]), { today: TODAY });
  assert.ok(!JSON.stringify(xss.tab) .includes('<img'), 'company names are escaped');
  assert.ok(!JSON.stringify(xss.F.lists).includes('<img'));
});

test('existing tabs are untouched: buildAll works with and without the website source', () => {
  const without = buildAll({ crm: null, seo: null, soc: null }, { now: NOW });
  assert.equal(without.tabs.web.k[0][1], 'Not connected');
  assert.ok(without.order.includes('web') && without.order.includes('cmd') && without.order.includes('led'));
  const withWeb = buildAll({ crm: null, seo: null, soc: null, web: mk([lead(1, 5), lead(2, 6)]) }, { now: NOW });
  assert.equal(withWeb.tabs.web.n, 'Website enquiries'); assert.equal(withWeb.tabs.cmd.n, 'Marketing Terminal');
  assert.equal(slim([{ id: 1, is_test: true }, null, { id: 2 }]).length, 1);
});
