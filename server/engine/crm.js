// CRM engine: leads (Lead handling), prospects (Outreach / ABM), events. Pure functions, no I/O.
import { CFG, periodText } from '../config.js';
import { Findings, makeTab } from './findings.js';
import { dayOf, dayKey, num, n0, norm, truthy, esc, int, pl, inr, pct, dec, delta, pchg, median, ratio, sValue, sCount, inWin, split, groupBy, rowsOf, sum } from '../util.js';

const CLOSED = new Set(['order won', 'order lost', 'rejected', 'unqualified', 'no requirement', 'no response', 'existing customer']);
const PENDING = new Set(['feedback pending', '']);
export const channelOf = r => {
  const m = norm(r['Source Medium']);
  if (!m) return 'Unknown';
  if (m === 'organic') return 'Organic';
  if (m === 'paid' || m.includes('ads')) return 'Paid';
  if (m.includes('cold') || m.includes('data mining')) return 'Outreach / ABM';
  if (m.includes('email')) return 'Email';
  if (m.includes('webinar') || m.includes('event') || m.includes('exhibition')) return 'Events';
  return 'Other';
};
const rateOf = (cur, fx) => { const c = String(cur ?? '').trim().toUpperCase(); return !c || c === 'INR' ? 1 : fx?.[c] ?? null; };

/** Normalise one raw lead row. Returns derived fields; never throws. */
export function parseLead(r, fx) {
  const day = dayOf(r.Date);
  const disp = norm(r.Disposition);
  const qSent = dayOf(r['Quotation Sent Date']);
  let q = num(r['Quote Value INR']);
  if (!(q > 0)) { const v = num(r['Quotation Value']), k = rateOf(r['Currency 1'], fx); q = v > 0 && k ? v * k : null; }
  let rev = num(r['Revenue INR']);
  if (!(rev > 0)) { const v = num(r['Revenue Generated']), k = rateOf(r['Currency 2'], fx); rev = v > 0 && k ? v * k : null; }
  const hasQuote = qSent != null || !!String(r['Quotation No'] ?? '').trim() || q > 0 || disp === 'quotation sent';
  return {
    raw: r, id: r['Lead No'] || r['ERP/CRM Ref No'] || r.id, company: r['Company Name'] || '', day, disp,
    medium: channelOf(r), source: r.Source || '', grade: norm(r['ABC Lead Qualification']), type: norm(r['Lead Type']),
    sp: String(r.Salesperson ?? '').trim(), qSent, q: q > 0 ? q : null, rev: rev > 0 ? rev : null, hasQuote,
    book: dayOf(r['Booking Date']) ?? dayOf(r['Conversion Date']), upd: dayOf(r._at),
    lostWhy: String(r['Lost Disposition After Quotation'] ?? '').trim(), won: disp === 'order won', lost: disp === 'order lost',
    open: !CLOSED.has(disp), country: String(r.Country ?? '').trim(),
  };
}

/** De-duplicate by id (last one wins) so a double-synced row is never counted twice. */
export function dedupe(rows, idf) {
  const m = new Map(); let i = 0;
  for (const r of rows) { const k = idf(r) ?? `__${i++}`; m.set(k, r); }
  return [...m.values()];
}

