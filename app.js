/* Rey Coiffure : script commun à toutes les pages (langue, thème, animations, cookies, hors ligne). */
(function () {
  'use strict';
  var doc = document, root = doc.documentElement;
  var I = window.RC_I18N || { en: {}, fr: {} };
  var reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  var lang = root.lang === 'en' ? 'en' : 'fr';
  var listeners = [];

  function store(k, v) {
    try { if (v === undefined) return localStorage.getItem(k); localStorage.setItem(k, v); } catch (e) { /* indisponible */ }
    return null;
  }
  function $(s, r) { return (r || doc).querySelector(s); }
  function $$(s, r) { return Array.prototype.slice.call((r || doc).querySelectorAll(s)); }

  function t(key, vars) {
    var s = I[lang] && I[lang][key];
    if (s == null) s = I.en[key];
    if (s == null) s = I.fr[key];
    if (s == null) s = key;
    if (vars) s = s.replace(/\{(\w+)\}/g, function (_, k) { return vars[k] != null ? vars[k] : ''; });
    return s;
  }

  /* ---------- Construction d'éléments (jamais d'innerHTML : pas de faille XSS) ---------- */
  function h(tag, attrs) {
    var el = doc.createElement(tag);
    attrs = attrs || {};
    Object.keys(attrs).forEach(function (k) {
      var v = attrs[k];
      if (v == null || v === false) return;
      if (k === 'class') el.className = v;
      else if (k === 'text') el.textContent = v;
      else if (k === 'i18n') { el.setAttribute('data-i18n', v); el.dataset.fr = I.fr[v] != null ? I.fr[v] : t(v); el.textContent = t(v); }
      else if (k.slice(0, 2) === 'on') el.addEventListener(k.slice(2), v);
      else if (v === true) el.setAttribute(k, '');
      else el.setAttribute(k, v);
    });
    for (var i = 2; i < arguments.length; i++) add(el, arguments[i]);
    return el;
  }
  function add(el, c) {
    if (c == null || c === false) return;
    if (Array.isArray(c)) c.forEach(function (x) { add(el, x); });
    else el.appendChild(typeof c === 'string' ? doc.createTextNode(c) : c);
  }

  /* ---------- Traduction du DOM ---------- */
  function applyI18n(scope) {
    scope = scope || doc;
    $$('[data-i18n]', scope).forEach(function (el) {
      var key = el.getAttribute('data-i18n');
      if (el.dataset.fr === undefined) el.dataset.fr = I.fr[key] != null ? I.fr[key] : el.textContent;
      var txt = lang === 'fr' ? el.dataset.fr : (I.en[key] != null ? I.en[key] : el.dataset.fr);
      if (el.textContent !== txt) el.textContent = txt;
    });
    $$('[data-i18n-attr]', scope).forEach(function (el) {
      el._fr = el._fr || {};
      el.getAttribute('data-i18n-attr').split(',').forEach(function (p) {
        var i = p.indexOf(':'); if (i < 1) return;
        var a = p.slice(0, i).trim(), k = p.slice(i + 1).trim();
        if (!(a in el._fr)) el._fr[a] = I.fr[k] != null ? I.fr[k] : el.getAttribute(a);
        el.setAttribute(a, lang === 'fr' ? el._fr[a] : (I.en[k] != null ? I.en[k] : el._fr[a]));
      });
    });
  }

  /* ---------- Données du salon ---------- */
  var salon = null;
  var salonReady = fetch('/salon-data.json', { credentials: 'same-origin' })
    .then(function (r) { if (!r.ok) throw new Error('x'); return r.json(); })
    .then(function (d) { salon = d; return d; })
    .catch(function () { salon = null; return null; });

  function svcText(s, f) { return (s[f] && (s[f][lang] || s[f].fr)) || ''; }
  function cap(s) { return s.charAt(0).toUpperCase() + s.slice(1); }
  function fmtDur(m) { var hh = Math.floor(m / 60), r = m % 60; return hh ? hh + ' h' + (r ? ' ' + r : '') : r + ' min'; }
  function fmtPrice(s) { return t(s.from ? 'price.from' : 'price.fixed', { p: s.price }); }
  function weekday(dow, style) {
    return new Intl.DateTimeFormat(lang, { weekday: style || 'long', timeZone: 'UTC' }).format(new Date(Date.UTC(2024, 0, 7 + dow)));
  }
  function parisNow() {
    var tz = (salon && salon.timezone) || 'Europe/Paris';
    var parts = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date());
    function g(x) { return parts.filter(function (p) { return p.type === x; })[0].value; }
    var date = g('year') + '-' + g('month') + '-' + g('day');
    return { date: date, min: Number(g('hour')) * 60 + Number(g('minute')), dow: new Date(date + 'T00:00:00Z').getUTCDay() };
  }
  function addDays(ymd, n) { var d = new Date(ymd + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
  function toMin(s) { var p = s.split(':'); return Number(p[0]) * 60 + Number(p[1]); }
  function fmtDate(ymd, opts) { return new Intl.DateTimeFormat(lang, opts || { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(ymd + 'T00:00:00Z')); }
  function intervals(ymd) {
    if (!salon || salon.closedDates.indexOf(ymd) >= 0) return [];
    return salon.hours[String(new Date(ymd + 'T00:00:00Z').getUTCDay())] || [];
  }

  function renderServices() {
    if (!salon) return;
    $$('[data-render="services"]').forEach(function (box) {
      var cat = box.getAttribute('data-cat');
      box.textContent = '';
      salon.services.filter(function (s) { return s.cat === cat; }).forEach(function (s, idx) {
        var card = h('article', { class: 'svc reveal' }, h('h3', { text: svcText(s, 'name') }), h('p', { text: svcText(s, 'desc') }));
        if (s.includes) {
          var names = s.includes.map(function (id) { return svcText(salon.services.filter(function (x) { return x.id === id; })[0] || { name: {} }, 'name'); });
          var sum = s.includes.reduce(function (a, id) { var x = salon.services.filter(function (y) { return y.id === id; })[0]; return a + (x ? x.price : 0); }, 0);
          card.appendChild(h('p', { class: 'svc-inc', text: t('svc.inc') + ' ' + names.join(', ') }));
          if (sum > s.price) card.appendChild(h('p', { class: 'svc-save', text: t('svc.save', { n: sum - s.price }) }));
        }
        card.appendChild(h('div', { class: 'svc-meta' }, h('span', { text: fmtDur(s.minutes) }), h('span', { class: 'svc-price', text: fmtPrice(s) })));
        card.appendChild(h('a', { class: 'btn btn-primary btn-sm', href: '/rendez-vous?service=' + encodeURIComponent(s.id), text: t('svc.book') }));
        card.style.transitionDelay = (idx % 3) * 70 + 'ms';
        box.appendChild(card);
      });
    });
    observeReveals();
  }

  function renderHours() {
    if (!salon) return;
    var now = parisNow();
    $$('#hoursTable tbody').forEach(function (tb) {
      tb.textContent = '';
      [1, 2, 3, 4, 5, 6, 0].forEach(function (d) {
        var iv = salon.hours[String(d)] || [];
        var tr = h('tr', { class: d === now.dow ? 'today' : null, 'aria-current': d === now.dow ? 'date' : null },
          h('th', { scope: 'row', text: cap(weekday(d)) }),
          h('td', { text: iv.length ? iv.map(function (x) { return x[0] + ' – ' + x[1]; }).join('\n') : t('hours.closed') }));
        tb.appendChild(tr);
      });
    });
    var badge = $('#openBadge');
    if (!badge) return;
    var today = intervals(now.date), txt = '';
    for (var i = 0; i < today.length; i++) {
      if (now.min >= toMin(today[i][0]) && now.min < toMin(today[i][1])) { txt = t('open.yes', { t: today[i][1] }); break; }
    }
    if (!txt) {
      var next = null;
      for (var n = 0; n < 8 && !next; n++) {
        var ymd = addDays(now.date, n), iv2 = intervals(ymd);
        for (var j = 0; j < iv2.length; j++) {
          if (n > 0 || toMin(iv2[j][0]) > now.min) { next = { n: n, ymd: ymd, at: iv2[j][0] }; break; }
        }
      }
      txt = next ? t('open.next', { d: next.n === 0 ? t('day.today') : next.n === 1 ? t('day.tomorrow') : weekday(new Date(next.ymd + 'T00:00:00Z').getUTCDay()), t: next.at }) : t('open.no');
    }
    badge.textContent = txt;
    badge.hidden = false;
  }

  function renderBinds() {
    if (!salon) return;
    $$('[data-bind]').forEach(function (el) {
      var k = el.getAttribute('data-bind');
      if (k === 'addr') {
        el.textContent = '';
        el.appendChild(doc.createTextNode(salon.address.line1)); el.appendChild(doc.createElement('br')); el.appendChild(doc.createTextNode(salon.address.line2));
      } else if (k === 'phone') {
        el.textContent = salon.phone;
        if (/^[+\d\s().-]{6,}$/.test(salon.phone)) el.setAttribute('href', 'tel:' + salon.phone.replace(/[^\d+]/g, ''));
      }
    });
  }

  /* ---------- Langue ---------- */
  function setLang(l) {
    lang = l === 'en' ? 'en' : 'fr';
    root.lang = lang;
    store('rc_lang', lang);
    applyI18n();
    var b = $('#langBtn');
    if (b) b.firstElementChild.textContent = lang === 'fr' ? 'EN' : 'FR';
    updateThemeBtn();
    renderAll();
    listeners.forEach(function (fn) { try { fn(lang); } catch (e) { /* un écouteur ne doit jamais casser les autres */ } });
    fixHash();
  }
  function renderAll() { renderServices(); renderHours(); renderBinds(); renderFlip(); renderMap(); }
  function fixHash() {
    var hsh = location.hash.slice(1);
    if (!hsh || hsh.slice(-3) === '-en') return;
    var tgt = lang === 'en' && doc.getElementById(hsh + '-en') ? doc.getElementById(hsh + '-en') : doc.getElementById(hsh);
    if (tgt && tgt.offsetParent !== null) tgt.scrollIntoView();
  }

  /* ---------- Thème ---------- */
  function curTheme() {
    var a = root.getAttribute('data-theme');
    return a || (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  }
  function updateThemeBtn() {
    var b = $('#themeBtn'); if (!b) return;
    var dark = curTheme() === 'dark';
    b.setAttribute('aria-pressed', dark ? 'true' : 'false');
    b.setAttribute('aria-label', t(dark ? 'theme.light' : 'theme.dark'));
    var m = $('meta[name="theme-color"]'); if (m) m.setAttribute('content', dark ? '#14100e' : '#f6f1ea');
  }

  /* ---------- En-tête ---------- */
  function initHeader() {
    var header = $('#siteHeader'), nav = $('#mainNav'), burger = $('#burger');
    var path = location.pathname.replace(/\/+$/, '') || '/';
    $$('a[data-nav]').forEach(function (a) { if (a.getAttribute('data-nav') === path) a.setAttribute('aria-current', 'page'); });
    function onScroll() { if (header) header.classList.toggle('scrolled', window.scrollY > 20); }
    window.addEventListener('scroll', onScroll, { passive: true }); onScroll();
    if (burger && nav) {
      function close() { nav.classList.remove('open'); burger.setAttribute('aria-expanded', 'false'); }
      burger.addEventListener('click', function () {
        var open = !nav.classList.contains('open');
        nav.classList.toggle('open', open); burger.setAttribute('aria-expanded', open ? 'true' : 'false');
      });
      nav.addEventListener('click', function (e) { if (e.target.closest('a')) close(); });
      doc.addEventListener('keydown', function (e) { if (e.key === 'Escape' && nav.classList.contains('open')) { close(); burger.focus(); } });
      window.addEventListener('resize', function () { if (window.innerWidth > 860) close(); });
    }
    var lb = $('#langBtn'); if (lb) lb.addEventListener('click', function () { setLang(lang === 'fr' ? 'en' : 'fr'); });
    var tb = $('#themeBtn');
    if (tb) tb.addEventListener('click', function () {
      var next = curTheme() === 'dark' ? 'light' : 'dark';
      root.setAttribute('data-theme', next); store('rc_theme', next); updateThemeBtn();
    });
    if (window.matchMedia) {
      var mq = window.matchMedia('(prefers-color-scheme: dark)');
      var ch = function () { updateThemeBtn(); };
      if (mq.addEventListener) mq.addEventListener('change', ch); else if (mq.addListener) mq.addListener(ch);
    }
    var y = $('#year'); if (y) y.textContent = new Date().getFullYear();
  }

  /* ---------- Animations d'apparition ---------- */
  var io = null;
  function observeReveals() {
    var els = $$('.reveal:not(.in)');
    if (!els.length) return;
    if (!('IntersectionObserver' in window)) { els.forEach(function (e) { e.classList.add('in'); }); return; }
    if (!io) {
      io = new IntersectionObserver(function (entries) {
        entries.forEach(function (en) { if (en.isIntersecting) { en.target.classList.add('in'); io.unobserve(en.target); } });
      }, { threshold: 0.12, rootMargin: '0px 0px -6% 0px' });
    }
    els.forEach(function (e) { io.observe(e); });
  }
  function initReveal() {
    root.classList.add('rv');
    $$('.univ-grid .reveal').forEach(function (e, i) { e.style.transitionDelay = i * 90 + 'ms'; });
    observeReveals();
    window.addEventListener('beforeprint', function () { $$('.reveal').forEach(function (e) { e.classList.add('in'); }); });
  }

  function initHeroTitle() {
    var el = $('[data-letters]'); if (!el) return;
    var txt = el.getAttribute('data-letters'), n = 0;
    el.textContent = '';
    txt.split(' ').forEach(function (word, wi) {
      var w = h('span', { class: 'w', 'aria-hidden': 'true' });
      word.split('').forEach(function (ch) { var l = h('span', { class: 'l', text: ch }); l.style.setProperty('--i', n++); w.appendChild(l); });
      if (wi) el.appendChild(doc.createTextNode(' '));
      el.appendChild(w);
    });
    if (reduced) return;
    el.classList.add('pre');
    void el.offsetWidth;
    requestAnimationFrame(function () { el.classList.add('go'); el.classList.remove('pre'); });
  }

  /* ---------- Section épinglée : 4 étapes avec carte qui se retourne ---------- */
  var pin = { cur: -1, rot: 0, front: 'A' };
  var ICONS = [
    '<rect x="4" y="5" width="16" height="15" rx="3"/><path d="M4 10h16M9 3v4M15 3v4"/>',
    '<path d="M12 3l7 3v5c0 5-3 8-7 10-4-2-7-5-7-10V6l7-3z"/><path d="M9 12l2 2 4-4"/>',
    '<circle cx="6" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M8.5 8l11 9M8.5 16l11-9"/>',
    '<path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8L12 3zM19 16l.8 2.2L22 19l-2.2.8L19 22l-.8-2.2L16 19l2.2-.8L19 16z"/>'
  ];
  function iconSvg(i) {
    var s = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
    s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('fill', 'none'); s.setAttribute('stroke', 'currentColor');
    s.setAttribute('stroke-width', '1.5'); s.setAttribute('stroke-linecap', 'round'); s.setAttribute('stroke-linejoin', 'round'); s.setAttribute('aria-hidden', 'true');
    // Contenu SVG statique et maîtrisé (jamais de données utilisateur) : on l'analyse via DOMParser.
    var parsed = new DOMParser().parseFromString('<svg xmlns="http://www.w3.org/2000/svg">' + ICONS[i] + '</svg>', 'image/svg+xml').documentElement;
    Array.prototype.slice.call(parsed.childNodes).forEach(function (node) { s.appendChild(doc.importNode(node, true)); });
    return s;
  }
  function fillFace(face, i) {
    face.textContent = '';
    face.appendChild(iconSvg(i));
    face.appendChild(h('div', { class: 'face-n', text: t('steps.' + (i + 1) + '.h') }));
    face.appendChild(h('div', { class: 'face-s', text: '0' + (i + 1) + ' / 04' }));
  }
  function renderFlip() {
    if (pin.cur < 0) return;
    fillFace($('#face' + pin.front), pin.cur);
  }
  function setStep(i, first) {
    var sec = $('#etapes'); if (!sec || i === pin.cur) return;
    var prev = pin.cur;
    pin.cur = i;
    $$('.pin-step', sec).forEach(function (s, k) { s.classList.toggle('on', k === i); });
    $$('#pinDots button', sec).forEach(function (b, k) { if (k === i) b.setAttribute('aria-current', 'step'); else b.removeAttribute('aria-current'); });
    var num = $('#pinNum'); if (num) num.textContent = '0' + (i + 1);
    var flip = $('#flip');
    if (first || !flip) { fillFace($('#faceA'), i); pin.front = 'A'; sec.setAttribute('data-step', i); applyStepBg(sec, i, true); return; }
    var hidden = $('#face' + (pin.front === 'A' ? 'B' : 'A'));
    fillFace(hidden, i);
    pin.rot += i > prev ? 180 : -180;
    flip.style.transform = 'rotateY(' + pin.rot + 'deg)';
    pin.front = pin.front === 'A' ? 'B' : 'A';
    applyStepBg(sec, i, false);
  }
  function applyStepBg(sec, i, instant) {
    var base = $('.pin-base', sec), rev = $('.pin-reveal', sec);
    var colour = 'var(--c' + i + ')';
    if (instant || reduced || !rev.animate) { base.style.setProperty('--stepc', colour); return; }
    rev.style.setProperty('--revc', colour);
    var a = rev.animate([{ clipPath: 'circle(0% at 72% 50%)' }, { clipPath: 'circle(150% at 72% 50%)' }], { duration: 750, easing: 'cubic-bezier(.25,.75,.2,1)' });
    function done() { base.style.setProperty('--stepc', colour); rev.style.setProperty('--revc', 'transparent'); }
    a.onfinish = done; a.oncancel = done;
    rev.style.setProperty('clip-path', 'circle(150% at 72% 50%)');
    a.finished && a.finished.then(function () { rev.style.removeProperty('clip-path'); }, function () { rev.style.removeProperty('clip-path'); });
  }
  function initPinned() {
    var sec = $('#etapes'); if (!sec) return;
    var pinEl = $('.pin', sec);
    setStep(0, true);
    var ticking = false;
    function update() {
      ticking = false;
      if (getComputedStyle(pinEl).position !== 'sticky') return;
      var total = sec.offsetHeight - window.innerHeight;
      if (total <= 0) return;
      var top = sec.getBoundingClientRect().top;
      var p = Math.max(0, Math.min(0.999, -top / total));
      setStep(Math.min(3, Math.floor(p * 4)), false);
    }
    window.addEventListener('scroll', function () { if (!ticking) { ticking = true; requestAnimationFrame(update); } }, { passive: true });
    window.addEventListener('resize', update);
    $$('#pinDots button', sec).forEach(function (b) {
      b.addEventListener('click', function () {
        var i = Number(b.getAttribute('data-go'));
        if (getComputedStyle(pinEl).position !== 'sticky') { $$('.pin-step', sec)[i].scrollIntoView({ block: 'center' }); return; }
        var total = sec.offsetHeight - window.innerHeight;
        var y = sec.getBoundingClientRect().top + window.scrollY + total * ((i + 0.5) / 4);
        window.scrollTo({ top: y, behavior: reduced ? 'auto' : 'smooth' });
      });
    });
    update();
  }

  /* ---------- Cartes inclinables (souris uniquement) ---------- */
  function initTilt() {
    if (reduced) return;
    $$('.tilt').forEach(function (c) {
      c.addEventListener('pointermove', function (e) {
        if (e.pointerType !== 'mouse') return;
        var r = c.getBoundingClientRect(), x = (e.clientX - r.left) / r.width - 0.5, y = (e.clientY - r.top) / r.height - 0.5;
        c.style.transform = 'perspective(900px) translateY(-6px) rotateX(' + (-y * 8).toFixed(2) + 'deg) rotateY(' + (x * 8).toFixed(2) + 'deg)';
      });
      c.addEventListener('pointerleave', function () { c.style.transform = ''; });
    });
  }

  /* ---------- Cookies : refuser = accepter, mêmes boutons ---------- */
  function getConsent() {
    try {
      var c = JSON.parse(store('rc_consent'));
      if (c && c.v === 1 && Date.now() - c.ts < 182 * 864e5) return c;
    } catch (e) { /* aucun choix valide */ }
    return null;
  }
  function saveConsent(maps) {
    store('rc_consent', JSON.stringify({ v: 1, ts: Date.now(), maps: !!maps }));
    var box = $('#consent'); if (box) box.hidden = true;
    renderMap();
  }
  function openConsent(focus) {
    var box = $('#consent'); if (!box) return;
    var c = getConsent();
    $('#ccMaps').checked = !!(c && c.maps);
    $('#consentDetail').hidden = true; $('#ccSave').hidden = true; $('#ccCustom').setAttribute('aria-expanded', 'false');
    box.hidden = false;
    if (focus) { var tt = $('#consentTitle'); tt.setAttribute('tabindex', '-1'); tt.focus(); }
  }
  function initConsent() {
    var box = $('#consent'); if (!box) return;
    $('#ccRefuse').addEventListener('click', function () { saveConsent(false); });
    $('#ccAccept').addEventListener('click', function () { saveConsent(true); });
    $('#ccCustom').addEventListener('click', function () {
      var d = $('#consentDetail'), show = d.hidden;
      d.hidden = !show; $('#ccSave').hidden = !show; this.setAttribute('aria-expanded', show ? 'true' : 'false');
    });
    $('#ccSave').addEventListener('click', function () { saveConsent($('#ccMaps').checked); });
    $$('[data-open-consent]').forEach(function (b) { b.addEventListener('click', function () { openConsent(true); }); });
    if (!getConsent()) openConsent(false);
  }
  function renderMap() {
    var box = $('#mapBox');
    if (!box || !salon) return;
    var url = salon.mapEmbedUrl || '';
    if (url.indexOf('https://www.google.com/maps/embed') !== 0) { box.hidden = true; return; }
    var c = getConsent();
    box.textContent = '';
    if (c && c.maps) {
      box.appendChild(h('iframe', { src: url, title: t('map.title'), loading: 'lazy', referrerpolicy: 'no-referrer', allowfullscreen: true }));
    } else {
      box.appendChild(h('div', { class: 'map-ask' }, h('p', { text: t('map.ask') }),
        h('button', { class: 'btn btn-ghost-dark btn-sm', type: 'button', text: t('map.btn'), onclick: function () { saveConsent(true); } })));
    }
    box.hidden = false;
  }

  /* ---------- Réseau : mode avion, connexion lente ---------- */
  function initOffline() {
    var bar = $('#offlineBar');
    function upd() { if (bar) bar.hidden = navigator.onLine; root.classList.toggle('is-offline', !navigator.onLine); }
    window.addEventListener('online', upd); window.addEventListener('offline', upd); upd();
    var rb = $('#reloadBtn'); if (rb) rb.addEventListener('click', function () { location.reload(); });
    if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
      window.addEventListener('load', function () { navigator.serviceWorker.register('/sw.js').catch(function () { /* facultatif */ }); });
    }
  }

  /* Appel API : délai maximum, une nouvelle tentative pour les lectures, erreurs claires. */
  function api(path, opts) {
    opts = opts || {};
    var method = opts.method || 'GET';
    if (!navigator.onLine) return Promise.reject({ code: 'OFFLINE' });
    function once() {
      var ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
      var timer = setTimeout(function () { if (ctrl) ctrl.abort(); }, opts.timeout || 15000);
      return fetch(path, {
        method: method, credentials: 'same-origin', cache: 'no-store', signal: ctrl ? ctrl.signal : undefined,
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'rey-fetch' },
        body: opts.body ? JSON.stringify(opts.body) : undefined
      }).then(function (res) {
        clearTimeout(timer);
        var ct = res.headers.get('content-type') || '';
        if (opts.raw && res.ok) return res.blob();
        return (ct.indexOf('json') >= 0 ? res.json() : Promise.resolve(null)).catch(function () { return null; }).then(function (data) {
          if (!res.ok) throw { code: (data && data.error) || 'SERVER_ERROR', status: res.status };
          return data;
        });
      }, function (e) {
        clearTimeout(timer);
        throw { code: e && e.name === 'AbortError' ? 'TIMEOUT' : 'NETWORK' };
      });
    }
    return once().catch(function (e) {
      if (method === 'GET' && (e.code === 'NETWORK' || e.code === 'TIMEOUT') && navigator.onLine) return once();
      throw e;
    });
  }

  /* ---------- Exposition pour booking.js ---------- */
  window.RC = {
    t: t, h: h, api: api, store: store, applyI18n: applyI18n, svcText: svcText, fmtDur: fmtDur, fmtPrice: fmtPrice,
    fmtDate: fmtDate, parisNow: parisNow, addDays: addDays, reduced: reduced,
    lang: function () { return lang; }, onLang: function (fn) { listeners.push(fn); },
    salon: function () { return salon; }, ready: salonReady
  };

  /* ---------- Démarrage ---------- */
  initHeader();
  initOffline();
  applyI18n();
  var lb0 = $('#langBtn'); if (lb0) lb0.firstElementChild.textContent = lang === 'fr' ? 'EN' : 'FR';
  updateThemeBtn();
  initReveal();
  initHeroTitle();
  initPinned();
  initTilt();
  initConsent();
  salonReady.then(function () { renderAll(); fixHash(); window.dispatchEvent(new Event('rc:ready')); });
  setInterval(function () { if (!doc.hidden) renderHours(); }, 60000);
})();
