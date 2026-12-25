'use strict';

/*
 * Small mail helper for the automatic follow-up worker.
 * Zero npm dependencies. It talks SMTP and IMAP over TLS to Gmail with a
 * Gmail App Password.
 *
 * - sendMail(): sends one plain-text email through smtp.gmail.com:465.
 * - findRepliesFrom(): asks imap.gmail.com:993 which addresses in a list
 *   have a message in the Gmail inbox since a date. One sign-in for the list.
 * - hasReplyFrom(): the same check for one address.
 *   The worker uses these to stop automatic follow-ups when a lead replied
 *   and to send a reply alert.
 */

const tls = require('tls');
const crypto = require('crypto');

const SMTP_HOST = process.env.SMTP_HOST || 'smtp.gmail.com';
const SMTP_PORT = Number(process.env.SMTP_PORT || 465);
const IMAP_HOST = process.env.IMAP_HOST || 'imap.gmail.com';
const IMAP_PORT = Number(process.env.IMAP_PORT || 993);
const NET_TIMEOUT_MS = 25000;

function connectTls(host, port, timeoutMs) {
  return new Promise((resolve, reject) => {
    const socket = tls.connect({ host, port, servername: host });
    let done = false;
    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      socket.destroy();
      reject(new Error('Mail server connection timed out'));
    }, timeoutMs || NET_TIMEOUT_MS);
    socket.once('secureConnect', () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      socket.setTimeout(timeoutMs || NET_TIMEOUT_MS, () => socket.destroy(new Error('Mail server connection timed out')));
      socket.on('error', () => {});
      resolve(socket);
    });
    socket.once('error', (err) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      reject(err);
    });
  });
}

// ---------------------------------------------------------------- SMTP

function smtpReader(socket) {
  const responses = [];
  const waiters = [];
  let buf = '';
  let cur = [];
  let dead = null;

  function fail(err) {
    if (!dead) dead = err;
    while (waiters.length) waiters.shift().reject(dead);
  }

  function onLine(line) {
    if (/^\d{3}-/.test(line)) {
      cur.push(line);
      return;
    }
    if (/^\d{3}(?: |$)/.test(line)) {
      cur.push(line);
      const text = cur.join('\n');
      cur = [];
      const resp = { code: Number(line.slice(0, 3)), text: text };
      if (waiters.length) waiters.shift().resolve(resp);
      else responses.push(resp);
    }
  }

  socket.setEncoding('utf8');
  socket.on('data', (chunk) => {
    buf += chunk;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).replace(/\r$/, '');
      buf = buf.slice(i + 1);
      onLine(line);
    }
  });
  socket.on('error', (err) => fail(err));
  socket.on('close', () => fail(new Error('Mail server closed the connection')));

  return {
    next() {
      if (responses.length) return Promise.resolve(responses.shift());
      if (dead) return Promise.reject(dead);
      return new Promise((resolve, reject) => waiters.push({ resolve: resolve, reject: reject }));
    },
    send(line) {
      socket.write(line + '\r\n');
    },
  };
}

function shortReply(text) {
  const last = String(text || '').split('\n').pop() || 'no answer';
  return last.replace(/^\d{3}[ -]?/, '').slice(0, 160);
}

async function expectCode(reader, allowed, label) {
  const r = await reader.next();
  if (!allowed.includes(r.code)) throw new Error(label + ' failed: ' + shortReply(r.text));
  return r;
}

function encodeWord(value) {
  const v = String(value || '');
  if (/^[\x20-\x7E]*$/.test(v)) return v;
  return '=?UTF-8?B?' + Buffer.from(v, 'utf8').toString('base64') + '?=';
}

function headerSafe(value) {
  return String(value == null ? '' : value).replace(/[\r\n]+/g, ' ').trim();
}

