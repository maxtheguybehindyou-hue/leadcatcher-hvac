(function () {
  'use strict';

  var $ = function (id) { return document.getElementById(id); };
  var state = { shops: [], leads: [], stats: {}, config: {} };
  var currentTab = 'status';
  var sheetLeadId = null;
  var testSession = 'dash-test-' + Date.now();
  var testBusy = false;
  var testChannel = 'sms';

  var QUICK = {
    sms: ['My furnace stopped working', 'I smell gas', 'Mike', '123 Main St', "Yes, it's urgent"],
    voice: ['My furnace stopped working', 'I smell gas', 'Mike', '123 Main St'],
    webchat: ['My furnace stopped working', 'I smell gas', 'Mike', '250-555-0199', '123 Main St', "Yes, it's urgent"],
  };
  var CHANNEL_NOTE = {
    sms: 'Text message mode uses the same assistant as phone texts. The caller number is known, so it does not ask for a phone. Real calls and texts go through each shop\'s LeadCatcher number (Twilio, Status tab).',
    voice: 'AI voice pickup mode uses the same assistant as phone calls. Type what the caller says out loud. To hear the voice, open the Demo tab. On a real call the assistant speaks the reply. The caller number is known from caller ID, so it does not ask for a phone.',
    webchat: 'Website chat add-on asks for the problem, name, phone, and address. It only runs for shops with the add-on turned on.',
  };

  var SCRIPTS = [
    {
      title: 'Opener (15 seconds)',
      text: '"Hi, is the owner or manager there? ... Hi [name], this is [Your name] from LeadCatcher. I help HVAC companies stop losing calls. Can I ask you one quick question?"',
    },
    {
      title: 'Ask (30 seconds)',
      text: '"When nobody answers the shop phone after hours or while you are on a job, what happens to that caller?"\n\nListen. Then say:\n"Most shops lose that caller. I set up missed-call text back. The caller gets a text in under a minute. Calls go to the shop phone first. If nobody answers, the AI can also answer the missed call by voice and take the details."',
    },
    {
      title: 'Show (1 minute)',
      text: '"Can I show you for one minute?"\n\n1. Open the Live demo tab and share your screen. Or ask them to open leadcatcher-hvac.onrender.com/phone on their phone.\n2. Pick "Missed-call text back". The caller gets a text. Type: "My furnace stopped working".\n3. Answer as the caller: "Mike" > "123 Main St" > "Yes, it\'s urgent".\n4. "See? The lead is saved with the name, phone, address, problem, and an URGENT flag."\n5. Pick "AI voice pickup". On a real call the assistant answers the missed call and speaks. The lead is saved the same way.\n6. Show Leads in your dashboard. Open the lead. "Here is the full talk. You can set it to Contacted or Booked."\n7. Optional: type "I smell gas". The assistant tells the caller to leave and call 911, and marks the lead URGENT.\n\nIf they cannot look now: "Can I show you in 10 minutes? What time works?"',
    },
    {
      title: 'Price and close (30 seconds)',
      text: '"The phone service is $199 setup for the first three shops. Normal price is $400. After that it is $249 a month. I give your shop a LeadCatcher number, connect it to your phone, and test it with you. Calls ring your phone first. If you miss one, the caller gets a text and the AI can answer by voice. You get 14 days. If you do not like it, I refund the setup fee. Do you want one of the first three spots?"\n\nWebsite chat is an add-on: +$49 a month. Offer it after they say yes to the phone service.\n\nYES: "Great. I need five quick things: shop name, services, hours, business phone, and the best number for owner text alerts. You do not install anything. I will set it up, and we can be live this week."\n\nNOT NOW: "No problem. When should I call back?" Write the day. Send the email the same day.',
    },
    {
      title: 'If they ask',
      text: '"How much?" → $199 setup for the first 3 shops (then $400). $249 a month. Website chat add-on: +$49 a month. 14-day refund.\n\n"Too expensive." → "One extra repair job can cover the month. And you have 14 days to try it."\n\n"Is it a real person or AI?" → "It is AI, with short guided questions if the AI is slow. On a call it sounds like a calm receptionist. It takes the details and hands the lead to you."\n\n"I already have a contact form." → "A form waits for people. A missed call is a person who wanted to hire you now. The text back and the AI voice pickup catch that caller."\n\n"We are too busy already." → "Good. It catches the calls you miss while you are on a job or after hours."\n\n"I don\'t want a robot answering my phone." → "It only answers calls you do not pick up. It takes the problem, name, and address. You call the customer back yourself."\n\n"Will it work with my phone number?" → "Yes. Keep your phone. I give your shop a LeadCatcher number for customers to call. It rings your phone first. If nobody answers, the caller gets a text and the AI can answer by voice. If you want to keep your old public number, I can move it over."\n\n"Do I need a special phone?" → "No. Any phone works: iPhone, Android, or a landline. The shop installs nothing. I set up the LeadCatcher number for you."\n\n"Website chat?" → "Website chat is an add-on. It is +$49 a month. I can add the chat bubble to your site with one line of code."\n\n"When can we start?" → "I add your shop and get your LeadCatcher number. You do nothing. Most shops are ready the same day."\n\n"Can I log in and see my leads?" → "New leads come to me. I send each one to you by email or text, with the name, number, address, and problem." Client logins are not built yet. Do not share your passcode.\n\n"Send me an email." → "Sure, what is the best address?" Send it within 5 minutes. Call back in 2 days.\n\n"Not interested." → "No problem. Thanks for your time." Write "No". If they say "do not call again", write "DO NOT CALL" and never call back.',
    },
    {
      title: 'Follow-up email',
      text: 'Subject: Stop losing missed calls — 2-minute demo\n\nHi [Name],\n\nThanks for the call. Here is the demo: https://leadcatcher-hvac.onrender.com/phone\nPick "Missed-call text back" or "AI voice pickup" and try it.\n\nWhen you miss a call, the caller gets a text in under a minute. The AI can also answer the missed call, take the problem, name, and address, and send the lead to you. Setup is $199 for the first three shops (normal $400), then $249 a month. Website chat add-on: +$49 a month. 14-day refund.\n\nWant this for your shop? Reply "yes" and I will send the simple setup steps.\n\n[Your name]\n[Your phone] · [your email]',
    },
    {
      title: 'After every call',
      text: '1. In prospects.csv, set Status: No answer / Callback / Demo booked / Emailed / YES / No / Do not call. Add the date, a follow-up date, and a short note.\n2. If they asked for info, send the follow-up email above.\n3. Call again in 2 days at a different time of day. Stop after 3 tries.',
    },
  ];

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function key() {
    try { return localStorage.getItem('lc_dash_key') || ''; } catch (e) { return ''; }
  }

  // The phone demo runs in an iframe. The Android app's text-to-speech bridge
  // sends its events to this page, so pass them into the demo frame.
  window.__lcTtsEvent = function (id, type) {
    var f = document.getElementById('demoFrame');
    try {
      if (f && f.contentWindow && f.contentWindow.__lcTtsEvent) f.contentWindow.__lcTtsEvent(id, type);
    } catch (e) {}
  };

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

  function timeAgo(iso) {
    var t = new Date(iso).getTime();
    if (!t) return '';
    var s = Math.max(0, Math.floor((Date.now() - t) / 1000));
    if (s < 60) return 'just now';
    if (s < 3600) return Math.floor(s / 60) + 'm ago';
    if (s < 86400) return Math.floor(s / 3600) + 'h ago';
    return Math.floor(s / 86400) + 'd ago';
  }

  function field(k, v, wide) {
    return '<div class="field' + (wide ? ' wide' : '') + '"><div class="k">' + esc(k) + '</div><div class="v">' + esc(v) + '</div></div>';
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

  // ---------------------------------------------------------- status

  async function loadStatus(force) {
    try {
      var d = await api('/api/status' + (force ? '?fresh=1' : ''));
      hideLock();
      var allOk = d.working === d.total;
      $('summary').textContent = d.working + ' of ' + d.total + ' programs working' + (allOk ? ' — all good' : ' — check the red lights');
      $('summary').className = 'summary ' + (allOk ? 'ok' : 'bad');
      $('statusGrid').innerHTML = d.services.map(function (s) {
        return '<article class="svc-card ' + (s.ok ? 'ok' : 'bad') + '">' +
          '<div class="svc-top">' +
            '<span class="lamp ' + (s.ok ? 'ok' : 'bad') + '" aria-hidden="true"></span>' +
            '<div class="svc-name"><h3>' + esc(s.name) + '</h3><div class="muted small">' + esc(s.what) + '</div></div>' +
            '<span class="pill ' + (s.ok ? 'ok' : 'bad') + '">' + (s.ok ? 'Working' : 'Problem') + '</span>' +
          '</div>' +
          '<p class="svc-detail">' + esc(s.detail) + '</p>' +
        '</article>';
      }).join('');
      $('checkedAt').textContent = 'Last checked: ' + new Date(d.checkedAt).toLocaleTimeString() + '. Lights refresh every 5 minutes, or tap Refresh.';
    } catch (err) {
      if (err.message !== 'locked') {
        $('summary').textContent = 'Could not load status. Tap Refresh.';
        $('summary').className = 'summary bad';
      }
    }
  }

  // ---------------------------------------------------------- leads

  async function loadLeads() {
    try {
      state = await api('/api/state');
      hideLock();
      var st = state.stats || {};
      $('leadStats').innerHTML = [
        ['Leads', st.leads || 0],
        ['Urgent', st.urgent || 0],
        ['Booked', st.booked || 0],
        ['Phone leads', st.phoneLeads || 0],
      ].map(function (it) {
        return '<div class="stat"><div class="num">' + esc(it[1]) + '</div><div class="lbl">' + esc(it[0]) + '</div></div>';
      }).join('');

      var box = $('leadsList');
      if (!state.leads.length) {
        box.innerHTML = '<div class="empty">No leads yet. Open <strong>Testing</strong>, send a test message, and the lead will show up here.</div>';
        return;
      }
      box.innerHTML = state.leads.map(function (l) {
        var opts = ['new', 'contacted', 'booked', 'lost'].map(function (s) {
          return '<option value="' + s + '"' + (l.status === s ? ' selected' : '') + '>' + s.charAt(0).toUpperCase() + s.slice(1) + '</option>';
        }).join('');
        return '<div class="lead-card" data-lead="' + esc(l.id) + '">' +
          '<div class="lead-head">' +
            '<div><div class="lead-name">' + esc(l.name || 'No name yet') + (l.urgent ? '<span class="badge urgent">URGENT</span>' : '') + '</div>' +
            '<div class="muted small">' + esc(l.phone || 'No phone yet') + ' · ' + esc(timeAgo(l.updatedAt || l.createdAt)) + '</div></div>' +
            '<select class="select small" data-status="' + esc(l.id) + '" aria-label="Lead status">' + opts + '</select>' +
          '</div>' +
          '<div class="lead-issue">' + esc(l.issue || 'No issue yet') + '</div>' +
          '<div class="muted small">' + esc(l.address || '') + '</div>' +
          '<div class="lead-meta">' + sourceBadge(l) + (String(l.visitorId || '').indexOf('dash-test-') === 0 ? '<span class="badge">Test</span>' : '') + '</div>' +
        '</div>';
      }).join('');
    } catch (err) {
      if (err.message !== 'locked') $('leadsList').innerHTML = '<div class="empty">' + esc(err.message) + '</div>';
    }
  }

  async function openSheet(id) {
    sheetLeadId = id;
    try {
      var data = await api('/api/leads/' + encodeURIComponent(id));
      var l = data.lead;
      $('sTitle').textContent = l.name || l.phone || 'Lead';
      $('sMeta').textContent = (data.shop ? data.shop.name + ' · ' : '') +
        'Source: ' + sourceText(l) +
        ' · ' + new Date(l.createdAt).toLocaleString();
      $('sFields').innerHTML =
        field('Phone', l.phone || 'Not given') +
        field('Urgent', l.urgent ? 'Yes' : 'No') +
        field('Service address', l.address || 'Not given', true) +
        field('Issue', l.issue || 'Not given', true) +
        field('Progress', l.done ? 'Details collected' : 'In progress', true);
      $('sStatus').value = l.status;
      $('sMessages').innerHTML = data.messages.length ? data.messages.map(function (m) {
        var cls = m.direction === 'in' ? 'in' : m.direction === 'alert' ? 'alert' : 'out';
        var prefix = m.direction === 'alert' ? 'Alert to owner: ' : '';
        var at = m.createdAt ? new Date(m.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
        return '<div class="msg ' + cls + '">' + esc(prefix + m.body) + '<span class="at">' + esc(at) + '</span></div>';
      }).join('') : '<p class="muted small">No messages.</p>';
      $('sheet').hidden = false;
    } catch (err) {
      if (err.message !== 'locked') toast(err.message);
    }
  }

  function closeSheet() {
    $('sheet').hidden = true;
    sheetLeadId = null;
  }

  // ---------------------------------------------------------- scripts

  function renderScripts() {
    $('scriptList').innerHTML = SCRIPTS.map(function (s, i) {
      return '<article class="script-card">' +
        '<div class="script-head"><h3>' + esc(s.title) + '</h3>' +
        '<button class="btn ghost small" type="button" data-copy-script="' + i + '">Copy</button></div>' +
        '<p class="script-text">' + esc(s.text) + '</p>' +
      '</article>';
    }).join('');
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

  // ---------------------------------------------------------- testing

  function addBubble(cls, text, meta) {
    var d = document.createElement('div');
    d.className = 'bubble ' + cls;
    d.textContent = text;
    if (meta) {
      var m = document.createElement('span');
      m.className = 'meta';
      m.textContent = meta;
      d.appendChild(m);
    }
    $('testLog').appendChild(d);
    $('testLog').scrollTop = $('testLog').scrollHeight;
    return d;
  }

  function renderQuick() {
    var list = QUICK[testChannel] || QUICK.webchat;
    $('quickRow').innerHTML = list.map(function (q, i) {
      return '<button type="button" data-quick="' + i + '">' + esc(q) + '</button>';
    }).join('');
  }

  function introText() {
    if (testChannel === 'sms') {
      return 'Text back test ready. Type the caller message, or tap a quick message. The caller number is known, so the assistant will not ask for a phone.';
    }
    if (testChannel === 'voice') {
      return 'Voice pickup test ready. Type what the caller says out loud. To hear the voice demo, open the Demo tab. On a real call the assistant speaks the reply and listens. The caller number is known from caller ID.';
    }
    return 'Website chat add-on test ready. Type a visitor message, or tap a quick message above. Use "Remove test leads" when you are done.';
  }

  async function sendTest(text) {
    var msg = String(text || '').trim();
    if (!msg || testBusy) return;
    testBusy = true;
    $('testSend').disabled = true;
    addBubble('user', msg);
    var start = performance.now();
    try {
      var out = testChannel === 'voice'
        ? await api('/api/voice-test', { method: 'POST', body: { shopId: 'demo-shop', sessionId: testSession, text: msg } })
        : testChannel === 'sms'
          ? await api('/api/sms-test', { method: 'POST', body: { shopId: 'demo-shop', sessionId: testSession, text: msg } })
          : await api('/api/widget/demo-shop/message', { method: 'POST', body: { sessionId: testSession, text: msg } });
      var ms = Math.round(performance.now() - start);
      var secs = (ms / 1000).toFixed(1) + 's';
      var path = out.emergency ? 'Emergency reply' : (out.guided ? 'Guided reply (AI was slow or off)' : 'AI reply');
      addBubble('bot', out.reply, (out.done ? 'Lead complete · ' : '') + secs + ' · ' + path);
    } catch (err) {
      if (err.message !== 'locked') addBubble('err', 'Could not send: ' + err.message, 'Check that the LeadCatcher app is awake, then try again.');
    }
    testBusy = false;
    $('testSend').disabled = false;
  }

  async function cleanupTests(quiet) {
    try {
      var data = await api('/api/state');
      var tests = (data.leads || []).filter(function (l) { return String(l.visitorId || '').indexOf('dash-test-') === 0; });
      var deleted = 0;
      for (var i = 0; i < tests.length; i++) {
        try {
          await api('/api/leads/' + encodeURIComponent(tests[i].id), { method: 'DELETE' });
          deleted += 1;
        } catch (e) {}
      }
      if (!quiet) toast(deleted ? 'Removed ' + deleted + ' test lead' + (deleted === 1 ? '' : 's') : 'No test leads to remove');
      return deleted;
    } catch (err) {
      if (err.message !== 'locked') toast('Could not clean up: ' + err.message);
      return 0;
    }
  }

  async function newTestChat() {
    await cleanupTests(true);
    testSession = 'dash-test-' + Date.now();
    $('testLog').innerHTML = '';
    addBubble('bot', introText());
    toast('New test chat started');
  }

  async function switchChannel(ch) {
    if (testBusy || ch === testChannel || !QUICK[ch]) return;
    testChannel = ch;
    document.querySelectorAll('#channelRow .seg-btn').forEach(function (b) {
      b.classList.toggle('active', b.getAttribute('data-channel') === ch);
    });
    $('channelNote').textContent = CHANNEL_NOTE[ch];
    $('testInput').placeholder = ch === 'voice' ? 'Type what the caller says…' : ch === 'sms' ? 'Type a caller message…' : 'Type a visitor message…';
    renderQuick();
    await newTestChat();
  }

  // ---------------------------------------------------------- tabs + events

  function switchTab(name) {
    currentTab = name;
    document.querySelectorAll('.tab').forEach(function (b) {
      b.classList.toggle('active', b.getAttribute('data-tab') === name);
    });
    document.querySelectorAll('.tab-panel').forEach(function (p) {
      p.hidden = p.id !== 'tab-' + name;
    });
    if (name === 'status') loadStatus(false);
    if (name === 'leads') loadLeads();
  }

  $('tabs').addEventListener('click', function (e) {
    var btn = e.target.closest('.tab');
    if (btn) switchTab(btn.getAttribute('data-tab'));
  });

  $('refreshBtn').addEventListener('click', function () {
    if (currentTab === 'leads') loadLeads().then(function () { toast('Leads refreshed'); });
    else if (currentTab === 'status') loadStatus(true).then(function () { toast('Status refreshed'); });
    else toast('Nothing to refresh here');
  });

  $('leadsList').addEventListener('click', function (e) {
    if (e.target.closest('select')) return;
    var card = e.target.closest('[data-lead]');
    if (card) openSheet(card.getAttribute('data-lead'));
  });

  $('leadsList').addEventListener('change', async function (e) {
    var sel = e.target.closest('select[data-status]');
    if (!sel) return;
    var id = sel.getAttribute('data-status');
    try {
      await api('/api/leads/' + encodeURIComponent(id), { method: 'PATCH', body: { status: sel.value } });
      toast('Status updated');
      loadLeads();
    } catch (err) {
      if (err.message !== 'locked') toast(err.message);
    }
  });

  $('sSave').addEventListener('click', async function () {
    if (!sheetLeadId) return;
    try {
      await api('/api/leads/' + encodeURIComponent(sheetLeadId), { method: 'PATCH', body: { status: $('sStatus').value } });
      toast('Status saved');
      closeSheet();
      loadLeads();
    } catch (err) {
      if (err.message !== 'locked') toast(err.message);
    }
  });

  document.addEventListener('click', function (e) {
    if (e.target.closest('[data-close-sheet]')) closeSheet();
    var copyBtn = e.target.closest('[data-copy-script]');
    if (copyBtn) {
      var s = SCRIPTS[Number(copyBtn.getAttribute('data-copy-script'))];
      if (s) copyText(s.text).then(function () { toast('Script copied'); }).catch(function () { toast('Copy failed'); });
    }
    var q = e.target.closest('[data-quick]');
    if (q) {
      var list = QUICK[testChannel] || QUICK.webchat;
      sendTest(list[Number(q.getAttribute('data-quick'))]);
    }
    var chBtn = e.target.closest('[data-channel]');
    if (chBtn) switchChannel(chBtn.getAttribute('data-channel'));
  });

  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') closeSheet();
  });

  $('testForm').addEventListener('submit', function (e) {
    e.preventDefault();
    var text = $('testInput').value;
    $('testInput').value = '';
    sendTest(text);
  });

  $('newTestBtn').addEventListener('click', newTestChat);
  $('cleanupBtn').addEventListener('click', function () { cleanupTests(false); });

  $('lockForm').addEventListener('submit', function (e) {
    e.preventDefault();
    try { localStorage.setItem('lc_dash_key', $('lockKey').value); } catch (err) {}
    $('lockKey').value = '';
    hideLock();
    if (currentTab === 'leads') loadLeads(); else loadStatus(true);
  });

  // ---------------------------------------------------------- start

  renderScripts();
  renderQuick();
  $('channelNote').textContent = CHANNEL_NOTE[testChannel];
  $('testInput').placeholder = testChannel === 'webchat' ? 'Type a visitor message…' : 'Type a caller message…';
  addBubble('bot', introText());
  loadStatus(true);
  setInterval(function () {
    if (!document.hidden && currentTab === 'status') loadStatus(true);
  }, 300000);
})();
