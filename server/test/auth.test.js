import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Auth, AuthError, tempPassword, checkNewPassword } from '../auth.js';
import { handleAuth, requireLogin } from '../auth-routes.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'mtauth-'));
const reject = async (p, status) => { try { await p; } catch (e) { assert.ok(e instanceof AuthError, String(e)); if (status) assert.equal(e.status, status); return e; } assert.fail('expected AuthError'); };

test('temporary passwords are random, 14 characters, unambiguous', () => {
  const a = tempPassword(), b = tempPassword(); assert.equal(a.length, 14); assert.notEqual(a, b); assert.match(a, /^[A-HJ-NP-Za-km-z2-9]+$/);
});
test('password policy', () => {
  assert.ok(checkNewPassword('short', 'bob')); assert.ok(checkNewPassword('bobsecret123', 'bob')); assert.ok(checkNewPassword('aaaaaaaaaaaa', 'x'));
  assert.ok(checkNewPassword('samepassword1', 'x', 'samepassword1')); assert.equal(checkNewPassword('a-good-one-2026', 'bob'), null);
});

test('bootstrap creates one admin with a temp password in a private file; storage holds only a hash', async () => {
  const dir = tmp(), a = new Auth(dir); const f = await a.bootstrap('admin');
  const txt = fs.readFileSync(f, 'utf8'); const pw = txt.match(/Temporary password: (\S+)/)[1];
  assert.equal(await a.bootstrap('admin'), null, 'second start creates nothing');
  assert.ok(!fs.readFileSync(path.join(dir, 'users.json'), 'utf8').includes(pw), 'the password is never stored');
  assert.ok(!fs.readFileSync(path.join(dir, 'audit.log'), 'utf8').includes(pw));
  const r = await a.login('ADMIN', pw, '1.1.1.1'); assert.equal(r.user.mustChange, true); assert.equal(r.user.role, 'admin');
  assert.ok(a.session(r.sid));
});

test('login failures, lockout and session expiry', async () => {
  let t = 1_000_000; const a = new Auth(tmp(), { now: () => t }); await a.create({ username: 'sam', name: 'Sam', role: 'user' }, 'Right-Pass-123', 'test');
  await reject(a.login('sam', 'nope', '9.9.9.9'), 401); await reject(a.login('ghost', 'nope', '9.9.9.9'), 401);
  for (let i = 0; i < 4; i++) await reject(a.login('sam', 'nope', 'ip' + i), 401);
  await reject(a.login('sam', 'Right-Pass-123', '8.8.8.8'), 429);      // locked even with the right password, from anywhere
  t += 16 * 60_000;
  const ok = await a.login('sam', 'Right-Pass-123', '8.8.8.8'); assert.ok(a.session(ok.sid));
  t += 3 * 3600_000; assert.equal(a.session(ok.sid), null, 'idle sessions expire');
  assert.equal(a.session('garbage'), null); assert.equal(a.session(''), null);
});

test('changing your own password needs the current one, ends other sessions, clears the temp flag', async () => {
  const a = new Auth(tmp()); await a.create({ username: 'kim', name: 'Kim', role: 'user' }, 'Temp-Pass-1234', 'test');
  const s1 = await a.login('kim', 'Temp-Pass-1234', 'ip'), s2 = await a.login('kim', 'Temp-Pass-1234', 'ip'), u = a.users.kim;
  await reject(a.changeOwn(u, 'wrong', 'Brand-New-Pass-9', s1.sid, 'ip'), 403);
  await reject(a.changeOwn(u, 'Temp-Pass-1234', 'tiny', s1.sid, 'ip'), 400);
  await a.changeOwn(u, 'Temp-Pass-1234', 'Brand-New-Pass-9', s1.sid, 'ip');
  assert.equal(u.mustChange, false); assert.ok(a.session(s1.sid)); assert.equal(a.session(s2.sid), null);
  await reject(a.login('kim', 'Temp-Pass-1234', 'ip2'), 401); assert.ok(await a.login('kim', 'Brand-New-Pass-9', 'ip2'));
});

