// Social engine (posts, followers, targets, website visits from social) and Email engine (Brevo campaigns).
import { CFG, periodText } from '../config.js';
import { Findings, makeTab } from './findings.js';
import { dayOf, dayKey, num, n0, norm, esc, int, pct, dec, delta, pchg, ratio, sCount, inWin, split, groupBy, rowsOf, sum, median } from '../util.js';

/** Many spellings of the same social source -> one platform name. */
export function socialPlatform(src, medium) {
  const s = norm(src);
  if (!s) return 'Unknown';
  if (/facebook|^fb$|^m facebook|l facebook/.test(s)) return 'Facebook';
  if (/instagram|^ig$|l instagram/.test(s)) return 'Instagram';
  if (/linkedin|^lnkd/.test(s)) return 'LinkedIn';
  if (/youtube|^yt$/.test(s)) return 'YouTube';
  if (s === 'meta' || /adsmanager|meta ads/.test(s)) return 'Meta ads';
  if (/whatsapp/.test(s)) return 'WhatsApp';
  return 'Other';
}
const eng = p => n0(p.likes) + n0(p.comments) + n0(p.shares) + n0(p.saves);

export function buildSocial(data, ctx) {
  const { today } = ctx, E = ctx.end ?? today, F = new Findings('soc'), diag = {}, W = CFG.win;
  const seen = new Map(); for (const p of rowsOf(data, 'posts')) seen.set(p.id ?? `${p.platform}|${p.url}|${p.publishedAt}`, p);
  const posts = [...seen.values()].map(p => ({ raw: p, day: dayOf(p.publishedAt), platform: String(p.platform || 'Unknown'), e: eng(p), format: String(p.format || 'Unknown'), account: p.accountId })).filter(p => p.day != null && p.day <= today);
  diag.posts = posts.length;
  const { cur, prev } = split(posts, p => p.day, E, W);
  const targets = Object.fromEntries(rowsOf(data, 'targets').map(t => [t.metric, num(t.monthly)]));
  const lastPost = posts.length ? Math.max(...posts.map(p => p.day)) : null, gap = lastPost == null ? null : today - lastPost;
  const eCur = sum(cur, 'e'), ePrev = sum(prev, 'e');
  // followers: newest snapshot per account
  const latestF = new Map(); for (const f of rowsOf(data, 'followers')) { const d = dayOf(f.date) ?? -1, o = latestF.get(f.accountId); if (!o || d >= o.d) latestF.set(f.accountId, { d, n: num(f.followers) ?? 0 }); }
  const followers = [...latestF.values()].reduce((t, x) => t + x.n, 0);
  // website visits from social
  const web = rowsOf(data, 'website_daily').map(r => ({ day: dayOf(r.date), platform: socialPlatform(r.source, r.medium), sessions: n0(r.sessions), keyEvents: n0(r.keyEvents) })).filter(r => r.day != null && r.day <= E);
  const wEnd = web.length ? Math.max(...web.map(r => r.day)) : null;
  const ws = wEnd == null ? { cur: [], prev: [] } : split(web, r => r.day, wEnd, W);
  const sCur = sum(ws.cur, 'sessions'), sPrev = sum(ws.prev, 'sessions');

  const tp = targets.posts, te = targets.engagements;
  const k = [
    [`Posts (${W}d)`, int(cur.length), tp ? `target ${tp}` : '', tp ? (cur.length >= tp ? 1 : 0) : 1],
    ['Engagements', int(eCur), te ? `target ${int(te)}` : delta(eCur, ePrev, { minBase: CFG.minBase })[0], te ? (eCur >= te ? 1 : 0) : 1],
    ['Engagements per post', cur.length ? int(eCur / cur.length) : '–', ...(cur.length && prev.length ? delta(eCur / cur.length, ePrev / prev.length, { minBase: 1 }) : ['', 1])],
    ['Followers (all accounts)', int(followers), '', 1],
    ['Website visits from social', int(sCur), ...delta(sCur, sPrev, { minBase: CFG.minBase })],
    ['Days since last post', gap == null ? '–' : int(gap), '', gap != null && gap <= CFG.postGapWarnDays ? 1 : 0],
  ];
  if (gap != null && gap > CFG.postGapWarnDays) F.wrong('gap', `No post for ${gap} days (last on ${dayKey(lastPost)})`, 5 + Math.min(4, (gap - CFG.postGapWarnDays) / 3));
  if (gap != null && gap > CFG.postGapWarnDays) F.next('postnow', `Publish a post today: it has been ${gap} days`, 6 + Math.min(3, (gap - CFG.postGapWarnDays) / 5));
  if (tp) { if (cur.length < tp * 0.7) F.wrong('cadence', `Only ${cur.length} posts in ${W} days against a target of ${tp}`, 5 + Math.min(3, (tp - cur.length) / 5)); else if (cur.length >= tp) F.right('cadence', `Posting target met: ${cur.length} posts vs ${tp}`, 4); }
  if (te && cur.length) { if (eCur >= te) F.right('engtarget', `Engagement target met: ${int(eCur)} vs ${int(te)}`, 5); else if (eCur < te * 0.5) F.wrong('engtarget', `Engagement is ${pct(eCur / te, 0)} of target (${int(eCur)} vs ${int(te)})`, 5); }
  // silent accounts
  const accounts = rowsOf(data, 'accounts');
  const silent = accounts.filter(a => !cur.some(p => p.account === a.id));
  if (accounts.length && silent.length) F.wrong('silent', `No posts in ${W} days on: ${silent.map(a => esc(a.platform)).join(', ')}`, 4 + silent.length, { t: 'Accounts with no recent posts', why: 'Nothing published on these accounts in the window.', c: ['Platform', 'Account', 'Last post'], r: silent.map(a => { const lp = posts.filter(p => p.account === a.id).reduce((m, p) => Math.max(m, p.day), -1); return [esc(a.platform), esc(a.name || a.id), lp > 0 ? dayKey(lp) : 'never']; }) });
  // best format (last 180 days, need enough posts)
  const recent = posts.filter(p => inWin(p.day, today, 180));
  // formats are only comparable inside one platform (a YouTube "like" is not an Instagram "like")
  const fmRows = [];
  for (const [plat, pa] of groupBy(recent, p => p.platform)) for (const [f, a] of groupBy(pa, p => p.format)) if (a.length >= 5) fmRows.push({ plat, f, n: a.length, avg: sum(a, 'e') / a.length });
  let bestGap = null;
  for (const [plat, rows] of groupBy(fmRows, x => x.plat)) { if (rows.length < 2) continue; rows.sort((x, y) => y.avg - x.avg); const hi = rows[0], lo = rows[rows.length - 1]; if (hi.avg >= 5 && hi.avg > lo.avg * 1.5 && (!bestGap || hi.avg - lo.avg > bestGap.hi.avg - bestGap.lo.avg)) bestGap = { plat, hi, lo }; }
  if (bestGap) F.next('format', `On ${esc(bestGap.plat)}, make more ${esc(bestGap.hi.f)} posts: ${int(bestGap.hi.avg)} engagements each vs ${int(bestGap.lo.avg)} for ${esc(bestGap.lo.f)}`, 5, { t: 'Engagement by post format (last 180 days, within each platform)', why: 'Average engagements per post. Focus effort on formats that work on that platform.', c: ['Platform', 'Format', 'Posts', 'Average engagements'], r: fmRows.sort((x, y) => x.plat.localeCompare(y.plat) || y.avg - x.avg).map(x => [esc(x.plat), esc(x.f), x.n, int(x.avg)]) });
  // top post
  const top = [...cur].sort((a, b) => b.e - a.e)[0];
  if (top && top.e >= 20) F.right('toppost', `Best post in ${W} days: ${int(top.e)} engagements on ${esc(top.platform)}${top.raw.product ? ' (' + esc(top.raw.product) + ')' : ''}`, 4, { t: `Top posts, last ${W} days`, why: 'Highest engagement first. Reuse what worked.', c: ['Platform', 'Published', 'Engagements', 'Format', 'Product', 'Link'], r: [...cur].sort((a, b) => b.e - a.e).slice(0, 15).map(p => [esc(p.platform), dayKey(p.day), int(p.e), esc(p.format), esc(p.raw.product || '–'), p.raw.url ? `<a href="${esc(String(p.raw.url).startsWith('http') ? p.raw.url : '#')}" target="_blank" rel="noopener">open</a>` : '–']) });
  if (sPrev >= CFG.minBase) { const ch = pchg(sCur, sPrev, CFG.minBase); if (ch != null && ch >= 0.15) F.right('visitsup', `Website visits from social up ${(ch * 100).toFixed(0)}% (${int(sCur)} vs ${int(sPrev)})`, 5); else if (ch != null && ch <= -0.2) F.wrong('visitsdrop', `Website visits from social down ${Math.abs(ch * 100).toFixed(0)}% (${int(sCur)} vs ${int(sPrev)})`, 5); }
  if (wEnd != null && today - wEnd > 5) F.wrong('stalesite', `Social website data is ${today - wEnd} days old`, 5);

  const byPlat = [...groupBy(cur, p => p.platform).entries()].map(([name, a]) => ({ name, n: a.length, e: sum(a, 'e') }));
  const webBy = [...groupBy(ws.cur, r => r.platform).entries()].map(([name, a]) => ({ name, s: sum(a, 'sessions'), ke: sum(a, 'keyEvents') })).sort((x, y) => y.s - x.s);
  const t = { title: `Website visits from social, by source (${periodText()})`, c: ['Platform', 'Sessions', 'Key events', 'Posts published'], r: webBy.map(w => [esc(w.name), int(w.s), int(w.ke), int(byPlat.find(p => p.name === w.name)?.n ?? 0)]) };
  return { tab: makeTab(F, { n: 'Social media', d: 'Reach and engagement, tied back to website visits. Source names (fb, l.facebook.com, ig…) are merged per platform.', k, t }), F, diag };
}

