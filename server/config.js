// Every threshold the rules use lives here so it can be tuned without touching logic.
export const CFG = {
  win: 30,                 // standard comparison window (days) for CRM / paid / social
  seoWin: 28,              // Search Console style window
  minBase: 20,             // do not claim a % change when the earlier period had fewer than this
  qualGrades: ['a', 'b'],  // ABC Lead Qualification values that count as "qualified"
  respondAfterDays: 3,     // lead still at Feedback Pending/blank after this many days = needs response
  webWaitMaxDays: 30,      // website enquiries: reply tracking is empty on most older leads, so only the last 30 days can honestly be called unanswered
  staleLeadMaxDays: 180,   // older than this = treat as dead weight, not "urgent"
  staleQuoteMinDays: 14,   // open quote older than this needs a follow-up
  openQuoteMaxDays: 180,   // open quote older than this is no longer counted as live pipeline
  hotStalledDays: 14,      // open hot lead with no CRM update for this long
  unassignedMaxDays: 90,
  slowQuoteDays: 3,        // median days from enquiry to quote above this is slow
  fastQuoteDays: 1,
  q2oWindowDays: 365,
  sourceMinLeads: 60,      // min leads (180d) before judging a source
  sourceWindowDays: 180,
  suspiciousQuoteINR: 5e7, // single quote >= ₹5 Cr is flagged for a data check
  prospectUncontactedDays: 14,
  eventMinProspects: 30,
  eventColdRate: 0.05,
  coldTouchDays: 30,
  wasteMinSpendINR: 5000,  // campaign spend with zero conversions before it counts as waste
  cpcWorsenPct: 0.25,
  seoDropPct: 0.15, seoRisePct: 0.10,
  posDropPts: 1.0,
  page2MinImpr: 30, lowCtrMinImpr: 100, // search-term opportunity thresholds (28d); this site's query volume is small
  minCampaigns: 3,         // email: fewer campaigns than this in a window = too noisy to compare rates
  hardBounceWarn: 0.02, deliveryWarn: 0.95, unsubWarn: 0.005, openRateLow: 0.10,
  minCampaignSent: 500,
  postGapWarnDays: 7,
  rangeText: '',           // set only for a custom date range ending in the past, e.g. '2026-11-01 to 2026-11-20'
  lcpGood: 2.5, inpGood: 200, clsGood: 0.1,
};

/** Text for the selected period in titles: 'last 30 days', or the dates for a custom range. */
export const periodText = () => CFG.rangeText || `last ${CFG.win} days`;
