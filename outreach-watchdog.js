'use strict';

/*
 * Worker run checker. Runs on GitHub Actions every two hours and looks at the
 * app's saved last worker run. When the hourly worker has been quiet for more
 * than 150 minutes, it sends a short email to the owner. It sends at most one
 * alert every 12 hours.
 *
 * Environment:
 *   APP_URL              app address (default https://leadcatcher-hvac.onrender.com)
 *   DASHBOARD_KEY        dashboard passcode (GitHub repo secret)
 *   GMAIL_USER           sender Gmail address (default bigspider235@gmail.com)
 *   GMAIL_APP_PASSWORD   Gmail App Password (GitHub repo secret)
 *   ALERT_EMAIL          alert address (optional; default GMAIL_USER)
 *   GITHUB_REPO          owner/name for the worker link (optional)
 */

const mailer = require('./mailer');

const APP_URL = (process.env.APP_URL || 'https://leadcatcher-hvac.onrender.com').replace(/\/+$/, '');
const DASH_KEY = process.env.DASHBOARD_KEY || '';
const GMAIL_USER = process.env.GMAIL_USER || 'bigspider235@gmail.com';
const GMAIL_APP_PASSWORD = String(process.env.GMAIL_APP_PASSWORD || '').replace(/\s+/g, '');
const ALERT_EMAIL = process.env.ALERT_EMAIL || GMAIL_USER;
const GITHUB_REPO = process.env.GITHUB_REPO || 'maxtheguybehindyou-hue/leadcatcher-hvac';
const SENDER_NAME = process.env.SALES_NAME || 'Max Bouchard';
const STALE_MINUTES = 150;
const COOLDOWN_MS = 12 * 60 * 60 * 1000;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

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

async function main() {
  if (!DASH_KEY) throw new Error('DASHBOARD_KEY is not set');
  if (!GMAIL_APP_PASSWORD) throw new Error('GMAIL_APP_PASSWORD is not set');

  let state = null;
  let fetchErr = null;
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      state = await appFetch('/api/state');
      fetchErr = null;
      break;
    } catch (err) {
      fetchErr = err;
      if (attempt < 2) await sleep(5000);
    }
  }

  const now = new Date();
  let reason = '';
  let stale = false;
  let kind = '';
  let lastAt = '';

  if (!state) {
    kind = 'stale';
    reason = 'The app did not answer the worker check: ' + String(fetchErr && fetchErr.message ? fetchErr.message : fetchErr).slice(0, 160);
  } else {
    const ocfg = (state.config && state.config.outreach) || {};
    const last = ocfg.last || null;
    const lastMs = last && last.at ? Date.parse(last.at) : 0;
    const lastAlertMs = ocfg.watchAlertAt ? Date.parse(ocfg.watchAlertAt) : 0;
    if (!Number.isFinite(lastMs) || !lastMs) {
      kind = 'stale';
      reason = 'The hourly worker has no run on record yet.';
    } else {
      lastAt = String(last.at || '');
      const ageMin = Math.floor((now.getTime() - lastMs) / 60000);
      const watchRunFor = String(ocfg.watchRunFor || '');
      if (ageMin > STALE_MINUTES) {
        stale = true;
        kind = 'stale';
        reason = 'The hourly worker has not run for ' + ageMin + ' minutes. Last run: ' + last.at + '.';
      } else if (Number(last.errors) > 0 && watchRunFor !== lastAt) {
        kind = 'error';
        reason = 'The hourly worker run at ' + last.at + ' had ' + last.errors + ' error(s).' + (last.lastError ? ' Error: ' + last.lastError : '');
      } else if (last.paused === 'bounces' && watchRunFor !== lastAt) {
        kind = 'bounces';
        reason = 'The hourly worker paused automatic sends: ' + (last.message || 'high bounce rate') + '.';
      }
    }
    if (reason && Number.isFinite(lastAlertMs) && lastAlertMs && now.getTime() - lastAlertMs < COOLDOWN_MS) {
      console.log(JSON.stringify({ ok: true, check: 'watchdog', alert: false, stale: stale, kind: kind || undefined, reason: 'cooldown' }));
      return;
    }
  }

  if (!reason) {
    console.log(JSON.stringify({ ok: true, check: 'watchdog', alert: false, stale: false }));
    return;
  }

  const link = 'https://github.com/' + GITHUB_REPO + '/actions/workflows/outreach-cron.yml';
  const lines = [];
  let subject = 'LeadCatcher worker did not run';
  lines.push('The sales worker did not run.');
  if (kind === 'error') {
    subject = 'LeadCatcher worker run had errors';
    lines[0] = 'The sales worker run had errors.';
  } else if (kind === 'bounces') {
    subject = 'LeadCatcher worker paused (bounce rate)';
    lines[0] = 'The sales worker paused automatic sending.';
  }
  lines.push('');
  lines.push(reason);
  lines.push('');
  if (kind === 'error') lines.push('Automatic follow-ups may be stopped until this is fixed.');
  else if (kind === 'bounces') lines.push('Automatic sends are stopped until the bounce problem is fixed. Open the Sales leads settings to review.');
  else lines.push('Automatic follow-ups and reply alerts are stopped until it runs again.');
  lines.push('Open the worker page: ' + link);
  lines.push('');
  lines.push(SENDER_NAME);
  await mailer.sendMail({
    user: GMAIL_USER,
    pass: GMAIL_APP_PASSWORD,
    fromName: SENDER_NAME,
    to: ALERT_EMAIL,
    subject: subject,
    body: lines.join('\n'),
  });
  if (state) {
    try {
      await appFetch('/api/outreach/watch-alert', 'POST', { at: now.toISOString(), runFor: lastAt });
    } catch (err) {
      console.error('Could not save the watchdog alert time: ' + (err && err.message ? err.message : err));
    }
  }
  console.log(JSON.stringify({ ok: true, check: 'watchdog', alert: true, stale: stale, kind: kind, runFor: lastAt || undefined, reason: reason }));
}

main().catch((err) => {
  console.error('Worker check failed: ' + (err && err.message ? err.message : err));
  process.exit(1);
});
