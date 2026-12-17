(function () {
  'use strict';

  var script = document.currentScript;
  if (!script) {
    var all = document.querySelectorAll('script[data-shop]');
    script = all.length ? all[all.length - 1] : null;
  }
  if (!script) return;
  var shopId = script.getAttribute('data-shop');
  if (!shopId) return;
  var src = script.src || '';
  var base = src.replace(/\/widget\.js(\?.*)?$/, '');
  if (!base) return;

  window.__lcWidgets = window.__lcWidgets || {};
  if (window.__lcWidgets[shopId]) return;
  window.__lcWidgets[shopId] = true;

  fetch(base + '/api/widget/config?shop=' + encodeURIComponent(shopId))
    .then(function (r) {
      if (!r.ok) throw new Error('config ' + r.status);
      return r.json();
    })
    .then(function (cfg) { start(cfg); })
    .catch(function (err) {
      console.error('[LeadCatcher] widget could not load:', err);
    });

  function start(cfg) {
    var color = /^#[0-9a-fA-F]{3,8}$/.test(cfg.color || '') ? cfg.color : '#0b5cab';

    var host = document.createElement('div');
    host.id = 'leadcatcher-widget';
    host.style.cssText = 'all: initial;';
    document.body.appendChild(host);
    var shadow = host.attachShadow({ mode: 'open' });

    var style = document.createElement('style');
    style.textContent = [
      ':host { all: initial; }',
      '.lc-root { position: fixed; right: 20px; bottom: 20px; z-index: 2147483000; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif; font-size: 14px; line-height: 1.45; color: #0f172a; text-align: left; }',
      '.lc-launcher { width: 60px; height: 60px; border-radius: 50%; border: 0; background: ' + color + '; color: #fff; cursor: pointer; box-shadow: 0 10px 28px rgba(15,23,42,.30); display: flex; align-items: center; justify-content: center; transition: transform .15s ease; }',
      '.lc-launcher:hover { transform: scale(1.06); }',
      '.lc-panel { position: absolute; right: 0; bottom: 74px; width: min(372px, calc(100vw - 24px)); height: min(540px, calc(100vh - 110px)); background: #fff; border-radius: 18px; box-shadow: 0 24px 60px rgba(15,23,42,.28); border: 1px solid #e2e8f0; display: none; flex-direction: column; overflow: hidden; }',
      '.lc-panel.open { display: flex; }',
      '.lc-head { display: flex; align-items: center; gap: 10px; padding: 14px 16px; background: ' + color + '; color: #fff; }',
      '.lc-avatar { width: 36px; height: 36px; border-radius: 50%; background: rgba(255,255,255,.22); display: flex; align-items: center; justify-content: center; font-weight: 700; font-size: 16px; flex: 0 0 auto; }',
      '.lc-head-text { flex: 1; min-width: 0; }',
      '.lc-title { font-weight: 700; font-size: 15px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }',
      '.lc-sub { font-size: 12px; opacity: .85; }',
      '.lc-close { border: 0; background: transparent; color: #fff; font-size: 24px; line-height: 1; cursor: pointer; padding: 2px 6px; }',
      '.lc-body { flex: 1; overflow-y: auto; padding: 14px; background: #f8fafc; display: flex; flex-direction: column; gap: 8px; }',
      '.lc-msg { max-width: 85%; padding: 9px 12px; border-radius: 14px; font-size: 14px; white-space: pre-wrap; overflow-wrap: anywhere; }',
      '.lc-bot { align-self: flex-start; background: #fff; border: 1px solid #e2e8f0; border-bottom-left-radius: 4px; }',
      '.lc-user { align-self: flex-end; background: ' + color + '; color: #fff; border-bottom-right-radius: 4px; }',
      '.lc-typing { letter-spacing: 2px; color: #64748b; }',
      '.lc-form { display: flex; gap: 8px; padding: 10px; background: #fff; border-top: 1px solid #e2e8f0; }',
      '.lc-input { flex: 1; min-width: 0; padding: 10px 12px; border: 1px solid #cbd5e1; border-radius: 10px; font: inherit; outline: none; color: #0f172a; background: #fff; }',
      '.lc-input:focus { border-color: ' + color + '; }',
      '.lc-send { border: 0; border-radius: 10px; padding: 0 14px; background: ' + color + '; color: #fff; font: inherit; font-weight: 600; cursor: pointer; }',
      '.lc-send:disabled { opacity: .6; cursor: default; }',
      '.lc-foot { font-size: 11px; color: #94a3b8; text-align: center; padding: 0 10px 8px; background: #fff; }',
      '@media (max-width: 480px) { .lc-root { right: 12px; bottom: 12px; } .lc-panel { right: 0; } }',
    ].join('\n');
    shadow.appendChild(style);

    var wrap = document.createElement('div');
    wrap.className = 'lc-root';
    wrap.innerHTML =
      '<button class="lc-launcher" id="lc-launcher" type="button" aria-label="Open chat">' +
        '<svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"></path></svg>' +
      '</button>' +
      '<div class="lc-panel" id="lc-panel" role="dialog" aria-label="Chat with us">' +
        '<div class="lc-head">' +
          '<div class="lc-avatar" id="lc-avatar">?</div>' +
          '<div class="lc-head-text"><div class="lc-title" id="lc-title"></div><div class="lc-sub">AI assistant · replies in seconds</div></div>' +
          '<button class="lc-close" id="lc-close" type="button" aria-label="Close chat">&times;</button>' +
        '</div>' +
        '<div class="lc-body" id="lc-body"></div>' +
        '<form class="lc-form" id="lc-form" autocomplete="off">' +
          '<input class="lc-input" id="lc-input" type="text" placeholder="Type your message..." maxlength="1000" aria-label="Message">' +
          '<button class="lc-send" id="lc-send" type="submit">Send</button>' +
        '</form>' +
        '<div class="lc-foot">AI assistant · answers can make mistakes</div>' +
      '</div>';
    shadow.appendChild(wrap);

    function el(id) { return shadow.getElementById(id); }
    var panel = el('lc-panel');
    var launcher = el('lc-launcher');
    var body = el('lc-body');
    var input = el('lc-input');
    var sendBtn = el('lc-send');
    var loaded = false;
    var busy = false;
    var localSent = false;

    el('lc-title').textContent = cfg.name || 'Chat with us';
    el('lc-avatar').textContent = (cfg.name || '?').trim().charAt(0).toUpperCase();

    function sessionId() {
      var k = 'lc_sid_' + shopId;
      var v = null;
      try { v = localStorage.getItem(k); } catch (e) {}
      if (!v) {
        v = window.crypto && crypto.randomUUID
          ? crypto.randomUUID()
          : 's' + Date.now().toString(36) + Math.random().toString(36).slice(2);
        try { localStorage.setItem(k, v); } catch (e) {}
      }
      return v;
    }

    function bubble(role, text) {
      var d = document.createElement('div');
      d.className = 'lc-msg ' + (role === 'user' ? 'lc-user' : 'lc-bot');
      d.textContent = text;
      body.appendChild(d);
      body.scrollTop = body.scrollHeight;
      return d;
    }

    function openPanel() {
      panel.classList.add('open');
      launcher.style.display = 'none';
      if (!loaded) {
        loaded = true;
        loadHistory();
      }
      setTimeout(function () { try { input.focus(); } catch (e) {} }, 60);
    }

    function closePanel() {
      panel.classList.remove('open');
      launcher.style.display = 'flex';
    }

    launcher.addEventListener('click', openPanel);
    el('lc-close').addEventListener('click', closePanel);
    window.LeadCatcher = window.LeadCatcher || {};
    window.LeadCatcher.open = openPanel;

    function loadHistory() {
      fetch(base + '/api/widget/' + encodeURIComponent(shopId) + '/history?sessionId=' + encodeURIComponent(sessionId()))
        .then(function (r) { return r.ok ? r.json() : null; })
        .then(function (data) {
          if (localSent) return;
          var msgs = data && data.messages ? data.messages : [];
          if (!msgs.length) {
            if (!body.children.length) bubble('bot', cfg.greeting || 'Hi! How can we help you today?');
            return;
          }
          body.innerHTML = '';
          msgs.forEach(function (m) { bubble(m.from === 'user' ? 'user' : 'bot', m.text); });
        })
        .catch(function () {
          if (!localSent && !body.children.length) bubble('bot', cfg.greeting || 'Hi! How can we help you today?');
        });
    }

    el('lc-form').addEventListener('submit', function (e) {
      e.preventDefault();
      var text = input.value.trim();
      if (!text || busy) return;
      localSent = true;
      input.value = '';
      bubble('user', text);
      busy = true;
      sendBtn.disabled = true;
      var typing = bubble('bot', '...');
      typing.classList.add('lc-typing');

      fetch(base + '/api/widget/' + encodeURIComponent(shopId) + '/message', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: sessionId(), text: text }),
      })
        .then(function (r) {
          return r.json().then(function (d) { return { ok: r.ok, data: d }; }).catch(function () { return { ok: false, data: {} }; });
        })
        .then(function (res) {
          typing.remove();
          if (res.ok && res.data && res.data.reply) {
            bubble('bot', res.data.reply);
          } else {
            bubble('bot', (res.data && res.data.error) || 'Sorry, something went wrong. Please try again.');
          }
        })
        .catch(function () {
          typing.remove();
          bubble('bot', 'Sorry, the connection failed. Please try again' + (cfg.phone ? ' or call ' + cfg.phone : '') + '.');
        })
        .then(function () {
          busy = false;
          sendBtn.disabled = false;
          try { input.focus(); } catch (e) {}
        });
    });
  }
})();
