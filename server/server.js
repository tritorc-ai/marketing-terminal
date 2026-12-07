// Marketing Terminal server. Holds the API keys, pulls the three dashboards, runs the local rules engine, serves the page + JSON.
// Zero dependencies. Run: node --env-file=.env server.js
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Source } from './sources.js';
import { WebSource } from './websource.js';
import { buildAll } from './engine/index.js';
import { parseRange, dayStr, DAYMS } from './range.js';
import { Auth } from './auth.js';
import { handleAuth, requireLogin } from './auth-routes.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const env = process.env;
const PORT = Number(env.PORT) || 8787, HOST = env.HOST || '127.0.0.1';
const REFRESH_MS = Math.max(1, Number(env.REFRESH_MINUTES) || 10) * 60_000;
const dataDir = env.DATA_DIR || path.join(here, 'data');
const auth = new Auth(dataDir);
const HTML = path.resolve(here, '..', 'marketing-terminal.html');
const cacheDir = path.join(here, '.cache');

const defs = [['crm', 'Lead Desk CRM', 'CRM_URL', 'CRM_KEY'], ['seo', 'SEO dashboard', 'SEO_URL', 'SEO_KEY'], ['soc', 'Socials dashboard', 'SOCIAL_URL', 'SOCIAL_KEY'], ['web', 'Website enquiries', 'WEB_URL', 'WEB_KEY']];
// Only the collections the rules engine reads are downloaded and cached (the rest of each API, e.g. user lists, is never stored here).
const KEEP = {
  crm: ['leads', 'prospects', 'events', 'brevoEmails', 'exchangeRates'],
  seo: ['gsc_daily', 'ga4_daily', 'queries', 'pages', 'page_audits', 'issues', 'paid_rows', 'uptime_daily', 'audit_runs', 'sites', 'cwv_field'],
  soc: ['posts', 'followers', 'targets', 'website_daily', 'brevo_campaigns', 'brevo_account', 'accounts'],
};
const sources = {};
for (const [id, label, u, k] of defs) {
  if (!env[u] || !env[k]) { console.warn(`! ${id}: ${u} / ${k} not set in .env, this source will be unavailable`); continue; }
  sources[id] = id === 'web' ? new WebSource({ id, label, url: env[u], key: env[k], cacheDir }) : new Source({ id, label, url: env[u], key: env[k], cacheDir, keep: new Set(KEEP[id]) });
}

let state = null, building = false, lastManual = 0, curData = null, curStatus = null;
const viewCache = new Map(); // period key -> built state; cleared whenever data changes
const todayN = () => Math.floor(Date.now() / DAYMS);
/** The state for one period. The default (30 days) is `state`; others are built on first request and cached. */
function viewFor(r) {
  if (r.isDefault) return state;
  let v = viewCache.get(r.key);
  if (!v) {
    v = buildAll(curData, { sourceStatus: curStatus, range: { days: r.days, end: r.end, isDefault: false } });
    v.range = { key: r.key, label: r.label, from: dayStr(r.from), to: dayStr(r.to), days: r.days, custom: r.custom };
    viewCache.set(r.key, v); if (viewCache.size > 12) viewCache.delete(viewCache.keys().next().value);
  }
  return v;
}
function rebuild() {
  const data = Object.fromEntries(defs.map(([id]) => [id, sources[id]?.data ?? null]));
  const status = Object.fromEntries(defs.map(([id]) => [id, sources[id]?.status() ?? { ok: false, stale: false, rows: 0, err: 'not configured' }]));
  curData = data; curStatus = status; viewCache.clear();
  try { state = buildAll(data, { sourceStatus: status }); const d = parseRange(new URLSearchParams(), todayN()); state.range = { key: d.key, label: d.label, from: dayStr(d.from), to: dayStr(d.to), days: d.days, custom: false }; }
  catch (e) { console.error('engine failure:', e.message); if (!state) state = { generatedAt: new Date().toISOString(), order: [], tabs: {}, lists: {}, listCounts: {}, sources: status, diag: { errors: [e.message] } }; else state.diag = { ...state.diag, errors: [...(state.diag?.errors ?? []), e.message] }; }
}
async function refreshAll() {
  if (building) return; building = true;
  try { await Promise.all(Object.values(sources).map(s => s.refresh())); rebuild(); }
  finally { building = false; }
  const s = Object.entries(state?.sources ?? {}).map(([k, v]) => `${k}:${v.ok ? (v.stale ? 'STALE' : 'ok') : 'DOWN'}${v.err ? ` (${v.err})` : ''}`).join('  ');
  console.log(new Date().toISOString().slice(11, 19), 'refreshed', s, state?.diag?.errors?.length ? `engine errors: ${state.diag.errors.join('; ')}` : '');
}

const json = (res, code, body, extra = {}) => { const b = JSON.stringify(body); res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...extra }); res.end(b); };
const SEC = { 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'x-frame-options': 'DENY', 'cross-origin-opener-policy': 'same-origin', 'cross-origin-resource-policy': 'same-origin', 'permissions-policy': 'camera=(), microphone=(), geolocation=()', 'content-security-policy': "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'" };

http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://x'); const p = url.pathname;
    const cors = {};
    for (const [k, v] of Object.entries(SEC)) res.setHeader(k, v);
    if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
    if (req.method === 'GET' && (p === '/' || p === '/index.html')) { const h = await fs.readFile(HTML); res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }); return res.end(h); }
    if (!p.startsWith('/api/')) return json(res, 404, { error: 'not found' });
    if (p === '/api/health') return json(res, 200, { ok: true, generatedAt: state?.generatedAt ?? null }, cors);
    if (await handleAuth(auth, req, res, url, json)) return;
    if (!requireLogin(auth, req, res, json)) return;
    const rng = parseRange(url.searchParams, todayN());
    if (rng.error && (p === '/api/state' || p === '/api/refresh' || p.startsWith('/api/lists/'))) return json(res, 400, { error: rng.error }, cors);
    if (req.method === 'GET' && p === '/api/state') { if (!state) return json(res, 503, { error: 'still loading, retry in a few seconds' }, cors); const { lists, ...rest } = viewFor(rng); return json(res, 200, rest, cors); }
    if (req.method === 'GET' && p.startsWith('/api/lists/')) { const l = (state ? viewFor(rng) : null)?.lists?.[decodeURIComponent(p.slice(11))]; return l ? json(res, 200, l, cors) : json(res, 404, { error: 'unknown list' }, cors); }
    if (req.method === 'POST' && p === '/api/refresh') { if (Date.now() - lastManual < 30_000) return json(res, 429, { error: 'refreshed moments ago, wait 30 seconds' }, cors); lastManual = Date.now(); await refreshAll(); const { lists, ...rest } = viewFor(rng); return json(res, 200, rest, cors); }
    return json(res, 404, { error: 'not found' }, cors);
  } catch (e) { console.error('request error:', e.message); json(res, 500, { error: 'server error' }); }
}).listen(PORT, HOST, async () => {
  console.log(`Marketing Terminal on http://${HOST}:${PORT}  (refresh every ${REFRESH_MS / 60000} min, sign-in required)`);
  const first = await auth.bootstrap(env.ADMIN_USERNAME || 'admin');
  if (first) console.log(`First start: admin account created. Its temporary password is in ${first} (delete the file after the first login).`);
  await Promise.all(Object.values(sources).map(s => s.loadCache()));
  rebuild();                       // instantly serve the last good copy if there is one
  await refreshAll();              // then get fresh data
  setInterval(refreshAll, REFRESH_MS).unref?.();
});
process.on('unhandledRejection', e => console.error('unhandled:', e?.message ?? e));
