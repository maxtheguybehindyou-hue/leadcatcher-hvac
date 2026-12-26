(function () {
  'use strict';

  var $ = function (id) { return document.getElementById(id); };
  var state = { shops: [], leads: [], stats: {}, config: {}, addons: [], prospects: [], invoices: [] };
  var currentTab = 'leads';
  var editingShopId = null;
  var drawerLeadId = null;
  var filterShop = 'all';
  var demoShopId = 'demo-shop';
  var demoMode = 'phone';
  var selectedProspectId = null;
  var salesName = '';
  try { salesName = localStorage.getItem('lc_sales_name') || ''; } catch (e) {}
  var salesSignoff = { phone: '', email: '', address: '' };
  try {
    var savedSignoff = JSON.parse(localStorage.getItem('lc_sales_signoff') || '{}');
    if (savedSignoff && typeof savedSignoff === 'object') {
      salesSignoff.phone = String(savedSignoff.phone || '');
      salesSignoff.email = String(savedSignoff.email || '');
      salesSignoff.address = String(savedSignoff.address || '');
    }
  } catch (e) {}
  var PROSPECT_STATUSES = ['Not called', 'No answer', 'Callback', 'Demo booked', 'Emailed', 'YES', 'No', 'Do not call', 'Bad email'];
  var REPLY_TAGS = ['interested', 'question', 'other', 'not now', 'opt-out'];
  var REPLY_LABELS = { interested: 'Interested', question: 'Question', other: 'Reply', 'not now': 'Not now', 'opt-out': 'Opt out' };
  var REPLY_RANK = { interested: 0, question: 1, other: 2, 'not now': 3, 'opt-out': 4 };
  var keepShopId = null;
  var attachNote = null;
  var keepDocPickKind = null;
  var keepDragging = false;
  var keepDraggingText = false;
  var KEEP_DOC_KINDS = ['bill', 'loa'];
  var KEEP_DOC_MAX = 5 * 1024 * 1024;
  var CARRIERS = [
    { id: 'rogers', name: 'Rogers (cell)' },
    { id: 'fido', name: 'Fido (cell)' },
    { id: 'bell', name: 'Bell (cell)' },
    { id: 'telus', name: 'TELUS (cell)' },
    { id: 'koodo', name: 'Koodo (cell)' },
    { id: 'virgin', name: 'Virgin Plus (cell)' },
    { id: 'freedom', name: 'Freedom Mobile (cell)' },
    { id: 'videotron', name: 'Vidéotron (cell)' },
    { id: 'sasktel', name: 'SaskTel (cell)' },
    { id: 'home', name: 'Home phone line' },
    { id: 'office', name: 'Office phone system or VoIP' },
    { id: 'other', name: 'Other or not sure' }
  ];
  var KEEP_OPTIONS = [
    { id: 'forward_missed', title: 'Forward missed calls', tag: 'Best for most shops · works today', desc: 'The shop keeps its phone and number. If the shop is busy or does not answer, the call goes to LeadCatcher. The AI answers and texts the caller. Texts to the old number stay on the old phone.' },
    { id: 'forward_all', title: 'Forward all calls', tag: 'Works today · if missed-call forwarding is not possible', desc: 'Every call on the old number goes to a LeadCatcher number. If the shop has a second phone, LeadCatcher rings it first. Texts to the old number stay on the old phone.' },
    { id: 'port', title: 'Move the number to LeadCatcher', tag: 'Same number for calls and texts · 5–15 days', desc: 'The old number moves to Twilio. Calls and texts stay on the same number. The shop needs a second phone to ring first. The old line stops working after the move.' }
  ];
  var TWILIO_PORT_URL = 'https://console.twilio.com/us1/develop/phone-numbers/port-host';
  var INTL_PORT_FORM_URL = 'https://twlo.my.salesforce-sites.com/InternationalPorting';
  var LOA_URL = 'https://twilio.com/content/dam/twilio-com/global/en/guidelines/CanadianLOA.pdf';

  var TPL_TEXTBACK = "Hi, this is {shop}. Sorry we missed your call! Reply here and we'll help you get booked in. Reply STOP to opt out.";
  var TPL_VOICE_GREETING = 'Hi, this is {shop}. Sorry we missed your call! I can take your details and have the team call you back. How can I help?';
  var TPL_EMERGENCY = 'That sounds like an emergency. Please leave the building and call 911 or your gas utility right now. I am alerting {shop} now.';
  var TPL_GREETING = 'Hi! I am the virtual assistant for {shop}. How can we help you today?';

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function key() {
    try { return localStorage.getItem('lc_dash_key') || ''; } catch (e) { return ''; }
  }

  function toast(msg) {
    var t = $('toast');
    t.textContent = msg;
    t.hidden = false;
    clearTimeout(t._timer);
    t._timer = setTimeout(function () { t.hidden = true; }, 2200);
  }

  function money(n) {
    var v = Number(n) || 0;
    var whole = Math.abs(v - Math.round(v)) < 0.005;
    return '$' + v.toLocaleString('en-CA', { minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: 2 });
  }
  function todayStr() {
    var d = new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }
  function addDaysStr(days) {
    var d = new Date();
    d.setDate(d.getDate() + days);
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }
  function daysBetween(a, b) {
    var pa = /^(\d{4})-(\d{2})-(\d{2})$/.exec(a || '');
    var pb = /^(\d{4})-(\d{2})-(\d{2})$/.exec(b || '');
    if (!pa || !pb) return 0;
    var ta = Date.UTC(+pa[1], +pa[2] - 1, +pa[3]);
    var tb = Date.UTC(+pb[1], +pb[2] - 1, +pb[3]);
    return Math.round((tb - ta) / 86400000);
  }
  function telHref(phone) {
    var d = String(phone || '').replace(/\D/g, '');
    if (d.length === 10) d = '1' + d;
    return d ? 'tel:+' + d : '';
  }
  function addonFor(id) {
    return (state.addons || []).find(function (a) { return a.id === id; });
  }
  function shopAddonList(s) {
    return (s.addons || []).map(addonFor).filter(Boolean);
  }
  function shopMonthly(s) {
    return (Number(s.monthlyFee) || 0) + shopAddonList(s).reduce(function (sum, a) { return sum + (Number(a.price) || 0); }, 0);
  }
  function prettyDate(s) {
    if (!s) return '';
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
    if (!m) return String(s);
    return new Date(+m[1], +m[2] - 1, +m[3]).toLocaleDateString([], { year: 'numeric', month: 'short', day: 'numeric' });
  }

  async function api(path, opts) {
    opts = opts || {};
    var headers = { 'x-dashboard-key': key() };
    if (opts.body) headers['Content-Type'] = 'application/json';
    var res = await fetch(path, {
      method: opts.method || 'GET',
      headers: headers,
      body: opts.body ? JSON.stringify(opts.body) : undefined,
    });
    var data = await res.json().catch(function () { return {}; });
    if (res.status === 401) {
      showLock();
      throw new Error('locked');
    }
    if (!res.ok) throw new Error(data.error || 'Request failed');
    return data;
  }

  function showLock() { $('lock').hidden = false; }
  function hideLock() { $('lock').hidden = true; }

  // ---------------------------------------------------------- data + render

  async function fetchState() {
    var data;
    try { data = await api('/api/state'); } catch (e) { return; }
    state = data;
    hideLock();
    if (filterShop !== 'all' && !state.shops.some(function (s) { return s.id === filterShop; })) filterShop = 'all';
    if (!state.shops.some(function (s) { return s.id === demoShopId; })) {
      demoShopId = state.shops.length ? state.shops[0].id : 'demo-shop';
    }
    renderStats();
    renderShopFilter();
    renderLeads();
    renderShopList();
    renderInstall();
    renderDemoSelect();
    renderFormAddons();
    renderProspects();
    renderReplies();
    renderSuppressList();
    renderBilling();
    renderAddons();
    if (keepShopId) renderKeep();
  }

  function renderStats() {
    var st = state.stats || {};
    var items = [
      ['Missed calls caught', st.missedCalls || 0],
      ['AI voice pickups', st.voiceCalls || 0],
      ['Urgent leads', st.urgent || 0],
      ['Booked jobs', st.booked || 0],
    ];
    $('stats').innerHTML = items.map(function (it) {
      return '<div class="stat"><div class="num">' + esc(it[1]) + '</div><div class="lbl">' + esc(it[0]) + '</div></div>';
    }).join('');
  }

  function renderShopFilter() {
    var sel = $('shopFilter');
    var html = '<option value="all">All shops</option>' + state.shops.map(function (s) {
      return '<option value="' + esc(s.id) + '">' + esc(s.name) + '</option>';
    }).join('');
    sel.innerHTML = html;
    sel.value = filterShop;
  }

  function timeAgo(iso) {
    var t = new Date(iso).getTime();
    if (!t) return '';
    var s = Math.max(0, Math.floor((Date.now() - t) / 1000));
    if (s < 60) return 'just now';
    if (s < 3600) return Math.floor(s / 60) + 'm ago';
    if (s < 86400) return Math.floor(s / 3600) + 'h ago';
    return Math.floor(s / 86400) + 'd ago';
  }

  function sourceBadge(lead) {
    if (lead.channel === 'voice' || lead.source === 'voice') return '<span class="badge src-voice">AI voice pickup</span>';
    if (lead.source === 'webchat') return '<span class="badge src-webchat">Website chat add-on</span>';
    if (lead.missedCall) return '<span class="badge src-missed">Missed call</span>';
    return '<span class="badge">Text message</span>';
  }

  function sourceText(lead) {
    if (lead.channel === 'voice' || lead.source === 'voice') return 'AI voice pickup';
    if (lead.source === 'webchat') return 'website chat add-on';
    if (lead.missedCall) return 'missed call text back';
    return 'text message';
  }

  function renderLeads() {
    var leads = state.leads.filter(function (l) {
      return filterShop === 'all' || l.shopId === filterShop;
    });
    var body = $('leadsBody');
    if (!leads.length) {
      body.innerHTML = '<tr><td colspan="5" class="empty">No leads yet. Open <strong>Live demo</strong>, start a phone demo, and the lead will show up here.</td></tr>';
      return;
    }
    body.innerHTML = leads.map(function (l) {
      var shop = state.shops.find(function (s) { return s.id === l.shopId; });
      var statusOpts = ['new', 'contacted', 'booked', 'lost'].map(function (st) {
        return '<option value="' + st + '"' + (l.status === st ? ' selected' : '') + '>' + st.charAt(0).toUpperCase() + st.slice(1) + '</option>';
      }).join('');
      return '<tr data-lead="' + esc(l.id) + '">' +
        '<td class="nowrap"><div>' + esc(timeAgo(l.updatedAt || l.createdAt)) + '</div><div class="muted small">' + esc(shop ? shop.name : '') + '</div></td>' +
        '<td><div class="strong">' + esc(l.name || 'No name yet') + (l.urgent ? '<span class="badge urgent">URGENT</span>' : '') + '</div><div class="muted small">' + esc(l.phone || 'No phone yet') + '</div></td>' +
        '<td><div class="issue">' + esc(l.issue || '—') + '</div><div class="muted small">' + esc(l.address || '') + '</div></td>' +
        '<td>' + sourceBadge(l) + '</td>' +
        '<td><select class="select small status-select" data-status="' + esc(l.id) + '" aria-label="Lead status">' + statusOpts + '</select></td>' +
        '</tr>';
    }).join('');
  }

  // ---------------------------------------------------------- drawer

  function field(k, v, wide) {
    return '<div class="field' + (wide ? ' wide' : '') + '"><div class="k">' + esc(k) + '</div><div class="v">' + esc(v) + '</div></div>';
  }

  async function openDrawer(id) {
    drawerLeadId = id;
    try {
      var data = await api('/api/leads/' + encodeURIComponent(id));
      var l = data.lead;
      $('dTitle').textContent = l.name || l.phone || 'Lead';
      $('dMeta').textContent = (data.shop ? data.shop.name + ' · ' : '') +
        'Source: ' + sourceText(l) +
        ' · ' + new Date(l.createdAt).toLocaleString();
      $('dFields').innerHTML =
        field('Phone', l.phone || 'Not given') +
        field('Service address', l.address || 'Not given') +
        field('Issue', l.issue || 'Not given', true) +
        field('Urgent', l.urgent ? 'Yes' : 'No') +
        field('Progress', (l.done ? 'Details collected' : 'In progress') + (l.alerted ? ' · owner alerted' : ''));
      $('dStatus').value = l.status;
      $('dMessages').innerHTML = data.messages.length ? data.messages.map(function (m) {
        var cls = m.direction === 'in' ? 'in' : m.direction === 'alert' ? 'alert' : 'out';
        var prefix = m.direction === 'alert' ? 'Alert to owner: ' : '';
        var at = m.createdAt ? new Date(m.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
        return '<div class="msg ' + cls + '">' + esc(prefix + m.body) + '<span class="at">' + esc(at) + '</span></div>';
      }).join('') : '<p class="muted">No messages.</p>';
      $('drawer').hidden = false;
    } catch (err) {
      if (err.message !== 'locked') toast(err.message);
    }
  }

  function closeDrawer() {
    $('drawer').hidden = true;
    drawerLeadId = null;
  }

  // ---------------------------------------------------------- shops

  function renderFormAddons(selected) {
    var box = $('fAddons');
    if (!box) return;
    if (!selected) {
      selected = [];
      box.querySelectorAll('input[type="checkbox"]:checked').forEach(function (c) { selected.push(c.value); });
    }
    var list = state.addons || [];
    box.innerHTML = list.length ? list.map(function (a) {
      return '<label><input type="checkbox" value="' + esc(a.id) + '"' + (selected.indexOf(a.id) >= 0 ? ' checked' : '') + '> ' + esc(a.name) + ' <span class="muted small">+' + esc(money(a.price)) + '/mo</span></label>';
    }).join('') : '<span class="muted small">No add-ons yet. Add some in the Billing tab.</span>';
  }

  function resetShopForm() {
    editingShopId = null;
    $('shopId').value = '';
    $('shopFormTitle').textContent = 'Add a shop';
    $('shopCancel').hidden = true;
    ['fName', 'fOwner', 'fEmail', 'fAddress', 'fCity', 'fPhone', 'fExistingNumber', 'fAlert', 'fHours', 'fServices', 'fNotes'].forEach(function (id) { $(id).value = ''; });
    $('fTextBack').value = TPL_TEXTBACK;
    $('fVoiceGreeting').value = TPL_VOICE_GREETING;
    $('fVoicePickup').checked = true;
    $('fRingFirst').checked = true;
    $('fEmergency').value = TPL_EMERGENCY;
    $('fGreeting').value = TPL_GREETING;
    $('fColor').value = '#0b5cab';
    $('fSetupFee').value = '199';
    $('fMonthlyFee').value = '249';
    $('fBillingStart').value = todayStr();
    renderFormAddons([]);
  }

  function editShop(id) {
    var s = state.shops.find(function (x) { return x.id === id; });
    if (!s) return;
    editingShopId = s.id;
    $('shopFormTitle').textContent = 'Edit shop';
    $('shopCancel').hidden = false;
    $('fName').value = s.name || '';
    $('fOwner').value = s.ownerName || '';
    $('fEmail').value = s.email || '';
    $('fAddress').value = s.address || '';
    $('fCity').value = s.city || '';
    $('fPhone').value = s.phone || '';
    $('fExistingNumber').value = s.existingNumber || '';
    $('fAlert').value = s.alertNumber || '';
    $('fHours').value = s.hours || '';
    $('fServices').value = s.services || '';
    $('fNotes').value = s.notes || '';
    $('fTextBack').value = s.textBack || TPL_TEXTBACK;
    $('fVoiceGreeting').value = s.voiceGreeting || TPL_VOICE_GREETING;
    $('fVoicePickup').checked = s.voicePickup !== false;
    $('fRingFirst').checked = s.ringFirst !== false;
    $('fEmergency').value = s.emergency || TPL_EMERGENCY;
    $('fGreeting').value = s.greeting || TPL_GREETING;
    $('fColor').value = /^#[0-9a-fA-F]{6}$/.test(s.color || '') ? s.color : '#0b5cab';
    $('fSetupFee').value = s.setupFee != null ? s.setupFee : 199;
    $('fMonthlyFee').value = s.monthlyFee != null ? s.monthlyFee : 249;
    $('fBillingStart').value = s.billingStart || todayStr();
    renderFormAddons(s.addons || []);
    switchTab('shops');
    $('shopForm').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function oldNumberStatus(s) {
    if (!s.existingNumber || s.oldNumberConnected) return '';
    if (s.keepPlan === 'port') {
      var docs = docCount(s);
      if (s.portStage === 'submitted' || s.portStage === 'waiting') return 'Move to LeadCatcher sent: waiting for the switch' + (docs ? ' · papers ' + docs + ' of 2' : '');
      if (s.portStage === 'rejected') return 'Move rejected by the old carrier: fix and send again';
      return docs >= 2 ? 'Papers ready (bill + LOA): send the request to Twilio' : 'Move to LeadCatcher: papers ' + docs + ' of 2 added';
    }
    if (s.keepPlan === 'forward_all') return s.forwardOn ? 'Forwarding all calls: on' : 'Forward all calls: not turned on yet';
    if (s.keepPlan === 'forward_missed') return s.forwardOn ? 'Forwarding missed calls: on' : 'Forward missed calls: not turned on yet';
    return 'Not set up yet: click Use existing number';
  }

  function renderShopList() {
    var box = $('shopList');
    if (!state.shops.length) {
      box.innerHTML = '<p class="muted">No shops yet. Add one on the left.</p>';
      return;
    }
    box.innerHTML = state.shops.map(function (s) {
      var canBuy = !!(state.config && state.config.twilio);
      var same = !!s.oldNumberConnected;
      var ringLine = s.ringFirst !== false
        ? 'Rings ' + esc(s.phone || 'the shop phone') + ' first, then AI + text back'
        : (s.ringFirstBlocked || !s.phone ? 'AI answers every call: the saved shop phone is the same number, or missing' : 'Answers calls with AI + text back');
      var numberBlock = s.twilioNumber
        ? '<div class="shop-number"><span class="muted small">' + (same ? 'LeadCatcher number · the shop\'s old number' : 'LeadCatcher number') + '</span><strong>' + esc(s.twilioNumber) + '</strong><span class="muted small">' + ringLine + '</span></div>'
        : '<div class="shop-number none"><span class="muted small">LeadCatcher number</span><strong>Not set</strong></div>';
      var oldBlock = s.existingNumber
        ? '<div class="shop-old"><span class="muted small">Number customers call today</span><strong>' + esc(formatNanp(s.existingNumber)) + '</strong><span class="muted small">' + esc(same ? 'Moved to LeadCatcher' : oldNumberStatus(s)) + '</span></div>'
        : '';
      var addonNames = shopAddonList(s).map(function (a) { return a.name; });
      var ownerLine = [s.ownerName, s.email].filter(Boolean).join(' · ');
      var billLine = s.demo ? '' : 'Bill: ' + esc(money(shopMonthly(s))) + '/mo (' + esc(money(s.monthlyFee)) + ' plan' + (addonNames.length ? ' + ' + esc(addonNames.join(', ')) : '') + ')';
      return '<div class="shop-card">' +
        '<h3>' + esc(s.name) + (s.demo ? ' <span class="badge">Demo</span>' : '') + '</h3>' +
        '<div class="shop-meta">' +
          (ownerLine ? 'Owner: ' + esc(ownerLine) + '<br>' : '') +
          esc([s.city, s.hours].filter(Boolean).join(' · ') || 'No hours set') + '<br>' +
          'Shop phone: ' + esc(s.phone || 'not set') + ' · Alerts: ' + esc(s.alertNumber || 'dashboard only') + '<br>' +
          'AI voice pickup: ' + (s.voicePickup !== false ? 'On' : 'Off') + ' · Add-ons: ' + (addonNames.length ? esc(addonNames.join(', ')) : 'None') +
          (billLine ? '<br>' + billLine : '') +
        '</div>' +
        numberBlock +
        oldBlock +
        '<div class="shop-actions">' +
          (s.demo ? '' : '<button class="btn ' + (s.twilioNumber ? 'ghost ' : '') + 'small" type="button" data-action="keep" data-id="' + esc(s.id) + '">Use existing number</button>') +
          (s.twilioNumber
            ? '<button class="btn ghost small" type="button" data-action="copynumber" data-id="' + esc(s.id) + '">Copy number</button>'
            : '<button class="btn ' + (s.demo ? '' : 'ghost ') + 'small" type="button" data-action="number" data-id="' + esc(s.id) + '"' + (canBuy ? '' : ' disabled title="Connect Twilio first: add TWILIO_ACCOUNT_SID and TWILIO_AUTH_TOKEN on Render."') + '>Get LeadCatcher number</button>') +
          '<button class="btn ' + (s.twilioNumber ? '' : 'ghost ') + 'small" type="button" data-action="demo" data-id="' + esc(s.id) + '">' + (s.webchatAddon ? 'Show chat demo' : 'Show phone demo') + '</button>' +
          '<button class="btn ghost small" type="button" data-action="edit" data-id="' + esc(s.id) + '">Edit</button>' +
          (s.webchatAddon ? '<button class="btn ghost small" type="button" data-action="copy" data-id="' + esc(s.id) + '">Copy chat add-on code</button>' : '') +
          (s.demo ? '' : '<button class="btn ghost small danger" type="button" data-action="delete" data-id="' + esc(s.id) + '">Delete</button>') +
        '</div>' +
      '</div>';
    }).join('');
  }

  function baseOrigin() {
    return state.config && state.config.baseUrl ? state.config.baseUrl : window.location.origin;
  }

  function snippetFor(id) {
    return '<script src="' + baseOrigin() + '/widget.js" data-shop="' + id + '" async></' + 'script>';
  }

  function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) return navigator.clipboard.writeText(text);
    return new Promise(function (resolve, reject) {
      var ta = document.createElement('textarea');
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand('copy'); resolve(); } catch (err) { reject(err); } finally { document.body.removeChild(ta); }
    });
  }

  // ---------------------------------------------------------- keep existing number

  function rawDigits(v) { return String(v || '').replace(/\D/g, ''); }
  function tenDigits(v) {
    var d = rawDigits(v);
    if (d.length === 11 && d.charAt(0) === '1') d = d.slice(1);
    return d.length === 10 ? d : '';
  }
  function validNanp(v) {
    var d = rawDigits(v);
    return d.length === 10 || (d.length === 11 && d.charAt(0) === '1');
  }
  function sameNumber(a, b) {
    var x = tenDigits(a);
    return !!x && x === tenDigits(b);
  }
  function carrierName(id) {
    for (var i = 0; i < CARRIERS.length; i++) if (CARRIERS[i].id === id) return CARRIERS[i].name;
    return '';
  }
  function carrierOptions(selected) {
    return '<option value="">Choose the phone company...</option>' + CARRIERS.map(function (c) {
      return '<option value="' + esc(c.id) + '"' + (c.id === selected ? ' selected' : '') + '>' + esc(c.name) + '</option>';
    }).join('');
  }
  function codeRow(code) {
    return '<div class="copy-row"><code>' + esc(code) + '</code><button class="btn ghost small" type="button" data-copy="' + esc(code) + '">Copy</button></div>';
  }

  // Steps to forward calls from the old number to the shop's LeadCatcher number.
  function forwardStepsHtml(s, mode, carrier) {
    var n = tenDigits(s.twilioNumber);
    if (!n) return '<p class="muted small">Get a LeadCatcher number first.</p>';
    if (!carrier) return '<p class="muted small">Choose the phone company above to see the steps.</p>';
    var who = carrierName(carrier).replace(/ \(cell\)$/, '');
    var h = '';
    function note(text) { h += '<p class="muted small">' + text + '</p>'; }
    if (mode === 'forward_all') {
      var on = '', off = '';
      if (['rogers', 'fido', 'freedom', 'telus', 'koodo'].indexOf(carrier) >= 0) {
        on = '*21*' + n + '#';
        off = carrier === 'rogers' || carrier === 'fido' ? '##21#' : '#21#';
      }
      if (on) {
        h += '<p class="small"><strong>On the shop\'s phone, dial this and press Call:</strong></p>' + codeRow(on);
        h += '<p class="small">To turn it off later, dial:</p>' + codeRow(off);
        note('If the code does not work, use the phone\'s call settings or call ' + esc(who) + '.');
      } else if (carrier === 'home') {
        h += '<p class="small"><strong>On the shop\'s home phone:</strong> dial <code>*72</code>. When you hear the tone, dial the LeadCatcher number above and wait for the confirmation. Then hang up. To turn it off later, dial <code>*73</code>.</p>';
        note('If <code>*72</code> does not work, call the home phone provider and ask them to forward all calls to the LeadCatcher number.');
      } else if (carrier === 'office') {
        h += '<p class="small">In the office phone system\'s call forwarding settings, send all calls to here. If you do not manage the phone system, ask the shop\'s phone provider to set it.</p>';
      } else if (['bell', 'virgin', 'videotron', 'sasktel'].indexOf(carrier) >= 0) {
        h += '<p class="small"><strong>On the shop\'s phone:</strong> open <em>Call settings → Call forwarding</em> and turn on forwarding of all calls to here. On an iPhone: <em>Settings → Phone → Call Forwarding</em>. Or call ' + esc(who) + ' and ask them to forward all calls to the LeadCatcher number.</p>';
      } else {
        h += '<p class="small"><strong>On the shop\'s phone:</strong> open <em>Call settings → Call forwarding</em> and forward all calls to here. On an iPhone: <em>Settings → Phone → Call Forwarding</em>. If you cannot find it, call the carrier and ask them to forward all calls to the LeadCatcher number.</p>';
      }
      if (['rogers', 'fido', 'freedom', 'telus', 'koodo'].indexOf(carrier) >= 0) {
        note('On an iPhone you can also use <em>Settings → Phone → Call Forwarding</em> and enter the LeadCatcher number. It forwards all calls.');
      }
      h += '<ul class="small keep-list muted">' +
        '<li>Forwarding moves calls only. Texts sent to the old number stay on the old phone.</li>' +
        '<li>Forwarded calls can cost extra on the shop\'s phone plan. Some plans need a call forwarding add-on.</li>' +
        '<li>Test it from another phone after you turn it on.</li>' +
      '</ul>';
      return h;
    }
    // Forward only missed or busy calls (cell phones).
    var rows = [];
    if (carrier === 'rogers' || carrier === 'fido') {
      rows = [
        ['When nobody answers', '*61*' + n + '#', '##61#'],
        ['When the line is busy', '*67*' + n + '#', '##67#'],
        ['When the phone is off or has no signal', '*62*' + n + '#', '##62#']
      ];
    } else if (carrier === 'telus' || carrier === 'koodo' || carrier === 'freedom') {
      rows = [
        ['When nobody answers', '*61*' + n + '#', '#61#'],
        ['When the line is busy', '*67*' + n + '#', '#67#'],
        ['When the phone is off or has no signal', '*62*' + n + '#', '#62#']
      ];
    }
    if (rows.length) {
      h += '<p class="small"><strong>On the shop\'s phone, dial each code and press Call:</strong></p>';
      h += rows.map(function (r) {
        return '<div class="keep-code"><div class="small strong">' + esc(r[0]) + '</div>' + codeRow(r[1]) + '<div class="muted small">Turn off: <code>' + esc(r[2]) + '</code></div></div>';
      }).join('');
      if (carrier === 'rogers' || carrier === 'fido') {
        h += '<p class="muted small">' + esc(who) + ' cell phones do not forward missed calls while voicemail is on. Turn voicemail off, or ask the carrier to turn it off.</p>';
      }
      if (carrier === 'koodo') note('Koodo may need its Call Forwarding add-on first. Prepaid plans may not support it.');
      if (carrier === 'telus') note('Call forwarding must be on the plan. TELUS prepaid does not have it.');
      if (carrier === 'freedom') note('Freedom Mobile forwards only to Canadian numbers.');
    } else if (carrier === 'office') {
      h += '<p class="small">Ask the shop\'s phone system provider to forward calls when busy or unanswered to the LeadCatcher number above.</p>';
    } else if (carrier === 'home') {
      h += '<p class="small">Call the home phone provider and ask them to turn on <strong>call forward busy</strong> and <strong>call forward no answer</strong> to the LeadCatcher number. Do not use <code>*72</code>: that forwards all calls.</p>';
    } else {
      h += '<p class="small"><strong>On the shop\'s phone:</strong> open <em>Call settings → Call forwarding</em> and turn on forwarding for <strong>busy</strong> calls and for <strong>no answer</strong> calls. Set both to the LeadCatcher number above. If the phone has no such menu, call ' + esc(who) + ' and ask for those two features.</p>';
    }
    note('An iPhone only has one switch: <em>Settings → Phone → Call Forwarding</em> forwards all calls. For busy or missed calls only, call the carrier, or pick Forward all calls instead.');
    h += '<ul class="small keep-list muted">' +
      '<li>Carrier voicemail often answers before a missed call can forward. Turn carrier voicemail off, or ask the carrier to make the phone ring longer first. If that is not possible, pick Forward all calls.</li>' +
      '<li>Carrier forwarding can cost extra or need an add-on. Ask the shop to check its plan.</li>' +
      '<li>Texts sent to the old number stay on the old phone. When the shop texts a caller back, the text comes from the LeadCatcher number.</li>' +
    '</ul>';
    return h;
  }

  function formatNanp(v) {
    var d = tenDigits(v);
    return d ? '(' + d.slice(0, 3) + ') ' + d.slice(3, 6) + '-' + d.slice(6) : String(v || '');
  }
  function formatBytes(n) {
    var v = Number(n) || 0;
    if (v >= 1024 * 1024) return (Math.round(v / (1024 * 1024) * 10) / 10) + ' MB';
    if (v >= 1024) return Math.round(v / 1024) + ' KB';
    return v + ' bytes';
  }
  function isTollFree(v) {
    var d = tenDigits(v);
    return !!d && ['800', '833', '844', '855', '866', '877', '888'].indexOf(d.slice(0, 3)) >= 0;
  }
  function docMeta(s, kind) {
    return (s && s.keepDocs && s.keepDocs[kind]) ? s.keepDocs[kind] : null;
  }
  function docCount(s) {
    return KEEP_DOC_KINDS.filter(function (k) { return !!docMeta(s, k); }).length;
  }
  function planTitle(id) {
    for (var i = 0; i < KEEP_OPTIONS.length; i++) if (KEEP_OPTIONS[i].id === id) return KEEP_OPTIONS[i].title;
    return 'Way saved';
  }
  function portReasonText(reason) {
    var r = String(reason || '').toUpperCase();
    if (!r) return '';
    if (r.indexOf('ALREADY_IN_TWILIO_DIFFERENT_OWNER') >= 0 || r.indexOf('ALREADY_IN_ONE_OF_YOUR_TWILIO_ACCOUNTS') >= 0) return 'this number is already on another Twilio account';
    if (r.indexOf('UNSUPPORTED') >= 0) return 'Twilio does not support this number, area, or carrier';
    if (r.indexOf('INVALID_PHONE_NUMBER') >= 0) return 'the number is not valid';
    if (r.indexOf('MANUAL_PORTING_AVAILABLE') >= 0) return 'Twilio moves this number by hand';
    if (r.indexOf('ERROR_INTERNAL_SERVER_ERROR') >= 0) return 'Twilio had a server error; try again';
    if (/^[A-Z0-9_ ]+$/.test(r)) return r.toLowerCase().replace(/_/g, ' ');
    return reason;
  }

  // A message the operator can copy and send to the shop owner.
  function forwardCopyText(s, mode) {
    var n = tenDigits(s.twilioNumber);
    var carrier = s.keepCarrier || '';
    var who = carrierName(carrier).replace(/ \(cell\)$/, '') || 'the phone company';
    var to = formatNanp(s.twilioNumber);
    var lines = [];
    lines.push('Hi ' + (s.ownerName || s.name) + ', to send calls from ' + (s.existingNumber || 'the shop number') + ' to LeadCatcher (' + to + '):');
    if (mode === 'forward_all') {
      if (['rogers', 'fido', 'freedom', 'telus', 'koodo'].indexOf(carrier) >= 0) {
        lines.push('1. On the shop phone, dial *21*' + n + '# and press Call.');
        lines.push('2. Test: call the shop number from another phone.');
        lines.push('To turn it off later, dial ' + (carrier === 'rogers' || carrier === 'fido' ? '##21#' : '#21#') + '.');
      } else if (carrier === 'home') {
        lines.push('On the shop home phone, dial *72. When you hear the tone, dial ' + to + ' and wait for the confirmation. To turn it off later, dial *73.');
      } else if (carrier === 'office') {
        lines.push('In the office phone system call settings, forward all calls to ' + to + '. If you do not manage the phone system, ask your phone provider to set it.');
      } else {
        lines.push('In the phone call settings, turn on call forwarding of all calls to ' + to + '. On an iPhone: Settings > Phone > Call Forwarding. Or ask ' + who + ' to set it.');
      }
    } else {
      if (carrier === 'rogers' || carrier === 'fido' || carrier === 'telus' || carrier === 'koodo' || carrier === 'freedom') {
        var off = (carrier === 'rogers' || carrier === 'fido') ? ['##61#', '##67#', '##62#'] : ['#61#', '#67#', '#62#'];
        lines.push('On the shop phone, dial each code and press Call:');
        lines.push('When nobody answers: *61*' + n + '#');
        lines.push('When the line is busy: *67*' + n + '#');
        lines.push('When the phone is off or has no signal: *62*' + n + '#');
        if (carrier === 'rogers' || carrier === 'fido') lines.push('Turn off carrier voicemail first, or these codes will not work.');
        lines.push('To turn them off: ' + off.join(' '));
      } else if (carrier === 'home') {
        lines.push('Ask ' + who + ' to turn on call forward busy and call forward no answer to ' + to + '. Do not use *72: that forwards all calls.');
      } else if (carrier === 'office') {
        lines.push('Ask the office phone system provider to forward busy and unanswered calls to ' + to + '.');
      } else {
        lines.push('Ask ' + who + ' to turn on call forwarding for busy calls and for no-answer calls, both to ' + to + '. On an iPhone the Call Forwarding switch forwards all calls, so use Forward all calls instead if you want that.');
      }
    }
    lines.push('Calls sent to LeadCatcher get a text back and the AI voice pickup when the shop does not answer.');
    lines.push('Texts sent to the old number stay on the old phone.');
    return lines.join('\n');
  }

  // The details to paste in the Twilio port form.
  function portCopyText(s) {
    var bill = docMeta(s, 'bill');
    var loa = docMeta(s, 'loa');
    var lines = [
      'Phone number to move: ' + (s.existingNumber || 'not set'),
      'Shop: ' + s.name,
      'Phone company that has the number now: ' + (carrierName(s.keepCarrier) || s.keepCarrier || 'not set'),
      'Name on the phone bill: ' + (s.keepAccountName || s.ownerName || 'not set'),
      'Service address on the phone bill: ' + (s.keepServiceAddress || s.address || 'not set'),
      'Account number on the phone bill: ' + (s.keepAccountNumber || 'not set'),
      'Owner or authorized person: ' + (s.ownerName || 'not set') + (s.email ? ' (' + s.email + ')' : ''),
      'Phone bill: ' + (bill ? bill.name + ' (' + formatBytes(bill.size) + ')' : 'not added yet'),
      'Signed LOA: ' + (loa ? loa.name + ' (' + formatBytes(loa.size) + ')' : 'not added yet'),
    ];
    return lines.join('\n');
  }

  function keepDocBox(s, kind, title, hint) {
    var meta = docMeta(s, kind);
    return '<div class="keep-doc' + (meta ? ' has' : '') + '" data-keep-drop="' + kind + '" tabindex="0" role="button" aria-label="' + esc(title) + ': drag a file here or click to choose">' +
      '<div class="keep-doc-icon" aria-hidden="true">' + (meta ? '✓' : '⇩') + '</div>' +
      '<div class="keep-doc-title">' + esc(title) + '</div>' +
      (meta
        ? '<div class="keep-doc-file">' + esc(meta.name) + '</div>' +
          '<div class="muted small">' + esc(formatBytes(meta.size)) + ' · saved</div>' +
          '<div class="keep-doc-actions"><button class="btn ghost small" type="button" data-keep-doc-download="' + kind + '">Download</button><button class="btn ghost small danger" type="button" data-keep-doc-remove="' + kind + '">Remove</button></div>'
        : '<div class="muted small keep-doc-hint">' + hint + '</div>' +
          '<div class="keep-doc-drop">Drop a file here, or click</div>') +
    '</div>';
  }

  function keepPortHtml(s, c) {
    var n = s.existingNumber || '';
    var stage = s.portStage || '';
    var check = s.portCheck;
    var ringBlocked = !s.phone || sameNumber(s.phone, n);
    var h = '';
    if (s.oldNumberConnected) {
      h += '<div class="keep-result ok"><strong>Done: ' + esc(formatNanp(n)) + ' runs through LeadCatcher.</strong>' +
        '<p>' + (s.ringFirst !== false
          ? 'Calls to this number ring ' + esc(s.phone) + ' first. If nobody answers, the caller gets a text back and the AI voice pickup.'
          : (s.ringFirstBlocked || !s.phone
            ? 'The saved shop phone is this same number, or it is missing. The old line stops working after a move, so the AI answers every call. To let the shop answer live, add a different phone in <strong>Edit shop</strong>, then turn Ring first on.'
            : 'The AI answers every call and texts the caller back.')) +
        '</p><p class="muted small">To test: call ' + esc(n) + ' from another phone. Let it ring.</p>';
      if (attachNote && attachNote.shopId === s.id && attachNote.replaced) {
        h += '<p class="muted small">The old LeadCatcher number ' + esc(attachNote.replaced) + ' is still on your Twilio account. Release it in Twilio if you do not need it.</p>';
      }
      h += '<p class="muted small">Add this number to your Twilio A2P campaign so texts work.</p></div>';
      return h;
    }
    if (ringBlocked) {
      h += '<div class="keep-result warn"><strong>Before the switch day, the shop needs a second phone.</strong> The old phone line stops working after the number moves to Twilio. The saved shop phone is the same number as the old number, or it is empty. Add a different phone in <strong>Edit shop</strong> if the shop should answer calls live. Without one, the AI answers every call and sends the lead to the shop.</div>';
    }
    h += '<ol class="keep-steps">';
    h += '<li class="keep-step' + (stage === 'collecting' || stage === '' ? ' active' : ' done') + '">' +
      '<div class="keep-step-title">1. Add the shop\'s papers</div>' +
      '<p class="small">Drag a file onto a box, or click a box to choose a file. PDF or photo, up to 5 MB.</p>' +
      '<div class="keep-doc-grid">' +
        keepDocBox(s, 'bill', 'Latest phone bill', 'The newest bill from the phone company. It must show the account number, name, and service address.') +
        keepDocBox(s, 'loa', 'Signed LOA', 'The owner signs the <a href="' + LOA_URL + '" target="_blank" rel="noopener">Canadian LOA form (PDF)</a> and dates it in the last 30 days.') +
      '</div>' +
      '<div class="form-grid keep-form">' +
        '<label>Phone company<select id="keepCarrier" class="select">' + carrierOptions(s.keepCarrier || '') + '</select></label>' +
        '<label>Name on the phone bill<input id="keepAccountName" maxlength="120" value="' + esc(s.keepAccountName || s.ownerName || s.name || '') + '" placeholder="Owner name or business name"></label>' +
        '<label>Service address on the phone bill<input id="keepAddress" maxlength="200" value="' + esc(s.keepServiceAddress || s.address || '') + '" placeholder="123 Main St, Courtenay, BC"></label>' +
        '<label>Account number on the bill<input id="keepAccountNum" maxlength="60" value="' + esc(s.keepAccountNumber || '') + '" placeholder="From the bill"></label>' +
      '</div>' +
      '<p class="muted small">The name and address must match the phone bill exactly. A PO box will not work. Each box saves when you leave it. <span id="keepSaved" class="keep-saved"></span></p>' +
      '<p class="muted small">The owner gives the account PIN to Twilio directly. Never save the PIN here.</p>' +
      (c.twilio ? '<button class="btn ghost small" type="button" data-keep-check>' + (check ? 'Check again' : 'Check if it can move') + '</button>' : '');
    if (check) {
      if (check.portable && check.manual) {
        h += '<div class="keep-result ok"><strong>Yes, this number can move to LeadCatcher.</strong> Twilio moves Canadian numbers by hand, so the app cannot start the request for you. Step 2 shows where to send it.</div>';
      } else if (check.portable) {
        h += '<div class="keep-result ok"><strong>Yes, this number can move to LeadCatcher.</strong>' +
          (check.alreadyInTwilio ? ' Twilio already has this number on your account. Go to step 4.' : (check.pinRequired ? ' The carrier may ask for the account number and PIN.' : '')) + '</div>';
      } else {
        h += '<div class="keep-result bad"><strong>Twilio says this number cannot move.</strong>' + (check.reason ? ' Reason: ' + esc(portReasonText(check.reason)) + '.' : '') + ' Pick Forward all calls above instead.</div>';
      }
    } else if (!c.twilio) {
      h += '<p class="muted small">Connect Twilio first to check and move the number. You can still get the papers ready.</p>';
    }
    h += '</li>';
    var sent = stage === 'submitted' || stage === 'waiting';
    var rejected = stage === 'rejected';
    var tollFree = isTollFree(n);
    var billDoc = docMeta(s, 'bill');
    var loaDoc = docMeta(s, 'loa');
    h += '<li class="keep-step' + (stage === 'collecting' ? ' active' : (sent || rejected ? ' done' : '')) + '">' +
      '<div class="keep-step-title">2. Send the move request to Twilio</div>' +
      '<p class="small">' + (tollFree
        ? 'Open <a href="' + TWILIO_PORT_URL + '" target="_blank" rel="noopener">Twilio Console → Port and host</a> and start a port-in for <strong>' + esc(n) + '</strong>.'
        : 'Canadian local and mobile numbers move by hand. Open the <a href="' + INTL_PORT_FORM_URL + '" target="_blank" rel="noopener">Twilio international port form</a> and start a port request for <strong>' + esc(n) + '</strong>.') +
      ' Attach the phone bill and the signed LOA from step 1. Use the service address on the phone bill, not a PO box.</p>' +
      '<p class="muted small">Twilio checks the request in about 1 business day, then asks the old carrier. It usually takes 5–15 days. It can take up to 4 weeks if the carrier rejects it. Keep the old phone service on until the move is done. Do not cancel it. Twilio may ask the owner for the account PIN.</p>' +
      '<div class="row">' +
        '<button class="btn ghost small" type="button" data-keep-copy-port>Copy port details</button>' +
        '<a class="btn ghost small" href="' + (tollFree ? TWILIO_PORT_URL : INTL_PORT_FORM_URL) + '" target="_blank" rel="noopener">Open Twilio port form</a>' +
      '</div>' +
      (billDoc || loaDoc
        ? '<div class="row keep-attach-row"><span class="muted small">Attach in Twilio:</span>' +
            (billDoc ? '<button class="btn ghost small" type="button" data-keep-doc-download="bill">Download bill</button>' : '') +
            (loaDoc ? '<button class="btn ghost small" type="button" data-keep-doc-download="loa">Download LOA</button>' : '') +
          '</div>'
        : '<p class="muted small">Add the bill and the signed LOA in step 1 so you have them ready to attach.</p>');
    if (sent) h += '<span class="badge info">Request sent to Twilio</span>';
    else if (rejected) h += '<button class="btn small" type="button" data-keep-port-stage="submitted">I sent the request again</button>';
    else h += '<button class="btn small" type="button" data-keep-port-stage="submitted">I sent the request to Twilio</button>';
    h += '</li>';
    h += '<li class="keep-step' + (sent || rejected ? ' active' : '') + '">' +
      '<div class="keep-step-title">3. On the switch day, the shop approves the move</div>' +
      '<p class="small">The old carrier sends the shop a text message. The shop must reply to approve the move within <strong>90 minutes</strong>. If it does not, the carrier rejects the request. Tell the owner to watch for that text.</p>';
    if (rejected) {
      h += '<div class="keep-result bad"><strong>The old carrier rejected the request.</strong> Check that the owner name, service address, and account number match the phone bill exactly. Then send the request again from step 2.</div>';
    } else if (sent) {
      h += '<button class="btn ghost small" type="button" data-keep-port-stage="rejected">The carrier rejected it</button>';
    }
    h += '</li>';
    h += '<li class="keep-step' + (sent ? ' active' : '') + '">' +
      '<div class="keep-step-title">4. Connect the number to LeadCatcher</div>' +
      '<p class="small">When the move is finished, the number shows up on your Twilio account. Click this button. The app finds the number and points its calls and texts to this shop. The old number becomes the shop\'s LeadCatcher number. Calls then ring the shop phone first, unless the shop phone is the same number.</p>' +
      '<button class="btn small" type="button" data-keep-attach' + (sent && c.twilio ? '' : ' disabled') + '>Connect ' + esc(formatNanp(n)) + ' to LeadCatcher</button>' +
      (!c.twilio ? '<p class="muted small">Connect Twilio first.</p>' : (!sent ? '<p class="muted small">Send the request to Twilio first (step 2).</p>' : '<p class="muted small">If Twilio says it does not have the number yet, wait a few minutes and try again.</p>')) +
    '</li></ol>';
    return h;
  }

  function keepForwardHtml(s, c, mode) {
    var h = '';
    if (!s.twilioNumber) {
      return '<p class="small">First get a LeadCatcher number for this shop. Calls on ' + esc(s.existingNumber) + ' will forward to it.</p>' +
        '<button class="btn small" type="button" data-keep-getnumber' + (c.twilio ? '' : ' disabled') + '>Get LeadCatcher number</button>' +
        (!c.twilio ? '<p class="muted small">Connect Twilio first: add TWILIO_ACCOUNT_SID and TWILIO_AUTH_TOKEN on Render.</p>' : '<p class="muted small">One click. The app buys a Canadian number for this shop (about $1–2 a month on your Twilio account, plus small use fees) and connects it.</p>');
    }
    h += '<p class="small">Forward calls to the shop\'s LeadCatcher number:</p>' + codeRow(s.twilioNumber);
    h += '<label class="inline-label keep-carrier">Phone company<select id="keepCarrier" class="select">' + carrierOptions(s.keepCarrier || '') + '</select></label>';
    h += '<div id="keepFwdSteps">' + forwardStepsHtml(s, mode, s.keepCarrier || '') + '</div>';
    h += '<div class="row keep-copy-row"><button class="btn ghost small" type="button" data-keep-copy-steps>Copy steps for the shop owner</button><span class="muted small">Copies a short message with the number and codes. You send it to the shop.</span></div>';
    var phoneIsForwarded = !!(s.phone && s.existingNumber && sameNumber(s.phone, s.existingNumber));
    if (mode === 'forward_all') {
      if (phoneIsForwarded || !s.phone) {
        h += '<div class="keep-result warn"><strong>LeadCatcher cannot ring the shop phone first for this shop.</strong> ' +
          (phoneIsForwarded ? 'The saved shop phone (' + esc(s.phone) + ') is the same phone that forwards calls. If LeadCatcher called it, the call would loop.' : 'No shop phone is saved.') +
          ' The AI will answer every forwarded call and send the lead to the shop. If the shop has a second phone for live calls, add it in <strong>Edit shop</strong> as the shop phone, then turn Ring first on here.</div>';
      } else if (s.ringFirst === false) {
        h += '<div class="keep-result warn"><strong>The shop phone will not ring.</strong> LeadCatcher is set to answer every call. Turn Ring first on so ' + esc(s.phone) + ' rings first and the shop can answer live. <button class="btn ghost small" type="button" data-keep-ringfirst="on">Turn ring first on</button></div>';
      } else {
        h += '<p class="muted small">Ring first is on: LeadCatcher rings ' + esc(s.phone) + ' first. If nobody answers, the AI and text back catch the caller.</p>';
      }
    } else {
      h += '<p class="muted small">When forwarding is on, Ring first is turned off for this shop. The shop phone already rang on the old number, so LeadCatcher answers each forwarded call at once. The shop still gets the lead by text alert and in this dashboard.</p>';
      if (s.forwardOn && s.ringFirst !== false) {
        h += '<div class="keep-result warn"><strong>Ring first is on.</strong> LeadCatcher would ring the shop phone a second time. <button class="btn ghost small" type="button" data-keep-ringfirst="off">Turn ring first off</button></div>';
      }
    }
    if (s.forwardOn) {
      h += '<div class="keep-result ok"><strong>Forwarding is on for ' + esc(formatNanp(s.existingNumber)) + '.</strong> Test it from another phone now. Call the old number. ' +
        (mode === 'forward_all'
          ? (s.ringFirst !== false && !phoneIsForwarded && s.phone ? 'The shop phone should ring first. Let it ring to hear the AI.' : 'The AI should answer at once.')
          : 'Let the shop phone ring without answering. LeadCatcher should answer and send a text.') +
        '</div>' +
        '<button class="btn ghost small" type="button" data-keep-forward="off">I turned forwarding off</button>' +
        '<p class="muted small">This button only records the change here. To stop forwarded calls, also turn forwarding off on the shop\'s phone.</p>';
    } else {
      h += '<button class="btn small" type="button" data-keep-forward="on">I turned on forwarding</button>' +
        '<p class="muted small">Click this after you turn on forwarding on the shop\'s phone. It records the step and sets Ring first the right way.</p>';
    }
    return h;
  }

  function keepShop() {
    return (state.shops || []).find(function (s) { return s.id === keepShopId; }) || null;
  }
  function openKeep(id) {
    keepShopId = id;
    attachNote = null;
    keepDocPickKind = null;
    endKeepDrag();
    renderKeep();
    $('keepModal').hidden = false;
  }
  function closeKeep() {
    $('keepModal').hidden = true;
    keepShopId = null;
    keepDocPickKind = null;
    endKeepDrag();
  }
  function refreshKeepChip() {
    var input = $('keepNumber');
    var chip = document.querySelector('#keepModal [data-keep-drag]');
    if (!input || !chip) return;
    var v = input.value.trim();
    var ok = validNanp(v);
    chip.classList.toggle('off', !ok);
    if (ok) chip.setAttribute('draggable', 'true'); else chip.removeAttribute('draggable');
    var label = chip.querySelector('strong');
    if (label) label.textContent = ok ? formatNanp(v) : 'Type the number first';
    var hint = chip.querySelector('.keep-drag-hint');
    if (hint) hint.textContent = ok ? 'Drag me' : '';
  }
  async function applyKeepPlan(plan, number, btn) {
    var s = keepShop();
    if (!s) return;
    var inputVal = $('keepNumber') ? $('keepNumber').value.trim() : '';
    var numVal = validNanp(number) ? String(number).trim() : inputVal;
    if (!validNanp(numVal)) { toast('Enter the number customers call today first. Include the area code.'); return; }
    var body = { keepPlan: plan };
    if (numVal !== (s.existingNumber || '')) body.existingNumber = numVal;
    if (plan === s.keepPlan && !body.existingNumber) {
      var same = document.querySelector('#keepModal .keep-detail');
      if (same && typeof same.scrollIntoView === 'function') same.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      return;
    }
    if (btn) btn.disabled = true;
    try {
      await api('/api/shops/' + encodeURIComponent(s.id) + '/keep', { method: 'PATCH', body: body });
      attachNote = null;
      await fetchState();
      toast(planTitle(plan) + ' selected');
      var detail = document.querySelector('#keepModal .keep-detail');
      if (detail && typeof detail.scrollIntoView === 'function') detail.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      var sh = keepShop();
      if (plan === 'port' && sh && state.config && state.config.twilio && validNanp(sh.existingNumber) && !sh.portCheck) {
        await runPortCheck(sh, null);
      }
    } catch (err) {
      if (btn) btn.disabled = false;
      if (err.message !== 'locked') toast(err.message);
    }
  }
  function renderKeep() {
    if (!keepShopId) return;
    var s = keepShop();
    if (!s) { closeKeep(); return; }
    var c = state.config || {};
    var shown = s.existingNumber || s.phone || '';
    var okNum = validNanp(shown);
    $('keepTitle').textContent = 'Keep their number: ' + s.name;
    $('keepSub').textContent = 'Drag the shop\'s number onto a way below, or click a way. The shop installs nothing and keeps its phone.';
    var h = '';
    h += '<div class="keep-number-card">' +
      '<label class="keep-number-label">Number customers call today<input id="keepNumber" maxlength="40" inputmode="tel" autocomplete="off" value="' + esc(shown) + '" placeholder="(250) 555-0142"></label>' +
      '<div class="keep-drag-row">' +
        '<div class="keep-drag' + (okNum ? '' : ' off') + '"' + (okNum ? ' draggable="true"' : '') + ' data-keep-drag title="Drag the number onto a way">' +
          '<span class="keep-grip" aria-hidden="true">⠿</span>' +
          '<strong>' + (okNum ? esc(formatNanp(shown)) : 'Type the number first') + '</strong>' +
          '<span class="keep-drag-hint">' + (okNum ? 'Drag me' : '') + '</span>' +
        '</div>' +
        '<span class="muted small">Drag the number onto a way below, or click a way. It saves by itself.</span>' +
      '</div>' +
    '</div>';
    h += '<div class="keep-options" id="keepOptions">' + KEEP_OPTIONS.map(function (o) {
      var active = s.keepPlan === o.id;
      return '<button type="button" class="keep-option' + (active ? ' active' : '') + '" data-keep-plan="' + esc(o.id) + '">' +
        '<span class="keep-option-head"><span class="keep-option-title">' + esc(o.title) + '</span>' + (active ? '<span class="keep-option-check" aria-label="Selected">✓</span>' : '') + '</span>' +
        '<span class="keep-option-tag">' + esc(o.tag) + '</span>' +
        '<span class="keep-option-desc">' + esc(o.desc) + '</span>' +
        '<span class="keep-option-drop">Drop the number here</span>' +
      '</button>';
    }).join('') + '</div>';
    if (s.keepPlan === 'port') h += '<div class="keep-detail">' + keepPortHtml(s, c) + '</div>';
    else if (s.keepPlan === 'forward_all' || s.keepPlan === 'forward_missed') h += '<div class="keep-detail">' + keepForwardHtml(s, c, s.keepPlan) + '</div>';
    else h += '<p class="muted small keep-pick">Drag the number onto a way above, or click a way. You can change it later.</p>';
    $('keepBody').innerHTML = h;
  }

  // ---------------------------------------------------------- demo

  function renderDemoSelect() {
    var sel = $('demoShop');
    var phoneMode = demoMode === 'phone';
    document.querySelectorAll('#demoMode .seg-btn').forEach(function (b) {
      b.classList.toggle('active', b.getAttribute('data-demo') === demoMode);
    });
    $('demoTitle').textContent = phoneMode ? 'Phone service demo' : 'Website chat add-on demo';
    $('demoSub').textContent = phoneMode
      ? 'Missed-call text back and AI voice pickup. This is what a caller gets when the shop misses a call.'
      : 'The chat bubble on a shop website. Turn it on for the shop in Shops.';
    sel.hidden = phoneMode;
    if (!state.shops.length) { sel.innerHTML = ''; return; }
    if (!state.shops.some(function (s) { return s.id === demoShopId; })) demoShopId = state.shops[0].id;
    sel.innerHTML = state.shops.map(function (s) {
      return '<option value="' + esc(s.id) + '">' + esc(s.name) + (s.webchatAddon ? '' : ' (add-on off)') + '</option>';
    }).join('');
    sel.value = demoShopId;
    var src = phoneMode ? '/phone?embed=1' : '/preview?shop=' + encodeURIComponent(demoShopId);
    if ($('demoFrame').getAttribute('src') !== src) $('demoFrame').setAttribute('src', src);
    $('openPreview').setAttribute('href', phoneMode ? '/phone' : src);
  }

  // ---------------------------------------------------------- install

  function renderInstall() {
    var c = state.config || {};
    var fallbacks = c.aiFallbacks || 0;
    var fallbackText = fallbacks === 0
      ? 'None since last restart'
      : fallbacks + (fallbacks === 1 ? ' time' : ' times') + ' since last restart';
    if (fallbacks > 0 && c.lastAiFallbackAt) fallbackText += ' (last ' + new Date(c.lastAiFallbackAt).toLocaleTimeString() + ')';
    var addonCount = state.shops.filter(function (s) { return s.webchatAddon; }).length;
    var voiceCount = state.shops.filter(function (s) { return s.voicePickup !== false; }).length;
    var numberCount = state.shops.filter(function (s) { return s.twilioNumber; }).length;
    var totalShops = state.shops.length;
    var statuses = [
      { label: 'AI replies', ok: !!c.ai, on: 'Connected (phone, text, and chat)', off: 'Guided questions only (still collects leads)' },
      { label: 'AI answer wait limit', ok: true, on: '15 seconds on chat and text, ' + (c.voiceAiTimeoutSec || 8) + ' seconds on calls, then guided questions', off: '' },
      { label: 'Slow AI replies', ok: fallbacks === 0, on: fallbackText, off: fallbackText },
      { label: 'Twilio account (phone service)', ok: !!c.twilio, on: 'Connected', off: 'Not connected (add Twilio keys on Render)' },
      { label: 'LeadCatcher numbers', ok: !!c.twilio && totalShops > 0 && numberCount === totalShops, on: numberCount + ' of ' + totalShops + ' shop' + (totalShops === 1 ? '' : 's') + ' ready', off: !c.twilio ? 'Twilio needed first' : (numberCount + ' of ' + totalShops + ' shop' + (totalShops === 1 ? '' : 's') + ' ready') },
      { label: 'AI voice pickup', ok: voiceCount > 0, on: 'On for ' + voiceCount + ' shop' + (voiceCount === 1 ? '' : 's') + (c.twilio ? '' : ' (needs Twilio)'), off: 'Off for all shops' },
      { label: 'Website chat add-on', ok: addonCount > 0, on: 'On for ' + addonCount + ' shop' + (addonCount === 1 ? '' : 's'), off: 'Off (add-on)' },
      { label: 'Dashboard passcode', ok: !!c.dashboardLock, on: 'On', off: 'Off (fine for local demo)' },
    ];
    $('statusGrid').innerHTML = statuses.map(function (s) {
      return '<div class="status-card"><div class="muted small">' + esc(s.label) + '</div><div class="val ' + (s.ok ? 'ok' : 'off') + '">' + esc(s.ok ? s.on : s.off) + '</div></div>';
    }).join('');

    var base = baseOrigin();
    $('installList').innerHTML = state.shops.map(function (s) {
      function copyRow(label, sub, value) {
        return '<div class="install-row"><div class="install-label">' + esc(label) + ' <span class="muted small">' + esc(sub) + '</span></div>' +
          '<div class="copy-row"><code>' + esc(value) + '</code><button class="btn ghost small" type="button" data-copy="' + esc(value) + '">Copy</button></div></div>';
      }
      var numberBlock;
      if (s.twilioNumber) {
        var numberNote = s.ringFirst !== false
          ? 'Rings ' + (s.phone || 'the shop phone') + ' first. If nobody answers, the AI and text back catch the caller.'
          : 'Answers every call with the AI or text back.';
        numberBlock = '<div class="install-row"><div class="install-label">LeadCatcher number <span class="muted small">' + esc(numberNote) + '</span></div>' +
          '<div class="copy-row"><code>' + esc(s.twilioNumber) + '</code><button class="btn ghost small" type="button" data-copy="' + esc(s.twilioNumber) + '">Copy</button></div></div>' +
          '<p class="muted small">' + (s.oldNumberConnected ? 'This is the shop\'s old number, now on LeadCatcher. ' : 'The shop uses this number as its phone line. ') + 'The shop does nothing: no app, no signup, no settings. To use the shop\'s old number, open <strong>Shops → Use existing number</strong>. The app guides you: move the number to LeadCatcher, or forward its calls.</p>';
      } else {
        var canBuy = !!c.twilio;
        numberBlock = '<div class="install-row"><div class="install-label">LeadCatcher number <span class="muted small">' + (canBuy ? 'One click buys a Canadian number and connects it to this shop.' : 'Connect Twilio once to turn on the phone service.') + '</span></div>' +
          '<div class="row"><button class="btn small" type="button" data-action="number" data-id="' + esc(s.id) + '"' + (canBuy ? '' : ' disabled title="Twilio is not connected yet."') + '>Get LeadCatcher number</button>' +
          '<span class="muted small">' + (canBuy ? 'About $1-2 a month on your Twilio account, plus small use fees.' : 'Add TWILIO_ACCOUNT_SID and TWILIO_AUTH_TOKEN on Render, then redeploy.') + '</span></div></div>';
      }
      var modeLine = 'Shop phone: ' + (s.phone || 'not set') + ' · AI voice pickup: ' + (s.voicePickup !== false ? 'On' : 'Off') + ' · Text back: On · Owner alerts: ' + (s.alertNumber || 'dashboard only');
      var addonBlock = s.webchatAddon
        ? copyRow('Chat snippet', 'Paste before the closing body tag on every page of the shop website.', snippetFor(s.id))
        : '<div class="install-row"><div class="install-label">Off for this shop</div><p class="muted small">Turn on "Website chat add-on" in Shops to get the chat snippet.</p></div>';
      return '<div class="panel install-card">' +
        '<h3>' + esc(s.name) + '</h3>' +
        '<h4>Phone service</h4>' +
        numberBlock +
        '<p class="muted small">' + esc(modeLine) + '</p>' +
        '<h4>Website chat add-on</h4>' +
        addonBlock +
        '</div>';
    }).join('');
  }

  // ---------------------------------------------------------- sales leads

  function rankProspects() {
    return (state.prospects || []).slice().sort(function (a, b) {
      return (b.score - a.score) || (a.priority - b.priority) || String(a.company).localeCompare(String(b.company));
    });
  }

  function scriptFor(p) {
    if ((p.status || '') === 'Do not call') return 'Status is DO NOT CALL. Do not call this lead again.';
    var me = salesName || '[your name]';
    var rawContact = String(p.contact || '').replace(/\(.*?\)/g, '').trim();
    var first = rawContact ? rawContact.split(/\s+and\s+|,/)[0].trim().split(/\s+/)[0] : '';
    var lines = [];
    lines.push(rawContact ? ('Hi, is this ' + rawContact + '?') : 'Hi, is the owner or manager there?');
    lines.push((first ? 'Hi ' + first : 'Hi') + ', this is ' + me + ' from LeadCatcher. I help HVAC shops' + (p.city ? ' in ' + p.city : '') + ' stop losing calls. Can I ask you one quick question?');
    lines.push('');
    lines.push('When nobody answers the shop phone after hours or while you are on a job, what happens to that caller?');
    lines.push('');
    lines.push('[Pause. Listen.]');
    lines.push('');
    lines.push('Most shops lose that caller. I give your shop a LeadCatcher number. Calls ring your phone first. If nobody answers, the caller gets a text in under a minute, and the AI can answer the call and take the problem, name, and address. You install nothing. Any phone works, iPhone too.');
    var fit = String(p.fitNote || '').trim();
    var fitLower = fit.toLowerCase();
    var personal = [];
    if (Number(p.priority) === 1) personal.push('You are local, so I can set this up and test it with you in person.');
    if (/24\/7|24-hour|24 hour|emergency/.test(fitLower)) personal.push('You advertise after-hours service, so every missed call is a job you already offered to take.');
    if (/owner/.test(fitLower)) personal.push('As an owner-run shop, you are often on the tools when the phone rings. The AI covers you.');
    if (!personal.length && fit) personal.push('I saw on your website: ' + fit.replace(/\.+$/, '') + '. That is why I called you.');
    if (personal.length) { lines.push(''); lines.push(personal.join(' ')); }
    lines.push('');
    lines.push('The phone service is $199 setup for the first three shops (normal $400), then $249 a month. You get 14 days. If you do not like it, I refund the setup fee. Do you want one of the first three spots?');
    lines.push('');
    lines.push('If they ask about price: one extra repair job can cover the month. If they ask about their phone: keep your phone and your number. I set up the new line, and it rings your phone first.');
    return lines.join('\n');
  }

  function firstContactName(p) {
    var rawContact = String(p.contact || '').replace(/\(.*?\)/g, '').trim();
    return rawContact ? rawContact.split(/\s+and\s+|,/)[0].trim().split(/\s+/)[0] : '';
  }

  function signoffMissing() {
    var missing = [];
    if (!salesName.trim()) missing.push('your name');
    if (!salesSignoff.email.trim() && !salesSignoff.phone.trim()) missing.push('your email or phone');
    if (!salesSignoff.address.trim()) missing.push('your mailing address');
    return missing;
  }

  function emailWarnText() {
    var missing = signoffMissing();
    if (!missing.length) return '';
    return 'Before you send: open "Your sign-off for scripts and emails" above and add ' + missing.join(', ') + '. Canadian anti-spam law needs these in the email.';
  }

  function appendSignoff(lines) {
    var phone = salesSignoff.phone.trim();
    var mail = salesSignoff.email.trim();
    var addr = salesSignoff.address.trim();
    lines.push(salesName.trim() || '[your name]');
    var bits = [];
    if (mail) bits.push(mail);
    if (phone) bits.push(phone);
    if (bits.length) lines.push(bits.join(' \u00b7 '));
    lines.push(addr || '[your mailing address]');
    lines.push('Do not want more emails? Reply "stop" and I will not email you again.');
  }

  // Short line that asks the reader to text the phone number in the sign-off.
  function textMeLine() {
    var phone = salesSignoff.phone.trim();
    return phone ? 'Any questions? Text me at ' + phone + '.' : '';
  }

  function withDot(s) {
    s = String(s || '').trim();
    return s && !/[.!?]$/.test(s) ? s + '.' : s;
  }

  // Stored A/B wins. A lead without one (new lead) previews the version the
  // worker will pick next: the leader, or the version with fewer emailed leads.
  function subjectVariantOf(p) {
    var v = String((p && p.subjectVariant) || '').toUpperCase();
    if (v === 'A' || v === 'B') return v;
    return nextSubjectVariantLocal();
  }

  // Same subject lines as subjectFor() in outreach.js.
  function subjectForProspect(p) {
    var company = String((p && p.company) || '').trim() || 'your shop';
    return (subjectVariantOf(p) === 'B' ? 'Question about missed calls at ' : 'Missed calls at ') + company;
  }

  function bookingUrlValue() {
    return String((state.config && state.config.bookingUrl) || '').trim();
  }

  function isRepliedProspect(p) {
    return !!(p && (p.replyAt || p.replyTag || String(p.notes || '').indexOf('found a message from') !== -1));
  }

  function followUpEmailFor(p, step) {
    var origin = (typeof location !== 'undefined' && /^https?:/.test(location.protocol)) ? location.origin : '';
    var first = firstContactName(p);
    var lines = [];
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
      var closeCompany = String(p.company || 'your shop').trim().replace(/[.!?]+$/, '');
      lines.push('Should I close the file on missed calls at ' + closeCompany + '?');
      lines.push('');
      lines.push('If now is not the time, reply "no" and I will stop. If you want to see how LeadCatcher catches missed calls, reply "yes" and I will set it up.');
    }
    var book = bookingUrlValue();
    if (book) { lines.push(''); lines.push('Or pick a time for a 15-minute call here: ' + book); }
    var textLine = textMeLine();
    if (textLine) { lines.push(''); lines.push(textLine); }
    lines.push('');
    appendSignoff(lines);
    return {
      to: String(p.email || '').trim(),
      subject: 'Re: ' + subjectForProspect(p),
      body: lines.join('\n'),
    };
  }

  function outreachEmailFor(p) {
    var origin = (typeof location !== 'undefined' && /^https?:/.test(location.protocol)) ? location.origin : '';
    var first = firstContactName(p);
    var fit = String(p.fitNote || '').trim();
    if (fit && !/[.!?]$/.test(fit)) fit += '.';
    var lines = [];
    lines.push('Hi ' + (first || 'there') + ',');
    lines.push('');
    var company = String(p.company || '').trim();
    var city = String(p.city || '').trim();
    lines.push('I came across ' + company + (city ? ' in ' + city : '') + '.' + (fit ? ' I saw on your website: ' + fit : ''));
    lines.push('');
    lines.push('When a call goes to voicemail, most people do not leave a message. They call the next shop. I help HVAC shops catch those customers with LeadCatcher. I give your shop a LeadCatcher number for customers to call. It rings your phone first. If you miss the call, the caller gets a text in under a minute. The AI can also answer the call and send you the problem, name, and address. You install nothing. Any phone works, even an iPhone.');
    lines.push('');
    lines.push('Want one of the first three spots? Reply "yes" and I will set it up.' + (origin ? ' Or try the 2-minute demo: ' + origin + '/phone' : ''));
    var book = bookingUrlValue();
    if (book) { lines.push(''); lines.push('Or pick a time for a 15-minute call here: ' + book); }
    var textLine = textMeLine();
    if (textLine) { lines.push(''); lines.push(textLine); }
    lines.push('');
    lines.push('$199 setup for the first three shops (normal $400), then $249 a month. 14-day refund if you do not like it.');
    lines.push('');
    appendSignoff(lines);
    return {
      to: String(p.email || '').trim(),
      subject: subjectForProspect(p),
      body: lines.join('\n'),
    };
  }

  function mailtoFor(to, subject, body) {
    return 'mailto:' + encodeURIComponent(String(to || '')).replace(/%40/g, '@') +
      '?subject=' + encodeURIComponent(String(subject || '')) +
      '&body=' + encodeURIComponent(String(body || ''));
  }

  function outreachHtml(p) {
    var status = p.status || 'Not called';
    if (status === 'Do not call' || status === 'No' || status === 'Bad email' || p.suppressed) {
      var why = (status === 'Do not call' || status === 'No' || status === 'Bad email')
        ? 'This lead is marked ' + status + '. Do not email this lead.'
        : 'This email address is on the do-not-email list. Do not email this lead again.';
      return '<div class="script-head"><h4>Outreach email</h4></div>' +
        '<p class="outreach-warn">' + esc(why) + '</p>';
    }
    if (!String(p.email || '').trim()) {
      return '<div class="script-head"><h4>Outreach email</h4></div>' +
        '<p class="muted small">No public email found for this lead yet. Type one in the Email box above and click <strong>Save lead</strong>.</p>';
    }
    var m = outreachEmailFor(p);
    var warn = emailWarnText();
    return '<div class="script-head"><h4>Outreach email</h4>' +
        '<div class="outreach-actions">' +
          '<button class="btn ghost small" type="button" id="prCopyEmail">Copy email</button>' +
          '<a class="btn ghost small" id="prOpenEmail" href="' + esc(mailtoFor(m.to, m.subject, m.body)) + '">Open in email app</a>' +
          '<button class="btn small" type="button" id="prMarkEmailed">Mark as emailed</button>' +
        '</div></div>' +
      '<p class="outreach-warn" id="prEmailWarn"' + (warn ? '' : ' hidden') + '>' + esc(warn) + '</p>' +
      '<label class="outreach-field">Subject<input id="prEmailSubject" maxlength="160" value="' + esc(m.subject) + '"></label>' +
      '<label class="outreach-field">Message<textarea id="prEmailBody" rows="14">' + esc(m.body) + '</textarea></label>' +
      '<p class="muted small">To: ' + esc(m.to) + '. Send it from your own email, then click <strong>Mark as emailed</strong>. If a lead says "stop", set Status to Do not call and do not email again.</p>' +
      followUpHtml(p);
  }

  function followUpHtml(p) {
    if (!p.emailedOn) return '';
    var f1 = followUpEmailFor(p, 1);
    var f2 = followUpEmailFor(p, 2);
    var thirdOn = !!(state.config && state.config.outreach && state.config.outreach.settings && state.config.outreach.settings.thirdFollowUp === true);
    var thirdHtml = '';
    if (thirdOn) {
      var f3 = followUpEmailFor(p, 3);
      thirdHtml = '<div class="script-head"><h4>Follow-up 3 (optional, about a week later)</h4>' +
          '<div class="outreach-actions">' +
            '<button class="btn ghost small" type="button" id="prCopyFollow3">Copy follow-up 3</button>' +
            '<a class="btn ghost small" id="prOpenFollow3" href="' + esc(mailtoFor(f3.to, f3.subject, f3.body)) + '">Open in email app</a>' +
          '</div></div>' +
        '<p class="muted small">Subject: ' + esc(f3.subject) + '</p>' +
        '<textarea class="followup-body" id="prFollow3Body" rows="9" readonly>' + esc(f3.body) + '</textarea>';
    } else {
      thirdHtml = '<p class="muted small">Third follow-up is off. Turn it on in Automatic sending settings.</p>';
    }
    return '<details class="followups" id="followUpBox">' +
      '<summary><strong>Follow-up emails</strong> <span class="muted small">If there is no reply, send a short nudge, then a last note.</span></summary>' +
      '<div class="script-head"><h4>Follow-up 1 (2-3 days later)</h4>' +
        '<div class="outreach-actions">' +
          '<button class="btn ghost small" type="button" id="prCopyFollow1">Copy follow-up 1</button>' +
          '<a class="btn ghost small" id="prOpenFollow1" href="' + esc(mailtoFor(f1.to, f1.subject, f1.body)) + '">Open in email app</a>' +
        '</div></div>' +
      '<p class="muted small">Subject: ' + esc(f1.subject) + '</p>' +
      '<textarea class="followup-body" id="prFollow1Body" rows="10" readonly>' + esc(f1.body) + '</textarea>' +
      '<div class="script-head"><h4>Follow-up 2 (about a week later)</h4>' +
        '<div class="outreach-actions">' +
          '<button class="btn ghost small" type="button" id="prCopyFollow2">Copy follow-up 2</button>' +
          '<a class="btn ghost small" id="prOpenFollow2" href="' + esc(mailtoFor(f2.to, f2.subject, f2.body)) + '">Open in email app</a>' +
        '</div></div>' +
      '<p class="muted small">Subject: ' + esc(f2.subject) + '</p>' +
      '<textarea class="followup-body" id="prFollow2Body" rows="9" readonly>' + esc(f2.body) + '</textarea>' +
      thirdHtml +
      '<p class="muted small">No reply after the final follow-up? Set Status to No. If a lead replies "stop", set Status to Do not call and do not email again.</p>' +
      '</details>';
  }

  function refreshOutreachDraft() {
    var p = currentProspect();
    var body = $('prEmailBody');
    if (!p || !body) return;
    var m = outreachEmailFor(p);
    if ($('prEmailSubject')) $('prEmailSubject').value = m.subject;
    body.value = m.body;
    var warn = $('prEmailWarn');
    if (warn) { var txt = emailWarnText(); warn.textContent = txt; warn.hidden = !txt; }
    var a = $('prOpenEmail');
    if (a) a.setAttribute('href', mailtoFor(m.to, $('prEmailSubject').value, body.value));
    if ($('followUpBox')) {
      var f1 = followUpEmailFor(p, 1);
      var f2 = followUpEmailFor(p, 2);
      if ($('prFollow1Body')) $('prFollow1Body').value = f1.body;
      if ($('prFollow2Body')) $('prFollow2Body').value = f2.body;
      if ($('prOpenFollow1')) $('prOpenFollow1').setAttribute('href', mailtoFor(f1.to, f1.subject, f1.body));
      if ($('prOpenFollow2')) $('prOpenFollow2').setAttribute('href', mailtoFor(f2.to, f2.subject, f2.body));
      if ($('prFollow3Body')) {
        var f3 = followUpEmailFor(p, 3);
        $('prFollow3Body').value = f3.body;
        if ($('prOpenFollow3')) $('prOpenFollow3').setAttribute('href', mailtoFor(f3.to, f3.subject, f3.body));
      }
    }
  }

  function currentProspect() {
    return (state.prospects || []).find(function (p) { return p.id === selectedProspectId; });
  }

  function renderWorkerStatus() {
    var box = $('workerStatus');
    if (!box) return;
    var ocfg = (state.config && state.config.outreach) || {};
    var settings = ocfg.settings || {};
    var hold = settings.holdSends === true;
    var last = ocfg.last;
    if (!last || !last.at) {
      box.hidden = false;
      box.className = 'worker-status stale';
      box.innerHTML = '<span class="dot"></span><span>The hourly worker has no run on record yet.</span>' +
        (hold ? '<span class="badge warn">Sends on hold</span>' : '');
      return;
    }
    var t = new Date(last.at).getTime();
    var ageMin = t ? Math.max(0, Math.floor((Date.now() - t) / 60000)) : 0;
    var stale = ageMin > 150;
    var bouncePaused = last.paused === 'bounces';
    var errors = Number(last.errors) || 0;
    var when = t ? new Date(t).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : last.at;
    var bits = ['Worker last ran: ' + when + ' (' + timeAgo(last.at) + ')'];
    bits.push('Sent: ' + (Number(last.sent) || 0));
    bits.push('Replies: ' + (Number(last.replies) || 0));
    if (Number(last.bounces) > 0) bits.push('Bounces: ' + last.bounces);
    if (errors > 0) bits.push('Errors: ' + errors);
    if (ocfg.watchAlertAt) bits.push('Last run alert: ' + timeAgo(ocfg.watchAlertAt));
    if (last.message) bits.push(last.message);
    if (last.lastError) bits.push('Last error: ' + last.lastError);
    var badges = '';
    if (hold) badges += '<span class="badge warn">Sends on hold</span>';
    if (bouncePaused) badges += '<span class="badge danger">Paused: high bounce rate</span>';
    if (errors > 0) badges += '<span class="badge danger">Errors in last run</span>';
    if (stale) badges += '<span class="badge warn">Check the worker</span>';
    box.hidden = false;
    box.className = 'worker-status' + (stale || errors > 0 || bouncePaused || hold ? ' stale' : '');
    box.innerHTML = '<span class="dot"></span><span>' + esc(bits.join(' · ')) + '</span>' + badges;
  }

  function renderOutreachSettings() {
    var ocfg = (state.config && state.config.outreach) || {};
    var settings = ocfg.settings || {};
    if ($('setBookingUrl')) $('setBookingUrl').value = String(settings.bookingUrl || '');
    if ($('setDailyMax')) $('setDailyMax').value = Number(settings.dailyMax) > 0 ? Number(settings.dailyMax) : 25;
    if ($('setAutoFirst')) $('setAutoFirst').checked = settings.autoFirst === true;
    if ($('setHoldSends')) $('setHoldSends').checked = settings.holdSends === true;
    if ($('setThirdFollowUp')) $('setThirdFollowUp').checked = settings.thirdFollowUp === true;
    if ($('setBouncePause')) $('setBouncePause').checked = settings.bouncePause !== false;
  }

  function subjectStatsLocal() {
    var out = { A: { sent: 0, replies: 0 }, B: { sent: 0, replies: 0 } };
    (state.prospects || []).forEach(function (p) {
      if (!p || !/^\d{4}-\d{2}-\d{2}$/.test(String(p.emailedOn || ''))) return;
      var v = String(p.subjectVariant || '').toUpperCase() === 'B' ? 'B' : 'A';
      out[v].sent++;
      if (isRepliedProspect(p) && p.replyTag !== 'opt-out') out[v].replies++;
    });
    return out;
  }

  function subjectLeaderLocal(st) {
    if (!st) st = subjectStatsLocal();
    if (st.A.sent >= 5 && st.B.sent >= 5) {
      var ra = st.A.replies / st.A.sent;
      var rb = st.B.replies / st.B.sent;
      if (rb > ra) return 'B';
      if (ra > rb) return 'A';
    }
    return '';
  }

  function nextSubjectVariantLocal() {
    var st = subjectStatsLocal();
    var leader = subjectLeaderLocal(st);
    if (leader) return leader;
    if (st.A.sent < st.B.sent) return 'A';
    if (st.B.sent < st.A.sent) return 'B';
    return 'A';
  }

  function renderSubjectTest() {
    var box = $('subjectTest');
    if (!box) return;
    var st = subjectStatsLocal();
    if (!st.A.sent && !st.B.sent) { box.hidden = true; return; }
    var leader = subjectLeaderLocal(st);
    var next = nextSubjectVariantLocal();
    function rate(x) { return x.sent ? Math.round(x.replies / x.sent * 100) + '%' : '0%'; }
    var leadTxt = leader
      ? 'Version ' + leader + ' leads. New first emails get version ' + leader + '.'
      : ((st.A.sent < 5 || st.B.sent < 5)
        ? 'Too early to tell. Each version needs at least 5 sends. New first emails go to the version with fewer sends.'
        : 'Tie. New first emails go to the version with fewer sends.');
    box.hidden = false;
    box.innerHTML = '<strong>Subject line test</strong>' +
      '<div class="subj-line">A "Missed calls at ...": ' + st.A.sent + ' sent, ' + st.A.replies + ' replies (' + rate(st.A) + ')</div>' +
      '<div class="subj-line">B "Question about missed calls at ...": ' + st.B.sent + ' sent, ' + st.B.replies + ' replies (' + rate(st.B) + ')</div>' +
      (!leader ? '<div class="subj-line">Next first email: version ' + next + '.</div>' : '') +
      '<div class="subj-line muted small">' + esc(leadTxt) + '</div>' +
      (st.A.sent > st.B.sent ? '<div class="subj-line muted small">A includes earlier hand-sent leads. New sends balance both versions.</div>' : '');
  }

  function repliedList() {
    return (state.prospects || []).filter(isRepliedProspect).sort(function (a, b) {
      var ra = REPLY_RANK[a.replyTag] != null ? REPLY_RANK[a.replyTag] : 2;
      var rb = REPLY_RANK[b.replyTag] != null ? REPLY_RANK[b.replyTag] : 2;
      if (ra !== rb) return ra - rb;
      return String(b.replyAt || '').localeCompare(String(a.replyAt || '')) || String(a.company || '').localeCompare(String(b.company || ''));
    });
  }

  function renderReplies() {
    var box = $('repliesList');
    if (!box) return;
    var list = repliedList();
    var tab = document.querySelector('.tab[data-tab="replies"]');
    if (tab) tab.textContent = list.length ? 'Replies (' + list.length + ')' : 'Replies';
    if (!list.length) {
      box.innerHTML = '<p class="reply-empty">No replies yet. When a lead replies, the worker stops its follow-ups and shows the reply here with a ready-to-edit answer.</p>';
      return;
    }
    box.innerHTML = list.map(function (p) {
      var tag = p.replyTag || '';
      var label = REPLY_LABELS[tag] || 'Reply';
      var cls = tag === 'interested' ? 'ok' : tag === 'question' ? 'info' : (tag === 'opt-out' || tag === 'not now') ? 'danger' : 'warn';
      var when = p.replyAt ? new Date(p.replyAt).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '';
      var draft = tag === 'opt-out' ? '' : (p.replySendText || p.replyDraft || '');
      var queued = !!p.replyQueuedAt;
      var mailto = mailtoFor(p.email || '', 'Re: ' + subjectForProspect(p), draft);
      var gmail = 'https://mail.google.com/mail/u/0/#search/from%3A' + encodeURIComponent(p.email || '');
      var actions = '';
      var extra = '';
      if (tag !== 'opt-out') {
        if (draft) actions += '<button class="btn small" type="button" data-copy-reply="' + esc(p.id) + '">Copy answer</button>';
        if (draft && p.email) actions += '<a class="btn ghost small" href="' + esc(mailto) + '">Open in email app</a>';
        if (p.email) actions += '<button class="btn small" type="button" data-queue-reply="' + esc(p.id) + '">' + (queued ? 'Update queued reply' : 'Queue reply') + '</button>';
        if (queued) actions += '<button class="btn ghost small danger" type="button" data-cancel-reply="' + esc(p.id) + '">Cancel queue</button>';
        if (queued) {
          extra += '<p class="reply-status reply-queued">Queued — the worker sends it on the next weekday run.</p>';
        } else if (p.replySentAt) {
          var sentAt = new Date(p.replySentAt);
          var sentTxt = isNaN(sentAt.getTime()) ? p.replySentAt : sentAt.toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
          extra += '<p class="reply-status">Reply sent ' + esc(sentTxt) + ' by the worker.</p>';
        }
        if (tag === 'not now') {
          var wakeVal = /^\d{4}-\d{2}-\d{2}$/.test(String(p.wakeAt || '')) ? p.wakeAt : '';
          var wakeSent = !!(p.wakeAt && p.wakeDoneFor && p.wakeDoneFor === p.wakeAt);
          extra += '<div class="reply-wake">' +
            '<label class="outreach-field">Wake-up date<input type="date" data-wake-date="' + esc(p.id) + '" value="' + esc(wakeVal) + '"></label>' +
            '<button class="btn ghost small" type="button" data-save-wake="' + esc(p.id) + '">Save wake-up date</button>' +
            (wakeSent ? '<span class="muted small">Wake-up email sent.</span>' : '') +
            '<span class="muted small">The worker sends a short check-in on this date (weekdays, 8:00-17:00 PT).</span>' +
          '</div>';
        }
      }
      actions += (p.email ? '<a class="btn ghost small" href="' + esc(gmail) + '" target="_blank" rel="noopener">Read in Gmail</a>' : '') +
        '<button class="btn ghost small" type="button" data-open-lead="' + esc(p.id) + '">Open lead</button>';
      return '<article class="reply-card" data-reply="' + esc(p.id) + '">' +
        '<div class="reply-head"><h3>' + esc(p.company || 'Lead') + '</h3><span class="badge ' + cls + '">' + esc(label) + '</span>' + (when ? '<span class="muted small">' + esc(when) + '</span>' : '') + '</div>' +
        '<p class="reply-meta">' + (p.contact ? esc(p.contact) + ' · ' : '') +
          (p.email ? '<a class="tel-link" href="' + esc(mailtoFor(p.email, '', '')) + '">' + esc(p.email) + '</a>' : '') +
          (p.phone ? ' · <a class="tel-link" href="' + esc(telHref(p.phone)) + '">' + esc(p.phone) + '</a>' : '') + '</p>' +
        (p.replySnippet ? '<blockquote class="reply-snippet">' + esc(p.replySnippet) + '</blockquote>' : '') +
        (tag === 'opt-out'
          ? '<p class="muted small" style="margin-top:8px">This lead asked you to stop. The address is on the do-not-email list. The worker will not email this lead again.</p>'
          : '<label class="outreach-field" style="margin-top:10px">Suggested answer (edit before you send)' +
            '<textarea class="reply-draft" id="replyDraft-' + esc(p.id) + '" rows="' + Math.min(14, Math.max(4, draft.split('\n').length + 1)) + '">' + esc(draft) + '</textarea></label>') +
        '<div class="reply-actions">' + actions + '</div>' + extra +
      '</article>';
    }).join('');
  }

  function renderSuppressList() {
    var box = $('suppressList');
    if (!box) return;
    var list = Array.isArray(state.suppressions) ? state.suppressions.slice() : [];
    list.sort(function (a, b) { return String(b.at || '').localeCompare(String(a.at || '')); });
    if (!list.length) {
      box.innerHTML = '<p class="muted small" style="margin:8px 0 0">No addresses on the do-not-email list.</p>';
      return;
    }
    box.innerHTML = '<p class="muted small" style="margin:8px 0 6px">' + list.length + ' address' + (list.length === 1 ? '' : 'es') + ' on the list. The worker never emails these addresses.</p>' +
      '<div class="table-wrap"><table class="leads-table"><thead><tr><th>Email</th><th>Company</th><th>Reason</th><th>When</th></tr></thead><tbody>' +
      list.map(function (s) {
        var reason = s.reason === 'opt-out' ? 'Opted out' : s.reason === 'bounced' ? 'Bounced' : 'Added by hand';
        var when = '';
        if (s.at) { var d = new Date(s.at); if (!isNaN(d.getTime())) when = d.toLocaleDateString([], { year: 'numeric', month: 'short', day: 'numeric' }); }
        return '<tr><td>' + esc(s.email || '') + '</td><td>' + esc(s.company || '') + '</td><td>' + esc(reason) + '</td><td>' + esc(when) + '</td></tr>';
      }).join('') + '</tbody></table></div>';
  }

  function renderProspects() {
    renderWorkerStatus();
    renderOutreachSettings();
    renderSubjectTest();
    var ranked = rankProspects();
    $('salesName').value = salesName;
    if (!ranked.length) {
      $('prospectList').innerHTML = '<p class="muted">No sales leads yet. Add one below.</p>';
      $('prospectDetail').innerHTML = '';
      return;
    }
    if (!selectedProspectId || !ranked.some(function (p) { return p.id === selectedProspectId; })) selectedProspectId = ranked[0].id;
    $('prospectList').innerHTML = ranked.map(function (p, i) {
      var status = p.status || 'Not called';
      var stCls = status === 'YES' ? 'ok' : (status === 'Do not call' || status === 'No' || status === 'Bad email') ? 'danger' : (status === 'Callback' || status === 'Demo booked' || status === 'Emailed') ? 'info' : '';
      return '<div class="prospect-row' + (p.id === selectedProspectId ? ' active' : '') + '" data-prospect="' + esc(p.id) + '">' +
        '<span class="rank' + (i < 3 ? ' top' : '') + '">' + (i + 1) + '</span>' +
        '<span class="who">' +
          '<span class="strong">' + esc(p.company) + '</span>' +
          '<span class="muted small">' + esc([p.contact, p.phone].filter(Boolean).join(' · ') || 'No contact yet') + '</span>' +
        '</span>' +
        '<span class="score">' + esc(p.score) + '<small>fit score</small></span>' +
        (status !== 'Not called' ? '<span class="badge ' + stCls + '">' + esc(status) + '</span>' : '') +
        (p.suppressed && status !== 'Do not call' && status !== 'Bad email' ? '<span class="badge danger">Do not email</span>' : '') +
      '</div>';
    }).join('');
    renderProspectDetail();
  }

  function renderProspectDetail() {
    var p = currentProspect();
    var box = $('prospectDetail');
    if (!p) { box.innerHTML = ''; return; }
    var ranked = rankProspects();
    var rank = ranked.findIndex(function (x) { return x.id === p.id; }) + 1;
    var statusOpts = PROSPECT_STATUSES.map(function (st) {
      return '<option value="' + esc(st) + '"' + (p.status === st ? ' selected' : '') + '>' + esc(st) + '</option>';
    }).join('');
    var prOpts = [1, 2, 3].map(function (n) {
      return '<option value="' + n + '"' + (Number(p.priority) === n ? ' selected' : '') + '>' + n + (n === 1 ? ' - Best fit' : n === 2 ? ' - Good fit' : ' - Okay fit') + '</option>';
    }).join('');
    var tel = telHref(p.phone);
    box.innerHTML =
      '<div class="row"><span class="badge info">Rank ' + rank + ' of ' + ranked.length + '</span><span class="badge">Fit score ' + esc(p.score) + '</span><span class="badge">Priority ' + esc(p.priority) + '</span>' + (p.emailedOn ? '<span class="badge info">Emailed ' + esc(p.emailedOn) + '</span>' : '') + (p.suppressed ? '<span class="badge danger">Do not email</span>' : '') + '</div>' +
      '<h3>' + esc(p.company) + '</h3>' +
      '<p class="muted small">' + (p.contact ? 'Contact: ' + esc(p.contact) + ' · ' : '') + (tel ? '<a class="tel-link" href="' + esc(tel) + '">' + esc(p.phone) + '</a>' : 'No phone') + (p.website ? ' · <a class="tel-link" href="' + esc(p.website) + '" target="_blank" rel="noopener">Website</a>' : '') + '</p>' +
      '<div class="detail-grid">' +
        '<label class="span-2">Company<input id="prCompany" maxlength="120" value="' + esc(p.company) + '"></label>' +
        '<label>Owner or contact name<input id="prContact" maxlength="80" value="' + esc(p.contact || '') + '"></label>' +
        '<label>Phone<input id="prPhone" maxlength="40" value="' + esc(p.phone || '') + '"></label>' +
        '<label class="span-2">Email<input id="prEmail" type="email" maxlength="120" value="' + esc(p.email || '') + '" placeholder="info@shop.ca"></label>' +
        '<label>City<input id="prCity" maxlength="80" value="' + esc(p.city || '') + '"></label>' +
        '<label>Province / state<input id="prProvince" maxlength="40" value="' + esc(p.province || '') + '"></label>' +
        '<label>Priority<select id="prPriority">' + prOpts + '</select></label>' +
        '<label>Status<select id="prStatus">' + statusOpts + '</select></label>' +
        '<label class="span-2">Website<input id="prWebsite" maxlength="200" value="' + esc(p.website || '') + '"></label>' +
        '<label class="span-2">Why they are a good fit<textarea id="prFitNote" maxlength="300">' + esc(p.fitNote || '') + '</textarea></label>' +
        '<label class="span-2">Your notes<textarea id="prNotes" maxlength="600" placeholder="What they said, best time to call back, next step.">' + esc(p.notes || '') + '</textarea></label>' +
        '<label>Called on<input id="prCalledOn" type="date" value="' + esc(p.calledOn || '') + '"></label>' +
        '<label>Follow up on<input id="prFollowUp" type="date" value="' + esc(p.followUp || '') + '"></label>' +
      '</div>' +
      '<div class="row" style="margin-top:10px"><button class="btn small" type="button" id="prSave">Save lead</button><button class="btn ghost small danger" type="button" id="prDelete">Delete lead</button></div>' +
      '<div class="script-head"><h4>Call script for this lead</h4><button class="btn ghost small" type="button" id="prCopyScript">Copy script</button></div>' +
      '<pre class="script-box" id="prScript">' + esc(scriptFor(p)) + '</pre>' +
      '<p class="muted small">The script changes with this lead\'s name, city, priority, and fit note. Put your name in "Your sign-off for scripts and emails" at the top.</p>' +
      outreachHtml(p);
  }

  function saveSignoff() {
    salesSignoff.phone = $('signoffPhone') ? $('signoffPhone').value.trim() : '';
    salesSignoff.email = $('signoffEmail') ? $('signoffEmail').value.trim() : '';
    salesSignoff.address = $('signoffAddress') ? $('signoffAddress').value.trim() : '';
    try { localStorage.setItem('lc_sales_signoff', JSON.stringify(salesSignoff)); } catch (e) {}
    refreshOutreachDraft();
  }

  $('salesName').addEventListener('input', function () {
    salesName = $('salesName').value.trim();
    try { localStorage.setItem('lc_sales_name', salesName); } catch (e) {}
    var p = currentProspect();
    var box = $('prScript');
    if (p && box) box.textContent = scriptFor(p);
    refreshOutreachDraft();
  });
  ['signoffPhone', 'signoffEmail', 'signoffAddress'].forEach(function (id) {
    var el = $(id);
    if (!el) return;
    el.value = id === 'signoffPhone' ? salesSignoff.phone : id === 'signoffEmail' ? salesSignoff.email : salesSignoff.address;
    el.addEventListener('input', saveSignoff);
  });

  if ($('saveOutreachSettings')) {
    $('saveOutreachSettings').addEventListener('click', async function () {
      var daily = Number($('setDailyMax') ? $('setDailyMax').value : 25);
      if (!isFinite(daily) || daily < 1 || daily > 100 || Math.floor(daily) !== daily) { toast('Daily limit must be 1 to 100'); return; }
      var body = {
        bookingUrl: $('setBookingUrl') ? $('setBookingUrl').value.trim() : '',
        dailyMax: daily,
        autoFirst: !!($('setAutoFirst') && $('setAutoFirst').checked),
        holdSends: !!($('setHoldSends') && $('setHoldSends').checked),
        thirdFollowUp: !!($('setThirdFollowUp') && $('setThirdFollowUp').checked),
        bouncePause: !!($('setBouncePause') && $('setBouncePause').checked),
      };
      try {
        await api('/api/outreach/settings', { method: 'POST', body: body });
        toast('Settings saved');
        await fetchState();
      } catch (err) { if (err.message !== 'locked') toast(err.message); }
    });
  }

  if ($('importCsvBtn')) {
    $('importCsvBtn').addEventListener('click', async function () {
      var fileEl = $('importCsvFile');
      var out = $('importCsvResult');
      var file = fileEl && fileEl.files && fileEl.files[0];
      if (!file) { toast('Pick a CSV file first'); return; }
      var btn = $('importCsvBtn');
      btn.disabled = true;
      if (out) out.textContent = 'Importing...';
      try {
        var csvText = await file.text();
        var res = await api('/api/prospects/import', { method: 'POST', body: { csv: csvText } });
        var added = Number(res.added) || 0;
        var skipped = Array.isArray(res.skipped) ? res.skipped : [];
        var msg = 'Added ' + added + ' lead' + (added === 1 ? '' : 's') + '. Skipped ' + skipped.length + ' row' + (skipped.length === 1 ? '' : 's') + '.';
        if (out) {
          out.innerHTML = '<strong>' + esc(msg) + '</strong>' + (skipped.length
            ? '<ul class="import-skipped">' + skipped.slice(0, 25).map(function (s) {
                return '<li>Row ' + esc(s.row) + (s.company ? ' (' + esc(s.company) + ')' : '') + ': ' + esc(s.reason || 'skipped') + '</li>';
              }).join('') + (skipped.length > 25 ? '<li>...and ' + (skipped.length - 25) + ' more.</li>' : '') + '</ul>'
            : '');
        }
        toast(msg);
        await fetchState();
      } catch (err) {
        if (out) out.textContent = err.message || 'Import failed';
        if (err.message !== 'locked') toast(err.message || 'Import failed');
      } finally { btn.disabled = false; }
    });
  }

  $('prospectList').addEventListener('click', function (e) {
    var row = e.target.closest('[data-prospect]');
    if (!row) return;
    selectedProspectId = row.getAttribute('data-prospect');
    renderProspects();
  });

  $('repliesList').addEventListener('click', async function (e) {
    var copyBtn = e.target.closest('[data-copy-reply]');
    if (copyBtn) {
      var id = copyBtn.getAttribute('data-copy-reply');
      var ta = document.getElementById('replyDraft-' + id);
      var text = ta ? ta.value : '';
      if (!text) { toast('No draft to copy'); return; }
      copyText(text).then(function () { toast('Answer copied: paste it into your email'); }).catch(function () { toast('Copy failed'); });
      return;
    }
    var queueBtn = e.target.closest('[data-queue-reply]');
    if (queueBtn) {
      var qid = queueBtn.getAttribute('data-queue-reply');
      var qta = document.getElementById('replyDraft-' + qid);
      var qtext = qta ? qta.value.trim() : '';
      if (!qtext) { toast('Write a reply first'); return; }
      try {
        await api('/api/prospects/' + encodeURIComponent(qid), {
          method: 'PATCH',
          body: { replySendText: qtext, replyQueuedAt: new Date().toISOString() },
        });
        toast('Reply queued. The worker sends it on the next weekday run.');
        await fetchState();
      } catch (err) { if (err.message !== 'locked') toast(err.message); }
      return;
    }
    var cancelBtn = e.target.closest('[data-cancel-reply]');
    if (cancelBtn) {
      var cid = cancelBtn.getAttribute('data-cancel-reply');
      try {
        await api('/api/prospects/' + encodeURIComponent(cid), { method: 'PATCH', body: { replyQueuedAt: '' } });
        toast('Queued reply cancelled');
        await fetchState();
      } catch (err) { if (err.message !== 'locked') toast(err.message); }
      return;
    }
    var wakeBtn = e.target.closest('[data-save-wake]');
    if (wakeBtn) {
      var wid = wakeBtn.getAttribute('data-save-wake');
      var winput = document.querySelector('[data-wake-date="' + wid + '"]');
      var wval = winput ? winput.value : '';
      if (wval && !/^\d{4}-\d{2}-\d{2}$/.test(wval)) { toast('Pick a wake-up date first'); return; }
      try {
        await api('/api/prospects/' + encodeURIComponent(wid), { method: 'PATCH', body: { wakeAt: wval } });
        toast(wval ? 'Wake-up date saved' : 'Wake-up date cleared');
        await fetchState();
      } catch (err) { if (err.message !== 'locked') toast(err.message); }
      return;
    }
    var openBtn = e.target.closest('[data-open-lead]');
    if (openBtn) {
      selectedProspectId = openBtn.getAttribute('data-open-lead');
      switchTab('prospects');
      renderProspects();
    }
  });

  $('prospectDetail').addEventListener('input', function (e) {
    if (!e.target || (e.target.id !== 'prEmailSubject' && e.target.id !== 'prEmailBody')) return;
    var p = currentProspect();
    var a = $('prOpenEmail');
    if (p && a && $('prEmailSubject') && $('prEmailBody')) {
      a.setAttribute('href', mailtoFor(p.email || '', $('prEmailSubject').value, $('prEmailBody').value));
    }
  });

  $('prospectDetail').addEventListener('click', async function (e) {
    var p = currentProspect();
    if (!p) return;
    if (e.target.closest('#prCopyScript')) {
      copyText(scriptFor(p)).then(function () { toast('Script copied'); }).catch(function () { toast('Copy failed'); });
      return;
    }
    if (e.target.closest('#prCopyEmail')) {
      var subj = $('prEmailSubject') ? $('prEmailSubject').value.trim() : '';
      var msg = $('prEmailBody') ? $('prEmailBody').value : '';
      copyText('To: ' + (p.email || '') + '\nSubject: ' + subj + '\n\n' + msg).then(function () { toast('Email copied: paste it into your email app'); }).catch(function () { toast('Copy failed'); });
      return;
    }
    if (e.target.closest('#prCopyFollow1') || e.target.closest('#prCopyFollow2') || e.target.closest('#prCopyFollow3')) {
      var fstep = e.target.closest('#prCopyFollow1') ? 1 : (e.target.closest('#prCopyFollow2') ? 2 : 3);
      var fmail = followUpEmailFor(p, fstep);
      copyText('To: ' + (p.email || '') + '\nSubject: ' + fmail.subject + '\n\n' + fmail.body).then(function () { toast('Follow-up copied: paste it into your email app'); }).catch(function () { toast('Copy failed'); });
      return;
    }
    if (e.target.closest('#prMarkEmailed')) {
      var emailNow = $('prEmail') ? $('prEmail').value.trim() : (p.email || '');
      try {
        await api('/api/prospects/' + encodeURIComponent(p.id), {
          method: 'PATCH',
          body: {
            email: emailNow,
            status: 'Emailed',
            emailedOn: todayStr(),
            followUp: p.followUp || addDaysStr(2),
          },
        });
        toast(p.followUp ? 'Marked as emailed' : 'Marked as emailed. Follow up in 2 days.');
        await fetchState();
      } catch (err) { if (err.message !== 'locked') toast(err.message); }
      return;
    }
    if (e.target.closest('#prDelete')) {
      if (!confirm('Delete this sales lead? This cannot be undone.')) return;
      try {
        await api('/api/prospects/' + encodeURIComponent(p.id), { method: 'DELETE' });
        selectedProspectId = null;
        toast('Sales lead deleted');
        fetchState();
      } catch (err) { if (err.message !== 'locked') toast(err.message); }
      return;
    }
    if (e.target.closest('#prSave')) {
      var body = {
        company: $('prCompany').value.trim(),
        contact: $('prContact').value.trim(),
        phone: $('prPhone').value.trim(),
        email: $('prEmail') ? $('prEmail').value.trim() : '',
        city: $('prCity').value.trim(),
        province: $('prProvince').value.trim(),
        priority: Number($('prPriority').value),
        status: $('prStatus').value,
        website: $('prWebsite').value.trim(),
        fitNote: $('prFitNote').value.trim(),
        notes: $('prNotes').value.trim(),
        calledOn: $('prCalledOn').value,
        followUp: $('prFollowUp').value,
      };
      if (!body.company) { toast('Company name is required'); return; }
      try {
        await api('/api/prospects/' + encodeURIComponent(p.id), { method: 'PATCH', body: body });
        toast('Sales lead saved');
        fetchState();
      } catch (err) { if (err.message !== 'locked') toast(err.message); }
    }
  });

  $('prospectForm').addEventListener('submit', async function (e) {
    e.preventDefault();
    var body = {
      company: $('pCompany').value.trim(),
      contact: $('pContact').value.trim(),
      phone: $('pPhone').value.trim(),
      email: $('pEmail') ? $('pEmail').value.trim() : '',
      city: $('pCity').value.trim(),
      province: $('pProvince').value.trim(),
      priority: Number($('pPriority').value),
      website: $('pWebsite').value.trim(),
      fitNote: $('pFitNote').value.trim(),
    };
    if (!body.company) { toast('Company name is required'); return; }
    try {
      var res = await api('/api/prospects', { method: 'POST', body: body });
      selectedProspectId = res.prospect.id;
      toast('Sales lead added');
      $('prospectForm').reset();
      fetchState();
    } catch (err) { if (err.message !== 'locked') toast(err.message); }
  });

  // ---------------------------------------------------------- billing + add-ons

  function renderBilling() {
    var shops = (state.shops || []).filter(function (s) { return !s.demo; });
    var today = todayStr();
    var mrr = shops.reduce(function (sum, s) { return sum + shopMonthly(s); }, 0);
    var setupDue = shops.reduce(function (sum, s) { return sum + (s.setupPaid ? 0 : (Number(s.setupFee) || 0)); }, 0);
    var overdue = 0;
    shops.forEach(function (s) {
      var next = s.paidUntil || s.billingStart;
      if (next && next < today) overdue++;
    });
    var stats = [
      ['Monthly recurring', money(mrr) + '/mo'],
      ['Setup fees due', money(setupDue)],
      ['Client shops', shops.length],
      ['Bills overdue', overdue],
    ];
    $('billingStats').innerHTML = stats.map(function (it) {
      return '<div class="stat"><div class="num">' + esc(it[1]) + '</div><div class="lbl">' + esc(it[0]) + '</div></div>';
    }).join('');
    if (!shops.length) {
      $('billingList').innerHTML = '<p class="muted">No client shops yet. Add a shop in <strong>Shops</strong> and its bill will show here.</p>';
      return;
    }
    $('billingList').innerHTML = shops.map(function (s) {
      var addons = shopAddonList(s);
      var total = shopMonthly(s);
      var next = s.paidUntil || s.billingStart || today;
      var statusBadge;
      if (next > today) statusBadge = '<span class="badge ok">Paid · next bill ' + esc(prettyDate(next)) + '</span>';
      else if (next === today) statusBadge = '<span class="badge warn">Bill due today</span>';
      else {
        var days = daysBetween(next, today);
        statusBadge = '<span class="badge danger">Overdue ' + days + ' day' + (days === 1 ? '' : 's') + '</span>';
      }
      var lines = '<div class="bill-line"><span>Monthly plan</span><span>' + esc(money(s.monthlyFee)) + '/mo</span></div>' +
        addons.map(function (a) {
          return '<div class="bill-line"><span>Add-on: ' + esc(a.name) + '</span><span>' + esc(money(a.price)) + '/mo</span></div>';
        }).join('') +
        '<div class="bill-line total"><span>Bill each month</span><span>' + esc(money(total)) + '/mo</span></div>';
      var invs = (state.invoices || []).filter(function (i) { return i.shopId === s.id; });
      var lastInv = invs[0];
      var history = invs.length
        ? '<details><summary>Payment history (' + invs.length + ')</summary><ul class="bill-history">' + invs.map(function (i) {
            var when = i.paidAt ? new Date(i.paidAt).toLocaleDateString() : '';
            var label = i.kind === 'setup' ? 'Setup fee' : 'Monthly bill' + (i.periodStart && i.periodEnd ? ' (' + prettyDate(i.periodStart) + ' to ' + prettyDate(i.periodEnd) + ')' : '');
            return '<li><span>' + esc(label) + ' · ' + esc(when) + '</span><span><strong>' + esc(money(i.amount)) + '</strong></span></li>';
          }).join('') + '</ul></details>'
        : '<p class="muted small">No payments recorded yet.</p>';
      return '<div class="bill-card" data-shop="' + esc(s.id) + '">' +
        '<div class="bill-head"><div><h3>' + esc(s.name) + '</h3><div class="muted small">' + esc([s.city, s.billingStart ? 'Billing starts ' + prettyDate(s.billingStart) : ''].filter(Boolean).join(' · ')) + '</div></div>' + statusBadge + '</div>' +
        '<div class="bill-lines">' + lines +
          '<div class="bill-line"><span>Setup fee (one time)</span><span>' + esc(money(s.setupFee)) + ' · ' + (s.setupPaid ? '<span class="badge ok">Paid</span>' : '<span class="badge warn">Due</span>') + '</span></div>' +
          '<div class="bill-line"><span>Next bill date</span><span>' + esc(prettyDate(next)) + '</span></div>' +
        '</div>' +
        '<div class="bill-actions">' +
          (s.setupPaid ? '' : '<button class="btn small" type="button" data-bill-action="setup" data-id="' + esc(s.id) + '">Record setup payment (' + esc(money(s.setupFee)) + ')</button>') +
          '<button class="btn ' + (s.setupPaid ? '' : 'ghost ') + 'small" type="button" data-bill-action="monthly" data-id="' + esc(s.id) + '">Record monthly payment (' + esc(money(total)) + ')</button>' +
          (lastInv ? '<button class="btn ghost small danger" type="button" data-bill-action="undo" data-id="' + esc(s.id) + '" data-invoice="' + esc(lastInv.id) + '">Undo last payment</button>' : '') +
        '</div>' +
        history +
      '</div>';
    }).join('');
  }

  $('billingList').addEventListener('click', async function (e) {
    var btn = e.target.closest('button[data-bill-action]');
    if (!btn) return;
    var id = btn.getAttribute('data-id');
    var action = btn.getAttribute('data-bill-action');
    if (action === 'undo') {
      var invId = btn.getAttribute('data-invoice');
      if (!confirm('Remove the newest payment for this shop? The next bill date moves back.')) return;
      try {
        await api('/api/invoices/' + encodeURIComponent(invId), { method: 'DELETE' });
        toast('Payment removed');
        fetchState();
      } catch (err) { if (err.message !== 'locked') toast(err.message); }
      return;
    }
    var shop = state.shops.find(function (s) { return s.id === id; });
    if (!shop) return;
    var label = action === 'setup' ? 'setup payment' : 'monthly payment';
    if (!confirm('Record the ' + label + ' for ' + shop.name + '?')) return;
    var oldText = btn.textContent;
    btn.disabled = true;
    try {
      var res = await api('/api/shops/' + encodeURIComponent(id) + '/payments', { method: 'POST', body: { kind: action } });
      toast('Payment recorded · next bill ' + prettyDate(res.shop.paidUntil || res.shop.billingStart));
      fetchState();
    } catch (err) {
      if (err.message !== 'locked') toast(err.message);
      btn.disabled = false;
      btn.textContent = oldText;
    }
  });

  function renderAddons() {
    var box = $('addonList');
    var addons = state.addons || [];
    var shops = (state.shops || []).filter(function (s) { return !s.demo; });
    if (!addons.length) { box.innerHTML = '<p class="muted">No add-ons yet.</p>'; return; }
    box.innerHTML = addons.map(function (a) {
      var assign = shops.length ? shops.map(function (s) {
        var has = (s.addons || []).indexOf(a.id) >= 0;
        return '<label class="assign-chip"><input type="checkbox" data-addon-assign="' + esc(a.id) + '" data-shop="' + esc(s.id) + '"' + (has ? ' checked' : '') + '> ' + esc(s.name) + '</label>';
      }).join('') : '<span class="muted small">Add a shop in Shops to assign this add-on.</span>';
      return '<div class="addon-card" data-addon="' + esc(a.id) + '">' +
        '<div class="addon-card-head">' +
          '<strong>' + esc(a.name) + '</strong>' +
          '<span class="price">' + esc(money(a.price)) + '/mo</span>' +
          (a.builtin ? '<span class="badge">Built in</span>' : '') +
          '<span style="flex:1"></span>' +
          '<input type="number" min="0" step="0.01" class="select small" style="width:92px" id="addonPrice-' + esc(a.id) + '" value="' + esc(a.price) + '" aria-label="Monthly price for ' + esc(a.name) + '">' +
          '<button class="btn ghost small" type="button" data-addon-save="' + esc(a.id) + '">Save price</button>' +
          (a.builtin ? '' : '<button class="btn ghost small danger" type="button" data-addon-delete="' + esc(a.id) + '">Delete</button>') +
        '</div>' +
        (a.note ? '<p class="muted small">' + esc(a.note) + '</p>' : '') +
        '<div class="muted small" style="margin-top:8px">Shops that get this add-on:</div>' +
        '<div class="addon-assign">' + assign + '</div>' +
      '</div>';
    }).join('');
  }

  $('addonForm').addEventListener('submit', async function (e) {
    e.preventDefault();
    var body = { name: $('aName').value.trim(), price: $('aPrice').value, note: $('aNote').value.trim() };
    if (!body.name) { toast('Add-on name is required'); return; }
    try {
      await api('/api/addons', { method: 'POST', body: body });
      toast('Add-on added');
      $('addonForm').reset();
      $('aPrice').value = '19';
      fetchState();
    } catch (err) { if (err.message !== 'locked') toast(err.message); }
  });

  $('addonList').addEventListener('click', async function (e) {
    var saveBtn = e.target.closest('[data-addon-save]');
    if (saveBtn) {
      var id = saveBtn.getAttribute('data-addon-save');
      var input = $('addonPrice-' + id);
      try {
        await api('/api/addons/' + encodeURIComponent(id), { method: 'PATCH', body: { price: input ? input.value : 0 } });
        toast('Price saved');
        fetchState();
      } catch (err) { if (err.message !== 'locked') toast(err.message); }
      return;
    }
    var delBtn = e.target.closest('[data-addon-delete]');
    if (delBtn) {
      var did = delBtn.getAttribute('data-addon-delete');
      var addon = addonFor(did);
      if (!confirm('Delete the add-on "' + (addon ? addon.name : '') + '"? It is removed from every shop and from their monthly bills.')) return;
      try {
        await api('/api/addons/' + encodeURIComponent(did), { method: 'DELETE' });
        toast('Add-on deleted');
        fetchState();
      } catch (err) { if (err.message !== 'locked') toast(err.message); }
    }
  });

  $('addonList').addEventListener('change', async function (e) {
    var cb = e.target.closest('input[data-addon-assign]');
    if (!cb) return;
    var addonId = cb.getAttribute('data-addon-assign');
    var shopId = cb.getAttribute('data-shop');
    cb.disabled = true;
    try {
      await api('/api/addons/' + encodeURIComponent(addonId) + '/assign', { method: 'POST', body: { shopId: shopId, on: cb.checked } });
      var addon = addonFor(addonId);
      toast((cb.checked ? 'Added ' : 'Removed ') + (addon ? addon.name : 'add-on'));
      fetchState();
    } catch (err) {
      cb.disabled = false;
      cb.checked = !cb.checked;
      if (err.message !== 'locked') toast(err.message);
    }
  });

  // ---------------------------------------------------------- events

  function switchTab(name) {
    currentTab = name;
    document.querySelectorAll('.tab').forEach(function (b) {
      b.classList.toggle('active', b.getAttribute('data-tab') === name);
    });
    document.querySelectorAll('.tab-panel').forEach(function (p) {
      p.hidden = p.id !== 'tab-' + name;
    });
    if (name === 'demo') renderDemoSelect();
    if (name === 'leads' || name === 'replies') fetchState();
  }

  $('tabs').addEventListener('click', function (e) {
    var btn = e.target.closest('.tab');
    if (btn) switchTab(btn.getAttribute('data-tab'));
  });

  $('refreshBtn').addEventListener('click', function () {
    fetchState().then(function () { toast('Refreshed'); });
  });

  $('shopFilter').addEventListener('change', function () {
    filterShop = $('shopFilter').value;
    renderLeads();
  });

  $('leadsBody').addEventListener('click', function (e) {
    if (e.target.closest('select')) return;
    var tr = e.target.closest('tr[data-lead]');
    if (tr) openDrawer(tr.getAttribute('data-lead'));
  });

  $('leadsBody').addEventListener('change', async function (e) {
    var sel = e.target.closest('select[data-status]');
    if (!sel) return;
    var id = sel.getAttribute('data-status');
    try {
      await api('/api/leads/' + encodeURIComponent(id), { method: 'PATCH', body: { status: sel.value } });
      toast('Status updated');
      fetchState();
    } catch (err) {
      if (err.message !== 'locked') toast(err.message);
    }
  });

  $('demoShop').addEventListener('change', function () {
    demoShopId = $('demoShop').value;
    renderDemoSelect();
  });

  $('demoMode').addEventListener('click', function (e) {
    var btn = e.target.closest('[data-demo]');
    if (!btn) return;
    demoMode = btn.getAttribute('data-demo');
    renderDemoSelect();
  });

  $('shopForm').addEventListener('submit', async function (e) {
    e.preventDefault();
    if ($('fRingFirst').checked && !$('fPhone').value.trim()) {
      toast('Add the shop phone that should ring first, or uncheck Ring the shop phone first.');
      return;
    }
    var addonIds = [];
    document.querySelectorAll('#fAddons input[type="checkbox"]:checked').forEach(function (c) { addonIds.push(c.value); });
    var body = {
      name: $('fName').value.trim(),
      ownerName: $('fOwner').value.trim(),
      email: $('fEmail').value.trim(),
      address: $('fAddress').value.trim(),
      city: $('fCity').value.trim(),
      phone: $('fPhone').value.trim(),
      existingNumber: $('fExistingNumber').value.trim(),
      alertNumber: $('fAlert').value.trim(),
      hours: $('fHours').value.trim(),
      services: $('fServices').value.trim(),
      notes: $('fNotes').value.trim(),
      textBack: $('fTextBack').value.trim(),
      voiceGreeting: $('fVoiceGreeting').value.trim(),
      voicePickup: $('fVoicePickup').checked,
      ringFirst: $('fRingFirst').checked,
      addons: addonIds,
      emergency: $('fEmergency').value.trim(),
      greeting: $('fGreeting').value.trim(),
      color: $('fColor').value,
      setupFee: $('fSetupFee').value,
      monthlyFee: $('fMonthlyFee').value,
      billingStart: $('fBillingStart').value,
    };
    try {
      if (editingShopId) {
        await api('/api/shops/' + encodeURIComponent(editingShopId), { method: 'PUT', body: body });
      } else {
        await api('/api/shops', { method: 'POST', body: body });
      }
      toast('Shop saved');
      resetShopForm();
      fetchState();
    } catch (err) {
      if (err.message !== 'locked') toast(err.message);
    }
  });

  $('shopCancel').addEventListener('click', resetShopForm);

  // ---------------------------------------------------------- keep number events

  function flashKeepSaved() {
    var el = $('keepSaved');
    if (!el) return;
    el.textContent = 'Saved';
    clearTimeout(el._timer);
    el._timer = setTimeout(function () { var cur = $('keepSaved'); if (cur) cur.textContent = ''; }, 1800);
  }

  async function saveKeepField(body) {
    var s = keepShop();
    if (!s) return;
    try {
      await api('/api/shops/' + encodeURIComponent(s.id) + '/keep', { method: 'PATCH', body: body });
      flashKeepSaved();
    } catch (err) { if (err.message !== 'locked') toast(err.message); }
  }

  // Save any typed field before a paper upload re-draws the modal.
  async function flushKeepFields() {
    var s = keepShop();
    if (!s) return;
    var body = {};
    if ($('keepCarrier') && $('keepCarrier').value !== (s.keepCarrier || '')) body.keepCarrier = $('keepCarrier').value;
    if ($('keepAddress') && $('keepAddress').value.trim() !== (s.keepServiceAddress || '')) body.keepServiceAddress = $('keepAddress').value.trim();
    if ($('keepAccountName') && $('keepAccountName').value.trim() !== (s.keepAccountName || '')) body.keepAccountName = $('keepAccountName').value.trim();
    if ($('keepAccountNum') && $('keepAccountNum').value.trim() !== (s.keepAccountNumber || '')) body.keepAccountNumber = $('keepAccountNum').value.trim();
    if ($('keepNumber')) {
      var nv = $('keepNumber').value.trim();
      if (validNanp(nv) && nv !== (s.existingNumber || '') && !sameNumber(nv, s.existingNumber || '')) body.existingNumber = nv;
    }
    if (!Object.keys(body).length) return;
    try {
      await api('/api/shops/' + encodeURIComponent(s.id) + '/keep', { method: 'PATCH', body: body });
      Object.assign(s, body);
    } catch (err) { if (err.message !== 'locked') toast(err.message); }
  }

  async function runPortCheck(s, btn) {
    if (!s) return;
    var oldText = btn ? btn.textContent : '';
    if (btn) { btn.disabled = true; btn.textContent = 'Checking...'; }
    try {
      var chk = await api('/api/shops/' + encodeURIComponent(s.id) + '/keep/check', { method: 'POST', body: {} });
      toast(chk.check.portable ? (chk.check.manual ? 'This number can move: Twilio does it by hand' : 'This number can move to LeadCatcher') : 'Twilio says this number cannot move');
      await fetchState();
    } catch (err) {
      if (btn) { btn.disabled = false; btn.textContent = oldText; }
      if (err.message !== 'locked') toast(err.message);
    }
  }

  function readAsDataUrl(file) {
    return new Promise(function (resolve, reject) {
      var fr = new FileReader();
      fr.onload = function () { resolve(String(fr.result || '')); };
      fr.onerror = function () { reject(new Error('Could not read the file. Try again.')); };
      fr.readAsDataURL(file);
    });
  }

  // Shrink a large photo in the browser so it fits the upload limit.
  function shrinkImage(file) {
    return readAsDataUrl(file).then(function (url) {
      return new Promise(function (resolve, reject) {
        var img = new Image();
        img.onload = function () {
          var tries = [[2200, 0.82], [1800, 0.7], [1500, 0.6], [1200, 0.5]];
          for (var i = 0; i < tries.length; i++) {
            var max = tries[i][0];
            var scale = Math.min(1, max / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
            var w = Math.max(1, Math.round((img.naturalWidth || 1) * scale));
            var h = Math.max(1, Math.round((img.naturalHeight || 1) * scale));
            var canvas = document.createElement('canvas');
            canvas.width = w;
            canvas.height = h;
            var ctx = canvas.getContext('2d');
            if (!ctx) continue;
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(0, 0, w, h);
            ctx.drawImage(img, 0, 0, w, h);
            var out = canvas.toDataURL('image/jpeg', tries[i][1]);
            if (out && out.indexOf('data:image/jpeg') === 0 && Math.floor((out.length - out.indexOf(',') - 1) * 0.75) <= KEEP_DOC_MAX) {
              resolve({ name: String(file.name || 'paper').replace(/\.[a-zA-Z0-9]+$/, '') + '.jpg', data: out });
              return;
            }
          }
          reject(new Error('The file is too large. Use a file under 5 MB.'));
        };
        img.onerror = function () { reject(new Error('Could not read this photo. Save it as JPG or PDF and try again.')); };
        img.src = url;
      });
    });
  }

  function prepareKeepUpload(file) {
    var name = String(file.name || 'paper');
    var type = String(file.type || '');
    if (!file.size) return Promise.reject(new Error('The file is empty.'));
    var okType = ['application/pdf', 'image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif'].indexOf(type) >= 0 || /\.(pdf|jpe?g|png|webp|heic|heif)$/i.test(name);
    if (!okType) return Promise.reject(new Error('Use a PDF or a photo of the paper (JPG, PNG, WEBP, HEIC).'));
    if (file.size > KEEP_DOC_MAX) {
      if (type.indexOf('image/') === 0 || /\.(jpe?g|png|webp|heic|heif)$/i.test(name)) return shrinkImage(file);
      return Promise.reject(new Error('The file is too large. Use a file under 5 MB.'));
    }
    return readAsDataUrl(file).then(function (url) { return { name: name, data: url }; });
  }

  async function uploadKeepDoc(kind, file) {
    var s = keepShop();
    if (!s || !file) return;
    var box = document.querySelector('#keepModal [data-keep-drop="' + kind + '"]');
    if (box) { box.classList.add('busy'); var drop = box.querySelector('.keep-doc-drop'); if (drop) drop.textContent = 'Saving...'; }
    await flushKeepFields();
    prepareKeepUpload(file).then(function (out) {
      return api('/api/shops/' + encodeURIComponent(s.id) + '/keep/doc/' + kind, { method: 'PUT', body: { name: out.name, data: out.data } });
    }).then(function () {
      toast(kind === 'bill' ? 'Phone bill saved' : 'Signed LOA saved');
      return fetchState();
    }).catch(function (err) {
      if (err.message !== 'locked') toast(err.message);
      if (box) { box.classList.remove('busy'); var d = box.querySelector('.keep-doc-drop'); if (d) d.textContent = 'Drop a file here, or click'; }
    });
  }

  async function downloadKeepDoc(kind) {
    var s = keepShop();
    if (!s) return;
    try {
      var doc = await api('/api/shops/' + encodeURIComponent(s.id) + '/keep/doc/' + kind);
      var bin = atob(doc.data || '');
      var bytes = new Uint8Array(bin.length);
      for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      var blob = new Blob([bytes], { type: doc.type || 'application/octet-stream' });
      var url = URL.createObjectURL(blob);
      var a = document.createElement('a');
      a.href = url;
      a.download = doc.name || (kind === 'bill' ? 'phone-bill' : 'signed-loa');
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
    } catch (err) { if (err.message !== 'locked') toast(err.message); }
  }

  function pickKeepFile(kind) {
    keepDocPickKind = kind;
    var picker = $('keepFileInput');
    if (picker) { picker.value = ''; picker.click(); }
  }

  $('keepModal').addEventListener('click', async function (e) {
    if (e.target.closest('[data-close-keep]')) { closeKeep(); return; }
    var s = keepShop();
    if (!s) return;
    var shopPath = '/api/shops/' + encodeURIComponent(s.id) + '/keep';

    // Click a paper box to choose a file.
    var dropBox = e.target.closest('[data-keep-drop]');
    if (dropBox && !e.target.closest('button') && !e.target.closest('a')) {
      pickKeepFile(dropBox.getAttribute('data-keep-drop'));
      return;
    }

    var btn = e.target.closest('button');
    if (!btn) return;

    if (btn.hasAttribute('data-keep-plan')) {
      var plan = btn.getAttribute('data-keep-plan');
      var numVal = $('keepNumber') ? $('keepNumber').value.trim() : '';
      applyKeepPlan(plan, numVal, btn);
      return;
    }
    if (btn.hasAttribute('data-keep-doc-download')) {
      downloadKeepDoc(btn.getAttribute('data-keep-doc-download'));
      return;
    }
    if (btn.hasAttribute('data-keep-doc-remove')) {
      var rk = btn.getAttribute('data-keep-doc-remove');
      if (!confirm('Remove the ' + (rk === 'bill' ? 'phone bill' : 'signed LOA') + ' from this shop?')) return;
      btn.disabled = true;
      try {
        await api('/api/shops/' + encodeURIComponent(s.id) + '/keep/doc/' + rk, { method: 'DELETE' });
        toast('File removed');
        await fetchState();
      } catch (err) { btn.disabled = false; if (err.message !== 'locked') toast(err.message); }
      return;
    }
    if (btn.hasAttribute('data-keep-copy-steps')) {
      if (!s.keepCarrier) { toast('Choose the phone company first.'); return; }
      copyText(forwardCopyText(s, s.keepPlan)).then(function () { toast('Steps copied: paste them in a text or email to the shop owner'); }).catch(function () { toast('Copy failed'); });
      return;
    }
    if (btn.hasAttribute('data-keep-copy-port')) {
      copyText(portCopyText(s)).then(function () { toast('Port details copied: paste them in the Twilio form'); }).catch(function () { toast('Copy failed'); });
      return;
    }
    if (btn.hasAttribute('data-keep-check')) {
      runPortCheck(s, btn);
      return;
    }
    if (btn.hasAttribute('data-keep-port-stage')) {
      var stage = btn.getAttribute('data-keep-port-stage');
      if (stage === 'rejected' && !confirm('Mark this transfer as rejected by the old carrier?')) return;
      btn.disabled = true;
      try {
        await api(shopPath, { method: 'PATCH', body: { portStage: stage } });
        attachNote = null;
        toast(stage === 'submitted' ? 'Marked as sent to Twilio' : 'Marked as rejected: fix the papers and send it again');
        await fetchState();
      } catch (err) { btn.disabled = false; if (err.message !== 'locked') toast(err.message); }
      return;
    }
    if (btn.hasAttribute('data-keep-attach')) {
      if (!confirm('Connect ' + s.existingNumber + ' to ' + s.name + '?\n\nTwilio must have finished the move. The app will point this number\'s calls and texts to LeadCatcher.')) return;
      var oldAttach = btn.textContent;
      btn.disabled = true;
      btn.textContent = 'Connecting...';
      try {
        var att = await api('/api/shops/' + encodeURIComponent(s.id) + '/number/attach', { method: 'POST', body: {} });
        attachNote = att.replacedNumber ? { shopId: s.id, replaced: att.replacedNumber } : null;
        toast('Number connected: ' + att.number);
        await fetchState();
      } catch (err) { btn.disabled = false; btn.textContent = oldAttach; if (err.message !== 'locked') toast(err.message); }
      return;
    }
    if (btn.hasAttribute('data-keep-getnumber')) {
      getShopNumber(s.id, btn);
      return;
    }
    if (btn.hasAttribute('data-keep-forward')) {
      var on = btn.getAttribute('data-keep-forward') === 'on';
      if (on && !confirm('Turn on call forwarding for ' + s.name + '?\n\nCheck that you turned on forwarding on the shop\'s phone to the LeadCatcher number first.')) return;
      btn.disabled = true;
      try {
        await api(shopPath, { method: 'PATCH', body: { forwardOn: on } });
        toast(on ? 'Forwarding marked as on' : 'Forwarding marked as off');
        await fetchState();
      } catch (err) { btn.disabled = false; if (err.message !== 'locked') toast(err.message); }
      return;
    }
    if (btn.hasAttribute('data-keep-ringfirst')) {
      var rf = btn.getAttribute('data-keep-ringfirst') === 'on';
      btn.disabled = true;
      try {
        await api(shopPath, { method: 'PATCH', body: { ringFirst: rf } });
        toast(rf ? 'Ring first is on' : 'Ring first is off');
        await fetchState();
      } catch (err) { btn.disabled = false; if (err.message !== 'locked') toast(err.message); }
      return;
    }
  });

  $('keepModal').addEventListener('change', async function (e) {
    var t = e.target;
    if (!t) return;
    var s = keepShop();
    if (!s) return;
    if (t.id === 'keepNumber') {
      var v = t.value.trim();
      if (v && !validNanp(v)) { toast('Enter the full phone number with the area code.'); return; }
      if (!v || v === (s.existingNumber || '') || sameNumber(v, s.existingNumber || '')) { refreshKeepChip(); return; }
      try {
        await api('/api/shops/' + encodeURIComponent(s.id) + '/keep', { method: 'PATCH', body: { existingNumber: v } });
        attachNote = null;
        toast('Number saved');
        await fetchState();
      } catch (err) { if (err.message !== 'locked') toast(err.message); }
      return;
    }
    if (t.id === 'keepCarrier') {
      s.keepCarrier = t.value;
      if (s.keepPlan === 'forward_all' || s.keepPlan === 'forward_missed') {
        var box = $('keepFwdSteps');
        if (box) box.innerHTML = forwardStepsHtml(s, s.keepPlan, t.value);
      }
      saveKeepField({ keepCarrier: t.value });
      return;
    }
    if (t.id === 'keepAddress') { s.keepServiceAddress = t.value.trim(); saveKeepField({ keepServiceAddress: t.value.trim() }); return; }
    if (t.id === 'keepAccountName') { s.keepAccountName = t.value.trim(); saveKeepField({ keepAccountName: t.value.trim() }); return; }
    if (t.id === 'keepAccountNum') { s.keepAccountNumber = t.value.trim(); saveKeepField({ keepAccountNumber: t.value.trim() }); return; }
  });

  // Click a paper box with the keyboard.
  $('keepModal').addEventListener('keydown', function (e) {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    var box = e.target.closest && e.target.closest('[data-keep-drop]');
    if (!box || e.target.closest('button') || e.target.closest('a')) return;
    e.preventDefault();
    pickKeepFile(box.getAttribute('data-keep-drop'));
  });

  $('keepFileInput').addEventListener('change', function () {
    var f = this.files && this.files[0];
    var kind = keepDocPickKind;
    keepDocPickKind = null;
    this.value = '';
    if (f && kind) uploadKeepDoc(kind, f);
  });

  // Typing the number updates the drag chip at once.
  $('keepModal').addEventListener('input', function (e) {
    if (e.target && e.target.id === 'keepNumber') refreshKeepChip();
  });

  // Drag the number chip onto one of the three ways.
  function endKeepDrag() {
    keepDragging = false;
    keepDraggingText = false;
    var chip = document.querySelector('#keepModal [data-keep-drag]');
    if (chip) chip.classList.remove('dragging');
    var opts = $('keepOptions');
    if (opts) opts.classList.remove('dragging');
    document.querySelectorAll('#keepModal .drop-hover').forEach(function (x) { x.classList.remove('drop-hover'); });
  }
  $('keepModal').addEventListener('dragstart', function (e) {
    var chip = e.target.closest && e.target.closest('[data-keep-drag]');
    if (!chip || chip.classList.contains('off')) { e.preventDefault(); return; }
    var v = $('keepNumber') ? $('keepNumber').value.trim() : '';
    if (!validNanp(v)) { e.preventDefault(); return; }
    keepDragging = true;
    keepDraggingText = true;
    try {
      e.dataTransfer.effectAllowed = 'copy';
      e.dataTransfer.setData('text/plain', v);
    } catch (err) {}
    chip.classList.add('dragging');
    var opts = $('keepOptions');
    if (opts) opts.classList.add('dragging');
  });
  $('keepModal').addEventListener('dragend', function () {
    endKeepDrag();
  });
  $('keepModal').addEventListener('dragover', function (e) {
    var opt = e.target.closest && e.target.closest('[data-keep-plan]');
    if (opt && keepDraggingText) {
      e.preventDefault();
      try { e.dataTransfer.dropEffect = 'copy'; } catch (err) {}
      document.querySelectorAll('#keepModal .keep-option.drop-hover').forEach(function (x) { if (x !== opt) x.classList.remove('drop-hover'); });
      opt.classList.add('drop-hover');
      return;
    }
    var box = e.target.closest && e.target.closest('[data-keep-drop]');
    if (box && !keepDraggingText) {
      e.preventDefault();
      try { e.dataTransfer.dropEffect = 'copy'; } catch (err) {}
      box.classList.add('drop-hover');
    }
  });
  $('keepModal').addEventListener('dragleave', function (e) {
    var box = e.target.closest && e.target.closest('[data-keep-drop]');
    if (box && !(e.relatedTarget && box.contains(e.relatedTarget))) box.classList.remove('drop-hover');
    var opt = e.target.closest && e.target.closest('[data-keep-plan]');
    if (opt && !(e.relatedTarget && opt.contains(e.relatedTarget))) opt.classList.remove('drop-hover');
  });
  $('keepModal').addEventListener('drop', function (e) {
    var opt = e.target.closest && e.target.closest('[data-keep-plan]');
    if (opt && keepDraggingText) {
      e.preventDefault();
      var num = '';
      try { num = e.dataTransfer.getData('text/plain') || ''; } catch (err) {}
      var plan = opt.getAttribute('data-keep-plan');
      var typed = $('keepNumber') ? $('keepNumber').value.trim() : '';
      endKeepDrag();
      applyKeepPlan(plan, validNanp(num) ? num : typed, null);
      return;
    }
    var box = e.target.closest && e.target.closest('[data-keep-drop]');
    if (box) {
      e.preventDefault();
      box.classList.remove('drop-hover');
      var files = e.dataTransfer && e.dataTransfer.files;
      if (files && files.length) uploadKeepDoc(box.getAttribute('data-keep-drop'), files[0]);
    }
  });

  async function getShopNumber(id, btn) {
    var shop = state.shops.find(function (s) { return s.id === id; });
    if (!shop) return;
    if (!confirm('Buy a LeadCatcher phone number for ' + shop.name + '?\n\nTwilio bills your account about $1-2 a month for the number, plus small fees for calls and texts. The program sets it up for the shop automatically. The shop does nothing.')) return;
    var oldText = btn.textContent;
    btn.disabled = true;
    btn.textContent = 'Getting number...';
    try {
      var res = await api('/api/shops/' + encodeURIComponent(id) + '/number', { method: 'POST', body: {} });
      toast('LeadCatcher number ready: ' + res.number);
      fetchState();
    } catch (err) {
      if (err.message !== 'locked') toast(err.message);
      btn.disabled = false;
      btn.textContent = oldText;
    }
  }

  $('installList').addEventListener('click', function (e) {
    var btn = e.target.closest('button[data-action="number"]');
    if (btn) getShopNumber(btn.getAttribute('data-id'), btn);
  });

  $('shopList').addEventListener('click', async function (e) {
    var btn = e.target.closest('button[data-action]');
    if (!btn) return;
    var id = btn.getAttribute('data-id');
    var action = btn.getAttribute('data-action');
    if (action === 'number') {
      getShopNumber(id, btn);
    } else if (action === 'copynumber') {
      var sh = state.shops.find(function (x) { return x.id === id; });
      if (sh && sh.twilioNumber) copyText(sh.twilioNumber).then(function () { toast('Number copied'); }).catch(function () { toast('Copy failed'); });
    } else if (action === 'demo') {
      demoShopId = id;
      var chosen = state.shops.find(function (s) { return s.id === id; });
      demoMode = chosen && chosen.webchatAddon ? 'chat' : 'phone';
      switchTab('demo');
    } else if (action === 'keep') {
      openKeep(id);
    } else if (action === 'edit') {
      editShop(id);
    } else if (action === 'copy') {
      copyText(snippetFor(id)).then(function () { toast('Chat code copied'); }).catch(function () { toast('Copy failed'); });
    } else if (action === 'delete') {
      if (!confirm('Delete this shop and all of its leads?')) return;
      try {
        await api('/api/shops/' + encodeURIComponent(id), { method: 'DELETE' });
        toast('Shop deleted');
        resetShopForm();
        fetchState();
      } catch (err) {
        if (err.message !== 'locked') toast(err.message);
      }
    }
  });

  document.addEventListener('click', function (e) {
    if (e.target.closest('[data-close-drawer]')) closeDrawer();
    var btn = e.target.closest('[data-copy]');
    if (btn && !btn.closest('#shopList')) {
      copyText(btn.getAttribute('data-copy')).then(function () { toast('Copied'); }).catch(function () { toast('Copy failed'); });
    }
  });

  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') { closeDrawer(); closeKeep(); }
  });

  $('dSave').addEventListener('click', async function () {
    if (!drawerLeadId) return;
    try {
      await api('/api/leads/' + encodeURIComponent(drawerLeadId), { method: 'PATCH', body: { status: $('dStatus').value } });
      toast('Status saved');
      closeDrawer();
      fetchState();
    } catch (err) {
      if (err.message !== 'locked') toast(err.message);
    }
  });

  $('dDelete').addEventListener('click', async function () {
    if (!drawerLeadId) return;
    if (!confirm('Delete this lead and its conversation?')) return;
    try {
      await api('/api/leads/' + encodeURIComponent(drawerLeadId), { method: 'DELETE' });
      toast('Lead deleted');
      closeDrawer();
      fetchState();
    } catch (err) {
      if (err.message !== 'locked') toast(err.message);
    }
  });

  $('lockForm').addEventListener('submit', function (e) {
    e.preventDefault();
    try { localStorage.setItem('lc_dash_key', $('lockKey').value); } catch (err) {}
    $('lockKey').value = '';
    fetchState();
  });

  // ---------------------------------------------------------- start

  resetShopForm();
  fetchState();
  setInterval(function () {
    if (currentTab === 'leads' && !document.hidden) fetchState();
  }, 10000);
})();
