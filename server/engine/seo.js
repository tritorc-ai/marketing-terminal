// SEO engine: organic search (Search Console + GA4) and technical health (crawl, issues, uptime, CWV).
import { CFG } from '../config.js';
import { Findings, makeTab } from './findings.js';
import { dayOf, dayKey, num, n0, norm, esc, int, pl, pct, dec, delta, pchg, ratio, sValue, sCount, inWin, split, groupBy, rowsOf, sum } from '../util.js';

const lastBy = (rows, keyf, dayf) => { const m = new Map(); for (const r of rows) { const k = keyf(r); const d = dayf(r) ?? -1; const o = m.get(k); if (!o || d >= o.d) m.set(k, { d, r }); } return [...m.values()].map(x => x.r); };
const EXPECTED_CTR = { 1: 0.28, 2: 0.15, 3: 0.10, 4: 0.07, 5: 0.05, 6: 0.04 };

export function buildSeo(data, ctx) {
  const { today } = ctx, end = ctx.end ?? today, F = new Findings('seo'), diag = {};
  const W = CFG.seoWin;
  const gsc = lastBy(rowsOf(data, 'gsc_daily'), r => dayOf(r.date), r => dayOf(r.fetchedAt)).filter(r => dayOf(r.date) != null && dayOf(r.date) <= end);
  const ga4 = lastBy(rowsOf(data, 'ga4_daily'), r => dayOf(r.date), r => dayOf(r.fetchedAt)).filter(r => dayOf(r.date) != null && dayOf(r.date) <= end);
  diag.gscDays = gsc.length; diag.ga4Days = ga4.length;
  const gEnd = gsc.length ? Math.max(...gsc.map(r => dayOf(r.date))) : null; // anchor on the data's own last day (Search Console lags)
  const aEnd = ga4.length ? Math.max(...ga4.map(r => dayOf(r.date))) : null;
  const agg = rows => { const c = sum(rows, 'clicks'), i = sum(rows, 'impressions'), ps = sum(rows, 'positionSum'); return { clicks: c, impr: i, ctr: ratio(c, i), pos: ratio(ps, i), days: rows.length }; };
  let cur = { clicks: 0, impr: 0, ctr: null, pos: null, days: 0 }, prev = cur;
  if (gEnd != null) { const s = split(gsc, r => dayOf(r.date), gEnd, W); cur = agg(s.cur); prev = agg(s.prev); }
  const orgSessions = rows => rows.reduce((t, r) => t + n0(r.channels?.['Organic Search']), 0);
  let oc = 0, op = 0;
  if (aEnd != null) { const s = split(ga4, r => dayOf(r.date), aEnd, W); oc = orgSessions(s.cur); op = orgSessions(s.prev); }
  const leads = (ctx.leads || []).filter(l => l.medium === 'Organic');
  const ol = split(leads, l => l.day, end, W);

  // ---- queries (latest snapshot) ----
  const qrows = rowsOf(data, 'queries'); let qe = null;
  for (const r of qrows) { const d = dayOf(r.windowEnd); if (d != null && d <= today && (qe == null || d > qe)) qe = d; }
  const snap = qe == null ? [] : qrows.filter(r => dayOf(r.windowEnd) === qe);
  const brand = String(rowsOf(data, 'sites')[0]?.brandTerms ?? 'tritorc').toLowerCase().split(/[,;\s]+/).filter(Boolean);
  const isBrand = q => brand.some(b => String(q).toLowerCase().includes(b));
  const byQ = [...groupBy(snap.filter(r => r.query), r => String(r.query).trim().toLowerCase()).entries()].map(([q, a]) => {
    const impr = sum(a, 'impressions'), clicks = sum(a, 'clicks');
    const pos = impr > 0 ? a.reduce((t, r) => t + n0(r.position) * n0(r.impressions), 0) / impr : null;
    const top = [...a].sort((x, y) => n0(y.impressions) - n0(x.impressions))[0];
    return { q, impr, clicks, pos, ctr: ratio(clicks, impr), path: top?.path || '', brand: isBrand(q) };
  });
  const brandClicks = sum(byQ.filter(x => x.brand), 'clicks'), allQClicks = sum(byQ, 'clicks');
  const nonBrand = byQ.filter(x => !x.brand);

  const k = [
    [`Clicks (${W}d)`, int(cur.clicks), ...delta(cur.clicks, prev.clicks, { minBase: CFG.minBase })],
    ['Impressions', int(cur.impr), ...delta(cur.impr, prev.impr, { minBase: CFG.minBase })],
    ['Average position', cur.pos == null ? '–' : dec(cur.pos, 1), ...(cur.pos != null && prev.pos != null ? [`${cur.pos - prev.pos <= 0 ? '' : '+'}${dec(cur.pos - prev.pos, 1)}`, cur.pos <= prev.pos ? 1 : 0] : ['', 1])],
    ['CTR', cur.ctr == null ? '–' : pct(cur.ctr, 1), ...(cur.ctr != null && prev.ctr != null ? delta(cur.ctr, prev.ctr, { points: true }) : ['', 1])],
    ['Organic sessions (GA4)', int(oc), ...delta(oc, op, { minBase: CFG.minBase })],
    [`Organic leads (CRM, ${CFG.win}d)`, int(ol.cur.length), ...delta(ol.cur.length, ol.prev.length, { minBase: CFG.minBase })],
  ];

  if (gEnd != null && today - gEnd > 5) F.wrong('stale', `Search Console data is ${today - gEnd} days old: check the data sync`, 6);
  if (prev.clicks >= 200) {
    const ch = pchg(cur.clicks, prev.clicks, 200);
    if (ch <= -CFG.seoDropPct) F.wrong('clicksdrop', `Search clicks down ${Math.abs(ch * 100).toFixed(0)}% (${int(cur.clicks)} vs ${int(prev.clicks)})`, 5 + Math.min(4, Math.abs(ch) * 10));
    else if (ch >= CFG.seoRisePct) F.right('clicksup', `Search clicks up ${(ch * 100).toFixed(0)}% (${int(cur.clicks)} vs ${int(prev.clicks)})`, 4 + Math.min(4, ch * 10));
  }
  if (cur.pos != null && prev.pos != null && cur.impr >= 500 && prev.impr >= 500) {
    const dp = cur.pos - prev.pos;
    if (dp >= CFG.posDropPts) F.wrong('posdrop', `Average position slipped ${dec(dp, 1)} places (${dec(prev.pos, 1)} → ${dec(cur.pos, 1)})`, 5 + Math.min(3, dp));
    else if (dp <= -CFG.posDropPts) F.right('posup', `Average position improved ${dec(-dp, 1)} places (${dec(prev.pos, 1)} → ${dec(cur.pos, 1)})`, 5);
  }
  if (cur.ctr != null && prev.ctr != null && prev.impr >= 1000) {
    const ch = pchg(cur.ctr, prev.ctr, 1e-9);
    if (ch != null && ch <= -0.15) F.wrong('ctrdrop', `Click-through rate fell from ${pct(prev.ctr, 1)} to ${pct(cur.ctr, 1)}`, 5);
  }
  if (op >= CFG.minBase) { const ch = pchg(oc, op, CFG.minBase); if (ch != null && ch <= -CFG.seoDropPct) F.wrong('sessdrop', `Organic sessions down ${Math.abs(ch * 100).toFixed(0)}% in GA4`, 5 + Math.min(3, Math.abs(ch) * 8)); }
  if (ol.prev.length >= CFG.minBase) { const ch = pchg(ol.cur.length, ol.prev.length, CFG.minBase); if (ch != null && ch >= 0.1) F.right('orgleadsup', `Organic leads up ${(ch * 100).toFixed(0)}% in the CRM (${ol.cur.length} vs ${ol.prev.length})`, 5); else if (ch != null && ch <= -0.15) F.wrong('orgleadsdrop', `Organic leads down ${Math.abs(ch * 100).toFixed(0)}% in the CRM (${ol.cur.length} vs ${ol.prev.length})`, 6); }

  // opportunities
  const page2 = nonBrand.filter(x => x.pos != null && x.pos >= 8 && x.pos <= 20 && x.impr >= CFG.page2MinImpr).sort((a, b) => b.impr - a.impr);
  if (page2.length) F.next('page2', `Push ${pl(page2.length, 'search term')} from page 2 onto page 1 (${int(sum(page2, 'impr'))} impressions)`, sCount(page2.length, 5) + (sum(page2, 'impr') > 5000 ? 1 : 0), { t: 'Search terms ranking on page 2', why: 'Position 8–20 with real demand. Improve the page title, content and internal links for each. Highest impressions first.', c: ['Search term', 'Page', 'Position', 'Impressions', 'Clicks'], r: page2.map(x => [esc(x.q), esc(x.path), dec(x.pos, 1), int(x.impr), int(x.clicks)]) });
  const lowCtr = nonBrand.filter(x => x.pos != null && x.pos <= 6.49 && x.impr >= CFG.lowCtrMinImpr && x.ctr != null && x.ctr < 0.5 * EXPECTED_CTR[Math.max(1, Math.round(x.pos))]).sort((a, b) => b.impr - a.impr);
  if (lowCtr.length) F.next('lowctr', `Rewrite titles and descriptions for ${int(lowCtr.length)} top-ranking terms that get few clicks`, sCount(lowCtr.length, 5), { t: 'High rank, low click-through', why: 'Ranking in the top 6 but CTR is under half of what that position normally earns. A better title and description should lift clicks.', c: ['Search term', 'Page', 'Position', 'Impressions', 'CTR'], r: lowCtr.map(x => [esc(x.q), esc(x.path), dec(x.pos, 1), int(x.impr), pct(x.ctr, 1)]) });
  if (allQClicks >= 100) { const bs = brandClicks / allQClicks; if (bs >= 0.6) F.wrong('brand', `${pct(bs, 0)} of search clicks come from brand searches: few people find you without knowing the name`, 5); else if (bs <= 0.35) F.right('nonbrand', `${pct(1 - bs, 0)} of search clicks come from non-brand terms`, 4); }
  const top = [...byQ].sort((a, b) => b.clicks - a.clicks).slice(0, 15);
  const table = { title: `Top search terms (snapshot to ${dayKey(qe)})`, c: ['Search term', 'Clicks', 'Impressions', 'CTR', 'Avg position'], r: top.map(x => [esc(x.q), int(x.clicks), int(x.impr), x.ctr == null ? '–' : pct(x.ctr, 1), x.pos == null ? '–' : dec(x.pos, 1)]) };
  diag.queriesSnapshot = dayKey(qe); diag.queries = byQ.length;
  const tab = makeTab(F, { n: 'SEO organic', d: `Search visibility and organic leads. Compares the latest ${W} days with the ${W} before; Search Console data ends ${dayKey(gEnd) || 'n/a'}.`, k, t: table });
  return { tab, F, diag, summary: { clicks: [cur.clicks, prev.clicks], orgLeads: [ol.cur.length, ol.prev.length] } };
}

