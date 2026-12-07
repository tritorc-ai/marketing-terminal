// Login, sessions and user management. Zero dependencies.
// Passwords: scrypt with a random salt per user. Sessions: random 256-bit id in an HttpOnly SameSite=Strict cookie (only a hash is kept in memory),
// plus a CSRF token required on every state-changing call. Failed logins are rate limited. Admin actions are written to an audit log.
import fs from 'node:fs';
import path from 'node:path';
import { scrypt, randomBytes, randomInt, createHash, timingSafeEqual } from 'node:crypto';

const KEYLEN = 64, SCRYPT = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const hashPw = (pw, salt) => new Promise((ok, no) => scrypt(pw, salt, KEYLEN, SCRYPT, (e, k) => (e ? no(e) : ok(k))));
const sha = s => createHash('sha256').update(s).digest('hex');
const ALPHA = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789';
export const tempPassword = () => Array.from({ length: 14 }, () => ALPHA[randomInt(ALPHA.length)]).join('');
export const USERNAME_RE = /^[a-z0-9][a-z0-9._-]{2,31}$/;
export const checkNewPassword = (pw, username, current) => {
  if (typeof pw !== 'string' || pw.length < 10) return 'Use at least 10 characters.';
  if (pw.length > 200) return 'That password is too long.';
  if (pw.toLowerCase().includes(username)) return 'The password must not contain the username.';
  if (current != null && pw === current) return 'Choose a password different from the current one.';
  if (/^(.)\1+$/.test(pw)) return 'That password is too simple.';
  return null;
};

const SESSION_MS = 12 * 3600_000, IDLE_MS = 2 * 3600_000;
const MAX_FAILS = 5, LOCK_MS = 15 * 60_000;

