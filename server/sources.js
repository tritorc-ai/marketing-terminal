// Fetches every collection (all pages) from one dashboard API. Survives timeouts, 5xx, partial failures and restarts.
import fs from 'node:fs/promises';
import path from 'node:path';

const PAGE = 500, TIMEOUT_MS = 45_000, MAX_TRIES = 3;
const sleep = ms => new Promise(r => setTimeout(r, ms));

export class SourceError extends Error { constructor(msg, { status, retry = true } = {}) { super(msg); this.status = status; this.retry = retry; } }

export class Source {
  /** @param {{id:string,label:string,url:string,key:string,cacheDir:string,fetchImpl?:Function}} o */
  constructor(o) { Object.assign(this, o); this.fetch = o.fetchImpl || fetch; this.data = null; this.at = null; this.err = null; this.partial = null; this.inflight = null; }
  scrub(s) { return this.key ? String(s).split(this.key).join('***') : String(s); }

  async #get(url) {
    let last;
    for (let t = 0; t < MAX_TRIES; t++) {
      try {
        const res = await this.fetch(url, { headers: { 'x-api-key': this.key, accept: 'application/json' }, signal: AbortSignal.timeout(TIMEOUT_MS) });
        if (res.status === 401 || res.status === 403) throw new SourceError(`${this.label}: the API key was rejected (HTTP ${res.status}). Check the key in .env`, { status: res.status, retry: false });
        if (res.status === 404) throw new SourceError(`${this.label}: endpoint not found (HTTP 404). Check the URL in .env`, { status: 404, retry: false });
        if (!res.ok) throw new SourceError(`${this.label}: HTTP ${res.status}`, { status: res.status });
        let j; try { j = await res.json(); } catch { throw new SourceError(`${this.label}: response was not valid JSON`); }
        if (!j || typeof j !== 'object' || typeof j.collections !== 'object' || j.collections === null) throw new SourceError(`${this.label}: unexpected response shape (no "collections")`, { retry: false });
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
    const first = await this.#get(this.url);
    const out = {}, partial = [];
    for (const [name, c] of Object.entries(first.collections)) {
      if (this.keep && !this.keep.has(name)) continue; // only fetch and cache what the rules engine uses
      let rows = Array.isArray(c?.rows) ? [...c.rows] : [];
      const total = Number.isFinite(+c?.total) ? +c.total : rows.length;
      const pages = Math.ceil(total / PAGE) + 1; // hard guard against a server that never stops
      for (let p = 2; rows.length < total && p <= pages; p++) {
        const j = await this.#get(`${this.url}${this.url.includes('?') ? '&' : '?'}collection=${encodeURIComponent(name)}&page=${p}&limit=${PAGE}`);
        const got = j.collections?.[name]?.rows;
        if (!Array.isArray(got) || !got.length) break;
        rows.push(...got);
      }
      if (rows.length < total) partial.push(`${name} ${rows.length}/${total}`);
      out[name] = { total, rows };
    }
    return { data: out, partial };
  }

  /** Refresh once at a time. On failure keep the previous copy (marked stale). */
  refresh() {
    if (this.inflight) return this.inflight;
    this.inflight = (async () => {
      try {
        const { data, partial } = await this.#download();
        this.data = data; this.at = Date.now(); this.err = null; this.partial = partial.length ? partial : null;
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
    await fs.writeFile(tmp, JSON.stringify({ at: this.at, data: this.data })); await fs.rename(tmp, f);
  }
  async loadCache() {
    try { const j = JSON.parse(await fs.readFile(path.join(this.cacheDir, `${this.id}.json`), 'utf8')); if (j?.data && j.at) { this.data = j.data; this.at = j.at; } } catch { /* no cache yet */ }
  }
  rowCount() { return this.data ? Object.values(this.data).reduce((t, c) => t + (c.rows?.length ?? 0), 0) : 0; }
  status() {
    const have = !!this.data, stale = have && !!this.err, ageH = this.at ? Math.round((Date.now() - this.at) / 36e5) : null;
    return { ok: have, stale, ageH, at: this.at, rows: this.rowCount(), err: this.err, partial: this.partial };
  }
}
