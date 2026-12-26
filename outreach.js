'use strict';

/*
 * Automatic follow-up worker for sales leads.
 *
 * Every run (also outside the send window) the worker checks the Gmail inbox
 * for every lead it emailed. For each reply it:
 *   - stops the automatic follow-ups for that lead,
 *   - writes a note and saves the reply, the tag, and a ready-to-edit draft,
 *   - sends a short alert email to the owner (warm leads first).
 *
 * It also scans those messages for opt-out words ("stop", "unsubscribe",
 * "remove me"). An opt-out puts the address on the do-not-email list for good.
 * Delivery failure notices (bounces) mark the lead as "Bad email" and stop
 * its follow-ups.
 *
 * Then, on weekdays between 8:00 and 17:00 Pacific time, the worker sends
 * (in this order): approved replies queued in the dashboard, due wake-up
 * emails for "not now" leads, due follow-ups (1, then 2, and 3 when it is
 * turned on), and first emails for "Not called" leads when automatic first
 * emails are on. A hold switch, daily limit (default 25) and bounce-rate
 * pause stop outbound mail. Out-of-office auto-replies never count as replies.
 *
 * It sends at most 12 emails per run. All side effects go through the
 * callbacks given by the server, so the logic can also run as a dry run
 * (list only).
 */

// Pacific time. Los Angeles and Vancouver, BC use the same clock: PST (UTC-8)
// in winter and PDT (UTC-7) in summer, with the same switch dates.
const TZ = process.env.OUTREACH_TZ || 'America/Los_Angeles';
const MAX_PER_RUN = 12;
const DEFAULT_DAILY_MAX = 25;
const BOUNCE_RATE_LIMIT = 0.05;
const BOUNCE_MIN = 2;
const NOTES_MAX = 600;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Reply tags, in the order the owner should answer them.
const REPLY_TAGS = ['interested', 'question', 'other', 'not now', 'opt-out'];
const REPLY_TAG_SET = new Set(REPLY_TAGS);
const TAG_LABELS = { interested: 'Interested', question: 'Question', other: 'Reply', 'not now': 'Not now', 'opt-out': 'Opt out' };
const TAG_RANK = { interested: 0, question: 1, other: 2, 'not now': 3, 'opt-out': 4 };
const REPLY_MARK = 'found a message from';

// Two first-email subject lines for the subject test.
const SUBJECT_A = 'Missed calls at ';
const SUBJECT_B = 'Question about missed calls at ';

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
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + Number(n)));
  return d.getUTCFullYear() + '-' + String(d.getUTCMonth() + 1).padStart(2, '0') + '-' + String(d.getUTCDate()).padStart(2, '0');
}

function daysBetween(fromDate, toDate) {
  const a = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(fromDate || ''));
  const b = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(toDate || ''));
  if (!a || !b) return NaN;
  const ta = Date.UTC(Number(a[1]), Number(a[2]) - 1, Number(a[3]));
  const tb = Date.UTC(Number(b[1]), Number(b[2]) - 1, Number(b[3]));
  return Math.round((tb - ta) / 86400000);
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

function bookingUrl(cfg) {
  const u = String((cfg && cfg.bookingUrl) || '').trim();
  return /^https?:\/\/[^\s]+$/i.test(u) ? u : '';
}

// Short line that lets a lead pick a call time. Empty when no booking link is set.
function bookingLine(cfg) {
  const u = bookingUrl(cfg);
  return u ? 'Or pick a time for a 15-minute call here: ' + u : '';
}

function normTag(tag) {
  const t = String(tag || '').trim().toLowerCase();
  return REPLY_TAG_SET.has(t) ? t : 'other';
}

function isReplyTag(tag) {
  return REPLY_TAG_SET.has(String(tag || '').trim().toLowerCase());
}

function tagLabel(tag) {
  return TAG_LABELS[normTag(tag)] || 'Reply';
}

function tagRank(tag) {
  const t = String(tag || '').trim().toLowerCase();
  return Object.prototype.hasOwnProperty.call(TAG_RANK, t) ? TAG_RANK[t] : TAG_RANK.other;
}

// True when the lead has a reply on record (new fields or an old note).
function isReplied(p) {
  if (!p) return false;
  if (p.replyAt || p.replyTag) return true;
  return String(p.notes || '').indexOf(REPLY_MARK) !== -1;
}

function hasReplyRecord(p) {
  return isReplied(p);
}

// ---------------------------------------------------------------- subject test

function normVariant(v) {
  return String(v || '').trim().toUpperCase() === 'B' ? 'B' : 'A';
}

// First-email subject for a lead (version A or B).
function subjectFor(p, variant) {
  const v = normVariant(variant || (p && p.subjectVariant));
  const company = String((p && p.company) || '').trim() || 'your shop';
  return (v === 'B' ? SUBJECT_B : SUBJECT_A) + company;
}

// Follow-up subject keeps the thread of the first email.
function followUpSubjectFor(p) {
  return 'Re: ' + subjectFor(p);
}

// Sent and replies for each subject version. Opt-outs do not count as replies here.
function subjectStats(prospects) {
  const out = { A: { sent: 0, replies: 0, rate: 0 }, B: { sent: 0, replies: 0, rate: 0 } };
  for (const p of Array.isArray(prospects) ? prospects : []) {
    if (!p || !/^\d{4}-\d{2}-\d{2}$/.test(String(p.emailedOn || ''))) continue;
    const v = normVariant(p.subjectVariant);
    out[v].sent++;
    if (isReplied(p) && normTag(p.replyTag) !== 'opt-out' && p.replyTag !== 'opt-out') out[v].replies++;
  }
  for (const v of ['A', 'B']) out[v].rate = out[v].sent ? out[v].replies / out[v].sent : 0;
  return out;
}

// Returns 'A' or 'B' when one version clearly leads (both have at least
// minPerVariant sends). Returns '' while the test is too close to call.
function subjectLeader(prospects, minPerVariant) {
  const min = Number.isFinite(Number(minPerVariant)) ? Number(minPerVariant) : 5;
  const st = subjectStats(prospects);
  if (st.A.sent < min || st.B.sent < min) return '';
  if (st.A.replies === st.B.replies && st.A.sent === st.B.sent) return '';
  if (st.B.rate > st.A.rate) return 'B';
  if (st.A.rate > st.B.rate) return 'A';
  return '';
}

