// Assembles every tab, the Command Center rankings and the record lists from the three data sources.
import { DAY, dayKey, dayOf, num, norm, esc, int, inr, pct, delta, ratio, rowsOf } from '../util.js';
import { CFG, periodText } from '../config.js';
import { Findings, makeTab, rankAcross } from './findings.js';
import { buildLeads, buildProspects, buildEvents } from './crm.js';
import { buildSeo, buildTech } from './seo.js';
import { buildPaid } from './paid.js';
import { buildSocial, buildEmail } from './social.js';
import { buildWeb } from './web.js';

export const ORDER = ['cmd', 'out', 'eml', 'ads', 'led', 'web', 'soc', 'seo', 'tec', 'off', 'evt', 'mkt', 'lib', 'con'];
const NAMES = { out: 'Outreach / ABM', eml: 'Email marketing', ads: 'Google Ads and paid', led: 'Lead handling', web: 'Website enquiries', soc: 'Social media', seo: 'SEO organic', tec: 'SEO technical', evt: 'Events' };

/** exchangeRates rows look like {key:"USD|latest", rate:92.5}. Prefer "latest"; else the newest dated rate. */
export function fxFrom(crm) {
  const fx = {}, dated = {};
  for (const r of rowsOf(crm, 'exchangeRates')) {
    const [cur, when] = String(r.key ?? '').split('|'); const rate = num(r.rate);
    if (!cur || !(rate > 0)) continue;
    if (when === 'latest') fx[cur.toUpperCase()] = rate;
    else { const d = when || ''; if (!dated[cur] || d > dated[cur].d) dated[cur] = { d, rate }; }
  }
  for (const [c, v] of Object.entries(dated)) fx[c.toUpperCase()] ??= v.rate;
  return fx;
}

const unavailable = (n, why) => ({ n, d: why, st: 'w', k: [['Data source', 'Unavailable', '', 0]], t: { title: '', c: [], r: [] }, r: [], w: [[esc(why), null]], a: [] });
const notConnected = (n, d, need) => ({ n, d, st: 'g', k: [['Status', 'Not connected', '', 0]], t: { title: 'What to connect', c: ['Need', 'Suggested source'], r: need }, r: [], w: [['No data source is connected for this section yet.', null]], a: [] });

/**
 * range (optional): { days, end, isDefault }. days = length of the period, end = last day (UTC day number, never after today).
 * The windowed rules read CFG.win / CFG.seoWin, so they are set for this one synchronous call and always restored.
 * The default view (30 days to today) changes nothing.
 */
export function buildAll(sources, opts = {}) {
  const { range = null, now = new Date() } = opts, today = Math.floor(now.getTime() / DAY);
  if (!range || range.isDefault) return buildCore(sources, { ...opts, end: today });
  const end = Math.min(Number.isFinite(range.end) ? range.end : today, today), days = Math.max(1, Math.min(731, Math.floor(range.days) || CFG.win));
  const saved = { win: CFG.win, seoWin: CFG.seoWin, rangeText: CFG.rangeText };
  CFG.win = days; CFG.seoWin = days; CFG.rangeText = end < today ? `${dayKey(end - days + 1)} to ${dayKey(end)}` : '';
  try { return buildCore(sources, { ...opts, end }); }
  finally { Object.assign(CFG, saved); }
}

