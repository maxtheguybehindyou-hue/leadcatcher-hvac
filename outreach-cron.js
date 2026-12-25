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
  const body = { notes: p.notes, followUp: p.followUp, autoFollowUps: p.autoFollowUps, lastAutoAt: p.lastAutoAt };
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

async function main() {
  if (!DASH_KEY) throw new Error('DASHBOARD_KEY is not set');
  if (!GMAIL_APP_PASSWORD) throw new Error('GMAIL_APP_PASSWORD is not set');
  const state = await appFetch('/api/state');
  const prospects = Array.isArray(state.prospects) ? state.prospects : [];
  const summary = await outreach.runFollowUps({
    prospects: prospects,
    cfg: CFG,
    now: new Date(),
    sendMail: mailer.sendMail,
    findReplies: function (items) {
      return mailer.findRepliesFrom({ user: GMAIL_USER, pass: GMAIL_APP_PASSWORD, items: items });
    },
    save: saveProspect,
  });
  try {
    await appFetch('/api/outreach/result', 'POST', {
      at: summary.at,
      date: summary.date,
      inWindow: summary.inWindow,
      configured: summary.configured,
      due: summary.due,
      sent: summary.sent.length,
      skipped: summary.skipped.length,
      errors: summary.errors.length + summary.alertErrors.length,
      deferred: summary.deferred,
      message: summary.message || '',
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
    alerts: summary.alerts.map((a) => ({ id: a.id, to: a.to })),
    errors: summary.errors.map((e) => ({ id: e.id, error: e.error })),
    alertErrors: summary.alertErrors.map((e) => ({ id: e.id, error: e.error })),
    deferred: summary.deferred,
    message: summary.message || undefined,
  }));
  if (summary.errors.length || summary.alertErrors.length) process.exitCode = 1;
}

main().catch((err) => {
  console.error('Outreach run failed: ' + (err && err.message ? err.message : err));
  process.exit(1);
});
