// Website enquiries (the public site's lead API). Same public surface as Source (refresh, loadCache, status, data) but a different API:
// Bearer auth, {leads:[...], next_cursor, total}. Personal data (name, email, phone, message, location) is DROPPED on arrival, never stored or cached.
import fs from 'node:fs/promises';
import path from 'node:path';
import { SourceError } from './sources.js';

const PAGE = 500, TIMEOUT_MS = 45_000, MAX_TRIES = 3, MAX_PAGES = 40;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const FIELDS = ['id', 'received_at', 'company', 'country', 'country_code', 'campaign_id', 'has_gclid', 'landing_path', 'referrer', 'status', 'replies_count', 'first_reply_at', 'is_test'];

/** Keep only non-personal fields. Test entries are removed here so they can never reach a count. */
export function slim(rows) {
  const out = [];
  for (const r of rows) {
    if (!r || typeof r !== 'object' || r.is_test === true) continue;
    const o = {}; for (const f of FIELDS) o[f] = r[f] ?? null;
    out.push(o);
  }
  return out;
}

export class WebSource {
  constructor(o) { Object.assign(this, o); this.fetch = o.fetchImpl || fetch; this.data = null; this.at = null; this.err = null; this.partial = null; this.inflight = null; this.tests = 0; }
  scrub(s) { return this.key ? String(s).split(this.key).join('***') : String(s); }

  async #get(url) {
    let last;
    for (let t = 0; t < MAX_TRIES; t++) {
      try {
        const res = await this.fetch(url, { headers: { authorization: `Bearer ${this.key}`, accept: 'application/json' }, signal: AbortSignal.timeout(TIMEOUT_MS) });
        if (res.status === 401 || res.status === 403) throw new SourceError(`${this.label}: the API key was rejected (HTTP ${res.status}). Check WEB_KEY`, { status: res.status, retry: false });
        if (res.status === 404) throw new SourceError(`${this.label}: endpoint not found (HTTP 404). Check WEB_URL`, { status: 404, retry: false });
        if (!res.ok) throw new SourceError(`${this.label}: HTTP ${res.status}`, { status: res.status });
        let j; try { j = await res.json(); } catch { throw new SourceError(`${this.label}: response was not valid JSON`); }
        if (!j || !Array.isArray(j.leads)) throw new SourceError(`${this.label}: unexpected response shape (no "leads" list)`, { retry: false });
        return j;
      } catch (e) {
        last = e instanceof SourceError ? e : new SourceError(`${this.label}: ${e.name === 'TimeoutError' ? 'timed out' : e.message}`);
        if (!last.retry || t === MAX_TRIES - 1) break;
        await sleep(400 * 2 ** t);
      }
    }
    throw last;
  }

  async #download() {
    const sep = this.url.includes('?') ? '&' : '?';
    let all = [], cursor = null, total = null, pages = 0, seen = new Set();
    do {
      const j = await this.#get(`${this.url}${sep}limit=${PAGE}${cursor != null ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
      all.push(...j.leads); pages++;
      if (Number.isFinite(+j.total)) total = +j.total;
      const next = j.next_cursor ?? null;
      if (next == null || seen.has(String(next)) || !j.leads.length) break; // done, or a server that repeats itself
      seen.add(String(next)); cursor = next;
    } while (pages < MAX_PAGES);
    const rows = slim(all);
    const partial = total != null && all.length < total ? [`leads ${all.length}/${total}`] : [];
    return { data: { leads: { total: total ?? all.length, rows } }, partial, tests: all.length - rows.length };
  }

  refresh() {
    if (this.inflight) return this.inflight;
    this.inflight = (async () => {
      try {
        const { data, partial, tests } = await this.#download();
        this.data = data; this.at = Date.now(); this.err = null; this.partial = partial.length ? partial : null; this.tests = tests;
        await this.#save().catch(() => {});
      } catch (e) { this.err = this.scrub(e.message); }
      finally { this.inflight = null; }
      return this.status();
    })();
    return this.inflight;
  }
  async #save() {
    await fs.mkdir(this.cacheDir, { recursive: true });
    const f = path.join(this.cacheDir, `${this.id}.json`), tmp = f + '.tmp';
    await fs.writeFile(tmp, JSON.stringify({ at: this.at, data: this.data, tests: this.tests })); await fs.rename(tmp, f);
  }
  async loadCache() {
    try { const j = JSON.parse(await fs.readFile(path.join(this.cacheDir, `${this.id}.json`), 'utf8')); if (j?.data && j.at) { this.data = j.data; this.at = j.at; this.tests = j.tests ?? 0; } } catch { /* no cache yet */ }
  }
  rowCount() { return this.data?.leads?.rows?.length ?? 0; }
  status() {
    const have = !!this.data, stale = have && !!this.err, ageH = this.at ? Math.round((Date.now() - this.at) / 36e5) : null;
    return { ok: have, stale, ageH, at: this.at, rows: this.rowCount(), err: this.err, partial: this.partial };
  }
}
