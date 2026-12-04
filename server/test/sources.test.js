import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Source } from '../sources.js';

const KEY = 'k'.repeat(64);
const mkRes = (status, body) => ({ status, ok: status >= 200 && status < 300, json: async () => { if (body instanceof Error) throw body; return body; } });
const tmp = () => fs.mkdtemp(path.join(os.tmpdir(), 'tt-src-'));
const src = async (fetchImpl) => new Source({ id: 'crm', label: 'Lead Desk', url: 'https://x.test/api/full', key: KEY, cacheDir: await tmp(), fetchImpl });
const rowsN = (a, b) => Array.from({ length: b - a }, (_, i) => ({ id: a + i }));

test('downloads every page of every collection and sends the key as a header only', async () => {
  const seen = [];
  const f = async (url, opt) => {
    seen.push({ url, key: opt.headers['x-api-key'] });
    const u = new URL(url);
    if (!u.searchParams.get('collection')) return mkRes(200, { collections: { big: { total: 1200, rows: rowsN(0, 500) }, small: { total: 3, rows: rowsN(0, 3) } } });
    const p = +u.searchParams.get('page'), c = u.searchParams.get('collection');
    assert.equal(c, 'big'); assert.equal(u.searchParams.get('limit'), '500');
    return mkRes(200, { collections: { big: { total: 1200, rows: rowsN((p - 1) * 500, Math.min(1200, p * 500)) } } });
  };
  const s = await src(f); const st = await s.refresh();
  assert.equal(s.data.big.rows.length, 1200); assert.equal(s.data.small.rows.length, 3);
  assert.equal(new Set(s.data.big.rows.map(r => r.id)).size, 1200);
  assert.equal(st.ok, true); assert.equal(st.stale, false); assert.equal(st.partial, null);
  assert.ok(seen.every(x => x.key === KEY && !x.url.includes(KEY)), 'key must never appear in a URL');
});

test('wrong key: fails fast without retrying, message is friendly and leaks nothing', async () => {
  let calls = 0; const s = await src(async () => { calls++; return mkRes(401, {}); });
  const st = await s.refresh();
  assert.equal(calls, 1); assert.equal(st.ok, false); assert.match(st.err, /API key was rejected/); assert.ok(!st.err.includes(KEY));
});

test('outage after a good load: last good data is kept and flagged stale', async () => {
  let fail = false;
  const s = await src(async () => fail ? mkRes(503, {}) : mkRes(200, { collections: { a: { total: 2, rows: rowsN(0, 2) } } }));
  await s.refresh(); fail = true;
  const st = await s.refresh();
  assert.equal(st.ok, true); assert.equal(st.stale, true); assert.match(st.err, /HTTP 503/); assert.equal(s.data.a.rows.length, 2);
  fail = false; const ok = await s.refresh(); assert.equal(ok.stale, false); assert.equal(ok.err, null);
});

test('retries transient errors then succeeds', async () => {
  let n = 0; const s = await src(async () => (++n < 3 ? mkRes(500, {}) : mkRes(200, { collections: { a: { total: 1, rows: rowsN(0, 1) } } })));
  const st = await s.refresh(); assert.equal(n, 3); assert.equal(st.ok, true); assert.equal(st.stale, false);
});

test('malformed responses are rejected cleanly', async () => {
  for (const body of [new SyntaxError('bad json'), null, [], {}, { collections: null }, { collections: 'x' }]) {
    const s = await src(async () => mkRes(200, body)); const st = await s.refresh();
    assert.equal(st.ok, false, JSON.stringify(body)); assert.ok(st.err);
  }
});

test('a server that never finishes paging cannot hang us; the shortfall is reported', async () => {
  let calls = 0;
  const s = await src(async (url) => { calls++; const first = !new URL(url).searchParams.get('collection'); return mkRes(200, { collections: { a: { total: 100000, rows: first ? rowsN(0, 500) : [] } } }); });
  const st = await s.refresh();
  assert.ok(calls <= 3, 'stopped when a page came back empty'); assert.equal(st.ok, true); assert.ok(st.partial?.[0].startsWith('a 500/100000'));
});

test('missing total falls back to rows returned; weird totals do not loop', async () => {
  const s = await src(async () => mkRes(200, { collections: { a: { rows: rowsN(0, 4) }, b: { total: 'many', rows: rowsN(0, 2) }, c: { total: -5, rows: [] }, d: null } }));
  const st = await s.refresh(); assert.equal(st.ok, true); assert.equal(s.data.a.rows.length, 4); assert.equal(s.data.b.rows.length, 2);
});

test('disk cache survives restarts and refresh calls are de-duplicated', async () => {
  let calls = 0; const dir = await tmp();
  const mk = () => new Source({ id: 'seo', label: 'SEO', url: 'https://x.test/a', key: KEY, cacheDir: dir, fetchImpl: async () => { calls++; await new Promise(r => setTimeout(r, 20)); return mkRes(200, { collections: { a: { total: 1, rows: rowsN(0, 1) } } }); } });
  const s1 = mk(); await Promise.all([s1.refresh(), s1.refresh(), s1.refresh()]); assert.equal(calls, 1, 'concurrent refreshes share one download');
  const s2 = new Source({ id: 'seo', label: 'SEO', url: 'x', key: KEY, cacheDir: dir, fetchImpl: async () => mkRes(503, {}) });
  await s2.loadCache(); assert.equal(s2.data.a.rows.length, 1); assert.equal(s2.status().ok, true);
});

test('collections outside the keep-list are never downloaded or stored', async () => {
  const urls = [];
  const s = await src(async (url) => { urls.push(url); return mkRes(200, { collections: { want: { total: 1, rows: rowsN(0, 1) }, users: { total: 900, rows: rowsN(0, 500) } } }); });
  s.keep = new Set(['want']); await s.refresh();
  assert.deepEqual(Object.keys(s.data), ['want']); assert.equal(urls.length, 1, 'no extra pages fetched for skipped collections');
});

test('timeouts are retried and reported without leaking the key', async () => {
  const s = await src(async () => { const e = new Error(`aborted ${KEY}`); e.name = 'TimeoutError'; throw e; });
  const st = await s.refresh(); assert.equal(st.ok, false); assert.match(st.err, /timed out/); assert.ok(!st.err.includes(KEY));
});