export function buildLeads(data, ctx) {
  const { today, fx } = ctx, end = ctx.end ?? today, F = new Findings('led'), diag = {};
  const raw = dedupe(rowsOf(data, 'leads'), r => r.id ?? r['Lead No']);
  const L = raw.map(r => parseLead(r, fx));
  diag.leads = L.length; diag.leadsBadDate = L.filter(l => l.day == null).length;
  diag.leadsFutureDated = L.filter(l => l.day != null && l.day > today + 1).length;
  const valid = L.filter(l => l.day != null && l.day <= today + 1);
  const W = CFG.win;
  const row = l => [esc(l.id), esc(l.company || '–'), esc(l.source || l.medium), dayKey(l.day), today - l.day, esc(l.sp || 'Unassigned'), esc(l.raw['Lead Type'] || '–')];
  const cols = ['Lead No', 'Company', 'Source', 'Received', 'Days waiting', 'Salesperson', 'Lead type'];

  // ---- KPIs ----
  const { cur: c30, prev: p30 } = split(valid, l => l.day, end, W);
  const qual = a => a.filter(l => CFG.qualGrades.includes(l.grade));
  const quotesIn = (end) => valid.filter(l => l.qSent != null && inWin(l.qSent, end, W));
  const q30 = quotesIn(end), qp30 = quotesIn(end - W);
  // quote -> order: cohort of quotes by sent date (fallback: lead date) over 12 months, vs the 12 months before
  const cohortDay = l => l.qSent ?? l.day;
  const cohort = (end) => valid.filter(l => l.hasQuote && inWin(cohortDay(l), end, CFG.q2oWindowDays));
  const co = cohort(today), cop = cohort(today - CFG.q2oWindowDays);
  const q2o = ratio(co.filter(l => l.won).length, co.length), q2op = ratio(cop.filter(l => l.won).length, cop.length);
  const openQ = valid.filter(l => l.disp === 'quotation sent' && today - cohortDay(l) <= CFG.openQuoteMaxDays);
  const openVal = sum(openQ, l => l.q), unpriced = openQ.filter(l => !l.q).length;
  const wonWin = valid.filter(l => l.won && l.book != null && inWin(l.book, end, W)), wonPrev = valid.filter(l => l.won && l.book != null && inWin(l.book, end - W, W));
  const revWin = sum(wonWin, l => l.rev), revPrev = sum(wonPrev, l => l.rev);

  const k = [
    [`Leads (${periodText()})`, int(c30.length), ...delta(c30.length, p30.length, { minBase: CFG.minBase })],
    ['Qualified (A or B)', int(qual(c30).length), ...delta(qual(c30).length, qual(p30).length, { minBase: CFG.minBase })],
    ['Quotes sent', int(q30.length), ...delta(q30.length, qp30.length, { minBase: CFG.minBase })],
    ['Quote to order (12 mo)', q2o == null ? '–' : pct(q2o, 1), ...(q2o != null && q2op != null ? delta(q2o, q2op, { points: true }) : ['', 1])],
    [`Open quotes (≤${CFG.openQuoteMaxDays}d)`, inr(openVal), `${int(openQ.length)} quotes`, 1],
    [`Orders won (${W}d)`, int(wonWin.length), inr(revWin) + (revPrev ? ' · ' + delta(revWin, revPrev)[0] : ''), revWin >= revPrev ? 1 : 0],
  ];

  // ---- going wrong / next ----
  const pend = valid.filter(l => PENDING.has(l.disp) && l.open);
  const waiting = pend.filter(l => today - l.day >= CFG.respondAfterDays && today - l.day <= 30).sort((a, b) => a.day - b.day);
  const stalePend = pend.filter(l => today - l.day > 30 && today - l.day <= CFG.staleLeadMaxDays);
  if (waiting.length) {
    const lst = { t: `Leads waiting ${CFG.respondAfterDays}–30 days with no outcome recorded`, why: 'Still at Feedback Pending or blank. Record a first response or close them today. Oldest first.', c: cols, r: waiting.map(row) };
    F.wrong('noresp', `${pl(waiting.length, 'lead')} still at "Feedback Pending" after ${CFG.respondAfterDays}+ days`, sCount(waiting.length, 6), lst);
    F.next('noresp', `Log a first response on the ${pl(waiting.length, 'lead')} waiting ${CFG.respondAfterDays}+ days`, sCount(waiting.length, 7), lst);
  }
  if (stalePend.length) F.next('stalepend', `Close or revive ${int(stalePend.length)} leads stuck at Feedback Pending for 31–${CFG.staleLeadMaxDays} days`, sCount(stalePend.length, 3), { t: 'Leads stuck at Feedback Pending 31+ days', why: 'Too old to be fresh enquiries. Either re-contact with a new angle or mark them closed so the pipeline is honest.', c: cols, r: stalePend.sort((a, b) => a.day - b.day).map(row) });

  const staleQ = openQ.filter(l => today - cohortDay(l) >= CFG.staleQuoteMinDays).sort((a, b) => (b.q ?? 0) - (a.q ?? 0));
  if (staleQ.length) {
    const v = sum(staleQ, l => l.q);
    const lst = { t: 'Open quotes with no outcome after 14+ days', why: 'Quotation Sent but not won or lost. Highest value first. Call the customer and record the result.', c: ['Lead No', 'Company', 'Quote value', 'Quote sent', 'Days open', 'Salesperson', 'Lead type'], r: staleQ.map(l => [esc(l.id), esc(l.company || '–'), l.q ? inr(l.q) : 'no value', dayKey(cohortDay(l)), today - cohortDay(l), esc(l.sp || 'Unassigned'), esc(l.raw['Lead Type'] || '–')]) };
    F.wrong('staleq', `${int(staleQ.length)} quotes open ${CFG.staleQuoteMinDays}+ days with no outcome (${inr(v)})`, Math.max(sValue(v), sCount(staleQ.length, 4)), lst);
    F.next('staleq', `Follow up the ${int(staleQ.length)} open quotes older than ${CFG.staleQuoteMinDays} days, worth ${inr(v)}`, Math.max(sValue(v), sCount(staleQ.length, 4)) + 0, lst);
  }
  // 5+ open quotes with identical value, same day and same salesperson are almost certainly bulk / placeholder entries
  const bulk = [...groupBy(openQ.filter(l => l.q && l.qSent != null && l.sp), l => `${l.sp}|${l.qSent}|${Math.round(l.q)}`).values()].filter(g => g.length >= 5).flat();
  if (bulk.length) F.wrong('bulkquotes', `${bulk.length} open quotes look like bulk or placeholder entries (same salesperson, day and value) adding ${inr(sum(bulk, l => l.q))} to the pipeline`, 5, { t: 'Possible bulk or placeholder quotes', why: 'Five or more open quotes with exactly the same value, sent the same day by the same salesperson. If they are real, ignore this. If not, correct the values so the pipeline figure can be trusted.', c: ['Lead No', 'Company', 'Quote value', 'Quote sent', 'Salesperson'], r: bulk.sort((a, b) => b.q - a.q).map(l => [esc(l.id), esc(l.company || '–'), inr(l.q), dayKey(l.qSent), esc(l.sp)]) });
  // (Lead Type "Hot" is the default for most records, so it is not used as a signal.) Contact Established / call-back leads nobody has touched lately:
  const quiet = valid.filter(l => ['contact established', 'call back a'].includes(l.disp) && l.upd != null && today - l.upd >= CFG.hotStalledDays && today - l.day <= CFG.staleLeadMaxDays);
  if (quiet.length) F.next('quiet', `Re-engage ${pl(quiet.length, 'lead')} in "Contact Established" with no CRM update in ${CFG.hotStalledDays}+ days`, sCount(quiet.length, 6), { t: 'Contacted leads gone quiet', why: 'Contact was made but the record has not been updated for two weeks. Log the next step or close it.', c: ['Lead No', 'Company', 'Stage', 'Last updated', 'Days quiet', 'Salesperson'], r: quiet.sort((a, b) => a.upd - b.upd).map(l => [esc(l.id), esc(l.company || '–'), esc(l.raw.Disposition || '–'), dayKey(l.upd), today - l.upd, esc(l.sp || 'Unassigned')]) });
  const unassigned = valid.filter(l => l.open && !l.sp && today - l.day <= CFG.unassignedMaxDays);
  if (unassigned.length) F.next('unassigned', `Assign an owner to ${pl(unassigned.length, 'open lead')} that ${unassigned.length === 1 ? 'has' : 'have'} no salesperson`, sCount(unassigned.length, 6), { t: 'Open leads with no salesperson', why: 'Nobody owns these. Assign today.', c: cols, r: unassigned.map(row) });
  // pipeline concentration: a few large quotes carry most of the value, so they deserve personal attention
  const priced = openQ.filter(l => l.q).sort((a, b) => b.q - a.q), top10 = priced.slice(0, 10), top10v = sum(top10, l => l.q);
  if (priced.length >= 10 && openVal > 0 && top10v / openVal >= 0.5) F.next('topquotes', `Personally chase the 10 largest open quotes: ${inr(top10v)}, ${pct(top10v / openVal, 0)} of the whole pipeline`, Math.max(8, sValue(top10v)), { t: 'Ten largest open quotes', why: 'Most of the open pipeline value sits in a few quotes. Senior attention here pays most.', c: ['Lead No', 'Company', 'Quote value (INR)', 'Original', 'Quote sent', 'Days open', 'Salesperson'], r: top10.map(l => [esc(l.id), esc(l.company || '–'), inr(l.q), esc(`${num(l.raw['Quotation Value']) ?? ''} ${l.raw['Currency 1'] ?? ''}`.trim() || '–'), dayKey(cohortDay(l)), today - cohortDay(l), esc(l.sp || 'Unassigned')]) });

  // quote turnaround (enquiry -> quote), last 90 days of quotes. Negative gaps are data errors: excluded and reported.
  const turn = valid.filter(l => l.qSent != null && inWin(l.qSent, today, 90));
  const gaps = turn.map(l => l.qSent - l.day), badGaps = turn.filter(l => l.qSent < l.day);
  const medGap = median(gaps.filter(g => g >= 0));
  if (medGap != null && gaps.filter(g => g >= 0).length >= CFG.minBase) {
    if (medGap > CFG.slowQuoteDays) F.wrong('slowquote', `Quotes take a median ${dec(medGap, 0)} days from enquiry (target ≤ ${CFG.slowQuoteDays})`, 5 + Math.min(3, medGap - CFG.slowQuoteDays));
    else if (medGap <= CFG.fastQuoteDays) F.right('fastquote', `Quotes go out fast: median ${dec(medGap, 0)} day${medGap === 1 ? '' : 's'} from enquiry`, 5);
  }
  // lost reasons
  const lostQ = valid.filter(l => l.lost && l.lostWhy && inWin(l.day, today, CFG.q2oWindowDays));
  if (lostQ.length >= CFG.minBase) {
    const by = groupBy(lostQ, l => l.lostWhy); const [why, arr] = [...by.entries()].sort((a, b) => b[1].length - a[1].length)[0];
    const sh = arr.length / lostQ.length;
    if (sh >= 0.3) F.wrong('lostwhy', `${pct(sh, 0)} of orders lost in 12 months cite "${esc(why)}"`, 5 + sh * 3, { t: `Orders lost: ${why}`, why: 'The single biggest loss reason. Fix the process behind it.', c: ['Lead No', 'Company', 'Source', 'Received', 'Salesperson'], r: arr.map(l => [esc(l.id), esc(l.company || '–'), esc(l.source || l.medium), dayKey(l.day), esc(l.sp || 'Unassigned')]) });
  }
  // lead volume change
  if (p30.length >= CFG.minBase) {
    const ch = pchg(c30.length, p30.length, CFG.minBase);
    if (ch != null && ch <= -0.15) F.wrong('leaddrop', `Leads down ${Math.abs(ch * 100).toFixed(0)}% (${int(c30.length)} vs ${int(p30.length)} in the previous ${W} days)`, 5 + Math.min(4, Math.abs(ch) * 8));
    else if (ch != null && ch >= 0.10) F.right('leadup', `Leads up ${(ch * 100).toFixed(0)}% (${int(c30.length)} vs ${int(p30.length)} in the previous ${W} days)`, 4 + Math.min(4, ch * 8));
  }
  const qs = c30.length >= 30 && p30.length >= 30 ? [qual(c30).length / c30.length, qual(p30).length / p30.length] : null;
  if (qs && qs[0] - qs[1] >= 0.05) F.right('qualup', `Lead quality improving: ${pct(qs[0], 0)} qualified A/B vs ${pct(qs[1], 0)} before`, 5);
  if (qs && qs[1] - qs[0] >= 0.05) F.wrong('qualdrop', `Lead quality slipping: ${pct(qs[0], 0)} qualified A/B vs ${pct(qs[1], 0)} before`, 5);
  if (wonWin.length) F.right('won', `${pl(wonWin.length, "order")} won in ${W} days worth ${inr(revWin)}${revPrev ? ` (${delta(revWin, revPrev)[0]} vs before)` : ''}`, Math.max(5, sValue(revWin)));

  // source quality over 180d
  const srcRows = valid.filter(l => inWin(l.day, today, CFG.sourceWindowDays));
  const bySrc = [...groupBy(srcRows, l => l.medium).entries()].map(([name, a]) => {
    const quoted = a.filter(l => l.hasQuote), won = a.filter(l => l.won);
    return { name, n: a.length, quote: ratio(quoted.length, a.length), win: ratio(won.length, a.length), rev: sum(won, l => l.rev), wonN: won.length, rows: a };
  }).sort((a, b) => b.n - a.n);
  const zero = bySrc.filter(s => s.n >= CFG.sourceMinLeads && s.wonN === 0 && s.name !== 'Unknown');
  for (const s of zero.slice(0, 2)) F.wrong('src0_' + norm(s.name).replace(/ /g, '_'), `${esc(s.name)} gave ${int(s.n)} leads in ${CFG.sourceWindowDays} days and no orders so far`, 5 + Math.min(3, Math.log10(s.n)), { t: `${s.name} leads, last ${CFG.sourceWindowDays} days`, why: 'No orders yet from this channel. Check lead quality before spending more on it.', c: cols, r: s.rows.sort((a, b) => b.day - a.day).map(row) });
  const best = bySrc.filter(s => s.n >= CFG.sourceMinLeads && s.wonN >= 3).sort((a, b) => b.win - a.win)[0];
  if (best) F.right('bestsrc', `${esc(best.name)} converts best: ${pct(best.win, 1)} of ${int(best.n)} leads became orders (${inr(best.rev)})`, 5 + Math.min(2, best.rev ? Math.log10(best.rev) - 5 : 0));

  // data checks (low score, but they protect every number above)
  // INR value that disagrees with the original amount x the FX stored on the record (>2%) is a real data error worth fixing
  const fxBad = valid.filter(l => { const v = num(l.raw['Quotation Value']), f = num(l.raw['Quote FX Rate']), i = num(l.raw['Quote Value INR']); return v > 0 && f > 0 && i > 0 && Math.abs(v * f - i) / i > 0.02; });
  if (fxBad.length) F.wrong('fxbad', `${fxBad.length} quotes where the rupee value does not match amount × exchange rate`, 4, { t: 'Quote values that do not reconcile', why: 'Original amount × stored FX rate differs from the INR value by more than 2%.', c: ['Lead No', 'Company', 'Original', 'FX rate', 'INR value', 'Expected'], r: fxBad.map(l => { const v = num(l.raw['Quotation Value']), f = num(l.raw['Quote FX Rate']); return [esc(l.id), esc(l.company || '–'), esc(`${v} ${l.raw['Currency 1'] ?? ''}`), f, inr(num(l.raw['Quote Value INR'])), inr(v * f)]; }) });
  const noBook = valid.filter(l => l.won && l.book == null && inWin(l.day, today, 365));
  if (noBook.length) F.wrong('nobook', `${noBook.length} won orders have no booking date, so they are missing from monthly order counts`, 4, { t: 'Won orders with no booking date', why: 'Add the booking or conversion date.', c: ['Lead No', 'Company', 'Received', 'Revenue', 'Salesperson'], r: noBook.map(l => [esc(l.id), esc(l.company || '–'), dayKey(l.day), l.rev ? inr(l.rev) : '–', esc(l.sp || '–')]) });
  if (badGaps.length) F.wrong('negturn', `${badGaps.length} quotes are dated before their enquiry: fix the dates`, 3, { t: 'Quote sent before lead received', why: 'Date mix-up. It distorts quote turnaround.', c: ['Lead No', 'Company', 'Received', 'Quote sent'], r: badGaps.map(l => [esc(l.id), esc(l.company || '–'), dayKey(l.day), dayKey(l.qSent)]) });
  if (unpriced) F.wrong('unpriced', `${unpriced} open quotes have no value, so the pipeline figure is understated`, 3);
  diag.unpricedOpenQuotes = unpriced;

  const table = { title: `Source quality (last ${CFG.sourceWindowDays} days)`, c: ['Source', 'Leads', 'Quote rate', 'Win rate', 'Revenue won'], r: bySrc.map(s => [esc(s.name), int(s.n), s.quote == null ? '–' : pct(s.quote, 0), s.win == null ? '–' : pct(s.win, 1), inr(s.rev)]) };
  const tab = makeTab(F, { n: 'Lead handling', d: `Every enquiry from the Marketing CRM: how fast it is answered, quoted and won. Qualified = grade ${CFG.qualGrades.join('/').toUpperCase()}.`, k, t: table });

  // numbers the Command Center needs
  const byMedium = {};
  for (const l of valid) {
    const m = (byMedium[l.medium] ??= { leads: 0, qual: 0, revWon: 0 });
    if (inWin(l.day, end, W)) { m.leads++; if (CFG.qualGrades.includes(l.grade)) m.qual++; }
    if (l.won && l.rev && l.book != null && inWin(l.book, today, 365)) m.revWon += l.rev;
  }
  const summary = { leads: [c30.length, p30.length], qualified: [qual(c30).length, qual(p30).length], quotes: [q30.length, qp30.length], q2o: [q2o, q2op], openVal, openN: openQ.length, wonN: wonWin.length, revWin, byMedium, paidQual30: qual(c30.filter(l => l.medium === 'Paid')).length, paidLeads30: c30.filter(l => l.medium === 'Paid').length };
  return { tab, F, summary, diag, leads: valid };
}