// ------------------------------------------------------------------ email (Brevo)
export function buildEmail(data, ctx) {
  const { today } = ctx, E = ctx.end ?? today, F = new Findings('eml'), diag = {}, W = CFG.win;
  const seen = new Map(); for (const c of rowsOf(data, 'brevo_campaigns')) seen.set(c.id ?? c.name, c);
  const all = [...seen.values()].map(c => ({ raw: c, day: dayOf(c.date), name: String(c.name || c.subject || c.id), subject: String(c.subject || ''), status: norm(c.status), sent: n0(c.sent), del: n0(c.delivered), opens: n0(c.opens), clickers: n0(c.clickers), hb: n0(c.hardBounces), sb: n0(c.softBounces), un: n0(c.unsubscribes), compl: n0(c.complaints) })).filter(c => c.day != null && c.day <= today);
  const sent = all.filter(c => c.status === 'sent' && c.sent > 0);
  const rejected = all.filter(c => c.status === 'rejected' && inWin(c.day, today, 90));
  const { cur, prev } = split(sent, c => c.day, E, W);
  const agg = rows => { const s = sum(rows, 'sent'), d = sum(rows, 'del'); return { n: rows.length, sent: s, del: d, dr: ratio(d, s), or: ratio(sum(rows, 'opens'), d), cr: ratio(sum(rows, 'clickers'), d), hbr: ratio(sum(rows, 'hb'), s), ur: ratio(sum(rows, 'un'), d) }; };
  const a = agg(cur), b = agg(prev);
  diag.emailCampaigns = all.length;
  const acct = rowsOf(data, 'brevo_account')[0] || {};
  const comparable = a.n >= CFG.minCampaigns && b.n >= CFG.minCampaigns; // rates from 1-2 campaigns are noise
  const rd = (x, y) => (comparable && x != null && y != null ? delta(x, y, { points: true }) : [comparable ? '' : `${a.n} campaign${a.n === 1 ? '' : 's'}`, 1]);
  const k = [
    [`Campaigns sent (${W}d)`, int(a.n), ...delta(a.n, b.n, { minBase: 3 })],
    ['Emails sent', int(a.sent), ...delta(a.sent, b.sent, { minBase: 100 })],
    ['Delivery rate', a.dr == null ? '–' : pct(a.dr, 1), ...rd(a.dr, b.dr)],
    ['Open rate', a.or == null ? '–' : pct(a.or, 1), ...rd(a.or, b.or)],
    ['Click rate', a.cr == null ? '–' : pct(a.cr, 1), ...rd(a.cr, b.cr)],
    ['Hard bounce rate', a.hbr == null ? '–' : pct(a.hbr, 2), '', a.hbr == null || a.hbr <= CFG.hardBounceWarn ? 1 : 0],
  ];
  const big = cur.filter(c => c.sent >= CFG.minCampaignSent);
  const poorDel = big.filter(c => c.del / c.sent < CFG.deliveryWarn).sort((x, y) => x.del / x.sent - y.del / y.sent);
  const colsC = ['Campaign', 'Sent', 'Delivered', 'Opened', 'Clicked', 'Hard bounces', 'Unsubscribed'];
  const rowC = c => [esc(c.name.slice(0, 70)), int(c.sent), int(c.del), int(c.opens), int(c.clickers), int(c.hb), int(c.un)];
  if (poorDel.length) F.wrong('delivery', `${poorDel.length} campaigns delivered under ${pct(CFG.deliveryWarn, 0)} of what was sent`, 6 + Math.min(2, poorDel.length / 3), { t: 'Campaigns with poor delivery', why: 'Many emails bounced or were blocked. Clean the list and check the sender setup.', c: colsC, r: poorDel.map(rowC) });
  if (a.hbr != null && a.hbr > CFG.hardBounceWarn && a.sent >= 1000) F.wrong('hb', `Hard bounce rate is ${pct(a.hbr, 1)} (healthy is under ${pct(CFG.hardBounceWarn, 0)}): it harms sender reputation`, 7);
  if (rejected.length) F.wrong('rejected', `${rejected.length} campaigns were rejected by the email platform in the last 90 days`, 6, { t: 'Rejected campaigns', why: 'Brevo rejected these. Check content, sender and list quality.', c: colsC, r: rejected.map(rowC) });
  const unsubHigh = big.filter(c => c.un / Math.max(1, c.del) > CFG.unsubWarn);
  if (unsubHigh.length) F.wrong('unsub', `${unsubHigh.length} campaigns had more than ${pct(CFG.unsubWarn, 1)} unsubscribe`, 5, { t: 'High unsubscribe campaigns', why: 'People opted out in large numbers. Review the audience and the offer.', c: colsC, r: unsubHigh.map(rowC) });
  const lowOpen = big.filter(c => c.sent >= 1000 && c.del > 0 && c.opens / c.del < CFG.openRateLow).sort((x, y) => y.sent - x.sent);
  if (lowOpen.length) F.next('lowopen', `Rework subject lines and audiences for ${lowOpen.length} campaigns with under ${pct(CFG.openRateLow, 0)} opens`, 5 + Math.min(2, lowOpen.length / 4), { t: 'Campaigns with very low opens', why: 'Under 10% opened. Test a new subject line or send to a more engaged segment.', c: colsC, r: lowOpen.map(rowC) });
  if (b.n >= 5 && a.n <= b.n * 0.5) F.wrong('volume', `Email sending has dropped: ${a.n} campaign${a.n === 1 ? '' : 's'} (${int(a.sent)} emails) vs ${b.n} (${int(b.sent)}) in the previous ${W} days`, 5 + Math.min(3, (1 - a.n / b.n) * 4));
  if (b.n >= 5 && a.n <= b.n * 0.5) F.next('volume', `Restart the email calendar: only ${a.n} campaign${a.n === 1 ? '' : 's'} went out in ${W} days vs ${b.n} before`, 6);
  if (comparable && a.cr != null && b.cr != null && a.sent >= 1000 && b.sent >= 1000) { const ch = a.cr - b.cr; if (ch >= 0.01) F.right('clickup', `Click rate up from ${pct(b.cr, 1)} to ${pct(a.cr, 1)}`, 5); else if (ch <= -0.01) F.wrong('clickdrop', `Click rate down from ${pct(b.cr, 1)} to ${pct(a.cr, 1)}`, 5); }
  const best = [...big].filter(c => c.del > 0).sort((x, y) => y.clickers / y.del - x.clickers / x.del)[0];
  if (best && best.clickers / best.del >= 0.02) F.right('bestmail', `Best email: "${esc((best.subject || best.name).slice(0, 60))}" with ${pct(best.clickers / best.del, 1)} clicking`, 4, { t: 'Best campaigns by click rate', why: 'Reuse what worked: subject, offer and audience.', c: colsC, r: [...big].filter(c => c.del > 0).sort((x, y) => y.clickers / y.del - x.clickers / x.del).slice(0, 15).map(rowC) });
  // plan expiry
  const pe = dayOf(acct.planEnds);
  if (pe != null && pe - today <= 30) F.wrong('plan', pe < today ? 'The Brevo plan has expired' : `The Brevo plan ends in ${pe - today} days (${dayKey(pe)}): sending will stop`, pe - today <= 7 ? 9 : 6);
  if (pe != null && pe - today >= 0 && pe - today <= 30) F.next('plan', `Renew the Brevo plan before ${dayKey(pe)}`, pe - today <= 7 ? 9 : 6);
  // CRM-side bounced contacts
  const bounced = (Array.isArray(ctx.crmEmails) ? ctx.crmEmails : []).filter(e => norm(e.s) === 'bounced');
  if (bounced.length) F.next('bounced', `Remove ${int(bounced.length)} bounced addresses from the CRM mailing lists`, sCount(bounced.length, 4), { t: 'Bounced email addresses', why: 'These addresses bounced. Remove or correct them to protect sender reputation.', c: ['Email', 'Emails sent', 'Last subject'], r: bounced.map(e => [esc(e.address), int(num(e.n) ?? 0), esc(String(e.sub || '').slice(0, 60))]) });
  const t = { title: 'Latest campaigns sent', c: colsC, r: [...sent].sort((x, y) => y.day - x.day).slice(0, 12).map(rowC) };
  return { tab: makeTab(F, { n: 'Email marketing', d: 'Campaigns from Brevo. Open rates are inflated by Apple Mail auto-opens; trust clicks more.', k, t }), F, diag };
}