function buildMessage(opts) {
  const user = headerSafe(opts.user);
  const to = headerSafe(opts.to);
  const fromName = headerSafe(opts.fromName);
  const subject = headerSafe(opts.subject);
  const domain = user.split('@')[1] || 'localhost';
  const id = '<' + crypto.randomBytes(12).toString('hex') + '.' + Date.now().toString(36) + '@' + domain + '>';
  const from = fromName ? encodeWord(fromName) + ' <' + user + '>' : user;
  const b64 = Buffer.from(String(opts.body || ''), 'utf8').toString('base64').replace(/.{1,76}/g, '$&\r\n').trim();
  const headers = [
    'From: ' + from,
    'To: ' + to,
    'Subject: ' + encodeWord(subject),
    'Date: ' + new Date().toUTCString(),
    'Message-ID: ' + id,
    'Reply-To: ' + user,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
  ];
  return { id: id, text: headers.join('\r\n') + '\r\n\r\n' + b64 };
}

async function sendMail(opts) {
  const o = opts || {};
  const user = headerSafe(o.user);
  const pass = String(o.pass || '');
  const to = headerSafe(o.to);
  if (!user || !pass) throw new Error('Gmail sending is not set up');
  if (!/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(to)) throw new Error('Bad recipient address');
  if (!/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(user)) throw new Error('Bad Gmail address');
  const msg = buildMessage({ fromName: o.fromName, user: user, to: to, subject: o.subject, body: o.body });
  const socket = await connectTls(o.host || SMTP_HOST, o.port || SMTP_PORT, o.timeoutMs);
  const reader = smtpReader(socket);
  try {
    await expectCode(reader, [220], 'SMTP greeting');
    reader.send('EHLO leadcatcher.local');
    await expectCode(reader, [250], 'SMTP hello');
    reader.send('AUTH LOGIN');
    await expectCode(reader, [334], 'SMTP login');
    reader.send(Buffer.from(user, 'utf8').toString('base64'));
    await expectCode(reader, [334], 'SMTP login');
    reader.send(Buffer.from(pass, 'utf8').toString('base64'));
    await expectCode(reader, [235], 'Gmail sign-in (check the App Password)');
    reader.send('MAIL FROM:<' + user + '>');
    await expectCode(reader, [250], 'Sender');
    reader.send('RCPT TO:<' + to + '>');
    await expectCode(reader, [250, 251], 'Recipient');
    reader.send('DATA');
    await expectCode(reader, [354], 'Message start');
    reader.send(msg.text.replace(/\r\n\./g, '\r\n..') + '\r\n.');
    await expectCode(reader, [250], 'Send');
    reader.send('QUIT');
    return { ok: true, messageId: msg.id };
  } finally {
    try { socket.end(); } catch (e) {}
    setTimeout(() => { try { socket.destroy(); } catch (e) {} }, 2000).unref();
  }
}

// ---------------------------------------------------------------- IMAP

function imapQuote(value) {
  return '"' + String(value == null ? '' : value).replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
}

const IMAP_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function imapDate(isoDate) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(isoDate || ''));
  if (!m) return '';
  return Number(m[3]) + '-' + IMAP_MONTHS[Number(m[2]) - 1] + '-' + m[1];
}

function imapReader(socket) {
  let buf = '';
  let lines = [];
  let waiter = null;
  let dead = null;

  function fail(err) {
    if (!dead) dead = err;
    if (waiter) {
      const w = waiter;
      waiter = null;
      w.reject(dead);
    }
  }

  function pushLine(line) {
    lines.push(line);
    if (waiter && new RegExp('^' + waiter.tag + ' (OK|NO|BAD)\\b', 'i').test(line)) {
      const w = waiter;
      waiter = null;
      const out = lines.slice();
      lines = [];
      w.resolve(out);
    }
  }

  socket.setEncoding('utf8');
  socket.on('data', (chunk) => {
    buf += chunk;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).replace(/\r$/, '');
      buf = buf.slice(i + 1);
      pushLine(line);
    }
  });
  socket.on('error', (err) => fail(err));
  socket.on('close', () => fail(new Error('Mail server closed the connection')));

  return {
    until(tag) {
      const re = new RegExp('^' + tag + ' (OK|NO|BAD)\\b', 'i');
      const idx = lines.findIndex((l) => re.test(l));
      if (idx >= 0) {
        const out = lines.slice(0, idx + 1);
        lines = lines.slice(idx + 1);
        return Promise.resolve(out);
      }
      if (dead) return Promise.reject(dead);
      if (waiter) return Promise.reject(new Error('Mailbox check is busy'));
      return new Promise((resolve, reject) => {
        waiter = { tag: tag, resolve: resolve, reject: reject };
      });
    },
  };
}