// ------------------------------------------------------------------ technical
export function buildTech(data, ctx) {
  const { today } = ctx, F = new Findings('tec'), diag = {};
  const runs = rowsOf(data, 'audit_runs').map(r => ({ ...r, d: dayOf(r.startedAt) })).filter(r => r.d != null).sort((a, b) => b.d - a.d || String(b.startedAt).localeCompare(String(a.startedAt)));
  const latest = runs[0], earliest = runs[runs.length - 1];
  const audits = latest ? rowsOf(data, 'page_audits').filter(r => r.runId === latest.runId) : [];
  const unreachable = audits.filter(r => r.reachable === false || String(r.reachable).toLowerCase() === 'false');
  const pages = new Map(rowsOf(data, 'pages').map(p => [p.path, p]));
  const open = rowsOf(data, 'issues').filter(i => norm(i.status) === 'open');
  const live = latest ? open.filter(i => (dayOf(i.lastSeen) ?? -1) >= latest.d) : open; // still present in the latest crawl
  const sev = s => norm(s);
  // "Page not reachable" is mostly the crawler getting no answer (HTTP 0 / empty), which can be the server blocking the crawler rather than a broken page.
  // Real broken pages (404, 410, 5xx) are separated so they are not buried.
  const noAnswer = i => i.type === 'Page not reachable' && /returns 0\b|empty response/i.test(String(i.evidence || ''));
  const typeLabel = i => { if (noAnswer(i)) return 'Page gave the crawler no response'; const m = i.type === 'Page not reachable' && /returns (\d{3})/.exec(String(i.evidence || '')); return m ? `Page not reachable (HTTP ${m[1]})` : i.type; };
  const crit = live.filter(i => sev(i.severity) === 'critical' && !noAnswer(i)), warn = live.filter(i => sev(i.severity) === 'warning');
  const soft = live.filter(noAnswer);
  diag.openIssuesTotal = open.length; diag.openIssuesInLatestCrawl = live.length; diag.crawlRun = latest?.runId;
  const issueRow = i => [esc(i.path), esc(i.type), esc(i.severity), esc(i.owner || '–'), dayKey(dayOf(i.firstSeen)), esc(String(i.fix || '').slice(0, 140))];
  const issueCols = ['Page', 'Issue', 'Severity', 'Owner', 'First seen', 'How to fix'];
  const p1 = crit.filter(i => pages.get(i.path)?.priority === 1);

  // uptime
  const up = rowsOf(data, 'uptime_daily').map(r => ({ d: dayOf(r.date), u: num(r.uptimePct), ms: num(r.avgResponseMs) })).filter(r => r.d != null && r.d <= today && today - r.d < 30);
  const upAvg = up.length ? up.reduce((t, r) => t + (r.u ?? 100), 0) / up.length : null;
  const msVals = up.map(r => r.ms).filter(v => v != null), msAvg = msVals.length ? msVals.reduce((a, b) => a + b, 0) / msVals.length : null;
  const downDays = up.filter(r => r.u != null && r.u < 99.5);

  // core web vitals: latest reading per page+device, phone first
  const cwvAll = lastBy(rowsOf(data, 'cwv_field'), r => `${r.path}|${r.formFactor}`, r => dayOf(r.fetchedAt));
  const cwv = cwvAll.filter(r => norm(r.formFactor) === 'phone');
  const failing = cwv.filter(r => (num(r.lcpSeconds) ?? 0) > CFG.lcpGood || (num(r.inpMs) ?? 0) > CFG.inpGood || (num(r.cls) ?? 0) > CFG.clsGood);

  const k = [
    ['Pages crawled', int(latest?.pagesCrawled ?? audits.length), latest && earliest && latest !== earliest ? `from ${int(earliest.pagesCrawled)} first crawl` : '', 1],
    ['Pages not reachable', int(unreachable.length), soft.length ? `${int(soft.length)} no response` : '', unreachable.length === 0 ? 1 : 0],
    ['Critical issues (excl. no-response)', int(crit.length), '', crit.length === 0 ? 1 : 0],
    ['Open issues', int(live.length), `${int(warn.length)} warnings`, live.length === 0 ? 1 : 0],
    ['Uptime (30d)', upAvg == null ? '–' : `${dec(upAvg, 2)}%`, msAvg == null ? '' : `${Math.round(msAvg)} ms avg`, upAvg == null || upAvg >= 99.5 ? 1 : 0],
    ['Phone pages failing Core Web Vitals', int(failing.length), cwv.length ? `of ${cwv.length} measured` : '', failing.length === 0 ? 1 : 0],
  ];
  if (latest && today - latest.d > 14) F.wrong('stalecrawl', `The last site crawl was ${today - latest.d} days ago`, 6);
  if (crit.length) {
    const lst = { t: 'Critical SEO issues', why: 'These stop pages being found or indexed. Fix before anything else. Priority-1 pages are listed first.', c: issueCols, r: [...crit].sort((a, b) => (pages.get(a.path)?.priority ?? 9) - (pages.get(b.path)?.priority ?? 9)).map(issueRow) };
    F.wrong('crit', `${pl(crit.length, 'critical issue')} open${p1.length ? `, ${p1.length} on priority-1 pages` : ''}`, sCount(crit.length, 6) + (p1.length ? 2 : 0), lst);
  }
  // next: fix by issue type, weighted by severity
  const W = { critical: 3, warning: 1.5, notice: 0.5 };
  const byType = [...groupBy(live, typeLabel).entries()].map(([t, a]) => ({ t, a, score: a.reduce((s, i) => s + (noAnswer(i) ? 0.3 : W[sev(i.severity)] ?? 1), 0), owner: [...new Set(a.map(i => i.owner).filter(Boolean))].join('/') })).sort((x, y) => y.score - x.score);
  for (const g of byType.slice(0, 3)) F.next('fix_' + norm(g.t).replace(/ /g, '_').slice(0, 30), `Fix "${esc(g.t)}" on ${int(g.a.length)} pages${g.owner ? ` (${esc(g.owner)})` : ''}`, sCount(g.score, 4) + (sev(g.a[0].severity) === 'critical' ? 1 : 0), { t: `Issue: ${g.t}`, why: String(g.a[0].fix || 'Fix each page listed.'), c: issueCols, r: g.a.map(issueRow) });
  if (soft.length) { const lst = { t: 'Pages that gave the crawler no response', why: 'The crawler got nothing back (HTTP 0 or empty). If these pages load in a browser, the server may be blocking the crawler or rate-limiting it: whitelist the crawler. If they do not load, they are broken.', c: ['Page', 'Issue', 'Owner', 'First seen'], r: soft.map(i => [esc(i.path), esc(typeLabel(i)), esc(i.owner || '–'), dayKey(dayOf(i.firstSeen))]) }; F.wrong('noanswer', `${pl(soft.length, 'page')} gave the crawler no response: confirm they load, or whitelist the crawler`, sCount(soft.length, 4), lst); F.next('noanswer', `Open ${pl(soft.length, 'page')} that the crawler could not reach and check they load (or whitelist the crawler)`, sCount(soft.length, 4), lst); }
  const newer = latest ? live.filter(i => (dayOf(i.firstSeen) ?? -1) >= latest.d) : [];
  if (newer.length >= 10) F.wrong('newissues', `${int(newer.length)} new issues appeared in the latest crawl`, 5, { t: 'New issues in the latest crawl', why: 'First seen in the most recent crawl. Check what changed on the site.', c: issueCols, r: newer.map(issueRow) });
  const resolved = rowsOf(data, 'issues').filter(i => norm(i.status) === 'resolved' && (dayOf(i.resolvedAt) ?? -99) >= today - 14);
  if (resolved.length) F.right('resolved', `${int(resolved.length)} issues fixed in the last 14 days`, 4 + Math.min(3, Math.log10(resolved.length + 1) * 2));
  if (upAvg != null && up.length >= 5) { if (downDays.length) F.wrong('downtime', `Site was below 99.5% uptime on ${downDays.length} of the last ${up.length} days`, 7, { t: 'Days with downtime', why: 'Check the server and hosting logs for these dates.', c: ['Date', 'Uptime %'], r: downDays.map(r => [dayKey(r.d), dec(r.u, 2)]) }); else F.right('uptime', `Site uptime ${dec(upAvg, 2)}% over ${up.length} days`, 4); }
  if (msAvg != null && msAvg > 1500) F.wrong('slowresp', `Server response is slow: ${Math.round(msAvg)} ms on average`, 5);
  if (failing.length) F.next('cwv', `Speed up ${int(failing.length)} pages that fail Core Web Vitals on phones`, sCount(failing.length, 5), { t: 'Pages failing Core Web Vitals (phone)', why: `Good is LCP ≤ ${CFG.lcpGood}s, INP ≤ ${CFG.inpGood}ms, CLS ≤ ${CFG.clsGood}.`, c: ['Page', 'LCP (s)', 'INP (ms)', 'CLS'], r: failing.map(r => [esc(r.path), dec(num(r.lcpSeconds), 1), int(num(r.inpMs)), dec(num(r.cls), 2)]) });
  else if (cwv.length >= 3) F.right('cwvok', `All ${cwv.length} measured pages pass Core Web Vitals on phones`, 4);

  const t = { title: 'Open issues by type', c: ['Issue', 'Pages', 'Critical', 'Warning', 'Notice', 'Owner'], r: byType.slice(0, 15).map(g => [esc(g.t), int(g.a.length), int(g.a.filter(i => sev(i.severity) === 'critical').length), int(g.a.filter(i => sev(i.severity) === 'warning').length), int(g.a.filter(i => sev(i.severity) === 'notice').length), esc(g.owner || '–')]) };
  return { tab: makeTab(F, { n: 'SEO technical and on-site', d: `Crawl health${latest ? ` (run ${latest.runId})` : ''}, issues, uptime and page speed.`, k, t }), F, diag, summary: { critical: crit.length } };
}
