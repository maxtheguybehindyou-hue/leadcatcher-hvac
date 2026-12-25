'use strict';

/*
 * Automatic follow-up worker for sales leads.
 *
 * Every run the worker checks the Gmail inbox for every lead that can still
 * get an automatic follow-up. When it finds a message from a lead, it stops
 * the follow-ups for that lead, writes a note, and sends a short alert email
 * to the owner. This check also runs outside the send window.
 *
 * Then the worker looks for leads that are still "Emailed" and whose follow-up
 * date is today or earlier in Pacific time. For each lead it:
 *   1. sends the follow-up email that the dashboard shows (follow-up 1, then
 *      follow-up 2 a week later),
 *   2. writes a note on the lead and sets the next follow-up date.
 *
 * It runs only on weekdays between 8:00 and 17:00 Pacific time and sends at
 * most 12 emails per run. All side effects go through the callbacks given by
 * the server, so the logic can also run as a dry run (list only).
 */

// Pacific time. Los Angeles and Vancouver, BC use the same clock: PST (UTC-8)
// in winter and PDT (UTC-7) in summer, with the same switch dates.
const TZ = process.env.OUTREACH_TZ || 'America/Los_Angeles';
const MAX_PER_RUN = 12;
const NOTES_MAX = 600;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function localNow(now) {
  const d = now instanceof Date ? now : new Date(now);
  const parts = {};
  for (const p of new Intl.DateTimeFormat('en-US', {
    timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(d)) parts[p.type] = p.value;
  const date = parts.year + '-' + parts.month + '-' + parts.day;
  const hour = Number(new Intl.DateTimeFormat('en-US', {
    timeZone: TZ, hour: '2-digit', hourCycle: 'h23',
  }).format(d));
  const weekday = new Intl.DateTimeFormat('en-US', { timeZone: TZ, weekday: 'short' }).format(d);
  return { date: date, hour: hour, weekday: weekday };
}

function isSendWindow(local) {
  if (local.weekday === 'Sat' || local.weekday === 'Sun') return false;
  return local.hour >= 8 && local.hour < 17;
}

function addDays(dateStr, n) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateStr || ''));
  if (!m) return '';
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + n));
  return d.getUTCFullYear() + '-' + String(d.getUTCMonth() + 1).padStart(2, '0') + '-' + String(d.getUTCDate()).padStart(2, '0');
}

function firstContactName(contact) {
  const raw = String(contact || '').replace(/\(.*?\)/g, '').trim();
  if (!raw) return '';
  return raw.split(/\s+and\s+|,/)[0].trim().split(/\s+/)[0];
}

function withDot(s) {
  s = String(s || '').trim();
  return s && !/[.!?]$/.test(s) ? s + '.' : s;
}

function appendNote(note, line, max) {
  const n = String(note || '').trim();
  const text = String(line || '').trim();
  const out = n ? n + ' ' + text : text;
  if (out.length <= max) return out;
  const room = max - text.length - 1;
  if (room <= 0) return text.slice(0, max);
  return n.slice(0, room).trimEnd() + ' ' + text;
}

// Same text as followUpEmailFor() in public/app.js.
function buildFollowUp(p, step, cfg) {
  const first = firstContactName(p.contact);
  const origin = cfg.origin || '';
  const lines = [];
  lines.push('Hi ' + (first || 'there') + ',');
  lines.push('');
  if (step === 1) {
    lines.push('Just checking in on my note about missed calls at ' + withDot(p.company));
    lines.push('');
    lines.push('Most HVAC shops lose jobs to voicemail. The caller does not leave a message. They just call the next shop. LeadCatcher sends them a text in under a minute, so the job stays with ' + withDot(p.company));
    lines.push('');
    lines.push('Want one of the first three spots? Reply "yes" and I will set it up.' + (origin ? ' Or try the 2-minute demo: ' + origin + '/phone' : ''));
  } else {
    lines.push('Last note from me about missed calls at ' + withDot(p.company));
    lines.push('');
    lines.push('The first three shops get setup for $199 (normal $400), then $249 a month. Try it for 14 days. If you do not like it, I refund the setup fee.');
    lines.push('');
    lines.push('Want a spot? Reply "yes" and I will set it up.');
  }
  if (cfg.phone) { lines.push(''); lines.push('Any questions? Text me at ' + cfg.phone + '.'); }
  lines.push('');
  lines.push(cfg.name || 'Max Bouchard');
  const bits = [cfg.email, cfg.phone].filter(Boolean);
  if (bits.length) lines.push(bits.join(' \u00b7 '));
  lines.push(cfg.address || '');
  lines.push('Do not want more emails? Reply "stop" and I will not email you again.');
  return {
    to: String(p.email || '').trim(),
    subject: 'Re: Missed calls at ' + String(p.company || ''),
    body: lines.join('\n'),
  };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isDue(p, today) {
  if (!p || p.status !== 'Emailed') return false;
  if (!EMAIL_RE.test(String(p.email || '').trim())) return false;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(p.followUp || ''))) return false;
  if (p.followUp > today) return false;
  return (Number(p.autoFollowUps) || 0) < 2;
}

