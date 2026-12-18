'use strict';
// Tests de l'API : node test/run.js
process.env.MAIL_TRANSPORT = 'memory';
const assert = require('node:assert/strict');
const { createApp, outbox } = require('../server.js');

const { server } = createApp({ dbPath: ':memory:', mail: 'memory' });
let base = '';
const H = { 'Content-Type': 'application/json', 'X-Requested-With': 'rey-fetch' };
const jar = () => ({ cookie: '' });
async function call(method, path, body, j, extra) {
  const res = await fetch(base + path, { method, headers: Object.assign({}, H, j && j.cookie ? { Cookie: j.cookie } : {}, extra || {}), body: body ? JSON.stringify(body) : undefined });
  const sc = res.headers.get('set-cookie');
  if (j && sc) j.cookie = sc.split(';')[0].endsWith('=') ? '' : sc.split(';')[0];
  let data = null; try { data = await res.json(); } catch (_) { /* pas de JSON */ }
  return { status: res.status, data, headers: res.headers };
}
const lastCode = () => /(\d{6})/.exec(outbox[outbox.length - 1].text)[1];
let n = 0;
const ok = (name) => console.log('  ✓ ' + name) || n++;

function nextOpenDay() { // prochain mardi (jour ouvré) dans le futur
  const d = new Date(); d.setUTCDate(d.getUTCDate() + 3);
  while (d.getUTCDay() !== 2) d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

(async () => {
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = 'http://127.0.0.1:' + server.address().port;
  const A = jar(), B = jar();
  const email = 'Test.User@Example.com';

  // Pages et en-têtes de sécurité
  for (const p of ['/', '/coiffures', '/soins', '/forfaits', '/rendez-vous', '/confidentialite']) {
    const r = await fetch(base + p); assert.equal(r.status, 200, p);
    const html = await r.text(); assert.ok(html.includes('Rey Coiffure'), p); assert.ok(!html.includes('<!--#include'), 'include non résolu ' + p);
    assert.ok(r.headers.get('content-security-policy').includes("script-src 'self'"));
    assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(r.headers.get('x-frame-options'), 'DENY');
  }
  ok('6 pages servies avec CSP et en-têtes de sécurité');
  assert.equal((await fetch(base + '/inconnu')).status, 404);
  assert.equal((await fetch(base + '/..%2fserver.js')).status, 404);
  assert.equal((await fetch(base + '/%2e%2e/server.js')).status, 404);
  assert.equal((await fetch(base + '/data/rey.sqlite')).status, 404);
  assert.equal((await fetch(base + '/.env')).status, 404);
  ok('fichiers sensibles et traversée de dossiers refusés');

  // CSRF
  let r = await fetch(base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  assert.equal(r.status, 403);
  r = await call('POST', '/api/login', {}, null, { Origin: 'https://evil.example' });
  assert.equal(r.status, 403);
  ok('requêtes sans en-tête de confiance ou d\'une autre origine refusées (CSRF)');

  // Inscription : validations
  r = await call('POST', '/api/register', { email: 'x', firstName: 'A', password: 'abcdefghijkl', agree: true }, A); assert.equal(r.data.error, 'EMAIL_INVALID');
  r = await call('POST', '/api/register', { email, firstName: 'Léa', password: 'court', agree: true }, A); assert.equal(r.data.error, 'PASSWORD_SHORT');
  r = await call('POST', '/api/register', { email, firstName: 'Léa', password: 'azertyuiop', agree: true }, A); assert.equal(r.data.error, 'PASSWORD_WEAK');
  r = await call('POST', '/api/register', { email, firstName: 'Léa', password: 'motdepasse', agree: true }, A); assert.equal(r.data.error, 'PASSWORD_WEAK');
  r = await call('POST', '/api/register', { email, firstName: 'Léa', password: 'password1234', agree: false }, A); assert.equal(r.data.error, 'AGREE_REQUIRED');
  r = await call('POST', '/api/register', { email, firstName: 'Léa', password: 'password123', agree: true }, A); assert.equal(r.data.error, 'PASSWORD_WEAK');
  ok('validation inscription (e-mail, longueur, mots de passe faibles, consentement)');

  // Inscription OK + code 2FA
  r = await call('POST', '/api/register', { email, firstName: 'Léa', password: 'Une phrase longue 2026', agree: true, lang: 'fr' }, A);
  assert.equal(r.status, 200); assert.ok(r.data.challengeId); assert.deepEqual(Object.keys(r.data), ['challengeId'], 'le code ne doit jamais être dans la réponse');
  assert.equal(outbox.length, 1); assert.equal(outbox[0].to, 'test.user@example.com');
  const ch1 = r.data.challengeId;
  r = await call('GET', '/api/me', null, A); assert.equal(r.data.user, null);
  ok('inscription : code envoyé par e-mail uniquement, pas de session avant validation');

  // Mauvais code, puis bon code
  r = await call('POST', '/api/verify', { challengeId: ch1, code: '000000' }, A);
  if (lastCode() !== '000000') assert.equal(r.data.error, 'BAD_CODE');
  r = await call('POST', '/api/verify', { challengeId: ch1, code: lastCode() }, A);
  assert.equal(r.status, 200); assert.equal(r.data.user.firstName, 'Léa');
  assert.ok(A.cookie.startsWith('rc_sid='));
  const setCookie = (await call('POST', '/api/logout', null, jar())).headers.get('set-cookie') || '';
  assert.ok(/HttpOnly/i.test(setCookie) && /SameSite=Strict/i.test(setCookie));
  r = await call('GET', '/api/me', null, A); assert.equal(r.data.user.email, 'test.user@example.com');
  ok('code valide : session créée (cookie HttpOnly, SameSite=Strict)');

  // Blocage après 5 mauvais codes
  const C = jar();
  r = await call('POST', '/api/login', { email, password: 'Une phrase longue 2026' }, C); const chX = r.data.challengeId;
  const real = lastCode(); const wrong = real === '111111' ? '222222' : '111111';
  for (let i = 0; i < 5; i++) { r = await call('POST', '/api/verify', { challengeId: chX, code: wrong }, C); assert.equal(r.data.error, 'BAD_CODE'); }
  r = await call('POST', '/api/verify', { challengeId: chX, code: real }, C); assert.equal(r.data.error, 'TOO_MANY_ATTEMPTS');
  r = await call('POST', '/api/verify', { challengeId: chX, code: real }, C); assert.equal(r.data.error, 'CODE_EXPIRED');
  ok('code bloqué après 5 essais, même avec le bon code ensuite');

  // Identifiants faux
  r = await call('POST', '/api/login', { email, password: 'mauvais mot de passe' }, B); assert.equal(r.status, 401); assert.equal(r.data.error, 'INVALID_CREDENTIALS');
  r = await call('POST', '/api/login', { email: 'inconnu@example.com', password: 'mauvais mot de passe' }, B); assert.equal(r.data.error, 'INVALID_CREDENTIALS');
  ok('connexion refusée avec un message identique (compte existant ou non)');

  // Deux appareils
  r = await call('POST', '/api/login', { email, password: 'Une phrase longue 2026' }, B); const chB = r.data.challengeId;
  r = await call('POST', '/api/verify', { challengeId: chB, code: lastCode() }, B);
  assert.equal(r.status, 409); assert.equal(r.data.error, 'ALREADY_ACTIVE'); assert.equal(B.cookie, '');
  r = await call('GET', '/api/me', null, A); assert.ok(r.data.user, 'appareil A toujours connecté tant que B n\'a pas confirmé');
  r = await call('POST', '/api/verify', { challengeId: chB, code: lastCode(), takeover: true }, B); assert.equal(r.status, 200);
  r = await call('GET', '/api/me', null, A); assert.equal(r.data.user, null, 'A doit être déconnecté');
  r = await call('GET', '/api/appointments', null, A); assert.equal(r.status, 401);
  r = await call('GET', '/api/me', null, B); assert.ok(r.data.user);
  ok('une seule session : le second appareil doit confirmer, le premier est alors déconnecté');

  // Créneaux et rendez-vous
  const day = nextOpenDay();
  r = await call('GET', `/api/slots?service=coupe-femme&date=${day}`, null, B); assert.ok(r.data.slots.includes('09:00'));
  assert.ok(!r.data.slots.includes('12:30'), 'une coupe d\'1 h ne peut pas commencer à 12:30 (fermeture)');
  r = await call('GET', '/api/slots?service=x&date=' + day, null, B); assert.equal(r.status, 400);
  r = await call('GET', '/api/slots?service=coupe-femme&date=2020-01-01', null, B); assert.deepEqual(r.data.slots, []);
  const sunday = (() => { const d = new Date(day + 'T00:00:00Z'); while (d.getUTCDay() !== 0) d.setUTCDate(d.getUTCDate() + 1); return d.toISOString().slice(0, 10); })();
  r = await call('GET', `/api/slots?service=coupe-femme&date=${sunday}`, null, B); assert.deepEqual(r.data.slots, []);
  ok('créneaux : horaires d\'ouverture, durée de la prestation, dimanche fermé, passé exclu');

  r = await call('POST', '/api/appointments', { serviceId: 'coupe-femme', date: day, time: '09:00' }, null); assert.equal(r.status, 401);
  r = await call('POST', '/api/appointments', { serviceId: 'coupe-femme', date: day, time: '09:15' }, B); assert.equal(r.data.error, 'SLOT_TAKEN');
  r = await call('POST', '/api/appointments', { serviceId: 'coupe-femme', date: day, time: '09:00' }, B); assert.equal(r.status, 201);
  r = await call('POST', '/api/appointments', { serviceId: 'brushing', date: day, time: '09:30' }, B); assert.equal(r.data.error, 'OVERLAP_SELF');
  ok('réservation : créneau invalide refusé, chevauchement avec soi-même refusé');

  // Capacité (2 coiffeurs) : un second client prend 09:00, un troisième est refusé
  const D = jar();
  await call('POST', '/api/register', { email: 'deux@example.com', firstName: 'Dan', password: 'Un autre mot de passe 1', agree: true }, D);
  r = await call('POST', '/api/verify', { challengeId: (await call('POST', '/api/login', { email: 'deux@example.com', password: 'Un autre mot de passe 1' }, jar())).data.challengeId, code: lastCode() }, D); assert.equal(r.status, 200);
  r = await call('POST', '/api/appointments', { serviceId: 'coupe-femme', date: day, time: '09:00' }, D); assert.equal(r.status, 201);
  const E = jar();
  await call('POST', '/api/register', { email: 'trois@example.com', firstName: 'Eve', password: 'Encore un mot de passe 2', agree: true }, E);
  r = await call('POST', '/api/verify', { challengeId: (await call('POST', '/api/login', { email: 'trois@example.com', password: 'Encore un mot de passe 2' }, jar())).data.challengeId, code: lastCode() }, E); assert.equal(r.status, 200);
  r = await call('POST', '/api/appointments', { serviceId: 'coupe-femme', date: day, time: '09:00' }, E); assert.equal(r.data.error, 'SLOT_TAKEN');
  r = await call('GET', `/api/slots?service=coupe-femme&date=${day}`, null, E); assert.ok(!r.data.slots.includes('09:00') && !r.data.slots.includes('09:30'));
  ok('capacité du salon : jamais plus de 2 rendez-vous en même temps');

  // Double clic simultané : un seul rendez-vous créé
  const F = jar();
  await call('POST', '/api/register', { email: 'quatre@example.com', firstName: 'Fay', password: 'Mot de passe numéro 4', agree: true }, F);
  await call('POST', '/api/verify', { challengeId: (await call('POST', '/api/login', { email: 'quatre@example.com', password: 'Mot de passe numéro 4' }, jar())).data.challengeId, code: lastCode() }, F);
  const day2 = (() => { const d = new Date(day + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + 1); return d.toISOString().slice(0, 10); })();
  const res = await Promise.all([1, 2, 3].map(() => call('POST', '/api/appointments', { serviceId: 'coupe-homme', date: day2, time: '10:00' }, F)));
  assert.equal(res.filter((x) => x.status === 201).length, 1);
  ok('envois simultanés (double clic) : un seul rendez-vous créé');

  // Mes rendez-vous, annulation
  r = await call('GET', '/api/appointments', null, B); assert.equal(r.data.appointments.length, 1);
  const id = r.data.appointments[0].id;
  r = await call('DELETE', '/api/appointments?id=' + id, null, D); assert.equal(r.data.error, 'NOT_FOUND', 'on ne peut pas annuler le rendez-vous d\'un autre');
  r = await call('DELETE', '/api/appointments?id=' + id, null, B); assert.equal(r.status, 200);
  ok('annulation : uniquement ses propres rendez-vous');

  // Export + suppression
  r = await call('GET', '/api/account/export', null, B); assert.equal(r.status, 200); assert.equal(r.data.account.email, 'test.user@example.com'); assert.ok(!JSON.stringify(r.data).includes('s1$'));
  r = await call('POST', '/api/account/delete', { password: 'faux' }, B); assert.equal(r.status, 401);
  r = await call('POST', '/api/account/delete', { password: 'Une phrase longue 2026' }, B); assert.equal(r.status, 200);
  r = await call('GET', '/api/me', null, B); assert.equal(r.data.user, null);
  r = await call('POST', '/api/login', { email, password: 'Une phrase longue 2026' }, jar()); assert.equal(r.status, 401);
  ok('export des données, suppression du compte (mot de passe exigé)');

  // Inscription avec e-mail existant : même réponse, aucune fuite
  r = await call('POST', '/api/register', { email: 'deux@example.com', firstName: 'Zed', password: 'Mot de passe quelconque 9', agree: true }, jar());
  assert.equal(r.status, 200); assert.ok(r.data.challengeId);
  r = await call('POST', '/api/verify', { challengeId: r.data.challengeId, code: '123456' }, jar()); assert.equal(r.data.error, 'BAD_CODE');
  ok('inscription avec un e-mail déjà utilisé : réponse identique (pas d\'énumération de comptes)');

  // Limitation de débit
  const L = jar(); let limited = false;
  for (let i = 0; i < 12; i++) { r = await call('POST', '/api/login', { email: 'rate@example.com', password: 'x'.repeat(12) }, L); if (r.status === 429) limited = true; }
  assert.ok(limited); ok('limitation du nombre de tentatives de connexion (429)');

  // Corps invalide / trop gros
  r = await fetch(base + '/api/login', { method: 'POST', headers: H, body: '{pas du json' }); assert.equal(r.status, 400);
  r = await fetch(base + '/api/login', { method: 'POST', headers: H, body: JSON.stringify({ x: 'a'.repeat(20000) }) }).catch(() => ({ status: 413 })); assert.ok([413].includes(r.status));
  ok('JSON invalide et corps trop volumineux refusés');

  console.log(`\n${n} groupes de tests réussis.`);
  server.close();
  process.exit(0);
})().catch((e) => { console.error('\n✗ ÉCHEC :', e); process.exit(1); });