// Subject version for the next lead. Use the leader when there is one.
// Otherwise use the version with fewer emailed leads, so both versions stay even.
// Only leads with an emailedOn date count: un-emailed leads are not in the test yet.
function nextSubjectVariant(prospects, minPerVariant) {
  const leader = subjectLeader(prospects, minPerVariant);
  if (leader) return leader;
  let a = 0;
  let b = 0;
  for (const p of Array.isArray(prospects) ? prospects : []) {
    if (!p || !/^\d{4}-\d{2}-\d{2}$/.test(String(p.emailedOn || ''))) continue;
    const v = String(p.subjectVariant || '').trim().toUpperCase();
    if (v === 'A') a++;
    else if (v === 'B') b++;
  }
  if (a < b) return 'A';
  if (b < a) return 'B';
  return 'A';
}

// ---------------------------------------------------------------- email text

// Sign-off lines shared by the sales emails. Same text as appendSignoff() in
// public/app.js (name, email · phone, address, opt-out line).
function signoffLines(cfg) {
  const c = cfg || {};
  const lines = [];
  lines.push(c.name || 'Max Bouchard');
  const bits = [c.email, c.phone].filter(Boolean);
  if (bits.length) lines.push(bits.join(' \u00b7 '));
  lines.push(c.address || '');
  lines.push('Do not want more emails? Reply "stop" and I will not email you again.');
  return lines;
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
  } else if (step === 2) {
    lines.push('Last note from me about missed calls at ' + withDot(p.company));
    lines.push('');
    lines.push('The first three shops get setup for $199 (normal $400), then $249 a month. Try it for 14 days. If you do not like it, I refund the setup fee.');
    lines.push('');
    lines.push('Want a spot? Reply "yes" and I will set it up.');
  } else {
    const company = String(p.company || 'your shop').trim().replace(/[.!?]+$/, '');
    lines.push('Should I close the file on missed calls at ' + company + '?');
    lines.push('');
    lines.push('If now is not the time, reply "no" and I will stop. If you want to see how LeadCatcher catches missed calls, reply "yes" and I will set it up.');
  }
  const book = bookingLine(cfg);
  if (book) { lines.push(''); lines.push(book); }
  if (cfg.phone) { lines.push(''); lines.push('Any questions? Text me at ' + cfg.phone + '.'); }
  lines.push('');
  for (const line of signoffLines(cfg)) lines.push(line);
  return {
    to: String(p.email || '').trim(),
    subject: followUpSubjectFor(p),
    body: lines.join('\n'),
  };
}

// First sales email. Same text as outreachEmailFor() in public/app.js.
function buildFirstEmail(p, cfg, variant) {
  const c = cfg || {};
  const lead = p || {};
  const first = firstContactName(lead.contact);
  const origin = c.origin || '';
  const rawFit = String(lead.fitNote || '').trim();
  const fit = rawFit && !/[.!?]$/.test(rawFit) ? rawFit + '.' : rawFit;
  const company = String(lead.company || '').trim();
  const city = String(lead.city || '').trim();
  const lines = [];
  lines.push('Hi ' + (first || 'there') + ',');
  lines.push('');
  lines.push('I came across ' + company + (city ? ' in ' + city : '') + '.' + (fit ? ' I saw on your website: ' + fit : ''));
  lines.push('');
  lines.push('When a call goes to voicemail, most people do not leave a message. They call the next shop. I help HVAC shops catch those customers with LeadCatcher. I give your shop a LeadCatcher number for customers to call. It rings your phone first. If you miss the call, the caller gets a text in under a minute. The AI can also answer the call and send you the problem, name, and address. You install nothing. Any phone works, even an iPhone.');
  lines.push('');
  lines.push('Want one of the first three spots? Reply "yes" and I will set it up.' + (origin ? ' Or try the 2-minute demo: ' + origin + '/phone' : ''));
  const book = bookingLine(c);
  if (book) { lines.push(''); lines.push(book); }
  if (c.phone) { lines.push(''); lines.push('Any questions? Text me at ' + c.phone + '.'); }
  lines.push('');
  lines.push('$199 setup for the first three shops (normal $400), then $249 a month. 14-day refund if you do not like it.');
  lines.push('');
  for (const line of signoffLines(c)) lines.push(line);
  return {
    to: String(lead.email || '').trim(),
    subject: subjectFor(lead, variant),
    body: lines.join('\n'),
  };
}

// Short check-in for a lead that replied "not now" and has a wake-up date.
function buildWakeUp(p, cfg) {
  const c = cfg || {};
  const lead = p || {};
  const first = firstContactName(lead.contact);
  const origin = c.origin || '';
  const lines = [];
  lines.push('Hi ' + (first || 'there') + ',');
  lines.push('');
  lines.push('Just checking back, as you asked. Is now a better time to see how LeadCatcher can catch missed calls at ' + withDot(lead.company));
  lines.push('');
  lines.push('Want one of the first three spots? Reply "yes" and I will set it up.' + (origin ? ' Or try the 2-minute demo: ' + origin + '/phone' : ''));
  const book = bookingLine(c);
  if (book) { lines.push(''); lines.push(book); }
  if (c.phone) { lines.push(''); lines.push('Any questions? Text me at ' + c.phone + '.'); }
  lines.push('');
  for (const line of signoffLines(c)) lines.push(line);
  return {
    to: String(lead.email || '').trim(),
    subject: followUpSubjectFor(lead),
    body: lines.join('\n'),
  };
}

// ---------------------------------------------------------------- reply checks

// Drop quoted text and the old sign-off line from a reply, so "Reply stop" in
// our own quoted email does not look like an opt-out from the lead.
function stripQuoted(text) {
  const lines = String(text || '').replace(/\r\n?/g, '\n').split('\n');
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^\s*>/.test(line)) continue;
    if (/^\s*On .+wrote:\s*$/i.test(line)) break;
    if (/^\s*-{2,}\s*(Original Message|Forwarded message)\s*-{2,}/i.test(line)) break;
    if (/^\s*--\s*$/.test(line)) break;
    if (/Do not want more emails\?/i.test(line)) continue;
    out.push(line);
  }
  return out.join('\n').trim();
}

