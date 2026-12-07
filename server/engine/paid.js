// Paid ads engine. Rows come from the SEO backend's paid_rows (Google, Meta, LinkedIn). Mixed currencies are converted to INR.
import { CFG, periodText } from '../config.js';
import { Findings, makeTab } from './findings.js';
import { dayOf, dayKey, num, n0, norm, esc, int, inr, pct, dec, delta, pchg, ratio, sValue, sCount, inWin, split, groupBy, rowsOf, sum } from '../util.js';

const PLAT = { google: 'Google Ads', meta: 'Meta', facebook: 'Meta', instagram: 'Meta', linkedin: 'LinkedIn' };

export function parsePaid(r, fx) {
  const cur = String(r.currency ?? 'INR').trim().toUpperCase() || 'INR';
  const k = cur === 'INR' ? 1 : fx?.[cur] ?? null;
  const spend = num(r.spend);
  const lf = n0(r.lead_form_submissions), cv = n0(r.conversions);
  return {
    raw: r, day: dayOf(r.date), platform: PLAT[norm(r.platform)] || (String(r.platform || 'Other')), campaign: String(r.campaign ?? '(unnamed)').trim() || '(unnamed)',
    spend: spend != null && k != null ? spend * k : null, unconverted: spend != null && spend > 0 && k == null, currency: cur,
    clicks: n0(r.clicks), impr: n0(r.impressions), conv: Math.max(cv, lf), // lead-form platforms report leads separately; never add both
    cid: r.cid, key: [r.platform, r.cid, r.date].join('|'), fetched: dayOf(r.fetchedAt) ?? 0,
  };
}

