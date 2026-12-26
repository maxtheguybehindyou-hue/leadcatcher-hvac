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
  // Extra headers such as List-Unsubscribe. Skip unsafe names or values.
  if (opts.headers && typeof opts.headers === 'object') {
    for (const key of Object.keys(opts.headers)) {
      if (!/^[A-Za-z0-9-]+$/.test(key)) continue;
      const value = String(opts.headers[key] == null ? '' : opts.headers[key]);
      if (!value || /[\r\n]/.test(value)) continue;
      headers.push(key + ': ' + value);
    }
  }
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
  const msg = buildMessage({ fromName: o.fromName, user: user, to: to, subject: o.subject, body: o.body, headers: o.headers });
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

// ---------------------------------------------------------------- IMAP message fetch
//
// The reply-alert worker needs the text of a reply (to tag it, check for
// opt-out words, and draft an answer) and the text of delivery failure
// notices (to stop emailing a bad address). The helpers below open one IMAP
// session, search, fetch full messages with BODY.PEEK[] (so mail stays
// unread), and decode the MIME text with no npm packages.

function createImapClient(socket) {
  let buf = Buffer.alloc(0);
  let units = [];
  let waiter = null;
  let dead = null;
  let tagN = 0;

  function settle() {
    if (!waiter) return;
    const re = new RegExp('^' + waiter.tag + ' (OK|NO|BAD)\\b', 'i');
    for (const u of units) {
      if (u.type === 'line' && re.test(u.text)) {
        const w = waiter;
        waiter = null;
        const out = units;
        units = [];
        w.resolve(out);
        return;
      }
    }
  }

  function addUnit(u) {
    units.push(u);
    settle();
  }

  function parse() {
    while (true) {
      const crlf = buf.indexOf('\r\n');
      if (crlf < 0) break;
      const lineText = buf.slice(0, crlf).toString('latin1');
      const m = /\{(\d+)\}$/.exec(lineText);
      if (m) {
        const n = Number(m[1]);
        // Wait for the literal bytes, plus at least 2 bytes after them
        // (the closing ")" or the next CRLF).
        if (buf.length < crlf + 2 + n + 2) break;
        const data = buf.slice(crlf + 2, crlf + 2 + n);
        buf = buf.slice(crlf + 2 + n);
        addUnit({ type: 'line', text: lineText });
        addUnit({ type: 'lit', data: data });
      } else {
        buf = buf.slice(crlf + 2);
        addUnit({ type: 'line', text: lineText });
      }
    }
  }

  function fail(err) {
    if (!dead) dead = err;
    if (waiter) {
      const w = waiter;
      waiter = null;
      w.reject(dead);
    }
  }

  socket.on('data', (chunk) => {
    buf = Buffer.concat([buf, Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'latin1')]);
    parse();
  });
  socket.on('error', (err) => fail(err));
  socket.on('close', () => fail(new Error('Mail server closed the connection')));

  function send(text) {
    if (dead) return Promise.reject(dead);
    if (waiter) return Promise.reject(new Error('Mailbox check is busy'));
    const tag = 'a' + (++tagN);
    return new Promise((resolve, reject) => {
      waiter = { tag: tag, resolve: function (u) { resolve({ tag: tag, units: u }); }, reject: reject };
      try {
        socket.write(tag + ' ' + text + '\r\n');
      } catch (err) {
        waiter = null;
        reject(err);
        return;
      }
      parse();
    });
  }

  function lastLine(list) {
    for (let i = list.length - 1; i >= 0; i--) if (list[i].type === 'line') return list[i].text;
    return '';
  }

  async function command(text, label) {
    const r = await send(text);
    const last = lastLine(r.units);
    if (!new RegExp('^' + r.tag + ' OK\\b', 'i').test(last)) {
      throw new Error((label || 'Mailbox command') + ' failed: ' + last.slice(0, 120));
    }
    return r.units;
  }

  return {
    login: async function (user, pass) {
      try {
        await command('LOGIN ' + imapQuote(user) + ' ' + imapQuote(pass), 'Gmail sign-in');
      } catch (err) {
        if (/sign-in failed/i.test(String(err && err.message || ''))) throw new Error('Gmail inbox sign-in failed (check the App Password)');
        throw err;
      }
    },
    examine: function () {
      return command('EXAMINE "INBOX"', 'Gmail inbox open');
    },
    search: async function (criteria) {
      const list = await command('UID SEARCH ' + criteria, 'Gmail inbox search');
      const uids = [];
      for (const u of list) {
        if (u.type !== 'line') continue;
        const m = /^\* SEARCH\b(.*)$/i.exec(u.text);
        if (!m) continue;
        for (const tok of m[1].trim().split(/\s+/)) if (/^\d+$/.test(tok)) uids.push(Number(tok));
      }
      return Array.from(new Set(uids)).sort((a, b) => a - b);
    },
    fetch: async function (uids) {
      const out = new Map();
      const all = (Array.isArray(uids) ? uids : []).map(Number).filter((n) => n > 0);
      for (let i = 0; i < all.length; i += 10) {
        const chunk = all.slice(i, i + 10);
        const list = await command('UID FETCH ' + chunk.join(',') + ' (UID BODY.PEEK[])', 'Gmail inbox fetch');
        let cur = null;
        const records = [];
        for (const u of list) {
          if (u.type === 'line') {
            if (/^\* \d+ FETCH\b/i.test(u.text)) {
              cur = { lines: [u.text], lit: null };
              records.push(cur);
            } else if (cur) {
              cur.lines.push(u.text);
            }
          } else if (u.type === 'lit' && cur && cur.lit === null) {
            cur.lit = u.data;
          }
        }
        for (const r of records) {
          const m = /\bUID (\d+)/i.exec(r.lines.join(' '));
          if (m && r.lit !== null) out.set(Number(m[1]), r.lit);
        }
      }
      return out;
    },
    close: function () {
      try {
        socket.write('z LOGOUT\r\n');
        socket.end();
      } catch (e) {}
      setTimeout(() => { try { socket.destroy(); } catch (e) {} }, 2000).unref();
    },
  };
}