function buildCore({ crm, seo, soc, web }, { now = new Date(), sourceStatus = {}, end: endDay } = {}) {
  const today = Math.floor(now.getTime() / DAY);
  const diag = { errors: [] };
  const run = (name, fn) => { try { return fn(); } catch (e) { diag.errors.push(`${name}: ${e.message}`); return null; } };
  const fx = fxFrom(crm); diag.fx = Object.keys(fx);
  const ctx = { today, end: endDay ?? today, fx, leads: [], crm: null, crmEmails: rowsOf(crm, 'brevoEmails') };
  const tabs = {}, lists = {}, all = [];
  const take = (res, id) => { if (!res) return; tabs[id] = res.tab; Object.assign(lists, res.F.lists); all.push(...res.F.items); Object.assign(diag, res.diag || {}); };

  const L = crm ? run('leads', () => buildLeads(crm, ctx)) : null;
  if (L) { ctx.leads = L.leads; ctx.crm = { paidLeads30: L.summary.paidLeads30, paidQual30: L.summary.paidQual30 }; take(L, 'led'); }
  const P = crm ? run('prospects', () => buildProspects(crm, ctx)) : null; take(P, 'out');
  const E = crm ? run('events', () => buildEvents(crm, ctx, P?.byEv)) : null; take(E, 'evt');
  const S = seo ? run('seo', () => buildSeo(seo, ctx)) : null; take(S, 'seo');
  const T = seo ? run('tech', () => buildTech(seo, ctx)) : null; take(T, 'tec');
  const A = seo ? run('paid', () => buildPaid(seo, ctx)) : null; take(A, 'ads');
  const SO = soc ? run('social', () => buildSocial(soc, ctx)) : null; take(SO, 'soc');
  const EM = soc ? run('email', () => buildEmail(soc, ctx)) : null; take(EM, 'eml');
  const WE = web ? run('web', () => buildWeb(web, ctx)) : null; take(WE, 'web');

  // dependent tabs when a source or a rule block failed
  if (!web) tabs.web = notConnected('Website enquiries', 'Enquiries from the public website form.', [['Website enquiries', 'Set WEB_URL and WEB_KEY in the server settings']]);
  const need = { web: 'Website enquiries', led: 'CRM', out: 'CRM', evt: 'CRM', seo: 'SEO', tec: 'SEO', ads: 'SEO', soc: 'Socials', eml: 'Socials' };
  for (const id of Object.keys(need)) if (!tabs[id]) tabs[id] = unavailable(NAMES[id], `${need[id]} data could not be loaded or processed${diag.errors.length ? ' (see diagnostics)' : ''}.`);

  // ---- Command Center ----
  const F = new Findings('cmd');
  for (const [id, s] of Object.entries(sourceStatus)) {
    const label = { crm: 'Lead Desk CRM', seo: 'SEO dashboard', soc: 'Socials dashboard', web: 'Website enquiries' }[id] || id;
    if (s.stale) F.wrong('stale_' + id, `${label} could not be refreshed. Showing data from ${s.ageH} hours ago`, 8);
    else if (s.ok === false) F.wrong('down_' + id, `${label} is unreachable and no earlier copy exists`, 9);
  }
  all.push(...F.items);
  const ls = L?.summary, spend = A?.summary?.spendNow;
  const paidCPQL = ls && spend > 0 && ls.paidQual30 >= 5 ? spend / ls.paidQual30 : null; // under 5 qualified leads the ratio is not meaningful
  const dash = ['–', '', 1];
  const k = [
    [`Leads (${periodText()})`, ...(ls ? [int(ls.leads[0]), ...delta(ls.leads[0], ls.leads[1], { minBase: CFG.minBase })] : dash)],
    ['Qualified leads (A or B)', ...(ls ? [int(ls.qualified[0]), ...delta(ls.qualified[0], ls.qualified[1], { minBase: CFG.minBase })] : dash)],
    ['Paid cost per qualified lead', paidCPQL == null ? '–' : inr(paidCPQL), ls ? `${int(ls.paidQual30)} qualified of ${int(ls.paidLeads30)} paid leads${spend != null ? ' · ' + inr(spend) + ' spend' : ''}` : '', 1],
    ['Quotes sent', ...(ls ? [int(ls.quotes[0]), ...delta(ls.quotes[0], ls.quotes[1], { minBase: CFG.minBase })] : dash)],
    ['Quote to order (12 mo)', ...(ls && ls.q2o[0] != null ? [pct(ls.q2o[0], 1), ...(ls.q2o[1] != null ? delta(ls.q2o[0], ls.q2o[1], { points: true }) : ['', 1])] : dash)],
    ['Open quotes (pipeline)', ...(ls ? [inr(ls.openVal), `${int(ls.openN)} quotes`, 1] : dash)],
  ];
  const chRows = ls ? ['Organic', 'Paid', 'Outreach / ABM', 'Email', 'Events', 'Other', 'Unknown'].map(c => { const m = ls.byMedium[c] ?? { leads: 0, qual: 0, revWon: 0 }; return [c, int(m.leads), int(m.qual), c === 'Paid' && spend != null ? inr(spend) : '–', inr(m.revWon)]; }) : [];
  const t = { title: `Channel contribution (leads and qualified: ${periodText()}; revenue won: last 12 months)`, c: ['Channel', 'Leads', 'Qualified', 'Spend', 'Revenue won'], r: chRows };
  const label = it => `${it.text} <i>(${NAMES[it.tab] ?? 'Marketing Terminal'})</i>`;
  const cmd = makeTab(F, { n: 'Marketing Terminal', d: 'Everything at a glance: results, problems and the next best actions, ranked across all areas.', k, t });
  // Revenue-linked areas outrank housekeeping when scores tie. The weights only affect ORDER on this page; each item keeps its own score.
  const AREA_WEIGHT = { cmd: 1.1, led: 1, web: 0.95, ads: 0.95, eml: 0.9, out: 0.85, seo: 0.85, tec: 0.8, soc: 0.75, evt: 0.7 };
  cmd.r = rankAcross(all, 'right', 3, 2, AREA_WEIGHT).map(i => [label(i), i.key]);
  cmd.w = rankAcross(all, 'wrong', 3, 2, AREA_WEIGHT).map(i => [label(i), i.key]);
  cmd.a = rankAcross(all, 'next', 5, 2, AREA_WEIGHT).map(i => [i.text, i.score, i.key, i.tab]);
  const worst = Math.max(0, ...all.filter(i => i.kind === 'wrong').map(i => i.score));
  cmd.st = worst >= 8 ? 'b' : worst >= 6 ? 'w' : 'g';
  tabs.cmd = cmd;

  tabs.off = notConnected('SEO off-site', 'Backlinks, mentions and listings.', [['Backlinks gained and lost', 'A backlink tool (Ahrefs, Semrush or Moz) via API or CSV'], ['Brand mentions', 'Mention-tracking tool']]);
  tabs.mkt = notConnected('Market intelligence', 'Buyers and projects found in trade data.', [['Buyers and shipments', 'Volza'], ['Project signals', 'Palladium']]);
  tabs.lib = { n: 'Library', d: 'Books, best emails and brand rules used to write recommendations.', st: 'g', custom: 1, k: [], r: [], w: [], a: [], t: { title: '', c: [], r: [] } };
  const srcRows = Object.entries({ crm: ['Lead Desk CRM', 'leaddesk.tritorc.com'], seo: ['SEO dashboard', 'seodashboard.tritorc.com'], soc: ['Socials dashboard', 'social.tritorc.com'], web: ['Website enquiries', 'website lead API'] }).map(([id, [n, host]]) => {
    const s = sourceStatus[id] || {}; const st = s.stale ? 'Stale' : s.ok ? 'Connected' : 'Not connected';
    return [esc(n), esc(host), `${int(s.rows ?? 0)} records`, esc(s.at ? new Date(s.at).toISOString().replace('T', ' ').slice(0, 16) + ' UTC' : '–'), `<span class="tag ${s.ok && !s.stale ? '' : 'warn'}">${st}</span>`];
  });
  tabs.con = { n: 'Connectors', d: 'Live status of each data source.', st: 'g', custom: 1, k: [], r: [], w: [], a: [], t: { title: 'Data sources', c: ['Source', 'Host', 'Records', 'Last refreshed', 'Status'], r: srcRows } };

  const listCounts = Object.fromEntries(Object.entries(lists).map(([k2, v]) => [k2, v.n]));
  return { generatedAt: now.toISOString(), today, order: ORDER, tabs, lists, listCounts, sources: sourceStatus, diag };
}