// ------------------------------------------------------------------ prospects / outreach
function lastTouch(r) {
  let best = dayOf(r._at);
  if (Array.isArray(r.Log)) for (const e of r.Log) { if (e && typeof e === 'object') for (const k of ['at', 'date', 'on', 't', 'time', 'when']) { const d = dayOf(e[k]); if (d != null && (best == null || d > best)) best = d; } }
  return best;
}
export function parseProspect(r) {
  const stage = norm(r.Stage);
  const called = truthy(r.Called), answered = truthy(r.Answered), mailed = truthy(r['Mail Sent']), opened = truthy(r['Mail Opened']), meeting = truthy(r['Meeting Set']);
  return { raw: r, id: r.id, company: r['Company Name'] || '', name: r.Name || '', event: String(r.Event ?? '').trim() || '(no event)', cap: dayOf(r['Captured On']), stage, called, answered, mailed, opened, meeting, touch: lastTouch(r), country: r.Country || '',
    contacted: called || mailed || meeting || !['', 'new'].includes(stage) };
}
export function buildProspects(data, ctx) {
  const { today } = ctx, end = ctx.end ?? today, F = new Findings('out'), diag = {};
  const P = dedupe(rowsOf(data, 'prospects'), r => r.id).map(parseProspect);
  diag.prospects = P.length; diag.prospectsBadDate = P.filter(p => p.cap == null).length;
  const valid = P.filter(p => p.cap != null && p.cap <= today + 1);
  const { cur: c30, prev: p30 } = split(valid, p => p.cap, end, CFG.win);
  const old = valid.filter(p => today - p.cap >= CFG.prospectUncontactedDays);
  const uncontacted = old.filter(p => !p.contacted).sort((a, b) => b.cap - a.cap);
  const fresh = valid.filter(p => !p.contacted && today - p.cap < CFG.prospectUncontactedDays).sort((a, b) => b.cap - a.cap);
  const called = valid.filter(p => p.called), answered = called.filter(p => p.answered);
  const meetings = valid.filter(p => p.meeting), mailed = valid.filter(p => p.mailed), opened = mailed.filter(p => p.opened);
  const contactedOld = ratio(old.filter(p => p.contacted).length, old.length);
  const cols = ['Prospect', 'Company', 'Event', 'Captured', 'Days waiting', 'Country'];
  const row = p => [esc(p.name || p.id), esc(p.company || '–'), esc(p.event), dayKey(p.cap), today - p.cap, esc(p.country || '–')];

  const k = [
    [`Captured (${CFG.win}d)`, int(c30.length), ...delta(c30.length, p30.length, { minBase: CFG.minBase })],
    ['Contacted (older than 14d)', contactedOld == null ? '–' : pct(contactedOld, 0), `${int(old.filter(p => p.contacted).length)} of ${int(old.length)}`, contactedOld >= 0.5 ? 1 : 0],
    ['Answer rate', ratio(answered.length, called.length) == null ? '–' : pct(answered.length / called.length, 0), `${int(answered.length)} of ${int(called.length)} calls`, 1],
    ['Meetings set', int(meetings.length), '', 1],
    ['Email open rate', ratio(opened.length, mailed.length) == null ? '–' : pct(opened.length / mailed.length, 0), `${int(mailed.length)} sent`, 1],
    ['Never contacted (14d+)', int(uncontacted.length), '', uncontacted.length === 0 ? 1 : 0],
  ];
  if (uncontacted.length) F.wrong('uncontacted', `${int(uncontacted.length)} captured prospects were never contacted (14+ days old)`, Math.min(8, sCount(uncontacted.length, 6)), { t: 'Prospects never contacted', why: 'Captured at events or campaigns but no call, email or meeting is recorded. Newest first.', c: cols, r: uncontacted.map(row) });
  if (fresh.length) F.next('fresh', `Contact the ${int(fresh.length)} prospects captured in the last 14 days before they go cold`, Math.min(8, sCount(fresh.length, 6)), { t: 'Fresh prospects not yet contacted', why: 'Captured within 14 days. Speed matters most now.', c: cols, r: fresh.map(p => [...row(p).slice(0, 4), today - p.cap, esc(p.country || '–')]) });
  if (uncontacted.length) F.next('uncontacted', `Work through ${int(uncontacted.length)} uncontacted prospects, newest first`, Math.min(8, sCount(uncontacted.length, 6)), { t: 'Prospects never contacted', why: 'Captured at events or campaigns but no call, email or meeting is recorded. Newest first.', c: cols, r: uncontacted.map(row) });

  const goingCold = valid.filter(p => ['in conversation', 'contacted'].includes(p.stage) && p.touch != null && today - p.touch >= CFG.coldTouchDays).sort((a, b) => a.touch - b.touch);
  if (goingCold.length) { const l = { t: 'Active prospects with no touch in 30+ days', why: 'In conversation or contacted, but nothing logged for a month. Re-engage with a new angle.', c: ['Prospect', 'Company', 'Stage', 'Last touch', 'Days idle', 'Event'], r: goingCold.map(p => [esc(p.name || p.id), esc(p.company || '–'), esc(p.raw.Stage), dayKey(p.touch), today - p.touch, esc(p.event)]) }; F.wrong('cold', `${int(goingCold.length)} active prospects with no touch in ${CFG.coldTouchDays}+ days`, sCount(goingCold.length, 6), l); F.next('cold', `Re-engage the ${int(goingCold.length)} prospects that went cold with a new angle`, sCount(goingCold.length, 6), l); }

  // by event
  const byEv = [...groupBy(valid, p => p.event).entries()].map(([name, a]) => ({ name, n: a.length, contacted: a.filter(p => p.contacted).length, answered: a.filter(p => p.answered).length, meetings: a.filter(p => p.meeting).length, rows: a }));
  const cold = byEv.filter(e => e.n >= CFG.eventMinProspects && e.contacted / e.n < CFG.eventColdRate).sort((a, b) => b.n - a.n);
  if (cold.length) F.wrong('coldevents', `${cold.length} events have ${CFG.eventMinProspects}+ prospects but under ${pct(CFG.eventColdRate, 0)} contacted (${esc(cold[0].name.slice(0, 50))}: ${int(cold[0].n)})`, sCount(cold.reduce((s, e) => s + e.n, 0), 5), { t: 'Events with almost no follow-up', why: 'Prospects were captured but barely anyone was contacted.', c: ['Event', 'Prospects', 'Contacted', 'Rate'], r: cold.map(e => [esc(e.name), int(e.n), int(e.contacted), pct(e.contacted / e.n, 1)]) });
  if (meetings.length) F.right('meetings', `${int(meetings.length)} meetings set from outreach and events`, Math.min(7, 4 + Math.log10(meetings.length + 1)));
  const ans = ratio(answered.length, called.length);
  if (ans != null && called.length >= 30 && ans >= 0.5) F.right('answer', `Calls connect well: ${pct(ans, 0)} answered (${int(called.length)} calls)`, 4);
  const opn = ratio(opened.length, mailed.length);
  if (opn != null && mailed.length >= 50 && opn >= 0.3) F.right('opens', `Outreach emails get opened: ${pct(opn, 0)} of ${int(mailed.length)}`, 4);

  const evTable = { title: 'Prospects by event / source (top 15)', c: ['Event', 'Prospects', 'Contacted', 'Answered', 'Meetings', 'Contact rate'], r: byEv.sort((a, b) => b.n - a.n).slice(0, 15).map(e => [esc(e.name), int(e.n), int(e.contacted), int(e.answered), int(e.meetings), pct(e.contacted / e.n, 0)]) };
  const tab = makeTab(F, { n: 'Outreach / ABM', d: 'Prospects captured at events and campaigns, and what happens after the first touch.', k, t: evTable });
  return { tab, F, byEv, diag, summary: { uncontacted: uncontacted.length, fresh: fresh.length } };
}