export function buildPaid(data, ctx) {
  const { today, fx } = ctx, E = ctx.end ?? today, F = new Findings('ads'), diag = {}, W = CFG.win;
  // de-duplicate on platform+campaign id+date, latest fetch wins
  const m = new Map(); for (const r of rowsOf(data, 'paid_rows')) { const p = parsePaid(r, fx); const o = m.get(p.key); if (!o || p.fetched >= o.fetched) m.set(p.key, p); }
  const all = [...m.values()].filter(p => p.day != null && p.day <= E);
  diag.paidRows = all.length; diag.paidUnconverted = all.filter(p => p.unconverted).length;
  const end = all.length ? Math.max(...all.map(p => p.day)) : null;
  const { cur, prev } = end == null ? { cur: [], prev: [] } : split(all, p => p.day, end, W);
  const agg = rows => { const spend = sum(rows, 'spend'), clicks = sum(rows, 'clicks'), impr = sum(rows, 'impr'), conv = sum(rows, 'conv'); return { spend, clicks, impr, conv, ctr: ratio(clicks, impr), cpc: ratio(spend, clicks), cpa: ratio(spend, conv) }; };
  const a = agg(cur), b = agg(prev);
  const paidLeads = ctx.crm?.paidLeads30 ?? null, paidQual = ctx.crm?.paidQual30 ?? null;
  const cpl = paidLeads ? ratio(a.spend, paidLeads) : null;

  const k = [
    [`Spend (${W}d)`, inr(a.spend), ...delta(a.spend, b.spend, { higherIsBetter: false, minBase: 1000 })],
    ['Clicks', int(a.clicks), ...delta(a.clicks, b.clicks, { minBase: CFG.minBase })],
    ['Cost per click', a.cpc == null ? '–' : inr(a.cpc), ...delta(a.cpc, b.cpc, { higherIsBetter: false, minBase: 1 })],
    ['Conversions (platform)', int(a.conv), ...delta(a.conv, b.conv, { minBase: CFG.minBase })],
    ['Cost per conversion', a.cpa == null ? '–' : inr(a.cpa), ...delta(a.cpa, b.cpa, { higherIsBetter: false, minBase: 1 })],
    ['Cost per paid lead (CRM)', cpl == null ? '–' : inr(cpl), paidLeads != null ? `${int(paidLeads)} paid leads` : '', 1],
  ];

  if (end != null && today - end > 3) F.wrong('stale', `Paid data is ${today - end} days old: check the ad account sync`, 6);
  // wasted spend by campaign
  const byC = [...groupBy(cur, p => p.platform + '|' + p.campaign).entries()].map(([k2, rows]) => ({ platform: rows[0].platform, name: rows[0].campaign, ...agg(rows) }));
  const waste = byC.filter(c => c.spend >= CFG.wasteMinSpendINR && c.conv === 0).sort((x, y) => y.spend - x.spend);
  if (waste.length) {
    const w = sum(waste, 'spend'), lst = { t: `Campaigns that spent money and got no conversions (${W}d)`, why: 'Spend of ₹5,000 or more with zero conversions. Pause, fix targeting or fix conversion tracking.', c: ['Platform', 'Campaign', 'Spend', 'Clicks', 'Conversions'], r: waste.map(c => [esc(c.platform), esc(c.name), inr(c.spend), int(c.clicks), 0]) };
    F.wrong('waste', `${inr(w)} spent in ${waste.length} campaign${waste.length > 1 ? 's' : ''} with zero conversions`, Math.max(sValue(w), 5), lst);
    F.next('waste', `Pause or fix the ${waste.length} campaigns that spent ${inr(w)} and converted nothing`, Math.max(sValue(w) + 1, 6), lst);
  }
  if (b.cpc != null && a.cpc != null && b.clicks >= 50) { const ch = pchg(a.cpc, b.cpc, 1); if (ch != null && ch >= CFG.cpcWorsenPct) F.wrong('cpc', `Cost per click up ${(ch * 100).toFixed(0)}% (${inr(b.cpc)} → ${inr(a.cpc)})`, 5 + Math.min(3, ch * 4)); else if (ch != null && ch <= -CFG.cpcWorsenPct) F.right('cpc', `Cost per click down ${Math.abs(ch * 100).toFixed(0)}% (${inr(b.cpc)} → ${inr(a.cpc)})`, 5); }
  if (b.conv >= CFG.minBase) { const ch = pchg(a.conv, b.conv, CFG.minBase); if (ch != null && ch <= -0.2) F.wrong('convdrop', `Paid conversions down ${Math.abs(ch * 100).toFixed(0)}% (${int(a.conv)} vs ${int(b.conv)})`, 6); else if (ch != null && ch >= 0.15) F.right('convup', `Paid conversions up ${(ch * 100).toFixed(0)}% (${int(a.conv)} vs ${int(b.conv)})`, 5); }
  const good = byC.filter(c => c.conv >= 3 && c.cpa != null).sort((x, y) => x.cpa - y.cpa)[0];
  if (good && a.cpa != null && good.cpa < a.cpa * 0.7) F.right('bestcamp', `${esc(good.name.slice(0, 50))} is your cheapest converter: ${inr(good.cpa)} per conversion vs ${inr(a.cpa)} average`, 5, { t: 'Campaigns ranked by cost per conversion', why: 'Lowest cost first. Consider moving budget towards the top ones.', c: ['Platform', 'Campaign', 'Spend', 'Conversions', 'Cost per conversion'], r: byC.filter(c => c.conv >= 3).sort((x, y) => x.cpa - y.cpa).map(c => [esc(c.platform), esc(c.name), inr(c.spend), int(c.conv), inr(c.cpa)]) });
  if (paidLeads != null && paidLeads >= 10 && a.spend > 0) { const q = paidQual / paidLeads; if (q < 0.15) F.wrong('paidqual', `Only ${pct(q, 0)} of paid leads are qualified A/B in the CRM (${int(paidQual)} of ${int(paidLeads)})`, 6); else if (q >= 0.35) F.right('paidqual', `${pct(q, 0)} of paid leads are qualified A/B in the CRM`, 5); }
  if (diag.paidUnconverted) F.wrong('fx', `${diag.paidUnconverted} ad rows use a currency with no exchange rate and are left out of spend`, 3);

  const byP = [...groupBy(cur, p => p.platform).entries()].map(([name, rows]) => ({ name, ...agg(rows) })).sort((x, y) => y.spend - x.spend);
  const t = { title: `By platform (${periodText()}, in INR)`, c: ['Platform', 'Spend', 'Clicks', 'CTR', 'Conversions', 'Cost per conversion'], r: byP.map(p => [esc(p.name), inr(p.spend), int(p.clicks), p.ctr == null ? '–' : pct(p.ctr, 2), int(p.conv), p.cpa == null ? '–' : inr(p.cpa)]) };
  return { tab: makeTab(F, { n: 'Google Ads and paid', d: `Google, Meta and LinkedIn ads in rupees (AED etc. converted). Latest data ${dayKey(end) || 'n/a'}.`, k, t }), F, diag, summary: { spend: [a.spend, b.spend], spendNow: a.spend } };
}