// True when the lead asks us to stop emailing. "One-stop shop" and other
// normal uses of "stop" do not match.
function isOptOutText(text) {
  const t = stripQuoted(text).toLowerCase();
  if (!t) return false;
  if (/\b(unsubscribe|remove me|take me off|opt me out|opt-out|opt out)\b/.test(t)) return true;
  if (/\b(do not|don'?t|no longer)\s+(email|e-mail|contact|message|text|send)\b/.test(t)) return true;
  if (/\b(stop|quit|end|cease)\s+(email|emails|e-mail|mail|mailing|sending|messaging|texting|contacting|contact)\b/.test(t)) return true;
  if (/\bplease\s+(stop|remove)\b/.test(t)) return true;
  if (/(^|\n)\s*(stop|remove|unsubscribe)\s*[.!]*\s*($|\n)/.test(t)) return true;
  return false;
}

// Rule-based tag for a lead reply.
function classifyReply(text) {
  const raw = String(text || '');
  const t = stripQuoted(raw).toLowerCase();
  if (isOptOutText(raw)) return 'opt-out';
  if (!t) return 'other';
  if (/\b(not interested|no thanks|no thank you|not right now|not now|maybe later|later this year|later this month|next (month|quarter|year|week)|too busy|bad timing|reach out (later|in)|contact me (later|in)|circle back)\b/.test(t)) return 'not now';
  if (/\b(yes|yeah|yep|yup|sure|interested|tell me more|send me more|more info|sounds good|let'?s talk|let'?s do it|book|set (it|this) up|sign me up|how do we start|i'?m in|count me in|call me|give me a call|available|when can you)\b/.test(t)) return 'interested';
  if (/\?/.test(t) || /\b(what|how|when|where|why|who|price|pricing|cost|how much|fee|fees|does it|do you|can you|is it)\b/.test(t)) return 'question';
  return 'other';
}

function cleanSnippet(text, max) {
  return String(text || '').replace(/\s+/g, ' ').trim().slice(0, max || 500);
}

// Ready-to-edit reply kept on the lead and shown in the alert. Used when the
// AI helper is off or fails.
function buildReplyDraft(p, tag, cfg) {
  const c = cfg || {};
  const t = normTag(tag);
  if (t === 'opt-out') return '';
  const lead = p || {};
  const first = firstContactName(lead.contact) || 'there';
  const company = String(lead.company || '').trim();
  const me = c.name || 'Max Bouchard';
  const phone = c.phone || '';
  const url = bookingUrl(c);
  const origin = String(c.origin || '').replace(/\/+$/, '');
  const demo = origin ? origin + '/phone' : '';
  const book = url ? 'You can pick a time that works for you here: ' + url : '';
  const lines = [];
  lines.push('Hi ' + first + ',');
  lines.push('');
  if (t === 'interested') {
    lines.push('Thanks for getting back to me' + (company ? ' about ' + company : '') + '. Great to hear you want to see how it works.');
    lines.push('');
    lines.push('It takes about 15 minutes. I will show you the missed-call text back and the AI voice pickup, and we can set up your LeadCatcher number the same day. What day and time works best for you?');
    if (book) lines.push(book);
    else if (demo) lines.push('You can also try the 2-minute demo first: ' + demo);
  } else if (t === 'question') {
    lines.push('Thanks for your question' + (company ? ' about ' + company : '') + '.');
    lines.push('');
    lines.push('LeadCatcher gives your shop a new number for customers to call. It rings your phone first. If you miss the call, the caller gets a text in under a minute, and the AI can answer and take the problem, name, and address. Setup is $199 for the first three shops (normal $400), then $249 a month. Try it for 14 days; if you do not like it, I refund the setup fee.');
    lines.push('');
    lines.push('I can answer the rest in a quick 15-minute call. What time works for you?');
    if (book) lines.push(book);
  } else if (t === 'not now') {
    lines.push('Thanks for letting me know. I will not keep emailing you.');
    lines.push('');
    lines.push('If missed calls become a problem later, just reply here. The first three spots at $199 setup are open until they fill.');
  } else {
    lines.push('Thanks for your reply. I would be glad to help.');
    lines.push('');
    lines.push('LeadCatcher helps HVAC shops catch missed calls with a text back in under a minute and AI voice pickup. The first three shops get setup for $199 (normal $400), then $249 a month. Want to see a quick 15-minute demo?');
    lines.push('');
    lines.push('What time works for you?');
    if (book) lines.push(book);
  }
  lines.push('');
  lines.push('Thanks,');
  lines.push(me);
  if (phone) lines.push(phone);
  return lines.join('\n').trim();
}

// Short email to the owner when a lead replies. Not a sales email.
function buildReplyAlert(p, cfg) {
  const email = String(p.email || '').trim();
  const company = String(p.company || '').trim() || 'A lead';
  const contact = String(p.contact || '').trim();
  const tag = normTag(p.replyTag);
  const label = tagLabel(tag);
  const lines = [];
  lines.push((contact ? contact + ' at ' : '') + company + ' replied to your email.');
  lines.push('Tag: ' + label);
  lines.push('');
  const snippet = cleanSnippet(p.replySnippet, 400);
  if (snippet) {
    lines.push('Reply: "' + snippet + '"');
    lines.push('');
  }
  if (tag === 'opt-out') {
    lines.push('This lead asked you to stop. The worker added the address to the do-not-email list and stopped all automatic follow-ups.');
  } else {
    if (p.replyDraft) {
      lines.push('Suggested answer (edit before you send):');
      lines.push(String(p.replyDraft).trim());
      lines.push('');
    }
    lines.push('The worker sent nothing to this lead and stopped its automatic follow-ups.');
  }
  lines.push('');
  lines.push('From: ' + email);
  if (p.phone) lines.push('Phone: ' + String(p.phone).trim());
  lines.push('Read and answer in Gmail: https://mail.google.com/mail/u/0/#search/from%3A' + encodeURIComponent(email));
  let subject;
  if (tag === 'interested') subject = 'Hot lead replied: ' + company;
  else if (tag === 'question') subject = 'Lead replied (question): ' + company;
  else if (tag === 'not now') subject = 'Lead replied (not now): ' + company;
  else if (tag === 'opt-out') subject = 'Lead replied (opt-out): ' + company;
  else subject = 'Lead replied: ' + company;
  return {
    to: String(cfg.alertEmail || cfg.email || cfg.user || '').trim(),
    subject: subject,
    body: lines.join('\n'),
  };
}

// ---------------------------------------------------------------- weekly report

function rateText(n, d) {
  const den = Number(d) || 0;
  if (!den) return '0%';
  return Math.round(((Number(n) || 0) / den) * 100) + '%';
}

function emptyWeek() {
  return { sent1: 0, sent2: 0, sent3: 0, approvedReplies: 0, wakeUps: 0, replies: 0, optOuts: 0, bounces: 0, errors: 0, tags: { interested: 0, question: 0, other: 0, 'not now': 0, 'opt-out': 0 } };
}

function sumHistory(history, fromDate, toDate) {
  const out = emptyWeek();
  for (const e of Array.isArray(history) ? history : []) {
    const d = String((e && e.date) || '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) continue;
    if (fromDate && d < fromDate) continue;
    if (toDate && d > toDate) continue;
    out.sent1 += Math.max(0, Number(e.sent1) || 0);
    out.sent2 += Math.max(0, Number(e.sent2) || 0);
    out.sent3 += Math.max(0, Number(e.sent3) || 0);
    out.approvedReplies += Math.max(0, Number(e.approvedReplies) || 0);
    out.wakeUps += Math.max(0, Number(e.wakeUps) || 0);
    out.replies += Math.max(0, Number(e.replies) || 0);
    out.optOuts += Math.max(0, Number(e.optOuts) || 0);
    out.bounces += Math.max(0, Number(e.bounces) || 0);
    out.errors += Math.max(0, Number(e.errors) || 0);
    const tags = e.tags && typeof e.tags === 'object' ? e.tags : {};
    for (const t of REPLY_TAGS) out.tags[t] += Math.max(0, Number(tags[t]) || 0);
  }
  return out;
}

// All-time reply rate by step. Step 0 is the first email, step 1 is
// follow-up 1, step 2 is follow-up 2, step 3 is follow-up 3.
function replyStats(prospects) {
  const out = { emailed: 0, sent1: 0, sent2: 0, sent3: 0, replies: { 0: 0, 1: 0, 2: 0, 3: 0 } };
  for (const p of Array.isArray(prospects) ? prospects : []) {
    if (!p || !/^\d{4}-\d{2}-\d{2}$/.test(String(p.emailedOn || ''))) continue;
    out.emailed++;
    const n = Math.max(0, Number(p.autoFollowUps) || 0);
    if (n >= 1) out.sent1++;
    if (n >= 2) out.sent2++;
    if (n >= 3) out.sent3++;
    if (isReplied(p)) out.replies[Math.min(3, n)]++;
  }
  return out;
}

// Send the weekly report on a weekday from 8:00 local time, at most once every
// 7 days. It starts on the first run because there is no saved date yet.
function weeklyReportDue(lastDate, local) {
  if (!local || local.weekday === 'Sat' || local.weekday === 'Sun') return false;
  if (local.hour < 8) return false;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(lastDate || ''))) return true;
  const diff = daysBetween(lastDate, local.date);
  return Number.isFinite(diff) && diff >= 7;
}

function buildWeeklyReport(opts) {
  const o = opts || {};
  const local = o.local || localNow(new Date());
  const today = local.date;
  const from = addDays(today, -6);
  const prospects = Array.isArray(o.prospects) ? o.prospects : [];
  const history = Array.isArray(o.history) ? o.history : [];
  const week = sumHistory(history, from, today);
  let firstThisWeek = 0;
  for (const p of prospects) {
    const d = String((p && p.emailedOn) || '');
    if (/^\d{4}-\d{2}-\d{2}$/.test(d) && d >= from && d <= today) firstThisWeek++;
  }
  const rs = replyStats(prospects);
  const st = subjectStats(prospects);
  const leader = subjectLeader(prospects);
  // Demos booked and customers won (status YES). This week uses updatedAt.
  const demos = { week: 0, total: 0 };
  const wins = { week: 0, total: 0 };
  for (const p of prospects) {
    if (!p) continue;
    const status = String(p.status || '');
    if (status !== 'Demo booked' && status !== 'YES') continue;
    const bucket = status === 'YES' ? wins : demos;
    bucket.total++;
    const when = String(p.updatedAt || '').slice(0, 10);
    if (/^\d{4}-\d{2}-\d{2}$/.test(when) && when >= from && when <= today) bucket.week++;
  }
  const totalSent = firstThisWeek + week.sent1 + week.sent2 + week.sent3 + week.approvedReplies + week.wakeUps;
  const subject = 'LeadCatcher outreach week: ' + totalSent + ' emails, ' + week.replies + ' replies';
  const lines = [];
  lines.push('LeadCatcher outreach week (' + from + ' to ' + today + ')');
  lines.push('');
  lines.push('Sent this week:');
  lines.push('- First emails: ' + firstThisWeek);
  lines.push('- Follow-up 1: ' + week.sent1);
  lines.push('- Follow-up 2: ' + week.sent2);
  lines.push('- Follow-up 3: ' + week.sent3);
  if (week.approvedReplies) lines.push('- Approved replies: ' + week.approvedReplies);
  if (week.wakeUps) lines.push('- Wake-up emails: ' + week.wakeUps);
  const tagBits = REPLY_TAGS.filter((t) => (week.tags[t] || 0) > 0).map((t) => week.tags[t] + ' ' + tagLabel(t).toLowerCase());
  lines.push('');
  lines.push('Replies this week: ' + week.replies + (tagBits.length ? ' (' + tagBits.join(', ') + ')' : ''));
  lines.push('Demos booked: ' + demos.week + ' this week (' + demos.total + ' total)');
  lines.push('Customers (YES): ' + wins.week + ' this week (' + wins.total + ' total)');
  lines.push('Opt-outs: ' + week.optOuts);
  lines.push('Bad emails (bounces): ' + week.bounces);
  lines.push('Errors: ' + week.errors);
  lines.push('');
  lines.push('Reply rate by step (all time):');
  lines.push('- First email: ' + rs.replies[0] + ' of ' + rs.emailed + ' (' + rateText(rs.replies[0], rs.emailed) + ')');
  lines.push('- Follow-up 1: ' + rs.replies[1] + ' of ' + rs.sent1 + ' (' + rateText(rs.replies[1], rs.sent1) + ')');
  lines.push('- Follow-up 2: ' + rs.replies[2] + ' of ' + rs.sent2 + ' (' + rateText(rs.replies[2], rs.sent2) + ')');
  lines.push('- Follow-up 3: ' + rs.replies[3] + ' of ' + rs.sent3 + ' (' + rateText(rs.replies[3], rs.sent3) + ')');
  lines.push('');
  lines.push('Subject test (all time):');
  lines.push('- A "Missed calls at ...": ' + st.A.sent + ' sent, ' + st.A.replies + ' replied (' + rateText(st.A.replies, st.A.sent) + ')');
  lines.push('- B "Question about missed calls at ...": ' + st.B.sent + ' sent, ' + st.B.replies + ' replied (' + rateText(st.B.replies, st.B.sent) + ')');
  if (leader) lines.push('Leading: version ' + leader + '. New leads get version ' + leader + '.');
  else if (st.A.sent < 5 || st.B.sent < 5) lines.push('Leading: too early to tell. Each version needs at least 5 sends. New leads get the version with fewer sends.');
  else lines.push('Leading: tie. New leads get the version with fewer sends.');
  return {
    subject: subject,
    body: lines.join('\n'),
    data: { from: from, to: today, firstThisWeek: firstThisWeek, week: week, stats: rs, subjectStats: st, leader: leader, demos: demos, wins: wins },
  };
}

// ---------------------------------------------------------------- send loop

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function blockedSet(list) {
  const set = new Set();
  for (const x of Array.isArray(list) ? list : []) {
    const e = String(x && typeof x === 'object' ? x.email : x || '').trim().toLowerCase();
    if (e) set.add(e);
  }
  return set;
}

function isBlockedLead(p, blocked) {
  if (!p) return true;
  if (p.suppressed === true || p.emailBad === true) return true;
  if (blocked && typeof blocked.has === 'function') {
    return blocked.has(String(p.email || '').trim().toLowerCase());
  }
  return false;
}

function isDue(p, today, blocked, thirdEnabled) {
  if (!p || p.status !== 'Emailed') return false;
  if (isBlockedLead(p, blocked)) return false;
  if (!EMAIL_RE.test(String(p.email || '').trim())) return false;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(p.followUp || ''))) return false;
  if (p.followUp > today) return false;
  const maxSteps = thirdEnabled === true ? 3 : 2;
  return (Number(p.autoFollowUps) || 0) < maxSteps;
}

// True when a "not now" lead was sent a wake-up email and may reply to it.
function isWokenWaiting(p) {
  if (!p) return false;
  const done = String(p.wakeDoneFor || '');
  return /^\d{4}-\d{2}-\d{2}$/.test(done) && done === String(p.wakeAt || '');
}

// True when the worker should check the inbox for a reply from this lead:
// we emailed the lead, the address is good, and no reply is on record yet.
// This also covers leads after follow-up 2, so late replies still alert, and
// leads that were sent a wake-up email after a "not now" reply.
function isWatched(p, blocked) {
  if (!p || p.status !== 'Emailed') return false;
  if (isBlockedLead(p, blocked)) return false;
  if (!EMAIL_RE.test(String(p.email || '').trim())) return false;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(p.emailedOn || ''))) return false;
  if (hasReplyRecord(p) && !isWokenWaiting(p)) return false;
  return true;
}

