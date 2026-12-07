// Website enquiries engine. Rows come from the public site's lead API (already stripped of personal data and test entries by websource.js).
// Product or service and region are read from landing_path. Paid = a Google Ads campaign id or click id. Pure functions, no I/O.
import { CFG, periodText } from '../config.js';
import { Findings, makeTab } from './findings.js';
import { dedupe } from './crm.js';
import { dayOf, dayKey, num, norm, truthy, esc, int, pct, pl, delta, pchg, median, ratio, sCount, inWin, split, groupBy, rowsOf } from '../util.js';

const pretty = s => String(s || '').replace(/[-_]+/g, ' ').trim().replace(/^./, c => c.toUpperCase());

/** /gcc/en/hydraulic-torque-wrench -> {region:'GCC', lang:'en', kind:'Product', item:'Hydraulic torque wrench'}; /services/x -> kind 'Service'. */
export function parsePath(p) {
  const seg = String(p ?? '').split('?')[0].split('#')[0].split('/').map(s => s.trim()).filter(Boolean);
  let region = 'Unknown', lang = '', rest = seg;
  if (seg.length >= 2 && /^[a-z]{2}(-[a-z]{2,4})?$/i.test(seg[1])) { region = seg[0].toUpperCase(); lang = seg[1].toLowerCase(); rest = seg.slice(2); }
  else if (seg.length && /^[a-z]{2,4}$/i.test(seg[0]) && seg.length === 1) { region = seg[0].toUpperCase(); rest = []; }
  if (rest[0] && norm(rest[0]) === 'services') return { region, lang, kind: 'Service', item: pretty(rest[1] || 'Services') };
  if (!rest.length) return { region, lang, kind: 'General', item: 'General enquiry (no product page)' };
  return { region, lang, kind: 'Product', item: pretty(rest[0]) };
}

export function parseWeb(r) {
  const day = dayOf(r.received_at);
  const st = norm(r.status);
  const replied = num(r.replies_count) > 0 || !!r.first_reply_at;
  const paid = !!String(r.campaign_id ?? '').trim() || truthy(r.has_gclid);
  const rcv = r.received_at ? new Date(r.received_at).getTime() : NaN, fr = r.first_reply_at ? new Date(r.first_reply_at).getTime() : NaN;
  const replyH = Number.isFinite(rcv) && Number.isFinite(fr) && fr >= rcv ? (fr - rcv) / 36e5 : null;
  return { raw: r, id: r.id, company: String(r.company ?? '').trim(), country: String(r.country ?? '').trim(), day, status: st, replied, paid, replyH, ...parsePath(r.landing_path), page: String(r.landing_path ?? '') };
}

