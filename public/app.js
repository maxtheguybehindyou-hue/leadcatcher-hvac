(function () {
  'use strict';

  var $ = function (id) { return document.getElementById(id); };
  var state = { shops: [], leads: [], stats: {}, config: {} };
  var currentTab = 'leads';
  var editingShopId = null;
  var drawerLeadId = null;
  var filterShop = 'all';
  var demoShopId = 'demo-shop';
  var demoMode = 'phone';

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

  function resetShopForm() {
    editingShopId = null;
    $('shopId').value = '';
    $('shopFormTitle').textContent = 'Add a shop';
    $('shopCancel').hidden = true;
    ['fName', 'fCity', 'fPhone', 'fAlert', 'fTwilio', 'fHours', 'fServices'].forEach(function (id) { $(id).value = ''; });
    $('fTextBack').value = TPL_TEXTBACK;
    $('fVoiceGreeting').value = TPL_VOICE_GREETING;
    $('fVoicePickup').checked = true;
    $('fWebchat').checked = false;
    $('fPhoneBridge').checked = false;
    $('fEmergency').value = TPL_EMERGENCY;
    $('fGreeting').value = TPL_GREETING;
    $('fColor').value = '#0b5cab';
  }

  function editShop(id) {
    var s = state.shops.find(function (x) { return x.id === id; });
    if (!s) return;
    editingShopId = s.id;
    $('shopFormTitle').textContent = 'Edit shop';
    $('shopCancel').hidden = false;
    $('fName').value = s.name || '';
    $('fCity').value = s.city || '';
    $('fPhone').value = s.phone || '';
    $('fAlert').value = s.alertNumber || '';
    $('fTwilio').value = s.twilioNumber || '';
    $('fHours').value = s.hours || '';
    $('fServices').value = s.services || '';
    $('fTextBack').value = s.textBack || TPL_TEXTBACK;
    $('fVoiceGreeting').value = s.voiceGreeting || TPL_VOICE_GREETING;
    $('fVoicePickup').checked = s.voicePickup !== false;
    $('fWebchat').checked = s.webchatAddon === true;
    $('fPhoneBridge').checked = s.phoneBridge === true;
    $('fEmergency').value = s.emergency || TPL_EMERGENCY;
    $('fGreeting').value = s.greeting || TPL_GREETING;
    $('fColor').value = /^#[0-9a-fA-F]{6}$/.test(s.color || '') ? s.color : '#0b5cab';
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
      return '<div class="shop-card">' +
        '<h3>' + esc(s.name) + (s.demo ? ' <span class="badge">Demo</span>' : '') + '</h3>' +
        '<div class="shop-meta">' +
          esc([s.city, s.hours].filter(Boolean).join(' · ') || 'No hours set') + '<br>' +
          'Shop phone: ' + esc(s.phone || 'not set') + '<br>' +
          'Twilio: ' + esc(s.twilioNumber || 'not set') + ' · Alerts: ' + esc(s.alertNumber || (s.phoneBridge ? 'phone notification' : 'dashboard only')) + '<br>' +
          'AI voice pickup: ' + (s.voicePickup !== false ? 'On' : 'Off') + ' · Website chat add-on: ' + (s.webchatAddon ? 'On' : 'Off') + ' · Phone Bridge: ' + (s.phoneBridge ? 'On' : 'Off') +
        '</div>' +
        '<div class="shop-actions">' +
          '<button class="btn small" type="button" data-action="demo" data-id="' + esc(s.id) + '">' + (s.webchatAddon ? 'Show chat demo' : 'Show phone demo') + '</button>' +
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
    var bridgeCount = state.shops.filter(function (s) { return s.phoneBridge; }).length;
    var bridgePaired = state.shops.filter(function (s) { return s.phoneBridge && s.bridgeLastSeen && Date.now() - Date.parse(s.bridgeLastSeen) < 15 * 60 * 1000; });
    var statuses = [
      { label: 'AI replies', ok: !!c.ai, on: 'Connected (phone, text, and chat)', off: 'Guided questions only (still collects leads)' },
      { label: 'AI answer wait limit', ok: true, on: '15 seconds on chat and text, ' + (c.voiceAiTimeoutSec || 8) + ' seconds on calls, then guided questions', off: '' },
      { label: 'Slow AI replies', ok: fallbacks === 0, on: fallbackText, off: fallbackText },
      { label: 'Phone Bridge app (free text back)', ok: bridgePaired.length > 0, on: 'Connected (' + bridgePaired.length + ' phone' + (bridgePaired.length === 1 ? '' : 's') + ' checked in)', off: bridgeCount ? 'Waiting for the shop phone (open the app)' : 'Off for all shops' },
      { label: 'AI voice pickup (Twilio, optional)', ok: !!c.twilio, on: 'Connected', off: 'Not connected (optional paid upgrade)' },
      { label: 'AI voice pickup mode', ok: voiceCount > 0, on: 'On for ' + voiceCount + ' shop' + (voiceCount === 1 ? '' : 's') + (c.twilio ? '' : ' (needs Twilio)'), off: 'Off for all shops' },
      { label: 'Website chat add-on', ok: addonCount > 0, on: 'On for ' + addonCount + ' shop' + (addonCount === 1 ? '' : 's'), off: 'Off (add-on)' },
      { label: 'Dashboard passcode', ok: !!c.dashboardLock, on: 'On', off: 'Off (fine for local demo)' },
    ];
    $('statusGrid').innerHTML = statuses.map(function (s) {
      return '<div class="status-card"><div class="muted small">' + esc(s.label) + '</div><div class="val ' + (s.ok ? 'ok' : 'off') + '">' + esc(s.ok ? s.on : s.off) + '</div></div>';
    }).join('');

    var base = baseOrigin();
    $('installList').innerHTML = state.shops.map(function (s) {
      var enc = encodeURIComponent(s.id);
      var voice = base + '/t/' + enc + '/voice';
      var sms = base + '/t/' + enc + '/sms';
      function copyRow(label, sub, value) {
        return '<div class="install-row"><div class="install-label">' + esc(label) + ' <span class="muted small">' + esc(sub) + '</span></div>' +
          '<div class="copy-row"><code>' + esc(value) + '</code><button class="btn ghost small" type="button" data-copy="' + esc(value) + '">Copy</button></div></div>';
      }
      var bridgeBlock = s.phoneBridge
        ? copyRow('Shop ID', 'Enter this in the LeadCatcher Phone app.', s.id) +
          copyRow('Bridge key', 'Enter this in the app. Keep it private.', s.bridgeKey || '') +
          '<div class="install-row"><div class="install-label">Phone Bridge app (free) <span class="muted small">Install on the shop\'s Android phone.</span></div>' +
          '<div class="row"><a class="btn small" href="' + esc(base + '/download/LeadCatcher-Phone.apk') + '">Download Phone Bridge app</a>' +
          '<span class="muted small">' + (s.bridgeLastSeen ? 'Last check-in: ' + esc(new Date(s.bridgeLastSeen).toLocaleString()) : 'Not paired yet. Open the app on the shop phone.') + '</span></div></div>' +
          '<p class="muted small">The free app watches for missed calls and sends text back, AI replies, and lead alerts from the shop phone\'s own SIM. Use a phone with a normal SMS plan. Leave Owner alert phone empty to get alerts as notifications on the shop phone.</p>'
        : '<div class="install-row"><div class="install-label">Off for this shop</div><p class="muted small">Turn on "Phone Bridge app (free)" in Shops to get the Shop ID, Bridge key, and app download.</p></div>';
      var voiceMode = s.voicePickup !== false
        ? 'AI voice pickup answers missed calls. The caller also gets a text back.'
        : 'Text back only. The caller gets a text and no AI voice answer.';
      var addonBlock = s.webchatAddon
        ? copyRow('Chat snippet', 'Paste before the closing body tag on every page of the shop website.', snippetFor(s.id))
        : '<div class="install-row"><div class="install-label">Off for this shop</div><p class="muted small">Turn on "Website chat add-on" in Shops to get the chat snippet.</p></div>';
      return '<div class="panel install-card">' +
        '<h3>' + esc(s.name) + '</h3>' +
        '<h4>Phone Bridge app (free text back)</h4>' +
        bridgeBlock +
        '<h4>AI voice pickup (Twilio, optional paid upgrade)</h4>' +
        copyRow('Voice webhook', 'Set this on the Twilio phone number.', voice) +
        copyRow('SMS webhook', 'Set this on the Twilio phone number.', sms) +
        '<p class="muted small">Forward the shop\'s missed or busy calls to the Twilio number. ' + voiceMode + ' The shop sees the customer number as the caller ID.</p>' +
        '<h4>Website chat add-on</h4>' +
        addonBlock +
        '</div>';
    }).join('');
  }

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
    var body = {
      name: $('fName').value.trim(),
      city: $('fCity').value.trim(),
      phone: $('fPhone').value.trim(),
      alertNumber: $('fAlert').value.trim(),
      twilioNumber: $('fTwilio').value.trim(),
      hours: $('fHours').value.trim(),
      services: $('fServices').value.trim(),
      textBack: $('fTextBack').value.trim(),
      voiceGreeting: $('fVoiceGreeting').value.trim(),
      voicePickup: $('fVoicePickup').checked,
      webchatAddon: $('fWebchat').checked,
      phoneBridge: $('fPhoneBridge').checked,
      emergency: $('fEmergency').value.trim(),
      greeting: $('fGreeting').value.trim(),
      color: $('fColor').value,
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

  $('shopList').addEventListener('click', async function (e) {
    var btn = e.target.closest('button[data-action]');
    if (!btn) return;
    var id = btn.getAttribute('data-id');
    var action = btn.getAttribute('data-action');
    if (action === 'demo') {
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
