/* Page Rendez-vous : compte, double authentification, choix de la prestation et du créneau. */
(function () {
  'use strict';
  var doc = document;
  var app = doc.getElementById('app');
  if (!app) return;

  function start() {
    var RC = window.RC;
    var t = RC.t, h = RC.h, api = RC.api;
    var salon = RC.salon();
    var progFill = doc.getElementById('progFill'), progBar = doc.getElementById('progBar'), progLabel = doc.getElementById('progLabel');
    var progItems = Array.prototype.slice.call(doc.querySelectorAll('#progSteps li'));
    var PROG_KEYS = ['prog.account', 'prog.service', 'prog.slot', 'prog.confirm'];

    var S = {
      user: null, screen: 'auth', tab: 'register', challenge: null, email: '',
      serviceId: null, date: '', time: '', slots: null, slotsErr: null, appts: [], busy: false, pollTimer: null,
      flash: null /* { key, kind } affiché au prochain rendu */, resendAt: 0, lastCreds: null
    };
    var cleanups = [];
    var langRefresh = null;

    /* ---------- Utilitaires ---------- */
    function svcById(id) { return salon.services.filter(function (s) { return s.id === id; })[0]; }
    function errKey(e) { var k = 'err.' + ((e && e.code) || 'SERVER_ERROR'); return RC.t(k) === k ? 'err.SERVER_ERROR' : k; }
    function msgBox(kind, key, vars) {
      var el = h('p', { class: 'msg ' + (kind || ''), role: kind === 'err' ? 'alert' : 'status' });
      if (key) setMsg(el, kind, key, vars); else el.hidden = true;
      return el;
    }
    function setMsg(el, kind, key, vars) {
      el.className = 'msg ' + (kind || '');
      el.setAttribute('role', kind === 'err' ? 'alert' : 'status');
      el.hidden = !key;
      if (!key) { el.textContent = ''; el.removeAttribute('data-i18n'); return; }
      if (vars) { el.removeAttribute('data-i18n'); el.textContent = t(key, vars); }
      else { el.setAttribute('data-i18n', key); el.dataset.fr = window.RC_I18N.fr[key] || t(key); el.textContent = t(key); }
    }
    function setBusy(btn, on) {
      S.busy = on;
      if (!btn) return;
      btn.disabled = on;
      btn.setAttribute('aria-busy', on ? 'true' : 'false');
      if (on) { btn.dataset.label = btn.textContent; btn.textContent = ''; btn.appendChild(h('span', { class: 'spinner', 'aria-hidden': 'true' })); btn.appendChild(doc.createTextNode(' ' + t('btn.working'))); }
      else if (btn.dataset.label !== undefined) { btn.textContent = btn.dataset.label; }
    }
    function clearTimers() { cleanups.forEach(function (fn) { fn(); }); cleanups = []; }
    function setProgress(i) {
      progFill.style.width = ((i + 1) / 4 * 100) + '%';
      progBar.setAttribute('aria-valuenow', String(i + 1));
      progBar.setAttribute('aria-valuetext', t('prog.label', { n: i + 1, name: t(PROG_KEYS[i]) }));
      progLabel.textContent = t('prog.label', { n: i + 1, name: t(PROG_KEYS[i]) });
      progItems.forEach(function (li, k) { li.className = k < i ? 'done' : k === i ? 'now' : ''; if (k === i) li.setAttribute('aria-current', 'step'); else li.removeAttribute('aria-current'); });
      S.progIndex = i;
    }
    function show(screen, focusSel) {
      clearTimers();
      S.busy = false; /* chaque écran repart avec des boutons actifs */
      S.screen = screen; langRefresh = null;
      app.textContent = '';
      var map = { auth: 0, code: 0, service: 1, slot: 2, confirm: 3, done: 3 };
      setProgress(map[screen] || 0);
      var views = { auth: viewAuth, code: viewCode, service: viewService, slot: viewSlot, confirm: viewConfirm, done: viewDone };
      views[screen]();
      RC.applyI18n(app);
      var target = focusSel ? app.querySelector(focusSel) : app.querySelector('h2');
      if (target) { if (!/^(INPUT|BUTTON|SELECT|A)$/.test(target.tagName)) target.setAttribute('tabindex', '-1'); target.focus({ preventScroll: false }); }
    }
    function takeFlash(box) {
      if (S.flash) { setMsg(box, S.flash.kind, S.flash.key, S.flash.vars); S.flash = null; }
    }
    function field(id, labelKey, input, hint) {
      return h('div', { class: 'field' }, h('label', { for: id, i18n: labelKey }), input, hint || null);
    }
    function pwField(id, labelKey, autocomplete, withMeter) {
      var input = h('input', { class: 'input', id: id, name: id, type: 'password', autocomplete: autocomplete, required: true, minlength: withMeter ? 10 : null, maxlength: 128, autocapitalize: 'off', spellcheck: 'false' });
      var btn = h('button', { class: 'pw-toggle', type: 'button', 'aria-pressed': 'false', 'aria-controls': id, 'aria-label': t('f.pw.show.l'), 'data-i18n-attr': 'aria-label:f.pw.show.l' }, h('span', { 'data-i18n': 'f.pw.show', text: t('f.pw.show') }));
      btn.firstChild.dataset.fr = window.RC_I18N.fr['f.pw.show'];
      btn.addEventListener('click', function () {
        var shown = input.type === 'text';
        input.type = shown ? 'password' : 'text';
        btn.setAttribute('aria-pressed', shown ? 'false' : 'true');
        var k = shown ? 'f.pw.show' : 'f.pw.hide';
        btn.firstChild.setAttribute('data-i18n', k); btn.firstChild.dataset.fr = window.RC_I18N.fr[k]; btn.firstChild.textContent = t(k);
        btn.setAttribute('data-i18n-attr', 'aria-label:' + k + '.l'); btn._fr = { 'aria-label': window.RC_I18N.fr[k + '.l'] };
        btn.setAttribute('aria-label', t(k + '.l'));
      });
      var wrap = h('div', { class: 'pw-wrap' }, input, btn);
      var extra = null;
      if (withMeter) {
        var fill = h('span'), meter = h('div', { class: 'meter', 'aria-hidden': 'true' }, fill);
        var lbl = h('span', { class: 'hint', id: id + 'Hint', 'aria-live': 'polite' });
        input.setAttribute('aria-describedby', id + 'Hint');
        var upd = function () {
          var v = input.value, score = 0;
          if (v.length >= 10) score++;
          if (v.length >= 14) score++;
          if (/[a-z]/.test(v) && /[A-Z]/.test(v) && /\d/.test(v) || /[^A-Za-z0-9]/.test(v)) score++;
          if (v.length < 10) score = 0;
          var colors = ['var(--err)', '#c77a1d', 'var(--ok)', 'var(--ok)'];
          fill.style.width = (v.length === 0 ? 0 : [18, 45, 72, 100][score]) + '%';
          fill.style.backgroundColor = colors[score];
          lbl.textContent = v.length ? t('pw.label') + ' : ' + t('pw.s' + score) : t('f.pw.hint');
        };
        input.addEventListener('input', upd); upd();
        langRefresh = (function (prev) { return function () { if (prev) prev(); upd(); }; })(langRefresh);
        extra = [meter, lbl];
      }
      return h('div', { class: 'field' }, h('label', { for: id, i18n: labelKey }), wrap, extra);
    }

    /* ---------- Écran : compte (inscription / connexion) ---------- */
    function viewAuth() {
      var box = msgBox(); takeFlash(box);
      var regTab = h('button', { type: 'button', role: 'tab', id: 'tabReg', 'aria-selected': S.tab === 'register' ? 'true' : 'false', 'aria-controls': 'authForm', i18n: 'auth.tab.register' });
      var logTab = h('button', { type: 'button', role: 'tab', id: 'tabLog', 'aria-selected': S.tab === 'login' ? 'true' : 'false', 'aria-controls': 'authForm', i18n: 'auth.tab.login' });
      var tabs = h('div', { class: 'tabs', role: 'tablist' }, regTab, logTab);
      [regTab, logTab].forEach(function (b, i) {
        b.addEventListener('click', function () { S.tab = i ? 'login' : 'register'; show('auth', i ? '#tabLog' : '#tabReg'); });
        b.addEventListener('keydown', function (e) {
          if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') { e.preventDefault(); S.tab = S.tab === 'login' ? 'register' : 'login'; show('auth', S.tab === 'login' ? '#tabLog' : '#tabReg'); }
        });
      });
      var form = h('form', { id: 'authForm', novalidate: true, role: 'tabpanel', 'aria-labelledby': S.tab === 'login' ? 'tabLog' : 'tabReg' });
      var reg = S.tab === 'register';
      var email = h('input', { class: 'input', id: 'email', name: 'email', type: 'email', autocomplete: reg ? 'email' : 'username', required: true, maxlength: 254, inputmode: 'email', autocapitalize: 'off', spellcheck: 'false', value: S.email || '' });
      if (reg) form.appendChild(field('firstName', 'f.first', h('input', { class: 'input', id: 'firstName', name: 'firstName', type: 'text', autocomplete: 'given-name', required: true, maxlength: 40 })));
      form.appendChild(field('email', 'f.email', email));
      form.appendChild(pwField('password', 'f.password', reg ? 'new-password' : 'current-password', reg));
      if (reg) {
        form.appendChild(h('div', { class: 'field' }, h('label', { class: 'check' },
          h('input', { type: 'checkbox', id: 'agree', name: 'agree', required: true }),
          h('span', null, h('span', { i18n: 'f.agree.pre' }), h('a', { href: '/confidentialite', target: '_blank', rel: 'noopener', i18n: 'f.agree.link' })))));
      }
      var submit = h('button', { class: 'btn btn-primary', type: 'submit', i18n: reg ? 'btn.register' : 'btn.login' });
      form.appendChild(box);
      form.appendChild(h('div', { class: 'row-actions' }, submit));
      if (reg) form.appendChild(h('p', { class: 'muted small', i18n: 'auth.collect' }));
      form.addEventListener('submit', function (ev) {
        ev.preventDefault();
        if (S.busy) return;
        var body = { email: email.value.trim(), password: form.password.value, lang: RC.lang() };
        S.email = body.email;
        var problem = null;
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(body.email)) problem = ['err.EMAIL_INVALID', email];
        else if (reg && !form.firstName.value.trim()) problem = ['err.NAME_INVALID', form.firstName];
        else if (reg && body.password.length < 10) problem = ['err.PASSWORD_SHORT', form.password];
        else if (!reg && !body.password) problem = ['err.INVALID_CREDENTIALS', form.password];
        else if (reg && !form.agree.checked) problem = ['err.AGREE_REQUIRED', form.agree];
        if (problem) { setMsg(box, 'err', problem[0]); problem[1].focus(); problem[1].setAttribute('aria-invalid', 'true'); return; }
        if (reg) { body.firstName = form.firstName.value.trim(); body.agree = true; }
        setMsg(box, '', null); setBusy(submit, true);
        api(reg ? '/api/register' : '/api/login', { method: 'POST', body: body }).then(function (r) {
          S.challenge = r.challengeId; S.resendAt = Date.now() + 30000; S.takeoverNeeded = false;
          show('code', '#code');
        }, function (e) { setBusy(submit, false); setMsg(box, 'err', errKey(e)); });
      });
      app.appendChild(h('h2', { i18n: 'auth.title' }));
      app.appendChild(tabs);
      app.appendChild(form);
    }

    /* ---------- Écran : code à 6 chiffres ---------- */
    function viewCode() {
      var box = msgBox(); takeFlash(box);
      var codeIn = h('input', { class: 'input code-input', id: 'code', name: 'code', type: 'text', inputmode: 'numeric', pattern: '[0-9]*', autocomplete: 'one-time-code', maxlength: 7, required: true, 'aria-describedby': 'codeHelp' });
      var submit = h('button', { class: 'btn btn-primary', type: 'submit', i18n: 'btn.verify' });
      var resend = h('button', { class: 'btn btn-ghost-dark', type: 'button' });
      var back = h('button', { class: 'btn btn-ghost-dark', type: 'button', i18n: 'btn.back', onclick: function () { show('auth'); } });
      var takeBtn = h('button', { class: 'btn btn-primary', type: 'button', hidden: true, i18n: 'btn.takeover' });
      var help = h('p', { id: 'codeHelp' });
      var setHelp = function () { help.textContent = t('code.p', { email: S.email }); };
      setHelp();
      langRefresh = function () { setHelp(); tick(); };
      function tick() {
        var left = Math.max(0, Math.ceil((S.resendAt - Date.now()) / 1000));
        resend.textContent = left ? t('btn.resend.wait', { s: left }) : t('btn.resend');
        resend.disabled = left > 0 || S.busy;
      }
      tick();
      var iv = setInterval(tick, 1000); cleanups.push(function () { clearInterval(iv); });
      resend.addEventListener('click', function () {
        if (S.busy || Date.now() < S.resendAt) return;
        S.busy = true; resend.disabled = true;
        api('/api/resend', { method: 'POST', body: { challengeId: S.challenge, lang: RC.lang() } }).then(function () {
          S.busy = false; S.resendAt = Date.now() + 30000; tick(); setMsg(box, 'ok', 'code.sent');
        }, function (e) { S.busy = false; tick(); setMsg(box, 'err', errKey(e)); });
      });
      function verify(takeover) {
        if (S.busy) return;
        var code = codeIn.value.replace(/\D/g, '');
        if (code.length !== 6) { setMsg(box, 'err', 'err.BAD_CODE'); codeIn.focus(); return; }
        setMsg(box, '', null); setBusy(takeover ? takeBtn : submit, true);
        api('/api/verify', { method: 'POST', body: { challengeId: S.challenge, code: code, takeover: !!takeover } }).then(function (r) {
          S.busy = false; S.user = r.user; S.challenge = null;
          startPolling(); loadAppts().then(function () { goAfterLogin(); });
        }, function (e) {
          setBusy(takeover ? takeBtn : submit, false);
          if (e.code === 'ALREADY_ACTIVE') { takeBtn.hidden = false; setMsg(box, 'err', 'takeover.msg'); takeBtn.focus(); return; }
          setMsg(box, 'err', errKey(e));
          if (e.code === 'CODE_EXPIRED' || e.code === 'TOO_MANY_ATTEMPTS') back.focus(); else codeIn.select();
        });
      }
      takeBtn.addEventListener('click', function () { verify(true); });
      var form = h('form', { novalidate: true }, field('code', 'code.label', codeIn), box,
        h('div', { class: 'row-actions' }, submit, takeBtn, resend, back));
      form.addEventListener('submit', function (ev) { ev.preventDefault(); verify(false); });
      app.appendChild(h('h2', { i18n: 'code.title' }));
      app.appendChild(help);
      app.appendChild(form);
    }

    /* ---------- Après connexion ---------- */
    function goAfterLogin() {
      var q = new URLSearchParams(location.search).get('service');
      if (q && svcById(q) && !S.serviceId) S.serviceId = q;
      show('service');
    }
    function loadAppts() {
      return api('/api/appointments').then(function (r) { S.appts = r.appointments; }, function (e) { if (e.code === 'UNAUTHENTICATED') sessionLost(); });
    }
    function sessionLost() {
      if (!S.user) return;
      S.user = null; S.challenge = null; S.appts = []; stopPolling();
      S.tab = 'login'; S.flash = { kind: 'err', key: 'session.lost' };
      show('auth');
    }
    function startPolling() {
      stopPolling();
      var check = function () {
        if (!S.user || !navigator.onLine || doc.hidden) return;
        api('/api/me').then(function (r) { if (!r.user) sessionLost(); }, function () { /* réseau instable : on réessaiera */ });
      };
      S.pollTimer = setInterval(check, 45000);
      S.onVis = function () { if (!doc.hidden) check(); };
      doc.addEventListener('visibilitychange', S.onVis);
      window.addEventListener('online', check);
      S.checkNow = check;
    }
    function stopPolling() {
      if (S.pollTimer) clearInterval(S.pollTimer); S.pollTimer = null;
      if (S.onVis) doc.removeEventListener('visibilitychange', S.onVis);
      if (S.checkNow) window.removeEventListener('online', S.checkNow);
    }
    function hello() { return h('p', { class: 'muted', text: t('hello', { name: S.user.firstName }) }); }

    /* ---------- Écran : choix de la prestation ---------- */
    function viewService() {
      var box = msgBox(); takeFlash(box);
      var cats = [['hair', 'nav.hair'], ['care', 'nav.care'], ['packs', 'nav.packs']];
      var form = h('form', { novalidate: true });
      var labelMap = [];
      cats.forEach(function (c) {
        var fs = h('fieldset', { class: 'opt-list' }, h('legend', { text: t(c[1]) }));
        salon.services.filter(function (s) { return s.cat === c[0]; }).forEach(function (s) {
          var inp = h('input', { type: 'radio', name: 'svc', value: s.id, checked: S.serviceId === s.id ? true : null });
          inp.addEventListener('change', function () { S.serviceId = s.id; S.slots = null; S.time = ''; });
          var nameEl = h('span', { class: 'o-name' }), subEl = h('span', { class: 'o-sub' }), priceEl = h('span', { class: 'o-price' });
          labelMap.push(function () { nameEl.textContent = RC.svcText(s, 'name'); subEl.textContent = RC.fmtDur(s.minutes); priceEl.textContent = RC.fmtPrice(s); });
          fs.appendChild(h('label', { class: 'opt' }, inp, h('span', { class: 'o-main' }, nameEl, subEl), priceEl));
        });
        form.appendChild(fs);
      });
      function fill() { labelMap.forEach(function (f) { f(); }); Array.prototype.forEach.call(form.querySelectorAll('legend'), function (lg, i) { lg.textContent = t(cats[i][1]); }); }
      fill(); langRefresh = fill;
      var next = h('button', { class: 'btn btn-primary', type: 'submit', i18n: 'btn.next' });
      form.appendChild(box);
      form.appendChild(h('div', { class: 'row-actions' }, next));
      form.addEventListener('submit', function (ev) {
        ev.preventDefault();
        if (!S.serviceId) { setMsg(box, 'err', 'err.BAD_REQUEST'); var f = form.querySelector('input'); if (f) f.focus(); return; }
        show('slot', '#date');
      });
      app.appendChild(h('h2', { i18n: 'svc.title' }));
      app.appendChild(hello());
      app.appendChild(form);
      app.appendChild(accountPanel());
    }

    /* ---------- Écran : date et créneau ---------- */
    function viewSlot() {
      var svc = svcById(S.serviceId);
      var now = RC.parisNow();
      var maxDate = RC.addDays(now.date, salon.booking.maxAdvanceDays);
      if (!S.date || S.date < now.date) S.date = now.date;
      var dateIn = h('input', { class: 'input', id: 'date', name: 'date', type: 'date', min: now.date, max: maxDate, value: S.date, required: true });
      var box = msgBox(); takeFlash(box);
      var slotsBox = h('div', { 'aria-live': 'polite' });
      var next = h('button', { class: 'btn btn-primary', type: 'submit', i18n: 'btn.next', disabled: !S.time });
      var summary = h('p', { class: 'muted' });
      var upd = function () { summary.textContent = RC.svcText(svc, 'name') + ' · ' + RC.fmtDur(svc.minutes) + ' · ' + RC.fmtPrice(svc); };
      upd();
      function renderSlots() {
        slotsBox.textContent = '';
        if (S.slots === 'loading') { slotsBox.appendChild(h('p', { class: 'muted' }, h('span', { class: 'spinner', 'aria-hidden': 'true' }), ' ' + t('slot.loading'))); return; }
        if (S.slotsErr) {
          slotsBox.appendChild(h('p', { class: 'msg err', role: 'alert', text: t(errKey(S.slotsErr)) }));
          slotsBox.appendChild(h('button', { class: 'btn btn-ghost-dark btn-sm', type: 'button', text: t('off.retry'), onclick: loadSlots }));
          return;
        }
        if (!S.slots) return;
        if (!S.slots.length) { slotsBox.appendChild(h('p', { class: 'msg', text: t('slot.none') })); return; }
        var fs = h('fieldset', { class: 'slots', role: 'radiogroup' }, h('legend', { class: 'sr-only', text: t('slot.pick') }));
        S.slots.forEach(function (tm) {
          var inp = h('input', { type: 'radio', name: 'time', value: tm, checked: S.time === tm ? true : null });
          inp.addEventListener('change', function () { S.time = tm; next.disabled = false; });
          fs.appendChild(h('label', { class: 'slot' }, inp, h('span', { text: tm })));
        });
        slotsBox.appendChild(fs);
      }
      function loadSlots() {
        var date = dateIn.value;
        if (!date || date < now.date || date > maxDate) { S.slots = []; renderSlots(); return; }
        S.date = date; S.slots = 'loading'; S.slotsErr = null; renderSlots();
        api('/api/slots?service=' + encodeURIComponent(svc.id) + '&date=' + date).then(function (r) {
          if (dateIn.value !== r.date) return; /* réponse périmée */
          S.slots = r.slots; S.slotsErr = null;
          if (S.time && S.slots.indexOf(S.time) < 0) { S.time = ''; next.disabled = true; }
          renderSlots();
        }, function (e) { if (dateIn.value !== date) return; S.slots = null; S.slotsErr = e; renderSlots(); });
      }
      dateIn.addEventListener('change', function () { S.time = ''; next.disabled = true; loadSlots(); });
      window.addEventListener('online', loadSlots); cleanups.push(function () { window.removeEventListener('online', loadSlots); });
      langRefresh = function () { upd(); renderSlots(); };
      var back = h('button', { class: 'btn btn-ghost-dark', type: 'button', i18n: 'btn.back', onclick: function () { show('service'); } });
      var form = h('form', { novalidate: true }, summary, field('date', 'f.date', dateIn), h('p', { class: 'lab', i18n: 'slot.pick' }), slotsBox, box, h('div', { class: 'row-actions' }, back, next));
      form.addEventListener('submit', function (ev) {
        ev.preventDefault();
        if (!S.time) { setMsg(box, 'err', 'err.BAD_REQUEST'); return; }
        show('confirm');
      });
      app.appendChild(h('h2', { i18n: 'slot.title' }));
      app.appendChild(form);
      if (S.slots && S.slots !== 'loading') renderSlots(); else loadSlots();
    }

    /* ---------- Écran : confirmation ---------- */
    function viewConfirm() {
      var svc = svcById(S.serviceId);
      var box = msgBox(); takeFlash(box);
      var dd = {};
      var list = h('dl', { class: 'summary' });
      [['sum.service', 'svc'], ['sum.date', 'date'], ['sum.time', 'time'], ['sum.duration', 'dur'], ['sum.price', 'price']].forEach(function (r) {
        dd[r[1]] = h('dd');
        list.appendChild(h('div', null, h('dt', { i18n: r[0] }), dd[r[1]]));
      });
      var fill = function () {
        dd.svc.textContent = RC.svcText(svc, 'name'); dd.date.textContent = RC.fmtDate(S.date); dd.time.textContent = S.time;
        dd.dur.textContent = RC.fmtDur(svc.minutes); dd.price.textContent = RC.fmtPrice(svc);
      };
      fill(); langRefresh = fill;
      var ok = h('button', { class: 'btn btn-primary', type: 'submit', i18n: 'btn.confirm' });
      var back = h('button', { class: 'btn btn-ghost-dark', type: 'button', i18n: 'btn.back', onclick: function () { show('slot'); } });
      var form = h('form', { novalidate: true }, list, h('p', { class: 'muted small', i18n: 'confirm.note' }), box, h('div', { class: 'row-actions' }, back, ok));
      form.addEventListener('submit', function (ev) {
        ev.preventDefault();
        if (S.busy) return;
        if (!navigator.onLine) { setMsg(box, 'err', 'offline.form'); return; }
        setMsg(box, '', null); setBusy(ok, true);
        api('/api/appointments', { method: 'POST', body: { serviceId: S.serviceId, date: S.date, time: S.time }, timeout: 20000 }).then(function (r) {
          S.busy = false; S.last = r.appointment; S.time = ''; S.slots = null;
          return loadAppts().then(function () { show('done'); });
        }, function (e) {
          setBusy(ok, false);
          if (e.code === 'UNAUTHENTICATED') return sessionLost();
          if (e.code === 'TIMEOUT' || e.code === 'NETWORK') { setMsg(box, 'err', 'unstable'); loadAppts(); return; }
          setMsg(box, 'err', errKey(e));
          if (e.code === 'SLOT_TAKEN') { S.slots = null; S.time = ''; S.flash = { kind: 'err', key: 'err.SLOT_TAKEN' }; show('slot', '#date'); }
        });
      });
      app.appendChild(h('h2', { i18n: 'confirm.title' }));
      app.appendChild(form);
    }

    function viewDone() {
      var a = S.last, svc = svcById(a.serviceId);
      var p = h('p');
      var detail = h('p', { class: 'summary' });
      var fill = function () {
        p.textContent = t('done.p', { name: S.user.firstName });
        detail.textContent = RC.svcText(svc, 'name') + ' · ' + RC.fmtDate(a.date) + ' · ' + a.time;
      };
      fill(); langRefresh = fill;
      app.appendChild(h('h2', { i18n: 'done.title' }));
      app.appendChild(p); app.appendChild(detail);
      app.appendChild(h('div', { class: 'row-actions' }, h('button', { class: 'btn btn-primary', type: 'button', i18n: 'btn.another', onclick: function () { S.serviceId = null; show('service'); } })));
      app.appendChild(accountPanel());
    }

    /* ---------- Mes rendez-vous + compte (export, suppression, déconnexion) ---------- */
    function accountPanel() {
      var wrap = h('div');
      wrap.appendChild(h('hr', { class: 'divider' }));
      wrap.appendChild(h('h2', { i18n: 'mine.title' }));
      var box = msgBox();
      var list = h('ul', { class: 'appts' });
      function renderList() {
        list.textContent = '';
        var now = RC.parisNow();
        var upcoming = S.appts.filter(function (a) { return a.date > now.date || (a.date === now.date && a.time >= '00:00'); });
        if (!upcoming.length) { list.appendChild(h('li', { class: 'muted', text: t('mine.none') })); return; }
        upcoming.forEach(function (a) {
          var svc = svcById(a.serviceId);
          var cancel = h('button', { class: 'btn btn-ghost-dark btn-sm', type: 'button', text: t('btn.cancelAppt'), 'aria-label': t('btn.cancelAppt') + ' : ' + (svc ? RC.svcText(svc, 'name') : '') + ' ' + RC.fmtDate(a.date) + ' ' + a.time });
          cancel.addEventListener('click', function () {
            if (S.busy || !window.confirm(t('cancel.ask'))) return;
            setBusy(cancel, true);
            api('/api/appointments?id=' + a.id, { method: 'DELETE' }).then(function () {
              S.busy = false; return loadAppts();
            }).then(function () { renderList(); setMsg(box, 'ok', 'cancel.done'); }, function (e) {
              setBusy(cancel, false);
              if (e.code === 'UNAUTHENTICATED') return sessionLost();
              setMsg(box, 'err', errKey(e));
            });
          });
          list.appendChild(h('li', null, h('span', { text: (svc ? RC.svcText(svc, 'name') : '') + ' · ' + RC.fmtDate(a.date) + ' · ' + a.time }), cancel));
        });
      }
      renderList();
      var prev = langRefresh;
      langRefresh = function () { if (prev) prev(); renderList(); };
      wrap.appendChild(list); wrap.appendChild(box);

      wrap.appendChild(h('hr', { class: 'divider' }));
      wrap.appendChild(h('h2', { i18n: 'account.title' }));
      var tools = h('div', { class: 'account-tools' });
      var out = h('button', { class: 'btn btn-ghost-dark', type: 'button', i18n: 'btn.logout' });
      out.addEventListener('click', function () {
        setBusy(out, true);
        api('/api/logout', { method: 'POST' }).catch(function () { /* hors ligne : le cookie expirera, on quitte quand même l'écran */ }).then(function () {
          S.busy = false; S.user = null; S.appts = []; S.serviceId = null; stopPolling(); S.tab = 'login'; show('auth');
        });
      });
      var exp = h('button', { class: 'btn btn-ghost-dark', type: 'button', i18n: 'btn.export' });
      exp.addEventListener('click', function () {
        api('/api/account/export', { raw: true }).then(function (blob) {
          var url = URL.createObjectURL(blob), a = h('a', { href: url, download: 'mes-donnees-rey-coiffure.json' });
          doc.body.appendChild(a); a.click(); a.remove(); setTimeout(function () { URL.revokeObjectURL(url); }, 2000);
        }, function (e) { if (e.code === 'UNAUTHENTICATED') sessionLost(); else setMsg(box, 'err', errKey(e)); });
      });
      var del = h('button', { class: 'btn btn-danger', type: 'button', i18n: 'btn.delete' });
      tools.appendChild(out); tools.appendChild(exp); tools.appendChild(del);
      wrap.appendChild(tools);
      var delBox = h('div', { hidden: true });
      var delPw = h('input', { class: 'input', id: 'delPw', type: 'password', autocomplete: 'current-password', maxlength: 128, required: true });
      var delGo = h('button', { class: 'btn btn-danger', type: 'submit', i18n: 'btn.delete.confirm' });
      var delForm = h('form', { novalidate: true }, h('p', { i18n: 'del.p' }), field('delPw', 'f.password', delPw), h('div', { class: 'row-actions' }, delGo));
      delForm.addEventListener('submit', function (ev) {
        ev.preventDefault();
        if (S.busy || !delPw.value) return;
        setBusy(delGo, true);
        api('/api/account/delete', { method: 'POST', body: { password: delPw.value } }).then(function () {
          S.busy = false; S.user = null; S.appts = []; S.serviceId = null; stopPolling(); S.tab = 'register';
          S.flash = { kind: 'ok', key: 'del.done' }; show('auth');
        }, function (e) { setBusy(delGo, false); if (e.code === 'UNAUTHENTICATED') return sessionLost(); setMsg(box, 'err', errKey(e)); delPw.focus(); });
      });
      delBox.appendChild(delForm); wrap.appendChild(delBox);
      del.addEventListener('click', function () { delBox.hidden = !delBox.hidden; if (!delBox.hidden) delPw.focus(); });
      return wrap;
    }

    /* ---------- Langue : on met à jour sans rien réinitialiser ---------- */
    RC.onLang(function () {
      setProgress(S.progIndex || 0);
      if (langRefresh) langRefresh();
    });

    /* ---------- Démarrage ---------- */
    RC.api('/api/me').then(function (r) {
      if (r.user) { S.user = r.user; startPolling(); return loadAppts().then(goAfterLogin); }
      show('auth');
    }, function (e) {
      show('auth');
      var f = app.querySelector('form'); if (f) { var b = msgBox('err', errKey(e)); f.insertBefore(b, f.querySelector('.row-actions')); }
    });
  }

  function boot() {
    window.RC.ready.then(function () {
      if (!window.RC.salon()) { app.textContent = ''; app.appendChild(window.RC.h('p', { class: 'msg err', role: 'alert', text: window.RC.t('err.NETWORK') })); return; }
      start();
    });
  }
  if (window.RC) boot(); else window.addEventListener('load', boot);
})();