test('admin reset, disable, delete, and the last admin can never be removed', async () => {
  const a = new Auth(tmp()); await a.create({ username: 'boss', name: 'Boss', role: 'admin' }, 'Boss-Pass-12345', 't'); await a.create({ username: 'lee', name: 'Lee', role: 'user' }, 'Lee-Pass-12345', 't');
  const s = await a.login('lee', 'Lee-Pass-12345', 'ip'); const temp = await a.reset('lee', 'boss', 'ip');
  assert.equal(a.session(s.sid), null, 'reset signs the user out'); assert.equal(a.users.lee.mustChange, true);
  assert.equal((await a.login('lee', temp, 'ip')).user.mustChange, true);
  a.update('lee', { disabled: true }, 'boss', 'ip'); await reject(a.login('lee', temp, 'ip'), 401);
  await reject(a.reset('lee', 'boss', 'ip', 'short'), 400);
  await reject(Promise.resolve().then(() => a.update('boss', { role: 'user' }, 'boss', 'ip')), 400);
  await reject(Promise.resolve().then(() => a.update('boss', { disabled: true }, 'boss', 'ip')), 400);
  await reject(Promise.resolve().then(() => a.remove('boss', 'boss', 'ip')), 400);
  a.remove('lee', 'boss', 'ip'); assert.equal(a.users.lee, undefined);
  await reject(a.create({ username: 'Bad Name!', name: 'x', role: 'user' }, 'Whatever-12345', 't'), 400);
  await reject(a.create({ username: 'boss', name: 'x', role: 'user' }, 'Whatever-12345', 't'), 409);
  await reject(a.create({ username: 'newone', name: 'x', role: 'root' }, 'Whatever-12345', 't'), 400);
  assert.ok(a.recentAudit(20).some(e => e.action === 'user.delete'));
});