// Sends recorded for one history entry. New entries carry sentTotal; older
// entries only have sent1 and sent2.
function entrySent(e) {
  if (!e || typeof e !== 'object') return 0;
  if (e.sentTotal !== undefined && e.sentTotal !== null && Number.isFinite(Number(e.sentTotal))) {
    return Math.max(0, Number(e.sentTotal));
  }
  const keys = ['sent0', 'sent1', 'sent2', 'sent3', 'approvedReplies', 'wakeUps'];
  let has = false;
  let sum = 0;
  for (const k of keys) {
    if (e[k] !== undefined && e[k] !== null) {
      has = true;
      sum += Math.max(0, Number(e[k]) || 0);
    }
  }
  if (has) return sum;
  return Math.max(0, Number(e.sent1) || 0) + Math.max(0, Number(e.sent2) || 0);
}

// Total outbound sends recorded for one local date.
function dailySent(history, date) {
  let total = 0;
  for (const e of Array.isArray(history) ? history : []) {
    if (!e || typeof e !== 'object') continue;
    if (String(e.date || '') !== String(date || '')) continue;
    total += entrySent(e);
  }
  return total;
}

// Bounce rate over the last 14 days (including today). extraBounces are the
// bounces found in this run. Pause when there are at least 2 bounces and the
// rate is 5% or more.
function bounceStatus(history, today, extraBounces) {
  const from = addDays(today, -13);
  let sends = 0;
  let bounces = Math.max(0, Number(extraBounces) || 0);
  if (from) {
    for (const e of Array.isArray(history) ? history : []) {
      if (!e || typeof e !== 'object') continue;
      const d = String(e.date || '');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || d < from || d > today) continue;
      sends += entrySent(e);
      bounces += Math.max(0, Number(e.bounces) || 0);
    }
  }
  const rate = sends > 0 ? bounces / sends : (bounces > 0 ? 1 : 0);
  const paused = bounces >= BOUNCE_MIN && (sends === 0 || rate >= BOUNCE_RATE_LIMIT);
  return { paused: paused, sends: sends, bounces: bounces, rate: rate };
}