function decodeCharset(buf, charset) {
  const cs = String(charset || 'utf-8').trim().toLowerCase().replace(/^"|"$/g, '') || 'utf-8';
  try {
    if (cs === 'utf8' || cs === 'utf-8' || cs === 'us-ascii' || cs === 'ascii') return new TextDecoder('utf-8').decode(buf);
    return new TextDecoder(cs).decode(buf);
  } catch (e) {
    return buf.toString('utf8');
  }
}

function decodeHeaderWords(value) {
  return String(value || '').replace(/=\?([^?]+)\?([bBqQ])\?([^?]*)\?=/g, function (m, cs, enc, data) {
    try {
      let bytes;
      if (enc.toUpperCase() === 'B') {
        bytes = Buffer.from(data.replace(/\s+/g, ''), 'base64');
      } else {
        const t = data.replace(/_/g, ' ');
        const out = [];
        for (let i = 0; i < t.length; i++) {
          if (t[i] === '=' && /^[0-9A-Fa-f]{2}$/.test(t.slice(i + 1, i + 3))) {
            out.push(parseInt(t.slice(i + 1, i + 3), 16));
            i += 2;
          } else {
            out.push(t.charCodeAt(i) & 0xff);
          }
        }
        bytes = Buffer.from(out);
      }
      return decodeCharset(bytes, cs);
    } catch (e) {
      return m;
    }
  });
}

function splitHeadersBody(buf) {
  let idx = buf.indexOf(Buffer.from('\r\n\r\n'));
  let sepLen = 4;
  if (idx < 0) {
    idx = buf.indexOf(Buffer.from('\n\n'));
    sepLen = 2;
  }
  if (idx < 0) return { headerBuf: buf, bodyBuf: Buffer.alloc(0) };
  return { headerBuf: buf.slice(0, idx), bodyBuf: buf.slice(idx + sepLen) };
}

function parseHeaders(buf) {
  const text = buf.toString('latin1').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const headers = {};
  let last = '';
  for (const line of text.split('\n')) {
    if (/^[ \t]/.test(line) && last) {
      headers[last] += ' ' + line.trim();
      continue;
    }
    const m = /^([^\s:]+):[ \t]*(.*)$/.exec(line);
    if (!m) continue;
    last = m[1].toLowerCase();
    headers[last] = m[2];
  }
  return headers;
}

function parseContentType(value) {
  const raw = String(value || '') || 'text/plain';
  const bits = raw.split(';');
  const type = bits.shift().trim().toLowerCase() || 'text/plain';
  const params = {};
  for (const p of bits) {
    const m = /^\s*([^=\s]+)\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^;]*))\s*$/.exec(p);
    if (m) params[m[1].toLowerCase()] = m[2] !== undefined ? m[2].replace(/\\(.)/g, '$1') : String(m[3] || '').trim();
  }
  return { type: type, params: params };
}