async function imapCommand(socket, reader, tag, text) {
  socket.write(tag + ' ' + text + '\r\n');
  const lines = await reader.until(tag);
  const tagged = lines[lines.length - 1] || '';
  if (!new RegExp('^' + tag + ' OK\\b', 'i').test(tagged)) {
    throw new Error('Mailbox command failed: ' + tagged.slice(0, 120));
  }
  return lines;
}

const ADDR_RE = /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/;

// Returns the addresses from `items` ([{ email, since }]) that have at least
// one message in the Gmail inbox, since `since` (YYYY-MM-DD) when given.
// Opens one IMAP connection and runs one search for each address.
async function findRepliesFrom(opts) {
  const o = opts || {};
  const user = headerSafe(o.user);
  const pass = String(o.pass || '');
  if (!user || !pass) throw new Error('Gmail inbox check is not set up');
  const found = [];
  const seen = new Set();
  const items = [];
  for (const it of Array.isArray(o.items) ? o.items : []) {
    const from = headerSafe(it && it.email);
    const key = from.toLowerCase();
    if (!ADDR_RE.test(from) || seen.has(key)) continue;
    seen.add(key);
    items.push({ from: from, since: imapDate(it.since) });
  }
  if (!items.length) return found;
  const socket = await connectTls(o.host || IMAP_HOST, o.port || IMAP_PORT, o.timeoutMs);
  const reader = imapReader(socket);
  let tagN = 0;
  const tag = () => 'a' + (++tagN);
  try {
    const t1 = tag();
    socket.write(t1 + ' LOGIN ' + imapQuote(user) + ' ' + imapQuote(pass) + '\r\n');
    const loginLines = await reader.until(t1);
    if (!new RegExp('^' + t1 + ' OK\\b', 'i').test(loginLines[loginLines.length - 1] || '')) {
      throw new Error('Gmail inbox sign-in failed (check the App Password)');
    }
    await imapCommand(socket, reader, tag(), 'EXAMINE "INBOX"');
    for (const item of items) {
      const t = tag();
      const search = 'UID SEARCH ' + (item.since ? 'SINCE ' + item.since + ' ' : '') + 'FROM ' + imapQuote(item.from);
      socket.write(t + ' ' + search + '\r\n');
      const lines = await reader.until(t);
      const tagged = lines[lines.length - 1] || '';
      if (!new RegExp('^' + t + ' OK\\b', 'i').test(tagged)) {
        throw new Error('Gmail inbox search failed: ' + tagged.slice(0, 120));
      }
      let hit = false;
      for (const line of lines) {
        const m = /^\* SEARCH\b(.*)$/i.exec(line);
        if (!m) continue;
        if (m[1].trim().split(/\s+/).some((tok) => /^\d+$/.test(tok))) {
          hit = true;
          break;
        }
      }
      if (hit) found.push(item.from);
    }
    return found;
  } finally {
    try {
      socket.write(tag() + ' LOGOUT\r\n');
      socket.end();
    } catch (e) {}
    setTimeout(() => { try { socket.destroy(); } catch (e) {} }, 2000).unref();
  }
}

// True when the Gmail inbox has at least one message from `from`, since
// `since` (YYYY-MM-DD) when given.
async function hasReplyFrom(opts) {
  const o = opts || {};
  const user = headerSafe(o.user);
  const pass = String(o.pass || '');
  const from = headerSafe(o.from);
  if (!user || !pass) throw new Error('Gmail inbox check is not set up');
  if (!ADDR_RE.test(from)) return false;
  const found = await findRepliesFrom({
    user: user,
    pass: pass,
    items: [{ email: from, since: o.since }],
    host: o.host,
    port: o.port,
    timeoutMs: o.timeoutMs,
  });
  return found.length > 0;
}

module.exports = {
  sendMail: sendMail,
  findRepliesFrom: findRepliesFrom,
  hasReplyFrom: hasReplyFrom,
  buildMessage: buildMessage,
  imapDate: imapDate,
};
