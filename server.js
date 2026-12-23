'use strict';

/*
 * LeadCatcher for HVAC shops
 * - Main: missed-call text-back (free Phone Bridge app or Twilio) + AI voice
 *   pickup (Twilio) + AI SMS replies
 * - Add-on: website chat widget (one-line embed per shop)
 * - Dashboard, phone demo, website chat demo, and install page
 * Zero npm dependencies. Run: node server.js
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// Load a local .env file next to server.js if one exists. Values already set
// in the environment (for example on Render) are not overwritten.
function loadEnvFile(file) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (e) {
    return; // no .env file: use the real environment only
  }
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const m = line.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!m) continue;
    let value = m[2].trim();
    if (value.length >= 2 && ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))) {
      value = value.slice(1, -1);
    }
    if (process.env[m[1]] === undefined) process.env[m[1]] = value;
  }
}
loadEnvFile(path.join(__dirname, '.env'));

const PORT = Number(process.env.PORT || 3000);
const PUBLIC_DIR = path.join(__dirname, 'public');
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const DB_FILE = path.join(DATA_DIR, 'db.json');
const REMOTE_URL = (process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL || '').replace(/\/+$/, '');
const REMOTE_TOKEN = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN || '';
const REMOTE_KEY = process.env.STORE_KEY || 'leadcatcher:db';

const TWILIO_SID = process.env.TWILIO_ACCOUNT_SID || '';
const TWILIO_TOKEN = process.env.TWILIO_AUTH_TOKEN || '';
const AI_KEY = process.env.AI_API_KEY || '';
const AI_BASE = (process.env.AI_BASE_URL || 'https://api.openai.com/v1').replace(/\/+$/, '');
const AI_MODEL = process.env.AI_MODEL || 'gpt-4o-mini';
const DASH_KEY = process.env.DASHBOARD_KEY || '';
const BASE_URL = (process.env.BASE_URL || '').replace(/\/+$/, '');
const TWILIO_VALIDATE = process.env.TWILIO_VALIDATE !== 'false';

const DEFAULT_TEXTBACK = "Hi, this is {shop}. Sorry we missed your call! Reply here and we'll help you get booked in. Reply STOP to opt out.";
const DEFAULT_EMERGENCY = "I'm really worried about your safety. Please get everyone out of the building right now and call 911 or your gas utility from outside. I am alerting {shop} now. Stay safe.";
const DEFAULT_GREETING = 'Hi! I am the virtual assistant for {shop}. How can we help you today?';
const DEFAULT_VOICE_GREETING = 'Hi, this is {shop}. Sorry we missed your call! I can take your details and have the team call you back. How can I help?';
const VOICE_SAY_VOICE = 'Polly.Joanna';
const VOICE_LANGUAGE = 'en-US';
const VOICE_MAX_TURNS = 14;
const DEFAULT_COLOR = '#0b5cab';
const STOP_WORDS = new Set(['STOP', 'STOPALL', 'UNSUBSCRIBE', 'CANCEL', 'END', 'QUIT']);
const STATUSES = new Set(['new', 'contacted', 'booked', 'lost']);
const GITHUB_REPO = process.env.GITHUB_REPO || 'maxtheguybehindyou-hue/leadcatcher-hvac';

// ---------------------------------------------------------------- free Phone Bridge

// The Phone Bridge app runs on the shop's Android phone. It watches for missed
// calls, sends texts from the phone's own SIM, and shows owner alerts. Each
// shop has a private key; the app sends it with every bridge request.
function newBridgeKey() {
  return crypto.randomBytes(16).toString('hex');
}

function safeEqual(a, b) {
  const x = Buffer.from(String(a == null ? '' : a));
  const y = Buffer.from(String(b == null ? '' : b));
  return x.length === y.length && x.length > 0 && crypto.timingSafeEqual(x, y);
}

function queueBridgeSms(shopId, to, body, kind) {
  if (!Array.isArray(db.bridgeOutbox)) db.bridgeOutbox = [];
  db.bridgeOutbox.push({
    id: uid('sms'),
    shopId: shopId,
    to: cleanStr(to, 40),
    body: cleanStr(body, 1000),
    kind: kind || 'sms',
    createdAt: nowIso(),
  });
}

function drainBridgeOutbox(shopId) {
  if (!Array.isArray(db.bridgeOutbox)) return [];
  const mine = db.bridgeOutbox.filter((m) => m.shopId === shopId);
  if (!mine.length) return [];
  db.bridgeOutbox = db.bridgeOutbox.filter((m) => m.shopId !== shopId);
  return mine.map((m) => ({ id: m.id, to: m.to, body: m.body, kind: m.kind }));
}

// ---------------------------------------------------------------- storage

function freshDb() {
  const now = new Date().toISOString();
  return {
    shops: [
      {
        id: 'demo-shop',
        name: 'North Island Heating (Demo)',
        city: 'Comox Valley',
        phone: '(250) 555-0142',
        twilioNumber: '',
        alertNumber: '',
        hours: 'Mon-Fri 7am-4pm',
        services: 'Heat pumps, furnaces, air conditioning, gas fireplaces',
        textBack: DEFAULT_TEXTBACK,
        emergency: DEFAULT_EMERGENCY,
        voiceGreeting: DEFAULT_VOICE_GREETING,
        greeting: DEFAULT_GREETING,
        color: DEFAULT_COLOR,
        voicePickup: true,
        webchatAddon: true,
        phoneBridge: true,
        bridgeKey: newBridgeKey(),
        demo: true,
        createdAt: now,
      },
    ],
    leads: [],
    messages: [],
  };
}

let db;
let remoteBusy = false;
let remoteDirty = false;

function remoteEnabled() {
  return !!(REMOTE_URL && REMOTE_TOKEN);
}

function normalizeDb(data) {
  const d = data && typeof data === 'object' ? data : {};
  if (!Array.isArray(d.shops)) d.shops = [];
  if (!Array.isArray(d.leads)) d.leads = [];
  if (!Array.isArray(d.messages)) d.messages = [];
  if (!Array.isArray(d.bridgeOutbox)) d.bridgeOutbox = [];
  // Shops saved before the phone-first update get the new defaults:
  // AI voice pickup on, website chat as an add-on (on for the demo shop),
  // and the free Phone Bridge on for the demo shop.
  for (const shop of d.shops) {
    if (typeof shop.voicePickup !== 'boolean') shop.voicePickup = true;
    if (typeof shop.webchatAddon !== 'boolean') shop.webchatAddon = !!shop.demo;
    if (typeof shop.phoneBridge !== 'boolean') shop.phoneBridge = !!shop.demo;
    if (!shop.bridgeKey) shop.bridgeKey = newBridgeKey();
    if (!shop.voiceGreeting) shop.voiceGreeting = DEFAULT_VOICE_GREETING;
  }
  return d;
}

function readLocal() {
  if (!fs.existsSync(DB_FILE)) return null;
  try {
    return normalizeDb(JSON.parse(fs.readFileSync(DB_FILE, 'utf8')));
  } catch (e) {
    console.error('Could not read local data file:', e.message);
    return null;
  }
}

function saveLocalOnly() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = DB_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2));
  fs.renameSync(tmp, DB_FILE);
}

// Upstash Redis REST API: POST the base URL with a JSON command array.
async function remoteGet() {
  const res = await fetch(REMOTE_URL, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + REMOTE_TOKEN, 'Content-Type': 'application/json' },
    body: JSON.stringify(['GET', REMOTE_KEY]),
  });
  if (!res.ok) throw new Error('HTTP ' + res.status + ' ' + (await res.text()).slice(0, 200));
  const data = await res.json();
  return typeof data.result === 'string' && data.result ? data.result : null;
}

async function remoteSet(json) {
  const res = await fetch(REMOTE_URL, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + REMOTE_TOKEN, 'Content-Type': 'application/json' },
    body: JSON.stringify(['SET', REMOTE_KEY, json]),
  });
  if (!res.ok) throw new Error('HTTP ' + res.status + ' ' + (await res.text()).slice(0, 200));
  await res.text();
}

// Writes run one at a time. If a save happens during a write, the latest
// state is sent right after it, so the remote copy is never left stale.
function pushRemote() {
  if (!remoteEnabled()) return;
  if (remoteBusy) { remoteDirty = true; return; }
  remoteBusy = true;
  remoteDirty = false;
  const json = JSON.stringify(db);
  remoteSet(json)
    .catch(function (err) { console.error('Remote store save failed:', err.message); })
    .then(function () {
      remoteBusy = false;
      if (remoteDirty) pushRemote();
    });
}

function saveDb() {
  saveLocalOnly();
  pushRemote();
}

async function loadDb() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const local = readLocal();
  if (remoteEnabled()) {
    try {
      const raw = await remoteGet();
      if (raw) {
        db = normalizeDb(JSON.parse(raw));
        saveLocalOnly();
        console.log('Data loaded from remote store (' + REMOTE_URL + ')');
        return;
      }
      db = local || freshDb();
      saveLocalOnly();
      remoteSet(JSON.stringify(db))
        .then(function () { console.log('Remote store was empty: saved starting data'); })
        .catch(function (err) { console.error('Remote store seed failed:', err.message); });
      return;
    } catch (err) {
      console.error('Remote store read failed, using local data:', err.message);
    }
  }
  db = local || freshDb();
  saveLocalOnly();
}

// ---------------------------------------------------------------- helpers

function uid(prefix) {
  return prefix + '_' + crypto.randomBytes(6).toString('hex');
}
function nowIso() {
  return new Date().toISOString();
}
function normalizePhone(raw) {
  let s = String(raw || '').trim();
  let d = s.replace(/[^\d+]/g, '');
  if (d.startsWith('+')) return '+' + d.slice(1).replace(/\D/g, '');
  d = d.replace(/\D/g, '');
  if (d.length === 10) return '+1' + d;
  if (d.length === 11 && d.startsWith('1')) return '+' + d;
  return '+' + d;
}
function digitsOnly(s) {
  return String(s || '').replace(/\D/g, '');
}
function escapeXml(s) {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}
function renderTemplate(tpl, shop) {
  return String(tpl || '')
    .replace(/\{shop\}/g, shop.name || 'our team')
    .replace(/\{hours\}/g, shop.hours || '')
    .replace(/\{city\}/g, shop.city || '')
    .replace(/\{phone\}/g, shop.phone || '');
}
function publicShop(shop) {
  return {
    id: shop.id,
    name: shop.name,
    city: shop.city,
    phone: shop.phone,
    hours: shop.hours,
    services: shop.services,
    twilioNumber: shop.twilioNumber,
    alertNumber: shop.alertNumber,
    textBack: shop.textBack,
    emergency: shop.emergency,
    voiceGreeting: shop.voiceGreeting || DEFAULT_VOICE_GREETING,
    greeting: shop.greeting,
    color: shop.color,
    voicePickup: shop.voicePickup !== false,
    webchatAddon: shop.webchatAddon === true,
    phoneBridge: shop.phoneBridge === true,
    bridgeKey: shop.bridgeKey || '',
    bridgeLastSeen: shop.bridgeLastSeen || '',
    demo: !!shop.demo,
    createdAt: shop.createdAt,
  };
}
function widgetConfig(shop) {
  let color = String(shop.color || DEFAULT_COLOR);
  if (!/^#[0-9a-fA-F]{3,8}$/.test(color)) color = DEFAULT_COLOR;
  return {
    id: shop.id,
    name: shop.name,
    city: shop.city,
    phone: shop.phone,
    hours: shop.hours,
    greeting: renderTemplate(shop.greeting || DEFAULT_GREETING, shop),
    color,
  };
}
function cleanStr(v, max) {
  return String(v == null ? '' : v).trim().slice(0, max);
}
function shopFromBody(body, base) {
  const b = body || {};
  return Object.assign({}, base, {
    name: cleanStr(b.name, 100) || base.name || 'New HVAC Shop',
    city: cleanStr(b.city, 80),
    phone: cleanStr(b.phone, 40),
    twilioNumber: cleanStr(b.twilioNumber, 40),
    alertNumber: cleanStr(b.alertNumber, 40),
    hours: cleanStr(b.hours, 160),
    services: cleanStr(b.services, 400),
    textBack: cleanStr(b.textBack, 500) || DEFAULT_TEXTBACK,
    emergency: cleanStr(b.emergency, 500) || DEFAULT_EMERGENCY,
    voiceGreeting: cleanStr(b.voiceGreeting, 400) || DEFAULT_VOICE_GREETING,
    greeting: cleanStr(b.greeting, 300) || DEFAULT_GREETING,
    color: cleanStr(b.color, 20) || DEFAULT_COLOR,
    voicePickup: b.voicePickup !== false,
    webchatAddon: b.webchatAddon === true,
    phoneBridge: b.phoneBridge === true,
  });
}

// ---------------------------------------------------------------- messaging

async function sendSms(shop, to, body, live) {
  if (!to) return { ok: false, skipped: true };
  // Free Phone Bridge: the shop's Android phone sends the text from its own
  // SIM. The message waits in the outbox until the bridge app picks it up.
  if (shop.phoneBridge) {
    queueBridgeSms(shop.id, to, body, 'sms');
    return { ok: true, bridge: true };
  }
  if (!live) {
    console.log('[demo SMS -> ' + to + '] ' + body);
    return { ok: true, simulated: true };
  }
  if (!TWILIO_SID || !TWILIO_TOKEN || !shop.twilioNumber) {
    console.error('Cannot send SMS: Twilio env vars or shop Twilio number missing');
    return { ok: false, error: 'not configured' };
  }
  try {
    const form = new URLSearchParams({ To: to, From: shop.twilioNumber, Body: body });
    const res = await fetch('https://api.twilio.com/2010-04-01/Accounts/' + TWILIO_SID + '/Messages.json', {
      method: 'POST',
      headers: {
        Authorization: 'Basic ' + Buffer.from(TWILIO_SID + ':' + TWILIO_TOKEN).toString('base64'),
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: form.toString(),
    });
    if (!res.ok) {
      console.error('Twilio send failed', res.status, await res.text());
      return { ok: false };
    }
    return { ok: true };
  } catch (e) {
    console.error('Twilio send error', e.message);
    return { ok: false };
  }
}

function addMessage(lead, direction, body, kind) {
  const msg = {
    id: uid('m'),
    shopId: lead.shopId,
    leadId: lead.id,
    direction: direction,
    body: String(body || ''),
    kind: kind || (direction === 'in' ? 'customer' : 'reply'),
    createdAt: nowIso(),
  };
  db.messages.push(msg);
  return msg;
}

function findLead(shopId, phone) {
  return db.leads.find((l) => l.shopId === shopId && l.phone === phone) || null;
}

function getOrCreateLead(shop, phone, source, channel) {
  let lead = findLead(shop.id, phone);
  if (!lead) {
    const now = nowIso();
    lead = {
      id: uid('lead'),
      shopId: shop.id,
      phone: phone,
      name: '',
      address: '',
      issue: '',
      urgent: false,
      status: 'new',
      source: source || 'sms',
      channel: channel || 'sms',
      missedCall: false,
      optOut: false,
      alerted: false,
      done: false,
      stage: 0,
      createdAt: now,
      updatedAt: now,
    };
    db.leads.push(lead);
  }
  return lead;
}

function isEmergencyText(text) {
  return /(gas\s*leak|smell(s|ing)?\s+(like\s+)?(gas|rotten\s+eggs?|sulfur|sulphur)|(rotten\s+egg|sulfur|sulphur)\s+smell|gas\s+smell|carbon\s+monoxide|\bco\s+(alarm|detector)\b|smoke\s+(coming|from)|on\s+fire|\bfire\b(?!\s*up)|can'?t\s+breathe)/i.test(String(text || ''));
}
// A home with no heat and a baby, an older person, or someone sick is urgent.
// It is not a gas leak, so the chat must not tell them to leave and call 911.
function isVulnerableNoHeat(text) {
  return /(no\s+heat|without\s+heat|heat\s+is\s+out|freezing).{0,40}(baby|infant|newborn|elderly|senior|sick|disabled)|(baby|infant|newborn|elderly|senior|sick|disabled).{0,40}(no\s+heat|without\s+heat|heat\s+is\s+out|freezing)/i.test(String(text || ''));
}

async function alertOwner(shop, lead) {
  if (lead.alerted) return;
  lead.alerted = true;
  const kind = lead.channel === 'webchat' ? 'website chat' : lead.channel === 'voice' ? 'AI voice pickup' : 'missed call';
  const text = 'New lead for ' + shop.name + ' (' + kind + '): ' +
    (lead.name || 'No name') + ' | ' + (lead.issue || 'No issue') + ' | ' + (lead.address || 'No address') +
    ' | Phone: ' + (lead.phone || 'not given') + (lead.urgent ? ' | URGENT' : '');
  addMessage(lead, 'alert', text, 'alert');
  // Free Phone Bridge: show the alert as a notification on the shop phone.
  if (shop.phoneBridge) queueBridgeSms(shop.id, '', text, 'notify');
  if (!shop.alertNumber) return;
  await sendSms(shop, shop.alertNumber, text, true);
}

async function handleMissedCall(shop, rawFrom, live) {
  const phone = normalizePhone(rawFrom);
  if (digitsOnly(phone).length < 7) return null;
  const lead = getOrCreateLead(shop, phone, 'missed-call', 'sms');
  lead.missedCall = true;
  lead.updatedAt = nowIso();
  const ms = Date.now();
  if (!lead.optOut && (!lead.lastTextBackAt || ms - lead.lastTextBackAt > 120000)) {
    lead.lastTextBackAt = ms;
    const body = renderTemplate(shop.textBack || DEFAULT_TEXTBACK, shop);
    addMessage(lead, 'out', body, 'textback');
    await sendSms(shop, phone, body, live);
  }
  saveDb();
  return lead;
}

// ---------------------------------------------------------------- AI voice pickup

// Live calls in progress (keyed by Twilio CallSid). Calls are short, so a small
// in-memory map is enough. If the server restarts mid-call, the next turn
// picks the lead back up by the caller's phone number.
const voiceSessions = new Map();

function voiceGreetingFor(shop) {
  return renderTemplate(shop.voiceGreeting || DEFAULT_VOICE_GREETING, shop);
}

function baseUrlFor(req) {
  const proto = req.headers['x-forwarded-proto'] || 'https';
  const host = req.headers['x-forwarded-host'] || req.headers.host;
  return BASE_URL || (proto + '://' + host);
}

// Say a line, then listen for the caller's voice. Twilio turns the speech
// into text and sends it to actionUrl.
function voiceGatherXml(actionUrl, text) {
  return '<Response><Gather input="speech" action="' + escapeXml(actionUrl) + '" method="POST" speechTimeout="auto" language="' + VOICE_LANGUAGE + '" timeout="6">' +
    '<Say voice="' + VOICE_SAY_VOICE + '">' + escapeXml(text) + '</Say></Gather>' +
    '<Say voice="' + VOICE_SAY_VOICE + '">Sorry, I did not hear you. Goodbye.</Say><Hangup/></Response>';
}

function voiceSayXml(text) {
  return '<Response><Say voice="' + VOICE_SAY_VOICE + '">' + escapeXml(text) + '</Say><Hangup/></Response>';
}

function pruneVoiceSessions() {
  if (voiceSessions.size < 200) return;
  const cutoff = Date.now() - 30 * 60 * 1000;
  for (const [sid, s] of voiceSessions) {
    if (s.startedAt < cutoff) voiceSessions.delete(sid);
  }
}

// The shop missed a call and AI voice pickup is on: text the caller back and
// start a spoken conversation with the same assistant.
async function beginVoicePickup(shop, callSid, rawFrom) {
  const phone = normalizePhone(rawFrom);
  if (digitsOnly(phone).length < 7) return null;
  const lead = await handleMissedCall(shop, rawFrom, true);
  if (!lead) return null;
  lead.channel = 'voice';
  lead.voiceCallSid = callSid;
  lead.updatedAt = nowIso();
  if (!lead.voiceGreeted) {
    lead.voiceGreeted = true;
    addMessage(lead, 'out', voiceGreetingFor(shop), 'voice-greeting');
  }
  pruneVoiceSessions();
  voiceSessions.set(callSid, {
    shopId: shop.id,
    leadId: lead.id,
    startedAt: Date.now(),
    turns: 0,
    misses: 0,
    lastReply: 'Sorry, I did not catch that. How can I help with your heating or cooling?',
  });
  saveDb();
  return lead;
}

// ---------------------------------------------------------------- AI

// Words that almost never belong to a caller's name. This stops a full
// sentence such as "can you come tomorrow?" from being saved as a name.
const NAME_STOP = new Set([
  'can', 'could', 'would', 'should', 'do', 'does', 'did', 'is', 'are', 'was', 'were', 'am',
  'how', 'what', 'when', 'where', 'why', 'who', 'my', 'your', 'the', 'a', 'an', 'you', 'we', 'us',
  'please', 'thanks', 'thank', 'hi', 'hello', 'hey', 'yes', 'no', 'ok', 'okay', 'sure', 'maybe',
  'tomorrow', 'today', 'tonight', 'soon', 'now', 'later', 'help', 'need', 'want', 'fix', 'come',
  'cost', 'price', 'pricing', 'much', 'quote', 'estimate', 'there', 'that', 'this', 'it', 'have',
  'has', 'know', 'like', 'not', 'still', 'just', 'also', 'fine', 'good', 'working', 'broken',
  'heat', 'cool', 'cooling', 'heating', 'ac', 'furnace', 'weather', 'time', 'day', 'week',
  'morning', 'afternoon', 'evening', 'speaking', 'calling', 'here', 'interested', 'looking',
]);
const COST_RE = /\b(how much|cost|price|pricing|charge|quote|estimate|fee|pay)\b/i;
const SCHEDULE_RE = /\b(tomorrow|today|tonight|soon|asap|when|what time|schedule|appointment|available|availability|come|visit)\b/i;
const PROBLEM_RE = /\b(not|no|won'?t|wont|broke|broken|leak\w*|smell\w*|noise|loud|stop\w*|quit|dead|down|freez\w*|cold|hot|warm|blow\w*|drip\w*|alarm|flood\w*|fail\w*|weak|dirty|clog\w*|stuck|ice|frozen|strange|weird|smoke|water|electric\w*|high|low|heat|cool\w*|furnace|ac|air|condition\w*|thermostat|repair\w*|service|maintenance|tune|install\w*|replace\w*|help)\b/i;

function looksLikeName(value) {
  const s = cleanStr(value, 60).replace(/[.!?,;:]+$/g, '').trim();
  if (s.length < 2) return '';
  const words = s.split(/\s+/).filter(Boolean);
  if (words.length > 4) return '';
  if (/[\d?@#$%^&*()[\]{}<>/\\|+=]/.test(s)) return '';
  const lower = words.map((w) => w.toLowerCase().replace(/[^a-z'-]/g, ''));
  if (lower.some((w) => !w || NAME_STOP.has(w))) return '';
  return s;
}

// Pull a name out of common replies such as "I am Sarah", "my name is
// Sarah", "Sarah here" or "Sarah, 123 Main St".
function extractName(text) {
  let s = cleanStr(text, 80).replace(/[.!?,;:]+$/g, '').trim();
  if (!s) return '';
  s = s
    .replace(/^(?:hi|hello|hey)[,!\s]+/i, '')
    .replace(/^(?:my\s+name(?:'s|\s+is)|the\s+name(?:'s|\s+is)|name(?:'s|\s+is))\s+/i, '')
    .replace(/^(?:i\s+am|i'm|im|this\s+is|it(?:'s|\s+is)|call\s+me|you\s+can\s+call\s+me)\s+/i, '')
    .trim();
  s = s.split(/\s+and\s+/i)[0].split(',')[0].trim();
  s = s.replace(/\s+(?:here|speaking|calling)$/i, '').trim();
  return looksLikeName(s);
}

function isGreeting(text) {
  return /^(hi|hello|hey|howdy|good\s+(morning|afternoon|evening))[\s!.,]*$/i.test(cleanStr(text, 80));
}

function leadComplete(lead, channel) {
  if (channel === 'webchat') return ['name', 'phone', 'address'].every((k) => !!lead[k]);
  if (channel === 'voice') return ['issue', 'name', 'address'].every((k) => !!lead[k]);
  return ['name', 'address'].every((k) => !!lead[k]);
}

// True when a message describes the problem (not a greeting, name, phone
// number, or address). Used to fill the issue when the AI missed it.
function isProblemText(text, lead) {
  const t = cleanStr(text, 300);
  if (!t || isGreeting(t)) return false;
  if (/^[\d\s()+.-]+$/.test(t)) return false;
  if (digitsOnly(t).length >= 7 && t.replace(/[\s\d()+\-.]/g, '').length < 3) return false;
  if (lead && lead.name && t.toLowerCase() === lead.name.toLowerCase()) return false;
  if (lead && lead.address && t.toLowerCase().indexOf(lead.address.toLowerCase()) === 0) return false;
  if (/^\d{1,6}\s+[A-Za-z0-9.'-]+\s+(?:street|st|road|rd|avenue|ave|drive|dr|lane|ln|way|court|ct|boulevard|blvd|crescent|cres|place|pl|terrace|ter|highway|hwy|circle|cir)\b/i.test(t)) return false;
  if (looksLikeName(t) && !PROBLEM_RE.test(t)) return false;
  return /\s/.test(t) || PROBLEM_RE.test(t);
}

// Save details the caller typed, even when the AI did not return JSON.
// Only fills empty fields and only accepts text that looks like a real name.
function harvestLeadFields(lead, body, channel) {
  const raw = String(body || '');
  const text = cleanStr(raw, 300);
  if (!lead.phone) {
    const m = raw.match(/(?:\+?1[\s.-]?)?(?:\(\d{3}\)|\d{3})[\s.-]?\d{3}[\s.-]?\d{4}/);
    if (m) lead.phone = normalizePhone(m[0]);
  }
  if (!lead.name) {
    const n = extractName(text);
    if (n) lead.name = n;
  }
  if (!lead.address) {
    const a = text.match(/\b\d{1,6}\s+(?:[A-Za-z0-9.'-]+\s+){1,6}(?:street|st|road|rd|avenue|ave|drive|dr|lane|ln|way|court|ct|boulevard|blvd|crescent|cres|place|pl|terrace|ter|highway|hwy|circle|cir)\b[^,.;\n]{0,60}(?:,\s*[A-Za-z .'-]{2,40})?/i);
    if (a) lead.address = cleanStr(a[0], 200);
  }
  if (/\b(yes|urgent|emergency|right now|asap|today|tonight|no heat|no ac|no cool|cooling|freezing|hot|baby|infant|elderly)\b/i.test(raw)) {
    lead.urgent = true;
  }
  if (!lead.issue) {
    const first = db.messages.find((m) => m.leadId === lead.id && m.direction === 'in' && isProblemText(m.body, lead));
    if (first) lead.issue = cleanStr(first.body, 300);
  }
}

function applyAiResult(lead, r) {
  if (!lead.name && r.name) {
    const n = extractName(r.name);
    if (n) lead.name = n;
  }
  if (!lead.address && r.address) lead.address = cleanStr(r.address, 200);
  if (!lead.issue && r.issue) lead.issue = cleanStr(r.issue, 300);
  if (!lead.phone && r.phone && digitsOnly(r.phone).length >= 7) {
    lead.phone = normalizePhone(r.phone);
  }
  if (r.urgent === true) lead.urgent = true;
}

function parseAiJson(text) {
  if (!text) return null;
  const raw = String(text);
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start !== -1 && end > start) {
    const slice = raw.slice(start, end + 1);
    // Some models put raw line breaks inside strings. Try the text as-is, then cleaned.
    for (const candidate of [slice, slice.replace(/[\u0000-\u001f]+/g, ' ')]) {
      try {
        const obj = JSON.parse(candidate);
        if (obj && typeof obj.reply === 'string' && obj.reply.trim()) return obj;
      } catch (e) {
        // try the next form
      }
    }
  }
  // Last resort: pull the reply text out of a reply that is cut off or badly quoted.
  const m = raw.match(/"reply"\s*:\s*"((?:[^"\\]|\\.)*)"/);
  if (m) {
    try {
      const reply = JSON.parse('"' + m[1].replace(/[\u0000-\u001f]/g, ' ') + '"');
      if (reply && reply.trim()) {
        return { reply: reply, name: '', phone: '', address: '', issue: '', urgent: false, done: false };
      }
    } catch (e) {
      // not usable
    }
  }
  return null;
}

// If the model skips the JSON wrapper but writes a normal reply, keep the
// reply instead of throwing it away for the guided fallback.
function extractPlainReply(text) {
  let s = cleanStr(text, 1200).replace(/^```[a-z]*\s*/i, '').replace(/\s*```$/, '').trim();
  if (!s) return '';
  if (/^[\[{]/.test(s) || /"reply"\s*:/.test(s)) return '';
  if (s.length > 600) s = s.slice(0, 600);
  return s;
}

const AI_TIMEOUT_MS = 15000;
// Phone calls must answer Twilio quickly (Twilio hangs up at 15 seconds), so
// voice turns use a shorter AI wait and then fall back to guided questions.
const VOICE_AI_TIMEOUT_MS = 8000;
// Counts chats where the AI was on but did not give a usable reply in time.
const aiStatus = { fallbacks: 0, lastFallbackAt: null };

function buildAiBody(msgs) {
  const payload = { model: AI_MODEL, messages: msgs, temperature: 0.4 };
  // OpenRouter free reasoning models can take over 15 seconds. Low effort keeps
  // the reply warm and fast enough to arrive before the guided fallback.
  if (AI_BASE.indexOf('openrouter.ai') !== -1) payload.reasoning = { effort: 'low' };
  return payload;
}

async function askAi(shop, lead, channel, body, history) {
  const isVoice = channel === 'voice';
  const system = [
    'You are the ' + (channel === 'webchat' ? 'website chat' : isVoice ? 'phone voice' : 'SMS text') + ' assistant for ' + shop.name + ', an HVAC company in ' + (shop.city || 'the local area') + '.',
    'Business hours: ' + (shop.hours || 'not set') + '.',
    'Services: ' + (shop.services || 'heating and cooling') + '.',
    'Known caller details: name="' + (lead.name || '') + '", phone="' + (lead.phone || '') + '", address="' + (lead.address || '') + '", issue="' + (lead.issue || '') + '", urgent=' + (!!lead.urgent) + ', done=' + (!!lead.done) + '.',
    isVoice
      ? 'Your job: find out what they need, their name, and the service address. Their phone number is known from caller ID, so never ask for it. Their text messages and replies are part of the same phone service.'
      : 'Your job: collect the caller\'s name, phone number (website chat only, if not known), service address, what they need, and whether it is urgent.',
    'Sound warm, calm, and caring, like a kind person who answers the phone at a local family business.',
    isVoice ? 'Your reply will be spoken out loud on the phone. Use short spoken words. Never use lists, symbols, links, or emojis.' : '',
    'Answer the caller\'s question in one short, plain line before you ask your question. Only show empathy when the caller has described a real problem. Never apologize for a problem they have not mentioned.',
    'When the caller shares a problem (no heat, no AC, broken furnace, leak, no hot water), start with one short, sincere line that shows you care, like "That sounds really frustrating. I am sorry you are dealing with that." or "Oh no, that is the worst time for a furnace to quit." Then ask your question. Change the words each time; never repeat the same line twice in a chat.',
    'Use the caller\'s first name once you know it, and reassure them that the team will take good care of them.',
    'Keep it natural and human. Short sentences. No slang, no scripts, no corporate talk. Do not overdo it: one warm line, then one clear question.',
    isVoice
      ? 'Ask for one missing item per reply. Keep replies under 25 words. Write numbers and addresses the way a person says them. Use plain text in the reply field. No emojis. No prices. Do not promise exact appointment times; say the team will confirm a time.'
      : 'Ask for one missing item per reply. Keep replies under 40 words. Use plain text in the reply field. No emojis. No prices. Do not promise exact appointment times; say the team will confirm a time.',
    'If the caller asks something you cannot know (exact price, exact arrival time, or anything not about heating or cooling), say so kindly in one short line.',
    'If the caller mentions a gas smell, a rotten egg or sulfur smell, a carbon monoxide alarm, smoke, or fire: set urgent true and tell them to leave the building and call 911 or their gas utility right now. Sound worried for their safety, but stay calm and clear.',
    'If the caller has no heat and a baby, an infant, an older person, or someone sick at home, set urgent true. Sound caring and say the team will treat it as a priority. Do not tell them to call 911 unless there is a gas, smoke, or fire danger.',
    isVoice
      ? 'When you have what they need, their name, and the service address, set done true and tell them warmly that the team will call them back to confirm.'
      : 'When you have name, issue, address, and phone, set done true and tell them warmly that the team will contact them to confirm.',
    'If done is already true, answer briefly and kindly and remind them the team will follow up.',
    'Only set name when the caller clearly says their name. Never put a sentence, a question, or a guess in the name field; leave it empty if you are not sure.',
    'Return ONLY valid JSON in this exact shape: {"reply":"...","name":"","phone":"","address":"","issue":"","urgent":false,"done":false}',
    'Your entire answer must be that one JSON object. Never write plain text outside it.',
    'Use empty strings for fields you do not know. Never invent details the caller did not give.',
  ].filter(Boolean).join('\n');
  const msgs = [{ role: 'system', content: system }];
  // Earlier bot turns go back as JSON, so the model keeps using the JSON
  // shape instead of copying plain prose and breaking the parser.
  for (const m of history) {
    if (m.direction === 'in') msgs.push({ role: 'user', content: cleanStr(m.body, 500) });
    else msgs.push({ role: 'assistant', content: JSON.stringify({ reply: cleanStr(m.body, 500) }) });
  }
  msgs.push({ role: 'user', content: body });
  try {
    const res = await fetch(AI_BASE + '/chat/completions', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + AI_KEY,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(buildAiBody(msgs)),
      // Stop waiting so a slow free model cannot hold up a visitor. On timeout
      // the caller falls back to the guided questions.
      signal: AbortSignal.timeout(isVoice ? VOICE_AI_TIMEOUT_MS : AI_TIMEOUT_MS),
    });
    if (!res.ok) {
      console.error('AI error', res.status, await res.text());
      return null;
    }
    const data = await res.json();
    const choice = data && data.choices && data.choices[0];
    const text = choice && choice.message && choice.message.content;
    const parsed = parseAiJson(text);
    if (!parsed) {
      const plain = extractPlainReply(text);
      if (plain) {
        console.error('AI answered in plain text; using it as the reply');
        return { reply: plain, name: '', phone: '', address: '', issue: '', urgent: false, done: false, plainText: true };
      }
      console.error('AI reply was not usable JSON (finish=' + (choice && choice.finish_reason) + '): ' + String(text || '').replace(/\s+/g, ' ').slice(0, 160));
    }
    return parsed;
  } catch (e) {
    if (e && (e.name === 'TimeoutError' || e.name === 'AbortError')) {
      console.error('AI request timed out after ' + (isVoice ? VOICE_AI_TIMEOUT_MS : AI_TIMEOUT_MS) + 'ms');
    } else {
      console.error('AI request failed', e.message);
    }
    return null;
  }
}

// ---------------------------------------------------------------- conversation engine

const FLOWS = {
  sms: ['issue', 'name', 'address', 'urgency'],
  voice: ['issue', 'name', 'address'],
  webchat: ['issue', 'name', 'phone', 'address', 'urgency'],
};

function nextQuestion(step) {
  if (step === 'name') return "What's your name, please?";
  if (step === 'phone') return "What's the best phone number for the team to reach you?";
  if (step === 'address') return "What's the service address (street and city)?";
  if (step === 'urgency') return 'Is this urgent (no heat or no AC right now), or can it wait for a scheduled visit?';
  return '';
}

function fallbackReply(shop, lead, body, channel) {
  const flow = FLOWS[channel] || FLOWS.sms;
  const text = cleanStr(body, 300);
  const firstName = lead.name ? lead.name.split(' ')[0].replace(/,$/, '') : '';
  // Ask for the first detail we still do not have, so a guided reply after an
  // AI turn never asks again for something the caller already gave.
  const nextStep = function () {
    return flow.find(function (s) {
      if (s === 'issue') return !lead.issue;
      if (s === 'name') return !lead.name;
      if (s === 'phone') return !lead.phone;
      if (s === 'address') return !lead.address;
      if (s === 'urgency') return !lead.done;
      return false;
    });
  };
  const closeLead = function () {
    lead.done = true;
    let reply = 'Thank you' + (firstName ? ', ' + firstName : '') + ". I've passed your details to " + shop.name + ', and the team will contact you to confirm. We will take good care of you.';
    if (shop.phone) reply += ' If you need help right now, call ' + shop.phone + '.';
    return reply;
  };
  // The caller said something else while we still need a name. Answer them
  // like a person would, and never save their sentence as a name.
  const askNameAgain = function () {
    if (COST_RE.test(text)) return 'I can have the team go over cost with you once they see the system. ' + nextQuestion('name');
    if (SCHEDULE_RE.test(text)) return 'We will do our best to find a time that works for you. ' + nextQuestion('name');
    if (/\?/.test(text)) return 'I can help with that. ' + nextQuestion('name');
    return 'Sorry, I did not catch your name. ' + nextQuestion('name');
  };
  const step = nextStep();
  if (!step) return closeLead();

  if (step === 'issue') {
    if (isGreeting(text)) return 'Hi! How can we help with your heating or cooling today?';
    const plain = text.replace(/^(hi|hello|hey)[,!\s]+/i, '');
    const hasProblem = PROBLEM_RE.test(plain);
    const asksQuestion = /\?/.test(plain) || /^(do|does|can|could|would|will|are|is|how|what|when|where|why|who)\b/i.test(plain);
    if (asksQuestion && !hasProblem) {
      if (COST_RE.test(plain)) return 'I can have the team go over cost with you once they see the system. What is going on with your heating or cooling?';
      if (SCHEDULE_RE.test(plain)) return 'We will do our best to find a time that works for you. What is going on with your heating or cooling?';
      return 'Happy to help. What is going on with your heating or cooling?';
    }
    lead.issue = text;
    const next = nextStep();
    if (next === 'name') return "I'm sorry you're dealing with that. What's your name so our team can help?";
    return "I'm sorry you're dealing with that. " + nextQuestion(next);
  }
  if (step === 'name') {
    const candidate = extractName(text);
    if (candidate) {
      lead.name = candidate;
      const rest = cleanStr((text.split(/,(.+)/)[1] || '').trim(), 200);
      if (rest && !lead.address && /\d/.test(rest) && rest.replace(/\d/g, '').length >= 3) lead.address = rest;
      const first = lead.name.split(' ')[0];
      const next = nextStep();
      if (!next) return closeLead();
      return 'Thank you' + (first ? ', ' + first : '') + '. ' + nextQuestion(next);
    }
    if (digitsOnly(text).length >= 7 && text.replace(/[\s\d()+\-.]/g, '').length < 3) {
      lead.phone = normalizePhone(text);
      return "Thanks. What's your name?";
    }
    return askNameAgain();
  }
  if (step === 'phone') {
    if (digitsOnly(text).length < 7) {
      return "Thanks. I just need a phone number so the team can call you back. What's the best number? Example: 250-555-0123.";
    }
    lead.phone = normalizePhone(text);
    const next = nextStep();
    if (!next && lead.name) return closeLead();
    return 'Got it, thank you. ' + (next ? nextQuestion(next) : '');
  }
  if (step === 'address') {
    lead.address = text;
    const next = nextStep();
    if (!next) return closeLead();
    return 'Thank you. ' + nextQuestion(next);
  }
  // urgency
  lead.urgent = /\b(yes|urgent|emergency|right now|asap|today|tonight|no heat|no ac|no cool|cooling|freezing|hot|baby|infant|elderly)\b/i.test(String(body));
  return closeLead();
}

async function respondToLead(shop, lead, body, opts) {
  const channel = opts.channel || lead.channel || 'sms';
  const smsLive = !!opts.smsLive;
  const meta = opts.meta || {};
  const incoming = addMessage(lead, 'in', body, 'customer');
  lead.updatedAt = nowIso();

  if (isEmergencyText(body)) {
    lead.urgent = true;
    if (!lead.issue) lead.issue = 'EMERGENCY: ' + cleanStr(body, 200);
    const reply = renderTemplate(shop.emergency || DEFAULT_EMERGENCY, shop);
    addMessage(lead, 'out', reply, 'emergency');
    meta.guided = false;
    meta.emergency = true;
    if (smsLive) await sendSms(shop, lead.phone, reply, true);
    await alertOwner(shop, lead);
    saveDb();
    return reply;
  }
  if (isVulnerableNoHeat(body)) lead.urgent = true;

  const history = db.messages
    .filter((m) => m.leadId === lead.id && m.id !== incoming.id && (m.direction === 'in' || m.direction === 'out'))
    .slice(-12);

  let result = null;
  if (AI_KEY) result = await askAi(shop, lead, channel, body, history);
  if (AI_KEY && !result) {
    aiStatus.fallbacks += 1;
    aiStatus.lastFallbackAt = nowIso();
  }

  let reply;
  if (result) {
    // Save clear details the caller typed, even if the model missed them.
    harvestLeadFields(lead, body, channel);
    applyAiResult(lead, result);
    reply = cleanStr(result.reply, 800);
    if (!reply) reply = 'Thanks — the team has your details and will follow up.';
    meta.guided = false;
  } else {
    reply = fallbackReply(shop, lead, body, channel);
    meta.guided = true;
  }
  // Mark the lead complete as soon as the key details are in, even when the
  // model forgot to set done. Owner alerts depend on this.
  if (leadComplete(lead, channel)) lead.done = true;

  addMessage(lead, 'out', reply, 'reply');
  if (smsLive) await sendSms(shop, lead.phone, reply, true);
  if (lead.done && !lead.alerted) await alertOwner(shop, lead);
  saveDb();
  return reply;
}

async function processInboundSms(shop, rawFrom, rawBody, smsLive) {
  const phone = normalizePhone(rawFrom);
  if (digitsOnly(phone).length < 7) return null;
  const body = cleanStr(rawBody, 1000);
  const lead = getOrCreateLead(shop, phone, 'sms', 'sms');
  lead.updatedAt = nowIso();
  const upper = body.toUpperCase();

  if (STOP_WORDS.has(upper)) {
    lead.optOut = true;
    const reply = 'You have been unsubscribed and will not get more texts from us. Reply START to opt back in.';
    addMessage(lead, 'out', reply, 'system');
    if (smsLive) await sendSms(shop, phone, reply, true);
    saveDb();
    return lead;
  }
  if (upper === 'START' || upper === 'UNSTOP') {
    lead.optOut = false;
    const reply = 'You are subscribed again. This is ' + shop.name + '. How can we help?';
    addMessage(lead, 'out', reply, 'system');
    if (smsLive) await sendSms(shop, phone, reply, true);
    saveDb();
    return lead;
  }
  if (lead.optOut || !body) {
    saveDb();
    return lead;
  }
  await respondToLead(shop, lead, body, { channel: 'sms', smsLive: smsLive });
  return lead;
}

async function processWidgetMessage(shop, sessionId, rawText) {
  const body = cleanStr(rawText, 1000);
  const sid = cleanStr(sessionId, 80);
  if (!sid) return { error: 'Missing session', status: 400 };
  if (!body) return { error: 'Write a message first.', status: 400 };
  let lead = db.leads.find((l) => l.shopId === shop.id && l.visitorId === sid);
  if (!lead) {
    const now = nowIso();
    lead = {
      id: uid('lead'),
      shopId: shop.id,
      phone: '',
      name: '',
      address: '',
      issue: '',
      urgent: false,
      status: 'new',
      source: 'webchat',
      channel: 'webchat',
      visitorId: sid,
      missedCall: false,
      optOut: false,
      alerted: false,
      done: false,
      stage: 0,
      createdAt: now,
      updatedAt: now,
    };
    db.leads.push(lead);
  }
  const meta = {};
  const reply = await respondToLead(shop, lead, body, { channel: 'webchat', smsLive: false, meta: meta });
  return { reply: reply, lead: lead, meta: meta };
}

// ---------------------------------------------------------------- HTTP helpers

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (chunk) => {
      data += chunk;
      if (data.length > (limit || 1024 * 1024)) {
        reject(new Error('Body too large'));
        req.destroy();
        return;
      }
    });
    req.on('end', () => resolve(data));
    req.on('error', reject);
  });
}
function sendJson(res, status, obj, extra) {
  const headers = Object.assign(
    { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
    extra || {}
  );
  res.writeHead(status, headers);
  res.end(JSON.stringify(obj));
}
function sendText(res, status, text, type) {
  res.writeHead(status, { 'Content-Type': (type || 'text/plain') + '; charset=utf-8', 'Cache-Control': 'no-cache' });
  res.end(text);
}
function sendTwiml(res, xml) {
  res.writeHead(200, { 'Content-Type': 'text/xml; charset=utf-8' });
  res.end('<?xml version="1.0" encoding="UTF-8"?>\n' + xml);
}
function parseJson(text) {
  try {
    return JSON.parse(text || '{}');
  } catch (e) {
    return null;
  }
}
function authorized(req) {
  if (!DASH_KEY) return true;
  return req.headers['x-dashboard-key'] === DASH_KEY;
}
function verifyTwilio(req, raw, params) {
  if (!TWILIO_TOKEN || !TWILIO_VALIDATE) return true;
  const sig = req.headers['x-twilio-signature'];
  if (!sig) return false;
  const proto = req.headers['x-forwarded-proto'] || 'https';
  const host = req.headers['x-forwarded-host'] || req.headers.host;
  const url = (BASE_URL || proto + '://' + host) + req.url;
  let data = url;
  for (const k of Object.keys(params).sort()) data += k + (params[k] || '');
  const expected = crypto.createHmac('sha1', TWILIO_TOKEN).update(Buffer.from(data, 'utf8')).digest('base64');
  try {
    const a = Buffer.from(sig);
    const b = Buffer.from(expected);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  } catch (e) {
    return false;
  }
}

// Simple in-memory rate limit for the public widget API
const rate = new Map();
function rateLimited(key, max) {
  const limit = max || 150;
  const now = Date.now();
  const rec = rate.get(key);
  if (!rec || now > rec.reset) {
    rate.set(key, { count: 1, reset: now + 10 * 60 * 1000 });
    return false;
  }
  rec.count += 1;
  return rec.count > limit;
}

function getShop(id) {
  return db.shops.find((s) => s.id === id) || null;
}

// One fake caller number per test chat, in the fictional 555 range. Test
// leads are found by session id first, so each chat keeps its own lead.
function getTestLead(shop, sid, source, channel) {
  let lead = db.leads.find((l) => l.shopId === shop.id && l.visitorId === sid);
  if (!lead) {
    let hash = 0;
    for (const ch of sid) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
    const phone = '+1250555' + String(hash % 10000).padStart(4, '0');
    lead = getOrCreateLead(shop, phone, source, channel);
    if (!lead.visitorId) lead.visitorId = sid;
  }
  lead.channel = channel;
  lead.source = source;
  lead.updatedAt = nowIso();
  return lead;
}

// ---------------------------------------------------------------- control status

let statusCache = { at: 0, data: null };

async function checkAiStatus() {
  const base = { id: 'ai', name: 'AI replies', what: 'OpenRouter free model (phone, text, and chat)' };
  if (!AI_KEY) return Object.assign({}, base, { ok: false, detail: 'Not connected. Add AI_API_KEY on Render.' });
  try {
    const res = await fetch('https://openrouter.ai/api/v1/key', {
      headers: { Authorization: 'Bearer ' + AI_KEY },
      signal: AbortSignal.timeout(8000),
    });
    if (res.status === 401) return Object.assign({}, base, { ok: false, detail: 'Key rejected by OpenRouter. Make a new key.' });
    if (!res.ok) return Object.assign({}, base, { ok: false, detail: 'OpenRouter answered HTTP ' + res.status + '. Try Refresh.' });
    return Object.assign({}, base, { ok: true, detail: 'Connected · ' + AI_MODEL + ' · waits up to 15 seconds on chat and text, 8 seconds on calls, then guided questions' });
  } catch (e) {
    return Object.assign({}, base, { ok: false, detail: 'Could not reach OpenRouter (' + e.message + ')' });
  }
}

async function checkDbStatus() {
  const base = { id: 'db', name: 'Lead store', what: 'Upstash (keeps leads safe across restarts)' };
  if (!remoteEnabled()) return Object.assign({}, base, { ok: false, detail: 'Not connected. Leads reset when the free server restarts.' });
  try {
    const res = await fetch(REMOTE_URL, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + REMOTE_TOKEN, 'Content-Type': 'application/json' },
      body: JSON.stringify(['PING']),
      signal: AbortSignal.timeout(6000),
    });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const data = await res.json();
    if (String(data.result || '').toUpperCase() !== 'PONG') throw new Error('bad reply');
    return Object.assign({}, base, { ok: true, detail: 'Connected · PING ok · leads are saved' });
  } catch (e) {
    return Object.assign({}, base, { ok: false, detail: 'Could not reach Upstash (' + e.message + ')' });
  }
}

async function checkPhoneStatus() {
  const base = { id: 'phone', name: 'AI voice pickup (Twilio, optional)', what: 'Twilio number answers missed calls by voice' };
  if (!TWILIO_SID || !TWILIO_TOKEN) return Object.assign({}, base, { ok: false, detail: 'Not connected. AI voice pickup needs Twilio (about $1-2 a month). Text back is free with the Phone Bridge app.' });
  try {
    const res = await fetch('https://api.twilio.com/2010-04-01/Accounts/' + encodeURIComponent(TWILIO_SID) + '.json', {
      headers: { Authorization: 'Basic ' + Buffer.from(TWILIO_SID + ':' + TWILIO_TOKEN).toString('base64') },
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return Object.assign({}, base, { ok: false, detail: 'Twilio rejected the keys (HTTP ' + res.status + ')' });
    return Object.assign({}, base, { ok: true, detail: 'Connected · AI voice pickup is on for shops that forward calls to their Twilio number' });
  } catch (e) {
    return Object.assign({}, base, { ok: false, detail: 'Could not reach Twilio (' + e.message + ')' });
  }
}

function checkBridgeStatus() {
  const base = { id: 'bridge', name: 'Phone Bridge app (free text back)', what: 'Shop Android phone sends texts and shows alerts' };
  const enabled = db.shops.filter((s) => s.phoneBridge);
  if (!enabled.length) return Object.assign({}, base, { ok: false, detail: 'Off for all shops. Turn it on in Shops, then install the free Phone Bridge app.' });
  const now = Date.now();
  const paired = enabled.filter((s) => s.bridgeLastSeen && now - Date.parse(s.bridgeLastSeen) < 15 * 60 * 1000);
  if (paired.length) {
    return Object.assign({}, base, { ok: true, detail: 'Connected · ' + paired.length + ' shop phone' + (paired.length === 1 ? '' : 's') + ' paired · text back, AI texts, and owner alerts are on' });
  }
  return Object.assign({}, base, { ok: false, detail: 'On for ' + enabled.length + ' shop' + (enabled.length === 1 ? '' : 's') + ', but no phone checked in lately. Open the Phone Bridge app on the shop phone.' });
}

async function checkCodeStatus() {
  const base = { id: 'code', name: 'Code repo', what: 'GitHub (stores the code, deploys to Render)' };
  try {
    const res = await fetch('https://github.com/' + GITHUB_REPO, {
      headers: { 'User-Agent': 'leadcatcher-status' },
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return Object.assign({}, base, { ok: false, detail: 'GitHub answered HTTP ' + res.status });
    return Object.assign({}, base, { ok: true, detail: 'Connected · ' + GITHUB_REPO });
  } catch (e) {
    return Object.assign({}, base, { ok: false, detail: 'Could not reach GitHub (' + e.message + ')' });
  }
}

async function buildStatus(force) {
  if (!force && statusCache.data && Date.now() - statusCache.at < 30000) return statusCache.data;
  const checks = await Promise.all([
    Promise.resolve({
      id: 'app',
      name: 'LeadCatcher app',
      what: 'Phone service, website chat add-on, and dashboard on Render',
      ok: true,
      detail: 'Online · ' + (AI_KEY ? 'AI replies on' : 'guided questions only') + ' · ' + (remoteEnabled() ? 'leads saved to the cloud store' : 'leads saved to the local file only'),
    }),
    checkAiStatus(),
    checkDbStatus(),
    Promise.resolve(checkBridgeStatus()),
    checkPhoneStatus(),
    checkCodeStatus(),
  ]);
  const data = {
    checkedAt: nowIso(),
    working: checks.filter((c) => c.ok).length,
    total: checks.length,
    services: checks,
  };
  statusCache = { at: Date.now(), data: data };
  return data;
}

// ---------------------------------------------------------------- routes

const STATIC = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/index.html': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'application/javascript; charset=utf-8'],
  '/styles.css': ['styles.css', 'text/css; charset=utf-8'],
  '/widget.js': ['widget.js', 'application/javascript; charset=utf-8'],
  '/preview': ['preview.html', 'text/html; charset=utf-8'],
  '/preview.html': ['preview.html', 'text/html; charset=utf-8'],
  '/phone': ['phone.html', 'text/html; charset=utf-8'],
  '/phone/': ['phone.html', 'text/html; charset=utf-8'],
  '/phone.html': ['phone.html', 'text/html; charset=utf-8'],
  '/control': ['control.html', 'text/html; charset=utf-8'],
  '/control/': ['control.html', 'text/html; charset=utf-8'],
  '/control.js': ['control.js', 'application/javascript; charset=utf-8'],
  '/control.css': ['control.css', 'text/css; charset=utf-8'],
  '/download/LeadCatcher-Phone.apk': ['LeadCatcher-Phone.apk', 'application/vnd.android.package-archive'],
};

function leadSummary(lead) {
  const msgs = db.messages.filter((m) => m.leadId === lead.id);
  const last = msgs[msgs.length - 1];
  return Object.assign({}, lead, {
    lastMessage: last ? last.body.slice(0, 120) : '',
    messageCount: msgs.length,
  });
}

async function handler(req, res) {
  const url = new URL(req.url, 'http://localhost');
  const pathname = url.pathname;
  const method = req.method || 'GET';
  const ip = (req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'unknown').toString().split(',')[0].trim();

  // Static files (dashboard, widget script, demo site)
  if (method === 'GET' && STATIC[pathname]) {
    const entry = STATIC[pathname];
    fs.readFile(path.join(PUBLIC_DIR, entry[0]), (err, data) => {
      if (err) return sendText(res, 404, 'Not found');
      res.writeHead(200, { 'Content-Type': entry[1], 'Cache-Control': 'no-cache' });
      res.end(data);
    });
    return;
  }
  if (pathname === '/favicon.ico') {
    res.writeHead(204);
    res.end();
    return;
  }

  const cors = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
  };

  // ---------------- public widget API
  if (pathname.startsWith('/api/widget/')) {
    if (method === 'OPTIONS') {
      res.writeHead(204, cors);
      res.end();
      return;
    }
    const shopId = url.searchParams.get('shop');
    if (method === 'GET' && pathname === '/api/widget/config') {
      const shop = getShop(shopId || '');
      if (!shop) return sendJson(res, 404, { error: 'Shop not found' }, cors);
      if (!shop.webchatAddon) return sendJson(res, 404, { error: 'Website chat add-on is off for this shop.' }, cors);
      return sendJson(res, 200, widgetConfig(shop), cors);
    }
    const parts = pathname.split('/').filter(Boolean); // api, widget, :shopId, :action
    if (parts.length === 4) {
      const shop = getShop(decodeURIComponent(parts[2]));
      if (!shop) return sendJson(res, 404, { error: 'Shop not found' }, cors);
      if (!shop.webchatAddon) return sendJson(res, 403, { error: 'Website chat is an add-on for this shop. Turn it on in Shops.' }, cors);
      const action = parts[3];
      if (method === 'GET' && action === 'history') {
        const sid = cleanStr(url.searchParams.get('sessionId'), 80);
        const lead = db.leads.find((l) => l.shopId === shop.id && l.visitorId === sid);
        const messages = lead
          ? db.messages
              .filter((m) => m.leadId === lead.id && (m.direction === 'in' || m.direction === 'out'))
              .map((m) => ({ from: m.direction === 'in' ? 'user' : 'bot', text: m.body, at: m.createdAt }))
          : [];
        return sendJson(res, 200, { messages: messages, greeting: renderTemplate(shop.greeting || DEFAULT_GREETING, shop) }, cors);
      }
      if (method === 'POST' && action === 'message') {
        if (rateLimited('w:' + ip)) return sendJson(res, 429, { error: 'Too many messages. Please try again later.' }, cors);
        const body = parseJson(await readBody(req, 16 * 1024));
        if (!body) return sendJson(res, 400, { error: 'Bad JSON' }, cors);
        const out = await processWidgetMessage(shop, body.sessionId, body.text);
        if (out.error) return sendJson(res, out.status || 400, { error: out.error }, cors);
        return sendJson(res, 200, { reply: out.reply, done: !!out.lead.done, guided: !!out.meta.guided, emergency: !!out.meta.emergency }, cors);
      }
    }
    return sendJson(res, 404, { error: 'Not found' }, cors);
  }

  // ---------------- public phone demo (demo shop only, no passcode)
  if (method === 'GET' && pathname === '/api/demo/phone/config') {
    const shop = getShop('demo-shop');
    if (!shop) return sendJson(res, 404, { error: 'Demo shop not found' }, cors);
    return sendJson(res, 200, {
      name: shop.name,
      phone: shop.phone,
      hours: shop.hours,
      textBack: renderTemplate(shop.textBack || DEFAULT_TEXTBACK, shop),
      voiceGreeting: voiceGreetingFor(shop),
    }, cors);
  }
  if (method === 'POST' && pathname === '/api/demo/phone/message') {
    if (rateLimited('demo-phone:' + ip, 60)) return sendJson(res, 429, { error: 'Too many messages. Please try again later.' }, cors);
    const shop = getShop('demo-shop');
    if (!shop) return sendJson(res, 404, { error: 'Demo shop not found' }, cors);
    const body = parseJson(await readBody(req, 16 * 1024));
    if (!body) return sendJson(res, 400, { error: 'Bad JSON' }, cors);
    const mode = body.mode === 'voice' ? 'voice' : 'sms';
    const sid = cleanStr(body.sessionId, 80);
    const text = cleanStr(body.text, 1000);
    if (!sid || !text) return sendJson(res, 400, { error: 'Write a message first.' }, cors);
    const lead = getTestLead(shop, 'demo-phone-' + mode + '-' + sid, mode === 'voice' ? 'voice' : 'missed-call', mode);
    lead.missedCall = true;
    if (mode === 'voice') lead.voiceGreeted = true;
    const meta = {};
    const reply = await respondToLead(shop, lead, text, { channel: mode, smsLive: false, meta: meta });
    return sendJson(res, 200, { reply: reply, done: !!lead.done, guided: !!meta.guided, emergency: !!meta.emergency }, cors);
  }

  // ---------------- Twilio webhooks
  if (pathname.startsWith('/t/')) {
    if (method !== 'POST') return sendText(res, 405, 'Method not allowed');
    const raw = await readBody(req, 64 * 1024);
    const params = {};
    for (const [k, v] of new URLSearchParams(raw)) params[k] = v;
    if (!verifyTwilio(req, raw, params)) return sendText(res, 403, 'Invalid signature');
    const parts = pathname.split('/').filter(Boolean); // t, :shopId, :action
    const shop = parts.length >= 2 ? getShop(decodeURIComponent(parts[1])) : null;
    if (!shop) return sendTwiml(res, '<Response><Say>This number is not set up yet.</Say></Response>');
    const action = parts[2] || '';

    // A missed call arrives here (the shop forwards missed or busy calls to
    // the Twilio number). The caller gets a text back. With AI voice pickup
    // on, the assistant also answers the call and takes the lead.
    if (action === 'voice') {
      const from = params.From || params.Caller || '';
      if (!shop.voicePickup) {
        try {
          await handleMissedCall(shop, from, true);
        } catch (e) {
          console.error('Missed call handler failed', e.message);
        }
        return sendTwiml(res, voiceSayXml('Sorry we missed your call. We just sent you a text message. Please reply to that text and we will help you. Goodbye.'));
      }
      let ended = null;
      try {
        ended = await beginVoicePickup(shop, params.CallSid || 'call_' + Date.now(), from);
      } catch (e) {
        console.error('Voice pickup start failed', e.message);
      }
      if (!ended) {
        return sendTwiml(res, voiceSayXml('Sorry we missed your call. Please call us back in a moment. Goodbye.'));
      }
      const stepUrl = baseUrlFor(req) + '/t/' + encodeURIComponent(shop.id) + '/voice-step';
      return sendTwiml(res, voiceGatherXml(stepUrl, voiceGreetingFor(shop)));
    }
    // Each caller answer comes back here as text (Twilio speech recognition).
    if (action === 'voice-step') {
      const callSid = params.CallSid || '';
      const from = params.From || params.Caller || '';
      const speech = cleanStr(params.SpeechResult, 1000);
      let sess = voiceSessions.get(callSid);
      let lead = sess ? db.leads.find((l) => l.id === sess.leadId) : null;
      if (!sess || !lead) {
        // Server restarted mid-call: find the lead again by caller number.
        lead = findLead(shop.id, normalizePhone(from));
        if (lead) {
          lead.channel = 'voice';
          sess = { shopId: shop.id, leadId: lead.id, startedAt: Date.now(), turns: 0, misses: 0, lastReply: '' };
          voiceSessions.set(callSid, sess);
        }
      }
      const stepUrl = baseUrlFor(req) + '/t/' + encodeURIComponent(shop.id) + '/voice-step';
      if (!lead || !sess) {
        return sendTwiml(res, voiceSayXml('Sorry, something went wrong. Please call us back. Goodbye.'));
      }
      if (!speech) {
        // Silence. Ask once more, then wrap up.
        sess.misses += 1;
        if (sess.misses >= 2) {
          voiceSessions.delete(callSid);
          saveDb();
          return sendTwiml(res, voiceSayXml('Sorry, I could not hear you well. The team has your number and will call you back. Goodbye.'));
        }
        const retry = sess.lastReply || 'Sorry, I did not catch that. How can I help with your heating or cooling?';
        return sendTwiml(res, voiceGatherXml(stepUrl, retry));
      }
      sess.misses = 0;
      sess.turns += 1;
      const meta = {};
      let reply;
      try {
        reply = await respondToLead(shop, lead, speech, { channel: 'voice', smsLive: false, meta: meta });
      } catch (e) {
        console.error('Voice turn failed', e.message);
        return sendTwiml(res, voiceSayXml('Sorry, something went wrong. The team has your number and will call you back. Goodbye.'));
      }
      sess.lastReply = reply;
      if (meta.emergency || lead.done || sess.turns >= VOICE_MAX_TURNS) {
        voiceSessions.delete(callSid);
        return sendTwiml(res, voiceSayXml(reply));
      }
      return sendTwiml(res, voiceGatherXml(stepUrl, reply));
    }
    if (action === 'voice-result') {
      // Old call-forwarding setups may still send results here. Treat an
      // unanswered call as a missed call and text the caller back.
      const status = String(params.DialCallStatus || '').toLowerCase();
      const from = params.From || params.Caller || '';
      if (['no-answer', 'busy', 'failed', 'canceled'].includes(status) && from) {
        try {
          await handleMissedCall(shop, from, true);
        } catch (e) {
          console.error('Missed call handler failed', e.message);
        }
      }
      return sendTwiml(res, '<Response/>');
    }
    if (action === 'sms') {
      try {
        await processInboundSms(shop, params.From || '', params.Body || '', true);
      } catch (e) {
        console.error('Inbound SMS handler failed', e.message);
      }
      return sendTwiml(res, '<Response/>');
    }
    return sendTwiml(res, '<Response/>');
  }

  // ---------------- Phone Bridge app API (free text back from the shop phone)
  if (pathname.startsWith('/api/gateway/')) {
    if (method !== 'POST') return sendJson(res, 405, { error: 'Method not allowed' });
    const body = parseJson(await readBody(req, 32 * 1024));
    if (!body) return sendJson(res, 400, { error: 'Bad JSON' });
    const shop = getShop(cleanStr(body.shopId, 80));
    if (!shop) return sendJson(res, 404, { error: 'Shop not found' });
    if (!shop.phoneBridge) return sendJson(res, 403, { error: 'Phone Bridge is off for this shop. Turn it on in Shops.' });
    if (!safeEqual(body.key, shop.bridgeKey)) return sendJson(res, 401, { error: 'Bad bridge key' });
    shop.bridgeLastSeen = nowIso();

    if (pathname === '/api/gateway/ping') {
      saveDb();
      return sendJson(res, 200, { ok: true, shopName: shop.name, shopPhone: shop.phone || '' });
    }
    if (pathname === '/api/gateway/missed-call') {
      const lead = await handleMissedCall(shop, body.from || '', true);
      const messages = drainBridgeOutbox(shop.id);
      saveDb();
      return sendJson(res, 200, { ok: true, leadId: lead ? lead.id : '', messages: messages });
    }
    if (pathname === '/api/gateway/sms') {
      const from = cleanStr(body.from, 40);
      const text = cleanStr(body.body, 1000);
      if (!from || !text) return sendJson(res, 400, { error: 'Missing sender or text' });
      // Only answer people who are already leads (for example callers who got
      // our text back). Other texts on the shop phone stay private to the shop.
      const known = findLead(shop.id, normalizePhone(from));
      if (known) await processInboundSms(shop, from, text, true);
      const messages = drainBridgeOutbox(shop.id);
      saveDb();
      return sendJson(res, 200, { ok: true, ignored: !known, messages: messages });
    }
    if (pathname === '/api/gateway/sync') {
      const messages = drainBridgeOutbox(shop.id);
      saveDb();
      return sendJson(res, 200, { ok: true, messages: messages });
    }
    return sendJson(res, 404, { error: 'Not found' });
  }

  // ---------------- dashboard API (protected)
  if (pathname.startsWith('/api/')) {
    if (pathname === '/api/health' && method === 'GET') {
      return sendJson(res, 200, { ok: true, ai: !!AI_KEY, twilio: !!(TWILIO_SID && TWILIO_TOKEN), remoteStore: remoteEnabled(), voicePickup: true, bridge: true });
    }
    if (!authorized(req)) return sendJson(res, 401, { error: 'locked' });

    if (pathname === '/api/status' && method === 'GET') {
      return sendJson(res, 200, await buildStatus(url.searchParams.get('fresh') === '1'));
    }

    if (pathname === '/api/state' && method === 'GET') {
      const leads = db.leads
        .slice()
        .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)))
        .map(leadSummary);
      const stats = {
        missedCalls: db.leads.filter((l) => l.missedCall).length,
        voiceCalls: db.leads.filter((l) => l.channel === 'voice' || l.source === 'voice').length,
        phoneLeads: db.leads.filter((l) => l.missedCall || l.channel === 'voice' || l.channel === 'sms').length,
        webChats: db.leads.filter((l) => l.source === 'webchat').length,
        leads: db.leads.length,
        urgent: db.leads.filter((l) => l.urgent).length,
        booked: db.leads.filter((l) => l.status === 'booked').length,
      };
      return sendJson(res, 200, {
        shops: db.shops.map(publicShop),
        leads: leads,
        stats: stats,
        config: {
          ai: !!AI_KEY,
          aiTimeoutSec: AI_TIMEOUT_MS / 1000,
          voiceAiTimeoutSec: VOICE_AI_TIMEOUT_MS / 1000,
          aiFallbacks: aiStatus.fallbacks,
          lastAiFallbackAt: aiStatus.lastFallbackAt,
          twilio: !!(TWILIO_SID && TWILIO_TOKEN),
          phoneBridge: db.shops.some((s) => s.phoneBridge),
          dashboardLock: !!DASH_KEY,
          baseUrl: BASE_URL,
          remoteStore: remoteEnabled(),
        },
      });
    }

    // Simulated text message or voice call for the Control app. It runs the
    // same conversations as Twilio, uses a fake 555 caller number, and sends
    // no real text.
    if ((pathname === '/api/sms-test' || pathname === '/api/voice-test') && method === 'POST') {
      const body = parseJson(await readBody(req, 16 * 1024));
      if (!body) return sendJson(res, 400, { error: 'Bad JSON' });
      const shop = getShop(cleanStr(body.shopId, 80) || 'demo-shop');
      if (!shop) return sendJson(res, 404, { error: 'Shop not found' });
      const sid = cleanStr(body.sessionId, 80);
      const text = cleanStr(body.text, 1000);
      if (!sid || !text) return sendJson(res, 400, { error: 'Write a message first.' });
      const channel = pathname === '/api/voice-test' ? 'voice' : 'sms';
      const lead = getTestLead(shop, sid, channel, channel);
      if (channel === 'voice') {
        lead.missedCall = true;
        lead.voiceGreeted = true;
      }
      const meta = {};
      const reply = await respondToLead(shop, lead, text, { channel: channel, smsLive: false, meta: meta });
      return sendJson(res, 200, { reply: reply, done: !!lead.done, guided: !!meta.guided, emergency: !!meta.emergency, phone: lead.phone });
    }

    if (pathname === '/api/shops' && method === 'POST') {
      const body = parseJson(await readBody(req, 64 * 1024));
      if (!body || !cleanStr(body.name, 100)) return sendJson(res, 400, { error: 'Shop name is required' });
      const base = {
        id: uid('shop'),
        demo: false,
        bridgeKey: newBridgeKey(),
        createdAt: nowIso(),
      };
      const shop = shopFromBody(body, base);
      db.shops.push(shop);
      saveDb();
      return sendJson(res, 200, { shop: publicShop(shop) });
    }

    const shopMatch = pathname.match(/^\/api\/shops\/([^/]+)$/);
    if (shopMatch) {
      const shop = getShop(decodeURIComponent(shopMatch[1]));
      if (!shop) return sendJson(res, 404, { error: 'Shop not found' });
      if (method === 'PUT') {
        const body = parseJson(await readBody(req, 64 * 1024));
        if (!body) return sendJson(res, 400, { error: 'Bad JSON' });
        if (!cleanStr(body.name, 100)) return sendJson(res, 400, { error: 'Shop name is required' });
        Object.assign(shop, shopFromBody(body, shop));
        if (!shop.bridgeKey) shop.bridgeKey = newBridgeKey();
        saveDb();
        return sendJson(res, 200, { shop: publicShop(shop) });
      }
      if (method === 'DELETE') {
        if (shop.demo) return sendJson(res, 400, { error: 'The demo shop cannot be deleted.' });
        db.shops = db.shops.filter((s) => s.id !== shop.id);
        const leadIds = new Set(db.leads.filter((l) => l.shopId === shop.id).map((l) => l.id));
        db.leads = db.leads.filter((l) => l.shopId !== shop.id);
        db.messages = db.messages.filter((m) => m.shopId !== shop.id && !leadIds.has(m.leadId));
        db.bridgeOutbox = (db.bridgeOutbox || []).filter((m) => m.shopId !== shop.id);
        saveDb();
        return sendJson(res, 200, { ok: true });
      }
    }

    const leadMatch = pathname.match(/^\/api\/leads\/([^/]+)$/);
    if (leadMatch) {
      const lead = db.leads.find((l) => l.id === decodeURIComponent(leadMatch[1]));
      if (!lead) return sendJson(res, 404, { error: 'Lead not found' });
      if (method === 'GET') {
        const messages = db.messages
          .filter((m) => m.leadId === lead.id)
          .map((m) => ({ direction: m.direction, body: m.body, kind: m.kind, createdAt: m.createdAt }));
        const shop = getShop(lead.shopId);
        return sendJson(res, 200, { lead: lead, shop: shop ? publicShop(shop) : null, messages: messages });
      }
      if (method === 'PATCH') {
        const body = parseJson(await readBody(req, 16 * 1024));
        if (!body) return sendJson(res, 400, { error: 'Bad JSON' });
        if (body.status && !STATUSES.has(body.status)) return sendJson(res, 400, { error: 'Bad status' });
        if (body.status) lead.status = body.status;
        if (body.name != null) lead.name = cleanStr(body.name, 80);
        if (body.address != null) lead.address = cleanStr(body.address, 200);
        if (body.issue != null) lead.issue = cleanStr(body.issue, 300);
        lead.updatedAt = nowIso();
        saveDb();
        return sendJson(res, 200, { lead: lead });
      }
      if (method === 'DELETE') {
        db.leads = db.leads.filter((l) => l.id !== lead.id);
        db.messages = db.messages.filter((m) => m.leadId !== lead.id);
        saveDb();
        return sendJson(res, 200, { ok: true });
      }
    }

    return sendJson(res, 404, { error: 'Not found' });
  }

  sendText(res, 404, 'Not found');
}

const server = http.createServer((req, res) => {
  handler(req, res).catch((err) => {
    console.error('Request error:', err);
    if (!res.headersSent) sendJson(res, 500, { error: 'Server error' });
    else res.end();
  });
});
loadDb().then(function () {
  server.listen(PORT, '0.0.0.0', () => {
    console.log('LeadCatcher running on port ' + PORT);
    console.log('Storage: ' + (remoteEnabled() ? 'remote store + local backup' : 'local file only'));
    console.log('AI replies: ' + (AI_KEY ? 'ON' : 'OFF (guided fallback)') + ' | Phone Bridge (free text back): ON' + ' | Twilio AI voice pickup: ' + (TWILIO_SID && TWILIO_TOKEN ? 'ON' : 'OFF (optional)'));
  });
});