function parseEntity(buf, depth) {
  const hb = splitHeadersBody(buf);
  const headers = parseHeaders(hb.headerBuf);
  const ct = parseContentType(headers['content-type']);
  const cte = String(headers['content-transfer-encoding'] || '').trim().toLowerCase();
  const entity = { headers: headers, type: ct.type, params: ct.params, cte: cte, bodyBuf: hb.bodyBuf, parts: [] };
  if (ct.type.startsWith('multipart/') && ct.params.boundary && depth < 6) {
    const raw = hb.bodyBuf.toString('latin1');
    const segs = raw.split('--' + ct.params.boundary);
    for (let i = 1; i < segs.length; i++) {
      let seg = segs[i];
      if (seg.startsWith('--')) break;
      if (seg.startsWith('\r\n')) seg = seg.slice(2);
      else if (seg.startsWith('\n')) seg = seg.slice(1);
      seg = seg.replace(/\r?\n$/, '');
      if (!seg.trim()) continue;
      entity.parts.push(parseEntity(Buffer.from(seg, 'latin1'), depth + 1));
    }
  }
  return entity;
}

function decodeTransfer(buf, cte) {
  if (cte === 'base64') {
    const s = buf.toString('latin1').replace(/[^A-Za-z0-9+/=]/g, '');
    try { return Buffer.from(s, 'base64'); } catch (e) { return Buffer.alloc(0); }
  }
  if (cte === 'quoted-printable') {
    const s = buf.toString('latin1');
    const out = [];
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      if (ch === '=') {
        const next = s.slice(i + 1, i + 3);
        if (/^[0-9A-Fa-f]{2}$/.test(next)) { out.push(parseInt(next, 16)); i += 2; continue; }
        if (s[i + 1] === '\r' && s[i + 2] === '\n') { i += 2; continue; }
        if (s[i + 1] === '\n') { i += 1; continue; }
      }
      out.push(s.charCodeAt(i) & 0xff);
    }
    return Buffer.from(out);
  }
  return buf;
}

function decodeEntities(s) {
  return String(s || '').replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, function (m, name) {
    const n = name.toLowerCase();
    if (n === 'nbsp') return ' ';
    if (n === 'amp') return '&';
    if (n === 'lt') return '<';
    if (n === 'gt') return '>';
    if (n === 'quot') return '"';
    if (n === 'apos' || n === '#39') return "'";
    if (/^#x[0-9a-f]+$/.test(n)) { try { return String.fromCodePoint(parseInt(n.slice(2), 16)); } catch (e) { return ' '; } }
    if (/^#\d+$/.test(n)) { try { return String.fromCodePoint(parseInt(n.slice(1), 10)); } catch (e) { return ' '; } }
    return ' ';
  });
}

function leafText(entity) {
  const decoded = decodeCharset(decodeTransfer(entity.bodyBuf, entity.cte), entity.params.charset || 'utf-8');
  let text = decoded;
  if (entity.type === 'text/html') {
    text = text
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/p>/gi, '\n')
      .replace(/<[^>]+>/g, ' ');
    text = decodeEntities(text);
  }
  return text.replace(/\r\n?/g, '\n');
}

function collectTextParts(entity, out) {
  if (entity.parts && entity.parts.length) {
    for (const part of entity.parts) collectTextParts(part, out);
    return;
  }
  if (entity.type.startsWith('text/') || entity.type === 'message/delivery-status') {
    const text = leafText(entity).trim();
    if (text) out.push({ type: entity.type, text: text });
  }
}

// True when the message looks like an automatic reply (out of office, etc.).
// Headers are checked first, then the subject line as a fallback.
function isAutoReplyMessage(headers, subject) {
  const h = headers || {};
  const autoSub = String(h['auto-submitted'] || '').trim().toLowerCase();
  if (autoSub && autoSub !== 'no') return true;
  if (String(h['x-autoreply'] || '').trim() || String(h['x-autorespond'] || '').trim() || String(h['x-autogenerated'] || '').trim()) return true;
  const prec = String(h['precedence'] || '').trim().toLowerCase();
  if (prec === 'auto_reply' || prec === 'auto-reply' || prec === 'autoreplied' || prec === 'autoreply') return true;
  return /out of office|out of the office|automatic reply|auto reply|autoreply|auto-reply|away from (the )?office|on vacation|vacation reply|^ooo\b|\booo\b/i.test(String(subject || ''));
}