// ------------------------------------------------------------------ events
export function buildEvents(data, ctx, byEv) {
  const { today } = ctx, F = new Findings('evt'), diag = {};
  const E = rowsOf(data, 'events');
  const done = E.filter(e => norm(e.Status) === 'done'), planned = E.filter(e => ['planned', 'upcoming', 'confirmed'].includes(norm(e.Status)));
  const noCost = E.filter(e => num(e.Cost) == null), withCost = E.filter(e => num(e.Cost) > 0);
  const pro = byEv || [];
  const totalP = pro.reduce((s, e) => s + e.n, 0), totalM = pro.reduce((s, e) => s + e.meetings, 0), totalC = pro.reduce((s, e) => s + e.contacted, 0);
  const upcoming = E.filter(e => { const d = dayOf(e['Start Date']); return d != null && d >= today && d <= today + 60; });
  const k = [['Events and webinars logged', int(E.length), '', 1], ['Done', int(done.length), '', 1], ['Upcoming (60d)', int(upcoming.length), '', 1], ['Prospects captured', int(totalP), '', 1], ['Contacted', totalP ? pct(totalC / totalP, 0) : '–', '', totalP && totalC / totalP >= 0.5 ? 1 : 0], ['Meetings set', int(totalM), '', 1]];
  if (E.length && noCost.length / E.length >= 0.5) F.wrong('nocost', `${noCost.length} of ${E.length} events have no cost recorded, so event ROI cannot be judged`, 5, { t: 'Events with no cost', why: 'Record the spend for each event to see cost per lead.', c: ['Event', 'Type', 'Status', 'Start date'], r: noCost.map(e => [esc(e.Name || e.id), esc(e.Type || '–'), esc(e.Status || '–'), esc(e['Start Date'] || '–')]) });
  const best = [...pro].filter(e => e.n >= 20).sort((a, b) => (b.meetings + b.answered / 5) - (a.meetings + a.answered / 5))[0];
  if (best && best.meetings > 0) F.right('bestevent', `Best event for follow-through: ${esc(best.name.slice(0, 55))} (${best.meetings} meetings, ${best.answered} answered)`, 5);
  if (upcoming.length) F.next('upcoming', `${upcoming.length} events start within 60 days: confirm owners and follow-up plan`, 5, { t: 'Upcoming events', why: 'Make sure each has an owner and a follow-up plan before it starts.', c: ['Event', 'Type', 'Start date', 'Status'], r: upcoming.map(e => [esc(e.Name || e.id), esc(e.Type || '–'), esc(e['Start Date']), esc(e.Status || '–')]) });
  const t = { title: 'Events and webinars', c: ['Event', 'Type', 'Status', 'Start date', 'FY'], r: [...E].sort((a, b) => (dayOf(b['Start Date']) ?? 0) - (dayOf(a['Start Date']) ?? 0)).slice(0, 25).map(e => [esc(e.Name || e.id), esc(e.Type || '–'), esc(e.Status || '–'), esc(e['Start Date'] || '–'), esc(e.FY || '–')]) };
  return { tab: makeTab(F, { n: 'Events', d: 'Events and webinars, and how well their prospects are followed up.', k, t }), F, diag };
}
