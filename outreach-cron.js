'use strict';

/*
 * Automatic follow-up runner for a scheduler that can reach Gmail SMTP and
 * IMAP (GitHub Actions runs it every hour). Render's free web plan blocks
 * outbound SMTP ports, so the GitHub runner does the inbox check and the
 * sending, then saves each change through the app API.
 *
 * Environment:
 *   APP_URL              app address (default https://leadcatcher-hvac.onrender.com)
 *   DASHBOARD_KEY        dashboard passcode (GitHub repo secret)
 *   GMAIL_USER           sender Gmail address (default bigspider235@gmail.com)
 *   GMAIL_APP_PASSWORD   Gmail App Password (GitHub repo secret)
 *   ALERT_EMAIL          reply alert address (optional; default GMAIL_USER)
 *   BOOKING_URL          call booking link for emails and reply drafts (optional)
 *   SALES_NAME, SALES_EMAIL, SALES_PHONE, SALES_ADDRESS   sign-off (optional)
 *   OUTREACH_TZ          clock for the send window (optional)
 */

const mailer = require('./mailer');
const outreach = require('./outreach');

const APP_URL = (process.env.APP_URL || 'https://leadcatcher-hvac.onrender.com').replace(/\/+$/, '');
const DASH_KEY = process.env.DASHBOARD_KEY || '';
const GMAIL_USER = process.env.GMAIL_USER || 'bigspider235@gmail.com';
const GMAIL_APP_PASSWORD = String(process.env.GMAIL_APP_PASSWORD || '').replace(/\s+/g, '');
const CFG = {
  user: GMAIL_USER,
  pass: GMAIL_APP_PASSWORD,
  origin: process.env.SALES_ORIGIN || APP_URL,
  name: process.env.SALES_NAME || 'Max Bouchard',
  email: process.env.SALES_EMAIL || GMAIL_USER,
  phone: process.env.SALES_PHONE || '250-207-5571',
  address: process.env.SALES_ADDRESS || '4820 Forbidden Plateau Road',
  alertEmail: process.env.ALERT_EMAIL || GMAIL_USER,
  bookingUrl: process.env.BOOKING_URL || '',
};