// Turn a raw RFC 822 message into { from, subject, date, text, autoReply }.
function parseMessage(raw) {
  const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(String(raw || ''), 'latin1');
  const top = parseEntity(buf.slice(0, Math.min(buf.length, 300000)), 0);
  const parts = [];
  collectTextParts(top, parts);
  const plain = parts.filter((x) => x.type === 'text/plain').map((x) => x.text).join('\n\n');
  const html = parts.filter((x) => x.type === 'text/html').map((x) => x.text).join('\n\n');
  const dsn = parts.filter((x) => x.type === 'message/delivery-status').map((x) => x.text).join('\n\n');
  let text = plain || html || dsn;
  // Delivery failure details carry the failed address (Final-Recipient).
  if (dsn && text.indexOf(dsn) < 0) text = (text ? text + '\n\n' : '') + dsn;
  const subject = decodeHeaderWords(top.headers.subject || '');
  return {
    from: decodeHeaderWords(top.headers.from || ''),
    subject: subject,
    date: top.headers.date || '',
    text: String(text || '').slice(0, 8000),
    autoReply: isAutoReplyMessage(top.headers, subject),
  };
}

// For each { email, since } in items: find messages from that address in the
// Gmail inbox since the date (YYYY-MM-DD) and fetch up to maxPerSender (3)
// of the newest ones. Returns [{ email, messages: [{ uid, from, subject, date, text, autoReply }] }].
async function fetchMessagesFrom(opts) {
  const o = opts || {};
  const user = headerSafe(o.user);
  const pass = String(o.pass || '');
  if (!user || !pass) throw new Error('Gmail inbox check is not set up');
  const items = [];
  const seen = new Set();
  for (const it of Array.isArray(o.items) ? o.items : []) {
    const from = headerSafe(it && it.email);
    const key = from.toLowerCase();
    if (!ADDR_RE.test(from) || seen.has(key)) continue;
    seen.add(key);
    items.push({ email: from, since: imapDate(it.since) });
  }
  if (!items.length) return [];
  const maxPer = Math.max(1, Math.min(5, Number(o.maxPerSender) || 3));
  const socket = await connectTls(o.host || IMAP_HOST, o.port || IMAP_PORT, o.timeoutMs);
  const client = createImapClient(socket);
  try {
    await client.login(user, pass);
    await client.examine();
    const groups = [];
    for (const item of items) {
      const criteria = (item.since ? 'SINCE ' + item.since + ' ' : '') + 'FROM ' + imapQuote(item.email);
      const uids = await client.search(criteria);
      if (!uids.length) continue;
      const take = uids.slice(-maxPer);
      const fetched = await client.fetch(take);
      const messages = [];
      for (const uid of take) {
        const raw = fetched.get(uid);
        if (!raw) continue;
        const msg = parseMessage(raw);
        msg.uid = uid;
        messages.push(msg);
      }
      if (messages.length) groups.push({ email: item.email, messages: messages });
    }
    return groups;
  } finally {
    client.close();
  }
}

// Find Gmail delivery failure notices (bounces) since a date (YYYY-MM-DD).
// Returns [{ uid, from, subject, date, text }]. The worker matches the failed
// address in the text against the leads it emailed.
async function findBounceMessages(opts) {
  const o = opts || {};
  const user = headerSafe(o.user);
  const pass = String(o.pass || '');
  if (!user || !pass) throw new Error('Gmail inbox check is not set up');
  const since = imapDate(o.since || '');
  const socket = await connectTls(o.host || IMAP_HOST, o.port || IMAP_PORT, o.timeoutMs);
  const client = createImapClient(socket);
  try {
    await client.login(user, pass);
    await client.examine();
    const prefix = since ? 'SINCE ' + since + ' ' : '';
    const queries = [
      prefix + 'FROM "mailer-daemon@googlemail.com"',
      prefix + 'FROM "mailer-daemon@google.com"',
      prefix + 'FROM "Mail Delivery Subsystem"',
      prefix + 'SUBJECT "Delivery Status Notification"',
      prefix + 'SUBJECT "Mail delivery failed"',
    ];
    const uidSet = new Set();
    for (const q of queries) {
      const uids = await client.search(q);
      for (const u of uids) uidSet.add(u);
    }
    const take = Array.from(uidSet).sort((a, b) => a - b).slice(-10);
    if (!take.length) return [];
    const fetched = await client.fetch(take);
    const out = [];
    for (const uid of take) {
      const raw = fetched.get(uid);
      if (!raw) continue;
      const msg = parseMessage(raw);
      msg.uid = uid;
      out.push(msg);
    }
    return out;
  } finally {
    client.close();
  }
}

module.exports = {
  sendMail: sendMail,
  findRepliesFrom: findRepliesFrom,
  hasReplyFrom: hasReplyFrom,
  fetchMessagesFrom: fetchMessagesFrom,
  findBounceMessages: findBounceMessages,
  parseMessage: parseMessage,
  isAutoReplyMessage: isAutoReplyMessage,
  createImapClient: createImapClient,
  buildMessage: buildMessage,
  imapDate: imapDate,
};