// True when the worker should watch this lead for a reply: the lead can
// still get an automatic follow-up.
function isWatched(p) {
  if (!p || p.status !== 'Emailed') return false;
  if (!EMAIL_RE.test(String(p.email || '').trim())) return false;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(p.followUp || ''))) return false;
  return (Number(p.autoFollowUps) || 0) < 2;
}

// Short email to the owner when a lead replies. Not a sales email.
function buildReplyAlert(p, cfg) {
  const email = String(p.email || '').trim();
  const company = String(p.company || '').trim() || 'A lead';
  const contact = String(p.contact || '').trim();
  const lines = [];
  lines.push((contact ? contact + ' at ' : '') + company + ' replied to your email.');
  lines.push('');
  lines.push('From: ' + email);
  if (p.phone) lines.push('Phone: ' + String(p.phone).trim());
  lines.push('Read and answer in Gmail: https://mail.google.com/mail/u/0/#search/from%3A' + encodeURIComponent(email));
  lines.push('');
  lines.push('The worker sent nothing to this lead and stopped its automatic follow-ups.');
  return {
    to: String(cfg.alertEmail || cfg.email || cfg.user || '').trim(),
    subject: 'Lead replied: ' + company,
    body: lines.join('\n'),
  };
}

async function runFollowUps(opts) {
  const o = opts || {};
  const now = o.now instanceof Date ? o.now : new Date(o.now || Date.now());
  const cfg = o.cfg || {};
  const prospects = Array.isArray(o.prospects) ? o.prospects : [];
  const local = localNow(now);
  const summary = {
    ok: true,
    at: now.toISOString(),
    date: local.date,
    hour: local.hour,
    weekday: local.weekday,
    inWindow: isSendWindow(local),
    configured: !!(cfg.user && cfg.pass),
    due: 0,
    sent: [],
    skipped: [],
    alerts: [],
    errors: [],
    alertErrors: [],
    deferred: 0,
  };

  const describe = (p) => ({
    id: p.id,
    company: p.company,
    to: p.email,
    step: (Number(p.autoFollowUps) || 0) + 1,
    followUp: p.followUp,
  });

  if (o.dryRun) {
    const due = prospects.filter((p) => isDue(p, local.date));
    summary.dry = true;
    summary.due = due.length;
    summary.wouldSend = due.map(describe);
    return summary;
  }
  if (!summary.configured) {
    summary.message = 'Add GMAIL_APP_PASSWORD on Render to turn on automatic follow-ups.';
    return summary;
  }

  const max = Number.isFinite(Number(o.maxPerRun)) ? Number(o.maxPerRun) : MAX_PER_RUN;
  const save = typeof o.save === 'function' ? o.save : function () {};
  const sendMail = o.sendMail;
  const hasReply = o.hasReply;
  const findReplies = o.findReplies;
  if (typeof sendMail !== 'function') throw new Error('No mail sender');

  // Reply watch: check the inbox for every lead that can still get an
  // automatic follow-up. This runs every hour, also outside the send window,
  // so the owner gets the alert fast. A found reply stops follow-ups for that
  // lead and sends one short alert email to the owner.
  const watched = prospects.filter(isWatched);
  if (watched.length && (typeof findReplies === 'function' || typeof hasReply === 'function')) {
    const sinceFor = (p) => (p.emailedOn ? addDays(p.emailedOn, -2) : '');
    let replies = [];
    try {
      if (typeof findReplies === 'function') {
        replies = await findReplies(watched.map((p) => ({ id: p.id, email: String(p.email || '').trim(), since: sinceFor(p) })));
      } else {
        for (const p of watched) {
          if (await hasReply(String(p.email || '').trim(), sinceFor(p))) replies.push(p.email);
        }
      }
    } catch (err) {
      // Do not send follow-ups when the inbox check fails.
      summary.errors.push({ id: '', company: '', error: String('Inbox check: ' + (err && err.message ? err.message : err)).slice(0, 200) });
      summary.due = prospects.filter((p) => isDue(p, local.date)).length;
      summary.deferred = summary.due;
      return summary;
    }
    const replied = new Set();
    for (const r of Array.isArray(replies) ? replies : []) {
      const addr = typeof r === 'string' ? r : (r && (r.email || r.from));
      if (addr) replied.add(String(addr).trim().toLowerCase());
    }
    for (const p of watched) {
      if (!replied.has(String(p.email || '').trim().toLowerCase())) continue;
      const step = (Number(p.autoFollowUps) || 0) + 1;
      try {
        // Do not follow up when the lead wrote to us. Keep the lead for a
        // person to read, and stop the automatic dates for this lead.
        const line = 'Auto follow-up ' + local.date + ': found a message from ' + p.email +
          ' in the Gmail inbox. Nothing sent. Read the reply.';
        p.notes = appendNote(p.notes, line, NOTES_MAX);
        p.followUp = '';
        p.lastAutoAt = now.toISOString();
        p.updatedAt = now.toISOString();
        await save(p);
        summary.skipped.push({ id: p.id, company: p.company, to: p.email, step: step, reason: 'reply in inbox' });
      } catch (err) {
        summary.errors.push({
          id: p.id,
          company: p.company,
          error: String(err && err.message ? err.message : err).slice(0, 200),
        });
        summary.due = prospects.filter((x) => isDue(x, local.date)).length;
        summary.deferred = summary.due;
        return summary;
      }
      try {
        const alert = buildReplyAlert(p, cfg);
        if (!alert.to) throw new Error('No alert email address');
        await sendMail({
          user: cfg.user,
          pass: cfg.pass,
          fromName: cfg.name || '',
          to: alert.to,
          subject: alert.subject,
          body: alert.body,
        });
        summary.alerts.push({ id: p.id, company: p.company, to: alert.to });
      } catch (err) {
        summary.alertErrors.push({
          id: p.id,
          company: p.company,
          error: String(err && err.message ? err.message : err).slice(0, 200),
        });
      }
    }
  }

  if (o.enforceWindow !== false && !summary.inWindow) {
    return summary;
  }

  const due = prospects.filter((p) => isDue(p, local.date));
  summary.due = due.length;
  let attempts = 0;

  for (const p of due) {
    if (summary.sent.length >= max) {
      summary.deferred = due.length - attempts;
      break;
    }
    attempts++;
    const step = (Number(p.autoFollowUps) || 0) + 1;
    try {
      const mail = buildFollowUp(p, step, cfg);
      await sendMail({
        user: cfg.user,
        pass: cfg.pass,
        fromName: cfg.name || '',
        to: mail.to,
        subject: mail.subject,
        body: mail.body,
      });
      let line;
      if (step === 1) {
        const next = addDays(local.date, 7);
        p.followUp = next;
        p.autoFollowUps = 1;
        line = 'Follow-up 1 sent ' + local.date + ' (auto). Next follow-up ' + next + '.';
      } else {
        p.followUp = '';
        p.autoFollowUps = 2;
        line = 'Follow-up 2 sent ' + local.date + ' (auto). Follow-ups done.';
      }
      p.notes = appendNote(p.notes, line, NOTES_MAX);
      p.lastAutoAt = now.toISOString();
      p.updatedAt = now.toISOString();
      await save(p);
      summary.sent.push({ id: p.id, company: p.company, to: mail.to, step: step });
      if (summary.sent.length < max && attempts < due.length && o.delayMs !== 0) {
        const base = Number.isFinite(Number(o.delayMs)) ? Number(o.delayMs) : 2000;
        await sleep(base + Math.floor(Math.random() * 2000));
      }
    } catch (err) {
      // Stop the run on an error (sign-in, connection, inbox check) so we do
      // not hammer the mail server or send in the wrong state.
      summary.errors.push({
        id: p.id,
        company: p.company,
        error: String(err && err.message ? err.message : err).slice(0, 200),
      });
      summary.deferred = due.length - attempts;
      break;
    }
  }
  return summary;
}

module.exports = {
  TZ: TZ,
  MAX_PER_RUN: MAX_PER_RUN,
  localNow: localNow,
  isSendWindow: isSendWindow,
  addDays: addDays,
  firstContactName: firstContactName,
  appendNote: appendNote,
  buildFollowUp: buildFollowUp,
  isDue: isDue,
  isWatched: isWatched,
  buildReplyAlert: buildReplyAlert,
  runFollowUps: runFollowUps,
};
