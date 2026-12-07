// HTTP side of auth: cookie, CSRF, origin check, and the /api/auth/* and /api/admin/* routes.
import { AuthError } from './auth.js';

const COOKIE = 'mt_sid';
export const clientIp = req => {
  const a = req.socket.remoteAddress ?? '';
  if (/^(::1|127\.|::ffff:127\.)/.test(a)) { const x = String(req.headers['x-forwarded-for'] ?? '').split(',').map(s => s.trim()).filter(Boolean); if (x.length) return x[x.length - 1]; } // behind our own reverse proxy
  return a.replace(/^::ffff:/, '');
};
const cookieOf = req => { for (const part of String(req.headers.cookie ?? '').split(';')) { const i = part.indexOf('='); if (i > 0 && part.slice(0, i).trim() === COOKIE) return part.slice(i + 1).trim(); } return ''; };
const secure = req => req.headers['x-forwarded-proto'] === 'https' || process.env.COOKIE_SECURE === '1';
const setCookie = (req, sid, maxAge) => `${COOKIE}=${sid}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secure(req) ? '; Secure' : ''}`;

const readBody = req => new Promise((ok, no) => {
  let n = 0; const parts = [];
  req.on('data', c => { n += c.length; if (n > 8192) { no(new AuthError(413, 'Request too large.')); parts.length = 0; } else parts.push(c); });
  req.on('end', () => { try { ok(parts.length ? JSON.parse(Buffer.concat(parts).toString('utf8')) : {}); } catch { no(new AuthError(400, 'Bad request.')); } });
  req.on('error', no);
});
/** A browser tab on another site cannot call us: the Origin, when sent, must be this host. */
const sameOrigin = req => { const o = req.headers.origin; if (!o) return true; try { return new URL(o).host === req.headers.host; } catch { return false; } };

/** Resolve the caller. Returns {user, csrf, sid} or null. */
export function who(auth, req) { const sid = cookieOf(req); const s = auth.session(sid); return s ? { ...s, sid } : null; }

/** For data routes: true when the caller may proceed; otherwise a response has been sent. */
export function requireLogin(auth, req, res, send) {
  const s = who(auth, req);
  if (!s) { send(res, 401, { error: 'Sign in required.', login: true }); return null; }
  if (s.user.mustChange) { send(res, 403, { error: 'Change your temporary password first.', mustChange: true }); return null; }
  if (req.method !== 'GET' && req.method !== 'HEAD' && (!sameOrigin(req) || req.headers['x-csrf'] !== s.csrf)) { send(res, 403, { error: 'Blocked (CSRF).' }); return null; }
  return s;
}

/** Handles /api/auth/* and /api/admin/*. Returns true when it answered. */
export async function handleAuth(auth, req, res, url, send) {
  const p = url.pathname; if (!p.startsWith('/api/auth/') && !p.startsWith('/api/admin/')) return false;
  const ip = clientIp(req);
  try {
    if (req.method !== 'GET' && !sameOrigin(req)) throw new AuthError(403, 'Blocked (origin).');
    if (p === '/api/auth/login' && req.method === 'POST') {
      const b = await readBody(req); const r = await auth.login(b.username, b.password, ip);
      return send(res, 200, { user: r.user, csrf: r.csrf, mustChange: r.user.mustChange }, { 'set-cookie': setCookie(req, r.sid, 12 * 3600) }), true;
    }
    const s = who(auth, req);
    if (p === '/api/auth/me' && req.method === 'GET') return s ? send(res, 200, { user: auth.pub(s.user), csrf: s.csrf, mustChange: !!s.user.mustChange }) : send(res, 401, { error: 'Sign in required.', login: true }), true;
    if (!s) throw new AuthError(401, 'Sign in required.');
    if (req.method !== 'GET' && req.headers['x-csrf'] !== s.csrf) throw new AuthError(403, 'Blocked (CSRF).');
    if (p === '/api/auth/logout' && req.method === 'POST') { auth.logout(s.sid); auth.audit(s.user.username, 'logout', s.user.username, ip); return send(res, 200, { ok: true }, { 'set-cookie': setCookie(req, '', 0) }), true; }
    if (p === '/api/auth/password' && req.method === 'POST') { const b = await readBody(req); await auth.changeOwn(s.user, b.current, b.next, s.sid, ip); return send(res, 200, { ok: true }), true; }

    // ---- admin only (and only once the admin has replaced their own temporary password) ----
    if (!p.startsWith('/api/admin/')) throw new AuthError(404, 'Not found.');
    if (s.user.role !== 'admin') throw new AuthError(403, 'Admins only.');
    if (s.user.mustChange) throw new AuthError(403, 'Change your temporary password first.');
    const actor = s.user.username;
    if (p === '/api/admin/users' && req.method === 'GET') return send(res, 200, { users: auth.list() }), true;
    if (p === '/api/admin/users' && req.method === 'POST') {
      const b = await readBody(req); const { tempPassword } = await import('./auth.js'); const pw = tempPassword();
      const u = await auth.create({ username: b.username, name: b.name, role: b.role ?? 'user' }, pw, actor, ip);
      return send(res, 201, { user: u, tempPassword: pw }), true;
    }
    if (p === '/api/admin/audit' && req.method === 'GET') return send(res, 200, { events: auth.recentAudit(150) }), true;
    const m = p.match(/^\/api\/admin\/users\/([^/]+)(\/reset)?$/);
    if (m) {
      const name = decodeURIComponent(m[1]).toLowerCase();
      if (m[2] && req.method === 'POST') { const b = await readBody(req); const pw = await auth.reset(name, actor, ip, b.password || undefined); return send(res, 200, { tempPassword: pw }), true; }
      if (!m[2] && req.method === 'PATCH') { const b = await readBody(req); if (name === actor && (b.disabled === true || (b.role && b.role !== 'admin'))) throw new AuthError(400, 'You cannot lock yourself out. Ask another admin.'); return send(res, 200, { user: auth.update(name, b, actor, ip) }), true; }
      if (!m[2] && req.method === 'DELETE') { if (name === actor) throw new AuthError(400, 'You cannot delete your own account.'); auth.remove(name, actor, ip); return send(res, 200, { ok: true }), true; }
    }
    throw new AuthError(404, 'Not found.');
  } catch (e) {
    if (e instanceof AuthError) return send(res, e.status, { error: e.message }), true;
    console.error('auth error:', e.message); return send(res, 500, { error: 'server error' }), true;
  }
}