async function appFetch(path, method, body) {
  const res = await fetch(APP_URL + path, {
    method: method || 'GET',
    headers: { 'x-dashboard-key': DASH_KEY, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(90000),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(path + ' answered HTTP ' + res.status + ': ' + text.slice(0, 120));
  return text ? JSON.parse(text) : {};
}

// Save the worker's changes for one lead. Try three times before giving up:
// if a send goes out and the save fails, the next run could send again.
async function saveProspect(p) {
  const body = {
    notes: p.notes,
    followUp: p.followUp,
    autoFollowUps: p.autoFollowUps,
    lastAutoAt: p.lastAutoAt,
    status: p.status,
    replyAt: p.replyAt,
    replyTag: p.replyTag,
    replySnippet: p.replySnippet,
    replyDraft: p.replyDraft,
    emailBad: p.emailBad === true,
    emailedOn: p.emailedOn,
    subjectVariant: p.subjectVariant,
    replyQueuedAt: p.replyQueuedAt || '',
    replySentAt: p.replySentAt || '',
    wakeAt: p.wakeAt || '',
    wakeDoneFor: p.wakeDoneFor || '',
    wakeSentAt: p.wakeSentAt || '',
  };
  let lastErr;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      await appFetch('/api/prospects/' + encodeURIComponent(p.id), 'PATCH', body);
      return;
    } catch (err) {
      lastErr = err;
      if (attempt < 3) await new Promise((r) => setTimeout(r, 3000));
    }
  }
  throw lastErr;
}

function tagCounts(replies) {
  const out = { interested: 0, question: 0, other: 0, 'not now': 0, 'opt-out': 0 };
  for (const r of Array.isArray(replies) ? replies : []) {
    const t = outreach.normTag(r && r.tag);
    out[t] = (out[t] || 0) + 1;
  }
  return out;
}

async function main() {
  if (!DASH_KEY) throw new Error('DASHBOARD_KEY is not set');
  if (!GMAIL_APP_PASSWORD) throw new Error('GMAIL_APP_PASSWORD is not set');
  const state = await appFetch('/api/state');
  const prospects = Array.isArray(state.prospects) ? state.prospects : [];
  const suppressions = Array.isArray(state.suppressions) ? state.suppressions : [];
  const ocfg = (state.config && state.config.outreach) || {};
  const settings = ocfg.settings && typeof ocfg.settings === 'object' ? ocfg.settings : {};
  // Settings come from the dashboard (saved in the app). If the app has no
  // settings yet, keep first emails off so a deploy gap cannot send twice.
  const runCfg = Object.assign({}, CFG, {
    bookingUrl: settings.bookingUrl || CFG.bookingUrl,
    autoFirst: settings.autoFirst === true,
    holdSends: settings.holdSends === true,
    thirdFollowUp: settings.thirdFollowUp === true,
    bouncePause: settings.bouncePause !== false,
    dailyMax: settings.dailyMax || outreach.DEFAULT_DAILY_MAX,
  });
  const history = Array.isArray(ocfg.history) ? ocfg.history : [];
  const summary = await outreach.runFollowUps({
    prospects: prospects,
    suppressions: suppressions,
    cfg: runCfg,
    history: history,
    now: new Date(),
    sendMail: mailer.sendMail,
    fetchMessages: function (items) {
      return mailer.fetchMessagesFrom({ user: GMAIL_USER, pass: GMAIL_APP_PASSWORD, items: items });
    },
    findBounces: function (since) {
      return mailer.findBounceMessages({ user: GMAIL_USER, pass: GMAIL_APP_PASSWORD, since: since });
    },
    assist: function (info) {
      return appFetch('/api/outreach/assist', 'POST', info);
    },
    save: saveProspect,
  });

  // Weekly report: one short email each week, sent by the same worker.
  let weeklyDate = '';
  let weeklyError = '';
  const local = outreach.localNow(new Date());
  try {
    if (outreach.weeklyReportDue(ocfg.lastWeekly || '', local)) {
      const report = outreach.buildWeeklyReport({
        prospects: prospects,
        history: Array.isArray(ocfg.history) ? ocfg.history : [],
        local: local,
      });
      await mailer.sendMail({
        user: CFG.user,
        pass: CFG.pass,
        fromName: CFG.name || '',
        to: CFG.alertEmail,
        subject: report.subject,
        body: report.body,
      });
      weeklyDate = local.date;
    }
  } catch (err) {
    weeklyError = String(err && err.message ? err.message : err).slice(0, 200);
  }

  const counts = {
    sent0: summary.sent.filter((s) => s.step === 0).length,
    sent1: summary.sent.filter((s) => s.step === 1).length,
    sent2: summary.sent.filter((s) => s.step === 2).length,
    sent3: summary.sent.filter((s) => s.step === 3).length,
    approvedReplies: summary.sent.filter((s) => s.step === 'reply').length,
    wakeUps: summary.sent.filter((s) => s.step === 'wake').length,
    replies: summary.replies.length,
    optOuts: summary.optOuts.length,
    bounces: summary.bounces.length,
    tags: tagCounts(summary.replies),
  };
  const errorCount = summary.errors.length + summary.alertErrors.length + (weeklyError ? 1 : 0);
  let firstError = '';
  if (summary.errors.length) firstError = summary.errors[0].error || '';
  else if (summary.alertErrors.length) firstError = summary.alertErrors[0].error || '';
  else if (weeklyError) firstError = 'Weekly report: ' + weeklyError;
  firstError = String(firstError).slice(0, 240);

  try {
    await appFetch('/api/outreach/result', 'POST', {
      at: summary.at,
      date: summary.date,
      inWindow: summary.inWindow,
      configured: summary.configured,
      due: summary.due,
      sent: summary.sent.length,
      skipped: summary.skipped.length,
      errors: errorCount,
      counts: counts,
      paused: summary.paused || '',
      error: firstError,
      deferred: summary.deferred,
      message: summary.message || '',
      weeklyDate: weeklyDate,
    });
  } catch (err) {
    console.error('Could not save the run summary to the app: ' + (err && err.message ? err.message : err));
  }
  console.log(JSON.stringify({
    ok: true,
    at: summary.at,
    date: summary.date,
    hour: summary.hour,
    weekday: summary.weekday,
    inWindow: summary.inWindow,
    configured: summary.configured,
    due: summary.due,
    sent: summary.sent.map((s) => ({ id: s.id, step: s.step })),
    skipped: summary.skipped.map((s) => ({ id: s.id, reason: s.reason })),
    alerts: summary.alerts.map((a) => ({ id: a.id, to: a.to, tag: a.tag })),
    replies: summary.replies.map((r) => ({ id: r.id, tag: r.tag })),
    optOuts: summary.optOuts.map((o) => ({ id: o.id })),
    bounces: summary.bounces.map((b) => ({ id: b.id })),
    errors: summary.errors.map((e) => ({ id: e.id, error: e.error })),
    alertErrors: summary.alertErrors.map((e) => ({ id: e.id, error: e.error })),
    weekly: weeklyError ? 'error: ' + weeklyError : (weeklyDate ? 'sent ' + weeklyDate : 'not due'),
    deferred: summary.deferred,
    paused: summary.paused || undefined,
    counts: counts,
    message: summary.message || undefined,
  }));
  if (errorCount) process.exitCode = 1;
  if (weeklyError) console.error('Weekly report failed: ' + weeklyError);
}

main().catch((err) => {
  console.error('Outreach run failed: ' + (err && err.message ? err.message : err));
  process.exit(1);
});
