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
  var PROSPECT_STATUSES = ['Not called', 'No answer', 'Callback', 'Demo booked', 'Emailed', 'YES', 'No', 'Do not call'];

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
    renderBilling();
    renderAddons();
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
    ['fName', 'fOwner', 'fEmail', 'fAddress', 'fCity', 'fPhone', 'fAlert', 'fHours', 'fServices', 'fNotes'].forEach(function (id) { $(id).value = ''; });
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

  function renderShopList() {
    var box = $('shopList');
    if (!state.shops.length) {
      box.innerHTML = '<p class="muted">No shops yet. Add one on the left.</p>';
      return;
    }
    box.innerHTML = state.shops.map(function (s) {
      var canBuy = !!(state.config && state.config.twilio);
      var numberBlock = s.twilioNumber
        ? '<div class="shop-number"><span class="muted small">LeadCatcher number</span><strong>' + esc(s.twilioNumber) + '</strong><span class="muted small">' + (s.ringFirst !== false ? 'Rings ' + esc(s.phone || 'the shop phone') + ' first, then AI + text back' : 'Answers calls with AI + text back') + '</span></div>'
        : '<div class="shop-number none"><span class="muted small">LeadCatcher number</span><strong>Not set</strong></div>';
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
        '<div class="shop-actions">' +
          (s.twilioNumber
            ? '<button class="btn ghost small" type="button" data-action="copynumber" data-id="' + esc(s.id) + '">Copy number</button>'
            : '<button class="btn small" type="button" data-action="number" data-id="' + esc(s.id) + '"' + (canBuy ? '' : ' disabled title="Connect Twilio first: add TWILIO_ACCOUNT_SID and TWILIO_AUTH_TOKEN on Render."') + '>Get LeadCatcher number</button>') +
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
          '<p class="muted small">The shop uses this number as its phone line. The shop does nothing: no app, no signup, no settings. To keep the shop\'s old public number, port it to Twilio from your account, or forward its missed and busy calls to this number.</p>';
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

  function currentProspect() {
    return (state.prospects || []).find(function (p) { return p.id === selectedProspectId; });
  }

  function renderProspects() {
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
      var stCls = status === 'YES' ? 'ok' : status === 'Do not call' || status === 'No' ? 'danger' : (status === 'Callback' || status === 'Demo booked' || status === 'Emailed') ? 'info' : '';
      return '<div class="prospect-row' + (p.id === selectedProspectId ? ' active' : '') + '" data-prospect="' + esc(p.id) + '">' +
        '<span class="rank' + (i < 3 ? ' top' : '') + '">' + (i + 1) + '</span>' +
        '<span class="who">' +
          '<span class="strong">' + esc(p.company) + '</span>' +
          '<span class="muted small">' + esc([p.contact, p.phone].filter(Boolean).join(' · ') || 'No contact yet') + '</span>' +
        '</span>' +
        '<span class="score">' + esc(p.score) + '<small>fit score</small></span>' +
        (status !== 'Not called' ? '<span class="badge ' + stCls + '">' + esc(status) + '</span>' : '') +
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
      '<div class="row"><span class="badge info">Rank ' + rank + ' of ' + ranked.length + '</span><span class="badge">Fit score ' + esc(p.score) + '</span><span class="badge">Priority ' + esc(p.priority) + '</span></div>' +
      '<h3>' + esc(p.company) + '</h3>' +
      '<p class="muted small">' + (p.contact ? 'Contact: ' + esc(p.contact) + ' · ' : '') + (tel ? '<a class="tel-link" href="' + esc(tel) + '">' + esc(p.phone) + '</a>' : 'No phone') + (p.website ? ' · <a class="tel-link" href="' + esc(p.website) + '" target="_blank" rel="noopener">Website</a>' : '') + '</p>' +
      '<div class="detail-grid">' +
        '<label class="span-2">Company<input id="prCompany" maxlength="120" value="' + esc(p.company) + '"></label>' +
        '<label>Owner or contact name<input id="prContact" maxlength="80" value="' + esc(p.contact || '') + '"></label>' +
        '<label>Phone<input id="prPhone" maxlength="40" value="' + esc(p.phone || '') + '"></label>' +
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
      '<p class="muted small">The script changes with this lead\'s name, city, priority, and fit note. Put your name in "Your name for scripts" at the top.</p>';
  }

  $('salesName').addEventListener('input', function () {
    salesName = $('salesName').value.trim();
    try { localStorage.setItem('lc_sales_name', salesName); } catch (e) {}
    var p = currentProspect();
    var box = $('prScript');
    if (p && box) box.textContent = scriptFor(p);
  });

  $('prospectList').addEventListener('click', function (e) {
    var row = e.target.closest('[data-prospect]');
    if (!row) return;
    selectedProspectId = row.getAttribute('data-prospect');
    renderProspects();
  });

  $('prospectDetail').addEventListener('click', async function (e) {
    var p = currentProspect();
    if (!p) return;
    if (e.target.closest('#prCopyScript')) {
      copyText(scriptFor(p)).then(function () { toast('Script copied'); }).catch(function () { toast('Copy failed'); });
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
    if (name === 'leads') fetchState();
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
    if (e.key === 'Escape') closeDrawer();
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