// ---------- over HTTP ----------
async function serve() {
  const a = new Auth(tmp()); await a.create({ username: 'boss', name: 'Boss', role: 'admin' }, 'Boss-Temp-12345', 't'); await a.create({ username: 'ann', name: 'Ann', role: 'user' }, 'Ann-Temp-12345', 't');
  const json = (res, c, b, x = {}) => { res.writeHead(c, { 'content-type': 'application/json', ...x }); res.end(JSON.stringify(b)); };
  const srv = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    if (await handleAuth(a, req, res, url, json)) return;
    if (!requireLogin(a, req, res, json)) return;
    json(res, 200, { secret: 'data' });
  });
  await new Promise(r => srv.listen(0, '127.0.0.1', r)); const port = srv.address().port;
  const call = async (p, { method = 'GET', body, cookie, csrf, origin } = {}) => {
    const headers = { 'content-type': 'application/json' }; if (cookie) headers.cookie = cookie; if (csrf) headers['x-csrf'] = csrf; if (origin) headers.origin = origin;
    const r = await fetch(`http://127.0.0.1:${port}${p}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, body: await r.json().catch(() => null), cookie: (r.headers.get('set-cookie') || '').split(';')[0], raw: r.headers.get('set-cookie') || '' };
  };
  const login = async (u, p) => { const r = await call('/api/auth/login', { method: 'POST', body: { username: u, password: p } }); return { ...r, c: r.cookie, csrf: r.body?.csrf }; };
  return { a, srv, call, login, close: () => { srv.close(); srv.closeAllConnections?.(); } };
}

test('data is closed without a session, and closed to temp-password sessions until the password is changed', async () => {
  const { call, login, close } = await serve();
  assert.equal((await call('/api/state')).status, 401);
  assert.equal((await call('/api/state', { cookie: 'mt_sid=forged' })).status, 401);
  const l = await login('ann', 'Ann-Temp-12345'); assert.equal(l.status, 200); assert.equal(l.body.mustChange, true);
  assert.match(l.raw, /HttpOnly/); assert.match(l.raw, /SameSite=Strict/);
  const blocked = await call('/api/state', { cookie: l.c }); assert.equal(blocked.status, 403); assert.equal(blocked.body.mustChange, true);
  const ch = await call('/api/auth/password', { method: 'POST', cookie: l.c, csrf: l.csrf, body: { current: 'Ann-Temp-12345', next: 'Maple-River-Stone-1' } }); assert.equal(ch.status, 200);
  const ok = await call('/api/state', { cookie: l.c }); assert.equal(ok.status, 200); assert.equal(ok.body.secret, 'data');
  close();
});

test('CSRF and cross-site origins are refused; logout ends the session', async () => {
  const { call, login, close } = await serve(); const l = await login('boss', 'Boss-Temp-12345');
  await call('/api/auth/password', { method: 'POST', cookie: l.c, csrf: l.csrf, body: { current: 'Boss-Temp-12345', next: 'Maple-River-Stone-2' } });
  assert.equal((await call('/api/auth/logout', { method: 'POST', cookie: l.c })).status, 403, 'no csrf header');
  assert.equal((await call('/api/auth/logout', { method: 'POST', cookie: l.c, csrf: 'wrong' })).status, 403);
  assert.equal((await call('/api/auth/login', { method: 'POST', origin: 'https://evil.example', body: { username: 'boss', password: 'x' } })).status, 403);
  assert.equal((await call('/api/auth/logout', { method: 'POST', cookie: l.c, csrf: l.csrf })).status, 200);
  assert.equal((await call('/api/state', { cookie: l.c })).status, 401);
  close();
});

test('only admins can manage users; the temp password is returned once and works; users cannot lock themselves out', async () => {
  const { call, login, close } = await serve();
  const ann = await login('ann', 'Ann-Temp-12345');
  assert.equal((await call('/api/admin/users', { cookie: ann.c })).status, 403);
  const boss = await login('boss', 'Boss-Temp-12345');
  assert.equal((await call('/api/admin/users', { cookie: boss.c })).status, 403, 'an admin on a temp password must change it first');
  await call('/api/auth/password', { method: 'POST', cookie: boss.c, csrf: boss.csrf, body: { current: 'Boss-Temp-12345', next: 'Maple-River-Stone-2' } });
  const list = await call('/api/admin/users', { cookie: boss.c }); assert.equal(list.status, 200); assert.ok(list.body.users.every(u => !('hash' in u) && !('salt' in u)));
  const mk = await call('/api/admin/users', { method: 'POST', cookie: boss.c, csrf: boss.csrf, body: { username: 'zed', name: 'Zed' } });
  assert.equal(mk.status, 201); assert.equal(mk.body.tempPassword.length, 14); assert.equal(mk.body.user.role, 'user');
  assert.equal((await login('zed', mk.body.tempPassword)).body.mustChange, true);
  assert.equal((await call('/api/admin/users/boss', { method: 'PATCH', cookie: boss.c, csrf: boss.csrf, body: { disabled: true } })).status, 400);
  assert.equal((await call('/api/admin/users/boss', { method: 'DELETE', cookie: boss.c, csrf: boss.csrf })).status, 400);
  const rs = await call('/api/admin/users/ann/reset', { method: 'POST', cookie: boss.c, csrf: boss.csrf, body: {} }); assert.equal(rs.status, 200);
  assert.equal((await login('ann', 'Ann-Temp-12345')).status, 401); assert.equal((await login('ann', rs.body.tempPassword)).status, 200);
  assert.equal((await call('/api/admin/users', { method: 'POST', cookie: boss.c, csrf: boss.csrf, body: { username: 'zed' } })).status, 409);
  const aud = await call('/api/admin/audit', { cookie: boss.c }); assert.ok(aud.body.events.some(e => e.action === 'password.reset'));
  close();
});

test('login error messages do not reveal whether a username exists', async () => {
  const { call, close } = await serve();
  const a = await call('/api/auth/login', { method: 'POST', body: { username: 'ann', password: 'wrongwrongwrong' } }), b = await call('/api/auth/login', { method: 'POST', body: { username: 'nobody', password: 'wrongwrongwrong' } });
  assert.equal(a.status, 401); assert.deepEqual(a.body, b.body);
  assert.equal((await call('/api/auth/login', { method: 'POST', body: { username: 'x'.repeat(10000) } })).status, 413);
  close();
});