export class Auth {
  constructor(dir, { now = () => Date.now() } = {}) {
    this.dir = dir; this.now = now; this.file = path.join(dir, 'users.json'); this.log = path.join(dir, 'audit.log');
    this.users = {}; this.sessions = new Map(); this.fails = new Map();
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    try { this.users = JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch { this.users = {}; }
  }
  save() { const t = this.file + '.tmp'; fs.writeFileSync(t, JSON.stringify(this.users, null, 1), { mode: 0o600 }); fs.renameSync(t, this.file); }
  audit(actor, action, target, ip, extra) {
    try { fs.appendFileSync(this.log, JSON.stringify({ t: new Date(this.now()).toISOString(), actor, action, target: target ?? null, ip: ip ?? null, ...extra }) + '\n', { mode: 0o600 }); } catch { /* never block a request on logging */ }
  }
  recentAudit(limit = 100) {
    try { return fs.readFileSync(this.log, 'utf8').trim().split('\n').slice(-limit).reverse().map(l => JSON.parse(l)); } catch { return []; }
  }
  pub(u) { return { username: u.username, name: u.name, role: u.role, disabled: !!u.disabled, mustChange: !!u.mustChange, created: u.created, lastLogin: u.lastLogin ?? null, passwordChanged: u.passwordChanged ?? null }; }
  list() { return Object.values(this.users).sort((a, b) => a.username.localeCompare(b.username)).map(u => this.pub(u)); }

  /** First start: create the admin with a temporary password and write it to a private file (never to the log). */
  async bootstrap(username = 'admin') {
    if (Object.keys(this.users).length) return null;
    const pw = tempPassword(); await this.create({ username, name: 'Administrator', role: 'admin' }, pw, 'system');
    const f = path.join(this.dir, 'first-admin-login.txt');
    fs.writeFileSync(f, `Username: ${username}\nTemporary password: ${pw}\nYou must change it at first login. Delete this file afterwards.\n`, { mode: 0o600 });
    return f;
  }
  async create({ username, name, role }, pw, actor, ip) {
    username = String(username ?? '').trim().toLowerCase();
    if (!USERNAME_RE.test(username)) throw new AuthError(400, 'Username: 3 to 32 characters, lowercase letters, numbers, dot, dash or underscore.');
    if (this.users[username]) throw new AuthError(409, 'That username already exists.');
    if (!['admin', 'user'].includes(role)) throw new AuthError(400, 'Role must be admin or user.');
    const salt = randomBytes(16);
    this.users[username] = { username, name: String(name || username).trim().slice(0, 80), role, salt: salt.toString('hex'), hash: (await hashPw(pw, salt)).toString('hex'), mustChange: true, disabled: false, created: new Date(this.now()).toISOString() };
    this.save(); this.audit(actor, 'user.create', username, ip, { role });
    return this.pub(this.users[username]);
  }
  async verify(u, pw) {
    const salt = u ? Buffer.from(u.salt, 'hex') : randomBytes(16), want = u ? Buffer.from(u.hash, 'hex') : randomBytes(KEYLEN);
    const got = await hashPw(String(pw ?? '').slice(0, 200), salt); // always do the work, so unknown users take as long as real ones
    return !!u && got.length === want.length && timingSafeEqual(got, want);
  }
  locked(key) { const f = this.fails.get(key); return f && f.until > this.now() ? Math.ceil((f.until - this.now()) / 60000) : 0; }
  noteFail(key) { const f = this.fails.get(key) ?? { n: 0, until: 0 }; if (f.until && f.until <= this.now()) { f.n = 0; f.until = 0; } f.n++; if (f.n >= MAX_FAILS) f.until = this.now() + LOCK_MS; this.fails.set(key, f); if (this.fails.size > 5000) this.fails.delete(this.fails.keys().next().value); }

  async login(username, pw, ip) {
    username = String(username ?? '').trim().toLowerCase();
    const k1 = 'u:' + username, k2 = 'i:' + ip;
    const m = Math.max(this.locked(k1), this.locked(k2));
    if (m) { this.audit(username, 'login.blocked', username, ip); throw new AuthError(429, `Too many failed attempts. Try again in ${m} minute${m > 1 ? 's' : ''}.`); }
    const u = this.users[username];
    const ok = await this.verify(u, pw);
    if (!ok || u.disabled) { this.noteFail(k1); this.noteFail(k2); this.audit(username, u?.disabled && ok ? 'login.disabled' : 'login.fail', username, ip); throw new AuthError(401, 'Wrong username or password.'); }
    this.fails.delete(k1); u.lastLogin = new Date(this.now()).toISOString(); this.save();
    const sid = randomBytes(32).toString('base64url'), csrf = randomBytes(24).toString('base64url');
    this.sessions.set(sha(sid), { username, csrf, born: this.now(), seen: this.now() });
    this.audit(username, 'login.ok', username, ip);
    return { sid, csrf, user: this.pub(u) };
  }
  /** @returns {{user, csrf}|null} */
  session(sid) {
    if (!sid) return null; const h = sha(sid), s = this.sessions.get(h); if (!s) return null;
    const t = this.now(), u = this.users[s.username];
    if (!u || u.disabled || t - s.born > SESSION_MS || t - s.seen > IDLE_MS) { this.sessions.delete(h); return null; }
    s.seen = t; return { user: u, csrf: s.csrf };
  }
  logout(sid) { if (sid) this.sessions.delete(sha(sid)); }
  dropSessions(username, except) { for (const [h, s] of this.sessions) if (s.username === username && h !== except) this.sessions.delete(h); }

  async changeOwn(user, current, next, sid, ip) {
    if (!(await this.verify(user, current))) { this.audit(user.username, 'password.change.fail', user.username, ip); throw new AuthError(403, 'The current password is wrong.'); }
    const bad = checkNewPassword(next, user.username, current); if (bad) throw new AuthError(400, bad);
    await this.setPassword(user, next, false, user.username, ip); this.dropSessions(user.username, sha(sid));
  }
  async setPassword(user, pw, mustChange, actor, ip) {
    const salt = randomBytes(16); user.salt = salt.toString('hex'); user.hash = (await hashPw(pw, salt)).toString('hex');
    user.mustChange = mustChange; user.passwordChanged = new Date(this.now()).toISOString(); this.save();
    this.audit(actor, mustChange ? 'password.reset' : 'password.change', user.username, ip);
  }
  adminCount() { return Object.values(this.users).filter(u => u.role === 'admin' && !u.disabled).length; }
  /** Admin: give a user a new temporary password (they must change it at next login). Returns the temp password once. */
  async reset(username, actor, ip, chosen) {
    const u = this.users[username]; if (!u) throw new AuthError(404, 'No such user.');
    const pw = chosen ?? tempPassword(); if (chosen) { const bad = checkNewPassword(chosen, username); if (bad) throw new AuthError(400, bad); }
    await this.setPassword(u, pw, true, actor, ip); this.dropSessions(username); return pw;
  }
  update(username, patch, actor, ip) {
    const u = this.users[username]; if (!u) throw new AuthError(404, 'No such user.');
    const loses = (patch.role && patch.role !== 'admin' && u.role === 'admin') || (patch.disabled === true && u.role === 'admin');
    if (loses && !u.disabled && this.adminCount() <= 1) throw new AuthError(400, 'There must always be at least one active admin.');
    if (patch.role !== undefined) { if (!['admin', 'user'].includes(patch.role)) throw new AuthError(400, 'Role must be admin or user.'); u.role = patch.role; }
    if (patch.disabled !== undefined) { u.disabled = !!patch.disabled; if (u.disabled) this.dropSessions(username); }
    if (patch.name !== undefined) u.name = String(patch.name).trim().slice(0, 80) || u.username;
    this.save(); this.audit(actor, 'user.update', username, ip, { patch: { role: patch.role, disabled: patch.disabled } }); return this.pub(u);
  }
  remove(username, actor, ip) {
    const u = this.users[username]; if (!u) throw new AuthError(404, 'No such user.');
    if (u.role === 'admin' && !u.disabled && this.adminCount() <= 1) throw new AuthError(400, 'There must always be at least one active admin.');
    delete this.users[username]; this.dropSessions(username); this.save(); this.audit(actor, 'user.delete', username, ip);
  }
}

export class AuthError extends Error { constructor(status, message) { super(message); this.status = status; } }