export function buildWeb(data, ctx) {
  const { today } = ctx, E = ctx.end ?? today, F = new Findings('web'), diag = {}, W = CFG.win;
  const raw = dedupe(rowsOf(data, 'leads').filter(r => r.is_test !== true), r => r.id);
  const all = raw.map(parseWeb);
  diag.webRows = all.length; diag.webBadDate = all.filter(l => l.day == null).length; diag.webFuture = all.filter(l => l.day != null && l.day > today + 1).length;
  const valid = all.filter(l => l.day != null && l.day <= today + 1);
  const { cur, prev } = split(valid, l => l.day, E, W);
  const paidC = cur.filter(l => l.paid), paidP = prev.filter(l => l.paid);
  const handled = l => l.status !== 'new' || l.replied;
  const last = valid.length ? Math.max(...valid.map(l => l.day)) : null;
  const row = l => [esc(l.id), esc(l.company || '–'), esc(l.country || '–'), l.paid ? 'Paid' : 'Organic', esc(l.item), dayKey(l.day), today - l.day];
  const cols = ['Enquiry', 'Company', 'Country', 'Channel', 'Product or service', 'Received', 'Days waiting'];

  // enquiries nobody has answered in the dashboard (replies from Outlook or Gmail are not recorded, so this can overstate)
  const waiting = valid.filter(l => !handled(l) && today - l.day >= CFG.respondAfterDays && today - l.day <= CFG.webWaitMaxDays).sort((a, b) => a.day - b.day);
  const waitingPaid = waiting.filter(l => l.paid);
  const replyHours = cur.map(l => l.replyH).filter(h => h != null);
  const medH = replyHours.length >= 5 ? median(replyHours) : null;
  const top = (rows, f) => [...groupBy(rows, f).entries()].map(([k, v]) => ({ k, n: v.length, paid: v.filter(x => x.paid).length, wait: v.filter(x => waiting.includes(x)).length })).sort((a, b) => b.n - a.n);
  const byItem = top(cur, l => l.item), byRegion = top(cur, l => l.region);
  const topItem = byItem.find(x => x.k && !x.k.startsWith('General'));

  const k = [
    [`Website enquiries (${W}d)`, int(cur.length), ...delta(cur.length, prev.length, { minBase: CFG.minBase })],
    ['From Google Ads', int(paidC.length), ...(paidP.length >= CFG.minBase ? delta(paidC.length, paidP.length, { minBase: CFG.minBase }) : [cur.length ? `${pct(ratio(paidC.length, cur.length), 0)} of enquiries` : '', 1])],
    ['Handled in dashboard', cur.length ? pct(ratio(cur.filter(handled).length, cur.length), 0) : '–', 'not new, or replied', 1],
    ['Waiting for a first reply', int(waiting.length), waiting.length ? `oldest ${pl(today - waiting[0].day, 'day')}` : 'none older than ' + pl(CFG.respondAfterDays, 'day'), 1],
    ['Median first reply', medH == null ? '–' : medH < 48 ? `${medH.toFixed(1)} h` : `${(medH / 24).toFixed(1)} days`, medH == null ? 'too few recorded replies' : `${int(replyHours.length)} replies recorded`, 1],
    ['Top product or service', topItem ? esc(topItem.k) : '–', topItem ? `${int(topItem.n)} enquiries` : '', 1],
  ];

  // ---- problems ----
  if (last != null && today - last > 7 && valid.length >= 20) F.wrong('quiet', `No website enquiries for ${pl(today - last, 'day')}: check that the enquiry form still works`, Math.min(9, 6 + (today - last) / 7));
  if (waiting.length) {
    const lst = { t: 'Website enquiries still waiting for a first reply', why: `Status is still "new" with no reply recorded, ${CFG.respondAfterDays} to ${CFG.webWaitMaxDays} days old (older enquiries are not judged: reply tracking is empty on most of them). Replies sent from Outlook or Gmail are not recorded, so check before chasing. Oldest first.`, c: cols, r: waiting.map(row) };
    F.wrong('noreply', `${pl(waiting.length, 'website enquiry', 'website enquiries')} with no reply recorded for ${CFG.respondAfterDays}+ days (oldest ${pl(today - waiting[0].day, 'day')})`, sCount(waiting.length, 5), lst);
    F.next('noreply', `Reply to the ${waiting.length} website ${waiting.length === 1 ? 'enquiry' : 'enquiries'} that have no reply recorded, oldest first`, sCount(waiting.length, 5) + 1, lst);
  }
  if (waitingPaid.length) {
    const lst = { t: 'Enquiries from Google Ads still waiting for a reply', why: 'These cost ad money to win. Oldest first.', c: cols, r: waitingPaid.map(row) };
    F.wrong('paidwait', `${pl(waitingPaid.length, 'enquiry', 'enquiries')} from Google Ads still waiting for a reply`, sCount(waitingPaid.length, 6), lst);
    F.next('paidwait', `Answer the ${waitingPaid.length} paid-ad ${waitingPaid.length === 1 ? 'enquiry' : 'enquiries'} first: you paid for each click`, sCount(waitingPaid.length, 6) + 1, lst);
  }
  if (prev.length >= CFG.minBase) {
    const ch = pchg(cur.length, prev.length, CFG.minBase);
    if (ch != null && ch <= -0.25) F.wrong('volume', `Website enquiries down ${(Math.abs(ch) * 100).toFixed(0)}% (${int(cur.length)} vs ${int(prev.length)} in the ${W} days before)`, 5 + Math.min(3, Math.abs(ch) * 4));
    else if (ch != null && ch >= 0.2) F.right('volume', `Website enquiries up ${(ch * 100).toFixed(0)}% (${int(cur.length)} vs ${int(prev.length)} in the ${W} days before)`, 5 + Math.min(2, ch * 2));
  }
  if (paidP.length >= CFG.minBase) {
    const ch = pchg(paidC.length, paidP.length, CFG.minBase);
    if (ch != null && ch <= -0.3) F.wrong('paiddrop', `Enquiries from Google Ads down ${(Math.abs(ch) * 100).toFixed(0)}% (${int(paidC.length)} vs ${int(paidP.length)})`, 6);
    else if (ch != null && ch >= 0.25) F.right('paidup', `Enquiries from Google Ads up ${(ch * 100).toFixed(0)}% (${int(paidC.length)} vs ${int(paidP.length)})`, 5);
  }
  if (medH != null) {
    if (medH > 48) F.wrong('slow', `First replies recorded in the dashboard take a median ${(medH / 24).toFixed(1)} days`, 5);
    else if (medH <= 24) F.right('fast', `First replies recorded in the dashboard take a median ${medH.toFixed(0)} hours`, 4);
  }
  if (topItem && topItem.n >= 5) {
    const lst = { t: `Website enquiries by product or service (${periodText()})`, why: 'Read from the page the form was sent from.', c: ['Product or service', 'Enquiries', 'From Google Ads', 'Waiting for reply'], r: byItem.map(x => [esc(x.k), x.n, x.paid, x.wait]) };
    F.right('topitem', `${esc(topItem.k)} drives the most website enquiries: ${int(topItem.n)} in ${W} days (${pct(ratio(topItem.n, cur.length), 0)})`, 4, lst);
  }
  if (diag.webBadDate) F.wrong('dates', `${pl(diag.webBadDate, 'website enquiry', 'website enquiries')} have no valid date and are left out of the counts`, 3);

  const t = { title: `Enquiries by region (${periodText()})`, c: ['Region', 'Enquiries', 'From Google Ads', 'Organic or untracked', 'Waiting for reply'], r: byRegion.map(x => [esc(x.k), int(x.n), int(x.paid), int(x.n - x.paid), int(x.wait)]) };
  return { tab: makeTab(F, { n: 'Website enquiries', d: `Enquiries from the public website form. Test entries are excluded and personal details are not kept. Latest enquiry ${dayKey(last) || 'n/a'}.`, k, t }), F, diag, summary: { enq: [cur.length, prev.length], paid: paidC.length, waiting: waiting.length } };
}