async function runFollowUps(opts) {
  const o = opts || {};
  const now = o.now instanceof Date ? o.now : new Date(o.now || Date.now());
  const cfg = o.cfg || {};
  const prospects = Array.isArray(o.prospects) ? o.prospects : [];
  const blocked = blockedSet(o.suppressions);
  const local = localNow(now);
  const summary = {
    ok: true,
    paused: '',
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
    replies: [],
    optOuts: [],
    bounces: [],
    errors: [],
    alertErrors: [],
    deferred: 0,
  };
  const thirdOn = cfg.thirdFollowUp === true;

  const describe = (p) => ({
    id: p.id,
    company: p.company,
    to: p.email,
    step: (Number(p.autoFollowUps) || 0) + 1,
    followUp: p.followUp,
  });

  const dueNow = () => prospects.filter((p) => isDue(p, local.date, blocked, thirdOn));

  if (o.dryRun) {
    const due = dueNow();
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
  const fetchMessages = o.fetchMessages;
  const findReplies = o.findReplies;
  const hasReply = o.hasReply;
  const findBounces = o.findBounces;
  const assist = o.assist;
  if (typeof sendMail !== 'function') throw new Error('No mail sender');

  const pendingAlerts = [];

  // Send the reply alerts after the leads are saved. Warm leads go first.
  async function flushAlerts() {
    pendingAlerts.sort((a, b) => (tagRank(a.replyTag) - tagRank(b.replyTag)) || String(a.company || '').localeCompare(String(b.company || '')));
    while (pendingAlerts.length) {
      const p = pendingAlerts.shift();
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
        summary.alerts.push({ id: p.id, company: p.company, to: alert.to, tag: normTag(p.replyTag) });
      } catch (err) {
        summary.alertErrors.push({
          id: p.id,
          company: p.company,
          error: String(err && err.message ? err.message : err).slice(0, 200),
        });
      }
    }
  }

  function failInbox(label, err) {
    summary.errors.push({ id: '', company: '', error: String(label + ': ' + (err && err.message ? err.message : err)).slice(0, 200) });
    summary.due = dueNow().length;
    summary.deferred = summary.due;
  }

  const emailOf = (p) => String((p && p.email) || '').trim();
  const sinceFor = (p) => {
    if (isWokenWaiting(p)) return addDays(p.wakeDoneFor, -1);
    if (p.replyAt) {
      const rd = String(p.replyAt).slice(0, 10);
      if (/^\d{4}-\d{2}-\d{2}$/.test(rd)) return addDays(rd, -1);
    }
    return p.emailedOn ? addDays(p.emailedOn, -2) : '';
  };

  // Every lead we emailed. We check all of them for opt-out words, and the
  // ones without a reply on record for new replies.
  const inboxTargets = prospects.filter((p) => p && p.status === 'Emailed' && !isBlockedLead(p, blocked) &&
    EMAIL_RE.test(emailOf(p)) && /^\d{4}-\d{2}-\d{2}$/.test(String(p.emailedOn || '')));

  let groups = [];
  if (inboxTargets.length && (typeof fetchMessages === 'function' || typeof findReplies === 'function' || typeof hasReply === 'function')) {
    try {
      if (typeof fetchMessages === 'function') {
        const raw = await fetchMessages(inboxTargets.map((p) => ({ id: p.id, email: emailOf(p), since: sinceFor(p) })));
        for (const g of Array.isArray(raw) ? raw : []) {
          const addr = String((g && (g.email || g.from)) || '').trim().toLowerCase();
          if (!addr) continue;
          groups.push({ email: addr, messages: Array.isArray(g.messages) ? g.messages : [] });
        }
      } else if (typeof findReplies === 'function') {
        const raw = await findReplies(inboxTargets.map((p) => ({ id: p.id, email: emailOf(p), since: sinceFor(p) })));
        for (const r of Array.isArray(raw) ? raw : []) {
          const addr = String(typeof r === 'string' ? r : ((r && (r.email || r.from)) || '')).trim().toLowerCase();
          if (addr) groups.push({ email: addr, messages: [{ text: '', from: addr }] });
        }
      } else {
        for (const p of inboxTargets) {
          if (await hasReply(emailOf(p), sinceFor(p))) groups.push({ email: emailOf(p).toLowerCase(), messages: [{ text: '', from: emailOf(p) }] });
        }
      }
    } catch (err) {
      // Do not send follow-ups when the inbox check fails.
      failInbox('Inbox check', err);
      return summary;
    }
  }

  const byEmail = new Map();
  for (const g of groups) byEmail.set(g.email, g.messages);
  const handled = new Set();
  let saveFailed = false;

  // Text of real messages only. Out-of-office and other automatic replies are skipped.
  function messageTexts(messages) {
    return (Array.isArray(messages) ? messages : [])
      .filter((m) => !(m && typeof m === 'object' && m.autoReply === true))
      .map((m) => String((m && typeof m === 'object' ? (m.text || m.body || m.snippet) : m) || '').trim())
      .filter(Boolean);
  }

  async function saveReplyOrOptOut(p, forceOptOut, messages) {
    const email = emailOf(p);
    const texts = messageTexts(messages);
    const newestRaw = texts.length ? texts[texts.length - 1] : '';
    const newestClean = stripQuoted(newestRaw) || newestRaw;
    const optOutByText = forceOptOut || texts.some((t) => isOptOutText(t));
    const ruleTag = optOutByText ? 'opt-out' : classifyReply(newestClean);
    let tag = ruleTag;
    let draft = '';
    if (tag !== 'opt-out' && typeof assist === 'function') {
      try {
        const a = await assist({ id: p.id, company: p.company, contact: p.contact, email: email, phone: p.phone, message: newestClean.slice(0, 3000) });
        if (a) {
          const at = String(a.tag || '').trim().toLowerCase();
          // A clear yes stays warm, even when the lead also asks a price question.
          if (isReplyTag(at)) tag = (ruleTag === 'interested' && at !== 'opt-out') ? 'interested' : at;
          if (tag !== 'opt-out' && typeof a.draft === 'string' && a.draft.trim()) draft = a.draft.trim().slice(0, 1200);
        }
      } catch (err) {
        // The helper is optional. Use the built-in tag and draft.
      }
    }
    const isOptOut = forceOptOut || tag === 'opt-out';
    if (isOptOut) tag = 'opt-out';
    if (!isOptOut) draft = draft || buildReplyDraft(p, tag, cfg);
    const replyAt = now.toISOString();
    const snippet = cleanSnippet(newestClean, 500);
    const step = (Number(p.autoFollowUps) || 0) + 1;
    const wasWoken = isWokenWaiting(p);
    const prev = {
      notes: p.notes, followUp: p.followUp, status: p.status,
      replyAt: p.replyAt, replyTag: p.replyTag, replySnippet: p.replySnippet, replyDraft: p.replyDraft,
      lastAutoAt: p.lastAutoAt, updatedAt: p.updatedAt,
      wakeAt: p.wakeAt, wakeDoneFor: p.wakeDoneFor, wakeSentAt: p.wakeSentAt,
    };
    try {
      if (isOptOut) {
        p.status = 'Do not call';
        p.notes = appendNote(p.notes, 'Reply found ' + local.date + ' (opt-out). Lead asked to stop. Added to the do-not-email list. Follow-ups stopped.', NOTES_MAX);
        summary.skipped.push({ id: p.id, company: p.company, to: email, step: step, reason: 'opted out' });
        summary.optOuts.push({ id: p.id, company: p.company, to: email });
      } else {
        p.notes = appendNote(p.notes, 'Reply found ' + local.date + ' (' + tagLabel(tag).toLowerCase() + '). Read the reply. Follow-ups stopped.', NOTES_MAX);
        summary.skipped.push({ id: p.id, company: p.company, to: email, step: step, reason: 'reply in inbox' });
      }
      p.followUp = '';
      p.replyAt = replyAt;
      p.replyTag = tag;
      p.replySnippet = snippet;
      p.replyDraft = isOptOut ? '' : draft;
      p.lastAutoAt = replyAt;
      p.updatedAt = replyAt;
      // A reply to a wake-up email closes that wake-up cycle.
      if (wasWoken) {
        p.wakeAt = '';
        p.wakeDoneFor = '';
        p.wakeSentAt = '';
      }
      await save(p);
      summary.replies.push({ id: p.id, company: p.company, tag: tag });
      pendingAlerts.push(p);
      handled.add(p.id);
      return true;
    } catch (err) {
      Object.assign(p, prev);
      summary.errors.push({ id: p.id, company: p.company, error: String(err && err.message ? err.message : err).slice(0, 200) });
      saveFailed = true;
      return false;
    }
  }

  // 1) Opt-out scan for every emailed lead, also leads with an earlier reply.
  for (const p of inboxTargets) {
    if (handled.has(p.id)) continue;
    const msgs = byEmail.get(emailOf(p).toLowerCase());
    if (!msgs || !msgs.length) continue;
    if (!messageTexts(msgs).some((t) => isOptOutText(t))) continue;
    const ok = await saveReplyOrOptOut(p, true, msgs);
    if (!ok) break;
  }

  // 2) New replies for every lead without a reply on record.
  if (!saveFailed) {
    const watched = inboxTargets.filter((p) => isWatched(p, blocked) && !handled.has(p.id));
    for (const p of watched) {
      const msgs = byEmail.get(emailOf(p).toLowerCase());
      // Auto-replies (out of office) are not real replies.
      if (!msgs || !msgs.length || !messageTexts(msgs).length) continue;
      const ok = await saveReplyOrOptOut(p, false, msgs);
      if (!ok) break;
    }
  }

  await flushAlerts();
  if (saveFailed) {
    summary.due = dueNow().length;
    summary.deferred = summary.due;
    return summary;
  }

  // 3) Bounce check: delivery failure notices since two weeks ago.
  if (typeof findBounces === 'function') {
    let bounceMsgs = [];
    try {
      const res = await findBounces(addDays(local.date, -14));
      bounceMsgs = Array.isArray(res) ? res : [];
    } catch (err) {
      failInbox('Bounce check', err);
      return summary;
    }
    if (bounceMsgs.length) {
      const targets = new Map();
      for (const p of prospects) {
        if (!p || p.status !== 'Emailed' || isBlockedLead(p, blocked)) continue;
        if (hasReplyRecord(p)) continue;
        const key = emailOf(p).toLowerCase();
        if (EMAIL_RE.test(key) && !targets.has(key)) targets.set(key, p);
      }
      for (const m of bounceMsgs) {
        const text = String(typeof m === 'string' ? m : ((m && m.text) || ''));
        if (!text) continue;
        const found = new Set();
        const re = /[A-Za-z0-9._%+'-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
        let mm;
        while ((mm = re.exec(text))) found.add(mm[0].toLowerCase());
        for (const addr of found) {
          const p = targets.get(addr);
          if (!p || handled.has(p.id)) continue;
          const step = (Number(p.autoFollowUps) || 0) + 1;
          const prev = { notes: p.notes, followUp: p.followUp, status: p.status, emailBad: p.emailBad, lastAutoAt: p.lastAutoAt, updatedAt: p.updatedAt };
          try {
            p.status = 'Bad email';
            p.emailBad = true;
            p.followUp = '';
            p.notes = appendNote(p.notes, 'Email bounced ' + local.date + ' (the address was rejected). Follow-ups stopped. Check the email address.', NOTES_MAX);
            p.lastAutoAt = now.toISOString();
            p.updatedAt = now.toISOString();
            await save(p);
            summary.bounces.push({ id: p.id, company: p.company, to: emailOf(p) });
            summary.skipped.push({ id: p.id, company: p.company, to: emailOf(p), step: step, reason: 'email bounced' });
            handled.add(p.id);
            targets.delete(addr);
          } catch (err) {
            Object.assign(p, prev);
            summary.errors.push({ id: p.id, company: p.company, error: String(err && err.message ? err.message : err).slice(0, 200) });
            saveFailed = true;
            break;
          }
        }
        if (saveFailed) break;
      }
      if (saveFailed) {
        summary.due = dueNow().length;
        summary.deferred = summary.due;
        return summary;
      }
    }
  }

  if (o.enforceWindow !== false && !summary.inWindow) {
    return summary;
  }

  const due = dueNow();
  summary.due = due.length;

  const history = Array.isArray(o.history) ? o.history : (Array.isArray(cfg.history) ? cfg.history : []);

  // Hold for review: stop all outbound mail. Replies and opt-outs above still update.
  if (cfg.holdSends === true) {
    summary.paused = 'hold';
    summary.message = 'Paused: hold for review is on.';
    summary.deferred = due.length;
    return summary;
  }

  // High bounce rate: stop outbound mail so the list can be checked.
  if (cfg.bouncePause !== false) {
    const bs = bounceStatus(history, local.date, summary.bounces.length);
    if (bs.paused) {
      summary.paused = 'bounces';
      summary.message = ('Paused: high bounce rate in the last 14 days (' + bs.bounces + ' bounces of ' + bs.sends + ' sends). Check email addresses, then turn off bounce pause or lower bounces.').slice(0, 200);
      summary.deferred = due.length;
      return summary;
    }
  }

  // Daily limit counts every outbound mail the worker sent today (all steps).
  const rawDaily = Number(cfg.dailyMax);
  const dailyMax = Number.isFinite(rawDaily) ? Math.max(1, Math.min(100, Math.round(rawDaily))) : DEFAULT_DAILY_MAX;
  const sentToday = dailySent(history, local.date);
  const remaining = Math.max(0, dailyMax - sentToday);
  if (remaining <= 0) {
    summary.message = 'Daily send limit reached (' + dailyMax + ').';
    summary.deferred = due.length;
    return summary;
  }
  const limit = Math.min(max, remaining);
  const budgetLeft = () => summary.sent.length < limit;

  const unsubHeaders = EMAIL_RE.test(String(cfg.user || '').trim())
    ? { 'List-Unsubscribe': '<mailto:' + String(cfg.user).trim() + '?subject=unsubscribe>' }
    : null;
  async function sendSalesMail(mail) {
    const opts = {
      user: cfg.user,
      pass: cfg.pass,
      fromName: cfg.name || '',
      to: mail.to,
      subject: mail.subject,
      body: mail.body,
    };
    if (unsubHeaders) opts.headers = unsubHeaders;
    return sendMail(opts);
  }
  let pauseNext = false;
  let outboundStopped = false;
  async function waitTurn() {
    if (!pauseNext || o.delayMs === 0) return;
    const base = Number.isFinite(Number(o.delayMs)) ? Number(o.delayMs) : 2000;
    await sleep(base + Math.floor(Math.random() * 2000));
  }
  function noteError(p, err) {
    summary.errors.push({
      id: p.id,
      company: p.company,
      error: String(err && err.message ? err.message : err).slice(0, 200),
    });
    outboundStopped = true;
  }

  // 1) Approved replies queued by the owner in the Replies tab.
  const queued = prospects.filter((p) => p && !['Do not call', 'Bad email', 'No'].includes(p.status) && p.replyTag !== 'opt-out' &&
    String(p.replyQueuedAt || '').trim() && String(p.replySendText || '').trim() &&
    EMAIL_RE.test(emailOf(p)) && !isBlockedLead(p, blocked));
  for (const p of queued) {
    if (outboundStopped || !budgetLeft()) break;
    const prev = {
      notes: p.notes, replyQueuedAt: p.replyQueuedAt, replySentAt: p.replySentAt,
      lastAutoAt: p.lastAutoAt, updatedAt: p.updatedAt,
    };
    try {
      await waitTurn();
      await sendSalesMail({ to: emailOf(p), subject: 'Re: ' + subjectFor(p), body: String(p.replySendText).trim() });
      pauseNext = true;
      p.replyQueuedAt = '';
      p.replySentAt = now.toISOString();
      p.lastAutoAt = now.toISOString();
      p.updatedAt = now.toISOString();
      p.notes = appendNote(p.notes, 'Approved reply sent ' + local.date + ' (auto).', NOTES_MAX);
      await save(p);
      summary.sent.push({ id: p.id, company: p.company, to: emailOf(p), step: 'reply' });
    } catch (err) {
      Object.assign(p, prev);
      noteError(p, err);
      break;
    }
  }

  // 2) Wake-up emails for "not now" leads whose date has come.
  const waking = prospects.filter((p) => p && p.status === 'Emailed' && p.replyTag !== 'opt-out' &&
    /^\d{4}-\d{2}-\d{2}$/.test(String(p.wakeAt || '')) && p.wakeAt <= local.date && p.wakeDoneFor !== p.wakeAt &&
    EMAIL_RE.test(emailOf(p)) && !isBlockedLead(p, blocked) && !summary.sent.some((s) => s.id === p.id));
  for (const p of waking) {
    if (outboundStopped || !budgetLeft()) break;
    const prev = {
      notes: p.notes, wakeAt: p.wakeAt, wakeDoneFor: p.wakeDoneFor, wakeSentAt: p.wakeSentAt,
      lastAutoAt: p.lastAutoAt, updatedAt: p.updatedAt,
    };
    try {
      await waitTurn();
      const mail = buildWakeUp(p, cfg);
      await sendSalesMail(mail);
      pauseNext = true;
      p.wakeDoneFor = p.wakeAt;
      p.wakeSentAt = now.toISOString();
      p.lastAutoAt = now.toISOString();
      p.updatedAt = now.toISOString();
      p.notes = appendNote(p.notes, 'Wake-up email sent ' + local.date + ' (auto).', NOTES_MAX);
      await save(p);
      summary.sent.push({ id: p.id, company: p.company, to: mail.to, step: 'wake' });
    } catch (err) {
      Object.assign(p, prev);
      noteError(p, err);
      break;
    }
  }

  // 3) Follow-ups that are due (follow-up 1, 2, and 3 when it is turned on).
  for (const p of due) {
    if (outboundStopped || !budgetLeft()) break;
    const step = (Number(p.autoFollowUps) || 0) + 1;
    const prev = {
      notes: p.notes, followUp: p.followUp, autoFollowUps: p.autoFollowUps,
      lastAutoAt: p.lastAutoAt, updatedAt: p.updatedAt,
    };
    try {
      await waitTurn();
      const mail = buildFollowUp(p, step, cfg);
      await sendSalesMail(mail);
      pauseNext = true;
      let line;
      if (step === 1) {
        const next = addDays(local.date, 7);
        p.followUp = next;
        p.autoFollowUps = 1;
        line = 'Follow-up 1 sent ' + local.date + ' (auto). Next follow-up ' + next + '.';
      } else if (step === 2) {
        p.autoFollowUps = 2;
        if (thirdOn) {
          const next = addDays(local.date, 7);
          p.followUp = next;
          line = 'Follow-up 2 sent ' + local.date + ' (auto). Next follow-up ' + next + '.';
        } else {
          p.followUp = '';
          line = 'Follow-up 2 sent ' + local.date + ' (auto). Follow-ups done.';
        }
      } else {
        p.followUp = '';
        p.autoFollowUps = 3;
        line = 'Follow-up 3 sent ' + local.date + ' (auto). Follow-ups done.';
      }
      p.notes = appendNote(p.notes, line, NOTES_MAX);
      p.lastAutoAt = now.toISOString();
      p.updatedAt = now.toISOString();
      await save(p);
      summary.sent.push({ id: p.id, company: p.company, to: mail.to, step: step });
    } catch (err) {
      // Stop the run on an error (sign-in, connection, inbox check) so we do
      // not hammer the mail server or send in the wrong state.
      Object.assign(p, prev);
      noteError(p, err);
      break;
    }
  }

  // 4) First emails (only when automatic first emails are on).
  if (!outboundStopped && cfg.autoFirst === true) {
    const firsts = prospects.filter((p) => p && p.status === 'Not called' &&
      EMAIL_RE.test(emailOf(p)) && !isBlockedLead(p, blocked) && !isReplied(p));
    for (const p of firsts) {
      if (outboundStopped || !budgetLeft()) break;
      const variant = nextSubjectVariant(prospects, 5);
      const prev = {
        notes: p.notes, status: p.status, emailedOn: p.emailedOn, followUp: p.followUp,
        autoFollowUps: p.autoFollowUps, subjectVariant: p.subjectVariant,
        lastAutoAt: p.lastAutoAt, updatedAt: p.updatedAt,
      };
      try {
        await waitTurn();
        const mail = buildFirstEmail(p, cfg, variant);
        await sendSalesMail(mail);
        pauseNext = true;
        const next = addDays(local.date, 2);
        p.subjectVariant = variant;
        p.status = 'Emailed';
        p.emailedOn = local.date;
        p.followUp = next;
        p.autoFollowUps = 0;
        p.lastAutoAt = now.toISOString();
        p.updatedAt = now.toISOString();
        p.notes = appendNote(p.notes, 'First email sent ' + local.date + ' (auto). Follow-up ' + next + '.', NOTES_MAX);
        await save(p);
        summary.sent.push({ id: p.id, company: p.company, to: mail.to, step: 0 });
      } catch (err) {
        Object.assign(p, prev);
        noteError(p, err);
        break;
      }
    }
  }

  summary.deferred = dueNow().length;
  return summary;
}

module.exports = {
  TZ: TZ,
  MAX_PER_RUN: MAX_PER_RUN,
  DEFAULT_DAILY_MAX: DEFAULT_DAILY_MAX,
  REPLY_TAGS: REPLY_TAGS,
  localNow: localNow,
  isSendWindow: isSendWindow,
  addDays: addDays,
  daysBetween: daysBetween,
  firstContactName: firstContactName,
  appendNote: appendNote,
  bookingUrl: bookingUrl,
  bookingLine: bookingLine,
  normTag: normTag,
  isReplyTag: isReplyTag,
  tagLabel: tagLabel,
  tagRank: tagRank,
  isReplied: isReplied,
  subjectFor: subjectFor,
  followUpSubjectFor: followUpSubjectFor,
  subjectStats: subjectStats,
  subjectLeader: subjectLeader,
  nextSubjectVariant: nextSubjectVariant,
  buildFollowUp: buildFollowUp,
  buildFirstEmail: buildFirstEmail,
  buildWakeUp: buildWakeUp,
  signoffLines: signoffLines,
  stripQuoted: stripQuoted,
  isOptOutText: isOptOutText,
  classifyReply: classifyReply,
  buildReplyDraft: buildReplyDraft,
  buildReplyAlert: buildReplyAlert,
  replyStats: replyStats,
  weeklyReportDue: weeklyReportDue,
  sumHistory: sumHistory,
  buildWeeklyReport: buildWeeklyReport,
  sleep: sleep,
  blockedSet: blockedSet,
  isDue: isDue,
  isWatched: isWatched,
  isWokenWaiting: isWokenWaiting,
  dailySent: dailySent,
  bounceStatus: bounceStatus,
  runFollowUps: runFollowUps,
};
