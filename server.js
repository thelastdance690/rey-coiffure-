'use strict';
/**
 * Rey Coiffure : serveur web + API.
 * - Aucune dépendance côté serveur sauf nodemailer (envoi du code de connexion).
 * - Toutes les clés/secrets viennent de variables d'environnement (.env), jamais du navigateur.
 */
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

/* ---------- Configuration ---------- */
function loadEnv(file) {
  try {
    const txt = fs.readFileSync(file, 'utf8');
    for (const raw of txt.split(/\r?\n/)) {
      const line = raw.trim();
      if (!line || line.startsWith('#')) continue;
      const i = line.indexOf('=');
      if (i < 1) continue;
      const k = line.slice(0, i).trim();
      let v = line.slice(i + 1).trim();
      if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
      if (!(k in process.env)) process.env[k] = v;
    }
  } catch (_) { /* pas de .env : on utilise les variables du système */ }
}
loadEnv(path.join(__dirname, '.env'));

const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, 'public');
const VIEWS_DIR = path.join(ROOT, 'views');
const SALON = JSON.parse(fs.readFileSync(path.join(PUBLIC_DIR, 'salon-data.json'), 'utf8'));
const TZ = SALON.timezone || 'Europe/Paris';

const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const CODE_TTL_MS = 10 * 60 * 1000;
const COOKIE = 'rc_sid';
const PAGES = {
  '/': 'index', '/coiffures': 'coiffures', '/soins': 'soins', '/forfaits': 'forfaits',
  '/rendez-vous': 'rendez-vous', '/confidentialite': 'confidentialite', '/hors-ligne': 'hors-ligne'
};
const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.avif': 'image/avif', '.woff2': 'font/woff2', '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json', '.txt': 'text/plain; charset=utf-8'
};
const COMMON_PASSWORDS = new Set(['password', 'motdepasse', '1234567890', '123456789012', 'azertyuiop', 'qwertyuiop', 'password123', 'azerty1234', 'reycoiffure']);

/* ---------- Utilitaires ---------- */
const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
const safeEq = (a, b) => {
  const A = Buffer.from(String(a)), B = Buffer.from(String(b));
  return A.length === B.length && crypto.timingSafeEqual(A, B);
};
const toMin = (hhmm) => { const [h, m] = hhmm.split(':').map(Number); return h * 60 + m; };
const dayNum = (ymd) => { const [y, m, d] = ymd.split('-').map(Number); return Date.UTC(y, m - 1, d) / 86400000; };
const ymdFromDayNum = (n) => new Date(n * 86400000).toISOString().slice(0, 10);

function parisNow() {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
  }).formatToParts(new Date());
  const g = (t) => parts.find((p) => p.type === t).value;
  return { date: `${g('year')}-${g('month')}-${g('day')}`, min: Number(g('hour')) * 60 + Number(g('minute')) };
}
function validDate(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(s + 'T00:00:00Z');
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}
const dow = (ymd) => new Date(ymd + 'T00:00:00Z').getUTCDay();
const serviceById = (id) => SALON.services.find((s) => s.id === id);
const minToHHMM = (m) => String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');

/* ---------- Mots de passe (scrypt) ---------- */
function hashPassword(pw) {
  return new Promise((resolve, reject) => {
    const salt = crypto.randomBytes(16);
    crypto.scrypt(pw, salt, 64, { N: 16384, r: 8, p: 1 }, (err, key) => {
      if (err) return reject(err);
      resolve(`s1$${salt.toString('hex')}$${key.toString('hex')}`);
    });
  });
}
function checkPassword(pw, stored) {
  return new Promise((resolve) => {
    const parts = String(stored || '').split('$');
    if (parts.length !== 3 || parts[0] !== 's1') return resolve(false);
    const salt = Buffer.from(parts[1], 'hex'), expected = Buffer.from(parts[2], 'hex');
    crypto.scrypt(pw, salt, expected.length, { N: 16384, r: 8, p: 1 }, (err, key) => {
      resolve(!err && key.length === expected.length && crypto.timingSafeEqual(key, expected));
    });
  });
}
const DUMMY_HASH = 's1$' + '00'.repeat(16) + '$' + '00'.repeat(64);
function passwordProblem(pw, email) {
  if (typeof pw !== 'string') return 'PASSWORD_WEAK';
  if (pw.length < 10) return 'PASSWORD_SHORT';
  if (pw.length > 128) return 'PASSWORD_LONG';
  const low = pw.toLowerCase();
  if (COMMON_PASSWORDS.has(low) || low === email || /^(.)\1+$/.test(pw)) return 'PASSWORD_WEAK';
  return null;
}

/* ---------- Limiteur de débit (en mémoire) ---------- */
const buckets = new Map();
function allow(key, max, windowMs) {
  const now = Date.now();
  let b = buckets.get(key);
  if (!b || b.reset < now) { b = { n: 0, reset: now + windowMs }; buckets.set(key, b); }
  b.n += 1;
  return b.n <= max;
}

/* ---------- E-mail ---------- */
const outbox = []; // utilisé par les tests (MAIL_TRANSPORT=memory)
let transporter = null;
function setupMail() {
  const mode = process.env.MAIL_TRANSPORT || (process.env.SMTP_URL || process.env.SMTP_HOST ? 'smtp' : 'console');
  if (mode === 'smtp') {
    const nodemailer = require('nodemailer');
    transporter = process.env.SMTP_URL
      ? nodemailer.createTransport(process.env.SMTP_URL)
      : nodemailer.createTransport({
        host: process.env.SMTP_HOST, port: Number(process.env.SMTP_PORT || 587),
        secure: process.env.SMTP_SECURE === 'true',
        auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS } : undefined
      });
  }
  return mode;
}
let MAIL_MODE = 'console';
async function sendMail(to, subject, text) {
  if (MAIL_MODE === 'memory') { outbox.push({ to, subject, text }); return; }
  if (MAIL_MODE === 'smtp') {
    await transporter.sendMail({ from: process.env.MAIL_FROM || 'Rey Coiffure <no-reply@example.com>', to, subject, text });
    return;
  }
  console.log(`\n[MAIL DE TEST - non envoyé] À : ${to}\nObjet : ${subject}\n${text}\n`);
}
function codeMail(lang, code, firstName) {
  if (lang === 'en') {
    return [`Your Rey Coiffure code: ${code}`,
      `Hello ${firstName},\n\nYour verification code is ${code}.\nIt is valid for 10 minutes. Never share it with anyone.\n\nIf you did not try to sign in, ignore this message.\n\nRey Coiffure`];
  }
  return [`Votre code Rey Coiffure : ${code}`,
    `Bonjour ${firstName},\n\nVotre code de vérification est ${code}.\nIl est valable 10 minutes. Ne le communiquez à personne.\n\nSi vous n'êtes pas à l'origine de cette demande, ignorez ce message.\n\nRey Coiffure`];
}

/* ---------- Réponses HTTP ---------- */
function securityHeaders(res) {
  res.setHeader('Content-Security-Policy', [
    "default-src 'self'", "script-src 'self'", "style-src 'self'", "img-src 'self' data:", "font-src 'self'",
    "connect-src 'self'", 'frame-src https://www.google.com https://maps.google.com', "object-src 'none'",
    "base-uri 'self'", "form-action 'self'", "frame-ancestors 'none'", "manifest-src 'self'", "worker-src 'self'"
  ].join('; '));
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), interest-cohort=()');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  res.removeHeader('X-Powered-By');
}
function sendJson(res, status, obj, extra) {
  const body = JSON.stringify(obj);
  res.writeHead(status, Object.assign({
    'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Length': Buffer.byteLength(body)
  }, extra || {}));
  res.end(body);
}
class HttpError extends Error { constructor(status, code) { super(code); this.status = status; this.code = code; } }
function readJson(req) {
  return new Promise((resolve, reject) => {
    const type = String(req.headers['content-type'] || '');
    if (!type.startsWith('application/json')) return reject(new HttpError(415, 'BAD_REQUEST'));
    let size = 0; const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > 10 * 1024) { reject(new HttpError(413, 'BAD_REQUEST')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      try {
        const v = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
        if (v === null || typeof v !== 'object' || Array.isArray(v)) throw new Error('x');
        resolve(v);
      } catch (_) { reject(new HttpError(400, 'BAD_REQUEST')); }
    });
    req.on('error', () => reject(new HttpError(400, 'BAD_REQUEST')));
  });
}
function parseCookies(req) {
  const out = {};
  for (const part of String(req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}
function clientIp(req) {
  if (process.env.TRUST_PROXY === '1') {
    const xf = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
    if (xf) return xf;
  }
  return req.socket.remoteAddress || 'unknown';
}
function cookieHeader(value, maxAgeSec) {
  const secure = process.env.NODE_ENV === 'production' || process.env.COOKIE_SECURE === 'true';
  return `${COOKIE}=${value}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAgeSec}${secure ? '; Secure' : ''}`;
}

/* ---------- Application ---------- */
function createApp(options = {}) {
  const PROD = process.env.NODE_ENV === 'production';
  MAIL_MODE = options.mail || setupMail();
  if (PROD && MAIL_MODE !== 'smtp') throw new Error('En production, configurez SMTP_URL (ou SMTP_HOST) pour envoyer les codes de connexion.');
  let SECRET = process.env.APP_SECRET || '';
  if (PROD && SECRET.length < 32) throw new Error('En production, APP_SECRET doit contenir au moins 32 caractères.');
  if (!SECRET) SECRET = crypto.randomBytes(32).toString('hex');

  const dbFile = options.dbPath || process.env.DB_PATH || path.join(ROOT, 'data', 'rey.sqlite');
  if (dbFile !== ':memory:') fs.mkdirSync(path.dirname(dbFile), { recursive: true });
  const db = new DatabaseSync(dbFile);
  db.exec(`
    PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS users(
      id INTEGER PRIMARY KEY AUTOINCREMENT, email TEXT NOT NULL UNIQUE, first_name TEXT NOT NULL,
      pass_hash TEXT NOT NULL, verified INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS challenges(
      id TEXT PRIMARY KEY, user_id INTEGER REFERENCES users(id) ON DELETE CASCADE, code_hash TEXT NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0, sends INTEGER NOT NULL DEFAULT 1, last_sent INTEGER NOT NULL, expires_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS sessions(
      user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, token_hash TEXT NOT NULL,
      created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS appointments(
      id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      service_id TEXT NOT NULL, date TEXT NOT NULL, start_min INTEGER NOT NULL, minutes INTEGER NOT NULL, created_at INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS idx_appt_date ON appointments(date);
    CREATE INDEX IF NOT EXISTS idx_appt_user ON appointments(user_id);
  `);

  const q = {
    userByEmail: db.prepare('SELECT * FROM users WHERE email = ?'),
    userById: db.prepare('SELECT * FROM users WHERE id = ?'),
    insertUser: db.prepare('INSERT INTO users(email, first_name, pass_hash, verified, created_at) VALUES(?,?,?,0,?)'),
    updateUnverified: db.prepare('UPDATE users SET first_name = ?, pass_hash = ?, created_at = ? WHERE id = ? AND verified = 0'),
    verifyUser: db.prepare('UPDATE users SET verified = 1 WHERE id = ?'),
    insertChallenge: db.prepare('INSERT INTO challenges(id, user_id, code_hash, last_sent, expires_at) VALUES(?,?,?,?,?)'),
    getChallenge: db.prepare('SELECT * FROM challenges WHERE id = ?'),
    bumpAttempts: db.prepare('UPDATE challenges SET attempts = attempts + 1 WHERE id = ?'),
    resendChallenge: db.prepare('UPDATE challenges SET code_hash = ?, attempts = 0, sends = sends + 1, last_sent = ?, expires_at = ? WHERE id = ?'),
    delChallenge: db.prepare('DELETE FROM challenges WHERE id = ?'),
    delUserChallenges: db.prepare('DELETE FROM challenges WHERE user_id = ?'),
    putSession: db.prepare('INSERT OR REPLACE INTO sessions(user_id, token_hash, created_at, expires_at) VALUES(?,?,?,?)'),
    getSessionByUser: db.prepare('SELECT * FROM sessions WHERE user_id = ?'),
    sessionUser: db.prepare('SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires_at > ?'),
    delSession: db.prepare('DELETE FROM sessions WHERE user_id = ?'),
    dayAppts: db.prepare('SELECT start_min, minutes FROM appointments WHERE date = ?'),
    userDayAppts: db.prepare('SELECT start_min, minutes FROM appointments WHERE date = ? AND user_id = ?'),
    userAppts: db.prepare('SELECT id, service_id, date, start_min, minutes FROM appointments WHERE user_id = ? ORDER BY date, start_min'),
    insertAppt: db.prepare('INSERT INTO appointments(user_id, service_id, date, start_min, minutes, created_at) VALUES(?,?,?,?,?,?)'),
    getAppt: db.prepare('SELECT * FROM appointments WHERE id = ? AND user_id = ?'),
    delAppt: db.prepare('DELETE FROM appointments WHERE id = ? AND user_id = ?'),
    delUser: db.prepare('DELETE FROM users WHERE id = ?')
  };

  function purge() {
    const now = Date.now();
    db.prepare('DELETE FROM challenges WHERE expires_at < ?').run(now);
    db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(now);
    db.prepare('DELETE FROM users WHERE verified = 0 AND created_at < ?').run(now - 24 * 3600 * 1000);
    const cutoff = ymdFromDayNum(dayNum(parisNow().date) - 365);
    db.prepare('DELETE FROM appointments WHERE date < ?').run(cutoff); // conservation limitée à 12 mois
    for (const [k, b] of buckets) if (b.reset < now) buckets.delete(k);
  }
  purge();
  const purgeTimer = setInterval(purge, 60 * 60 * 1000);
  purgeTimer.unref();

  /* ----- Créneaux ----- */
  const B = SALON.booking;
  function intervalsFor(date) {
    if (SALON.closedDates.includes(date)) return [];
    return (SALON.hours[String(dow(date))] || []).map(([a, b]) => [toMin(a), toMin(b)]);
  }
  function concurrencyAt(rows, t) { return rows.filter((r) => r.start_min <= t && t < r.start_min + r.minutes).length; }
  function fits(rows, start, minutes) {
    const end = start + minutes;
    const points = [start, ...rows.filter((r) => r.start_min > start && r.start_min < end).map((r) => r.start_min)];
    return points.every((t) => concurrencyAt(rows, t) < B.capacity);
  }
  function slotsFor(date, minutes) {
    const now = parisNow();
    const maxDate = ymdFromDayNum(dayNum(now.date) + B.maxAdvanceDays);
    if (date < now.date || date > maxDate) return [];
    const rows = q.dayAppts.all(date);
    const out = [];
    for (const [a, b] of intervalsFor(date)) {
      for (let s = a; s + minutes <= b; s += B.slotStepMin) {
        if (date === now.date && s < now.min + B.leadMinutes) continue;
        if (fits(rows, s, minutes)) out.push(minToHHMM(s));
      }
    }
    return out;
  }

  /* ----- Session ----- */
  function currentUser(req) {
    const tok = parseCookies(req)[COOKIE];
    if (!tok || !/^[a-f0-9]{64}$/.test(tok)) return null;
    return q.sessionUser.get(sha256(tok), Date.now()) || null;
  }
  const publicUser = (u) => ({ firstName: u.first_name, email: u.email });
  function requireUser(req) {
    const u = currentUser(req);
    if (!u) throw new HttpError(401, 'UNAUTHENTICATED');
    return u;
  }

  /* ----- Codes de vérification ----- */
  const codeHash = (id, code) => crypto.createHmac('sha256', SECRET).update(id + ':' + code).digest('hex');
  const newCode = () => String(crypto.randomInt(0, 1000000)).padStart(6, '0');
  async function startChallenge(user, lang) {
    const id = crypto.randomBytes(18).toString('hex');
    const code = newCode();
    q.insertChallenge.run(id, user.id, codeHash(id, code), Date.now(), Date.now() + CODE_TTL_MS);
    const [subject, text] = codeMail(lang, code, user.first_name);
    await sendMail(user.email, subject, text);
    return id;
  }
  function fakeChallenge() {
    const id = crypto.randomBytes(18).toString('hex');
    q.insertChallenge.run(id, null, codeHash(id, 'x' + crypto.randomBytes(8).toString('hex')), Date.now(), Date.now() + CODE_TTL_MS);
    return id;
  }

  const cleanLang = (l) => (l === 'en' ? 'en' : 'fr');
  const emailOk = (e) => typeof e === 'string' && e.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(e);
  const normEmail = (e) => String(e || '').trim().toLowerCase();

  /* ----- Routes API ----- */
  const routes = {};
  const route = (method, p, fn) => { routes[method + ' ' + p] = fn; };

  route('GET', '/api/me', async (req, res) => {
    const u = currentUser(req);
    sendJson(res, 200, { user: u ? publicUser(u) : null });
  });

  route('POST', '/api/register', async (req, res, ctx) => {
    if (!allow('reg:ip:' + ctx.ip, 20, 3600e3)) throw new HttpError(429, 'RATE_LIMIT');
    const b = await readJson(req);
    const email = normEmail(b.email), first = String(b.firstName || '').trim();
    if (!emailOk(email)) throw new HttpError(400, 'EMAIL_INVALID');
    if (first.length < 1 || first.length > 40 || /[<>]/.test(first)) throw new HttpError(400, 'NAME_INVALID');
    if (b.agree !== true) throw new HttpError(400, 'AGREE_REQUIRED');
    const pwProblem = passwordProblem(b.password, email);
    if (pwProblem) throw new HttpError(400, pwProblem);
    if (!allow('reg:email:' + email, 5, 3600e3)) throw new HttpError(429, 'RATE_LIMIT');
    const lang = cleanLang(b.lang);
    const existing = q.userByEmail.get(email);
    const hash = await hashPassword(b.password);
    let challengeId;
    if (!existing) {
      const r = q.insertUser.run(email, first, hash, Date.now());
      challengeId = await startChallenge({ id: Number(r.lastInsertRowid), email, first_name: first }, lang);
    } else if (!existing.verified) {
      q.updateUnverified.run(first, hash, Date.now(), existing.id);
      challengeId = await startChallenge({ id: existing.id, email, first_name: first }, lang);
    } else {
      // Compte déjà actif : on ne révèle rien dans la réponse, on prévient simplement la personne par e-mail.
      challengeId = fakeChallenge();
      const note = lang === 'en'
        ? 'Someone tried to create a Rey Coiffure account with this address, which already has one. Please sign in instead. If this was not you, you can ignore this message.'
        : "Quelqu'un a essayé de créer un compte Rey Coiffure avec cette adresse, qui en possède déjà un. Connectez-vous plutôt. Si ce n'était pas vous, ignorez ce message.";
      sendMail(email, 'Rey Coiffure', note).catch(() => {});
    }
    sendJson(res, 200, { challengeId });
  });

  route('POST', '/api/login', async (req, res, ctx) => {
    if (!allow('login:ip:' + ctx.ip, 30, 15 * 60e3)) throw new HttpError(429, 'RATE_LIMIT');
    const b = await readJson(req);
    const email = normEmail(b.email);
    if (!emailOk(email) || typeof b.password !== 'string' || b.password.length > 128) throw new HttpError(401, 'INVALID_CREDENTIALS');
    if (!allow('login:email:' + email, 8, 15 * 60e3)) throw new HttpError(429, 'RATE_LIMIT');
    const user = q.userByEmail.get(email);
    const ok = await checkPassword(b.password, user ? user.pass_hash : DUMMY_HASH);
    if (!user || !ok) throw new HttpError(401, 'INVALID_CREDENTIALS');
    const challengeId = await startChallenge(user, cleanLang(b.lang));
    sendJson(res, 200, { challengeId });
  });

  route('POST', '/api/resend', async (req, res, ctx) => {
    if (!allow('resend:ip:' + ctx.ip, 15, 3600e3)) throw new HttpError(429, 'RATE_LIMIT');
    const b = await readJson(req);
    const ch = typeof b.challengeId === 'string' ? q.getChallenge.get(b.challengeId) : null;
    if (!ch || ch.expires_at < Date.now()) throw new HttpError(400, 'CODE_EXPIRED');
    if (Date.now() - ch.last_sent < 30e3) throw new HttpError(429, 'RESEND_WAIT');
    if (ch.sends >= 5) throw new HttpError(429, 'RATE_LIMIT');
    const user = ch.user_id ? q.userById.get(ch.user_id) : null;
    const code = newCode();
    q.resendChallenge.run(codeHash(ch.id, code), Date.now(), Date.now() + CODE_TTL_MS, ch.id);
    if (user) {
      const [subject, text] = codeMail(cleanLang(b.lang), code, user.first_name);
      await sendMail(user.email, subject, text);
    }
    sendJson(res, 200, { ok: true });
  });

  route('POST', '/api/verify', async (req, res, ctx) => {
    if (!allow('verify:ip:' + ctx.ip, 40, 15 * 60e3)) throw new HttpError(429, 'RATE_LIMIT');
    const b = await readJson(req);
    const code = String(b.code || '').replace(/\s/g, '');
    const ch = typeof b.challengeId === 'string' ? q.getChallenge.get(b.challengeId) : null;
    if (!ch || ch.expires_at < Date.now()) throw new HttpError(400, 'CODE_EXPIRED');
    if (ch.attempts >= 5) { q.delChallenge.run(ch.id); throw new HttpError(429, 'TOO_MANY_ATTEMPTS'); }
    if (!/^\d{6}$/.test(code) || !safeEq(codeHash(ch.id, code), ch.code_hash) || !ch.user_id) {
      q.bumpAttempts.run(ch.id);
      throw new HttpError(400, 'BAD_CODE');
    }
    const user = q.userById.get(ch.user_id);
    if (!user) throw new HttpError(400, 'CODE_EXPIRED');
    const active = q.getSessionByUser.get(user.id);
    if (active && active.expires_at > Date.now() && b.takeover !== true) throw new HttpError(409, 'ALREADY_ACTIVE');
    q.verifyUser.run(user.id);
    q.delUserChallenges.run(user.id);
    const token = crypto.randomBytes(32).toString('hex');
    q.putSession.run(user.id, sha256(token), Date.now(), Date.now() + SESSION_TTL_MS); // remplace toute autre session
    sendJson(res, 200, { user: publicUser(user) }, { 'Set-Cookie': cookieHeader(token, SESSION_TTL_MS / 1000) });
  });

  route('POST', '/api/logout', async (req, res) => {
    const u = currentUser(req);
    if (u) q.delSession.run(u.id);
    sendJson(res, 200, { ok: true }, { 'Set-Cookie': cookieHeader('', 0) });
  });

  route('GET', '/api/slots', async (req, res, ctx) => {
    if (!allow('slots:ip:' + ctx.ip, 120, 60e3)) throw new HttpError(429, 'RATE_LIMIT');
    const svc = serviceById(ctx.url.searchParams.get('service'));
    const date = ctx.url.searchParams.get('date');
    if (!svc || !validDate(date)) throw new HttpError(400, 'BAD_REQUEST');
    sendJson(res, 200, { date, slots: slotsFor(date, svc.minutes) });
  });

  route('GET', '/api/appointments', async (req, res) => {
    const u = requireUser(req);
    sendJson(res, 200, {
      appointments: q.userAppts.all(u.id).map((a) => ({ id: a.id, serviceId: a.service_id, date: a.date, time: minToHHMM(a.start_min), minutes: a.minutes })),
      now: parisNow()
    });
  });

  route('POST', '/api/appointments', async (req, res, ctx) => {
    const u = requireUser(req);
    if (!allow('book:user:' + u.id, 20, 3600e3)) throw new HttpError(429, 'RATE_LIMIT');
    const b = await readJson(req);
    const svc = serviceById(b.serviceId);
    if (!svc || !validDate(b.date) || typeof b.time !== 'string' || !/^\d{2}:\d{2}$/.test(b.time)) throw new HttpError(400, 'BAD_REQUEST');
    const now = parisNow();
    const upcoming = q.userAppts.all(u.id).filter((a) => a.date > now.date || (a.date === now.date && a.start_min + a.minutes > now.min));
    if (upcoming.length >= B.maxUpcomingPerUser) throw new HttpError(409, 'TOO_MANY_APPOINTMENTS');
    db.exec('BEGIN IMMEDIATE');
    try {
      if (!slotsFor(b.date, svc.minutes).includes(b.time)) throw new HttpError(409, 'SLOT_TAKEN');
      const start = toMin(b.time);
      const mine = q.userDayAppts.all(b.date, u.id);
      if (mine.some((r) => r.start_min < start + svc.minutes && r.start_min + r.minutes > start)) throw new HttpError(409, 'OVERLAP_SELF');
      const r = q.insertAppt.run(u.id, svc.id, b.date, start, svc.minutes, Date.now());
      db.exec('COMMIT');
      sendJson(res, 201, { appointment: { id: Number(r.lastInsertRowid), serviceId: svc.id, date: b.date, time: b.time, minutes: svc.minutes } });
    } catch (e) { db.exec('ROLLBACK'); throw e; }
  });

  route('DELETE', '/api/appointments', async (req, res, ctx) => {
    const u = requireUser(req);
    const id = Number(ctx.url.searchParams.get('id'));
    const a = Number.isInteger(id) ? q.getAppt.get(id, u.id) : null;
    if (!a) throw new HttpError(404, 'NOT_FOUND');
    const now = parisNow();
    const diffMin = (dayNum(a.date) * 1440 + a.start_min) - (dayNum(now.date) * 1440 + now.min);
    if (diffMin < B.cancelHours * 60) throw new HttpError(409, 'CANCEL_TOO_LATE');
    q.delAppt.run(id, u.id);
    sendJson(res, 200, { ok: true });
  });

  route('GET', '/api/account/export', async (req, res) => {
    const u = requireUser(req);
    const data = {
      exportedAt: new Date().toISOString(),
      account: { firstName: u.first_name, email: u.email, createdAt: new Date(u.created_at).toISOString() },
      appointments: q.userAppts.all(u.id).map((a) => ({ service: a.service_id, date: a.date, time: minToHHMM(a.start_min), minutes: a.minutes }))
    };
    const body = JSON.stringify(data, null, 2);
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Disposition': 'attachment; filename="mes-donnees-rey-coiffure.json"', 'Cache-Control': 'no-store' });
    res.end(body);
  });

  route('POST', '/api/account/delete', async (req, res, ctx) => {
    const u = requireUser(req);
    if (!allow('del:user:' + u.id, 5, 3600e3)) throw new HttpError(429, 'RATE_LIMIT');
    const b = await readJson(req);
    if (typeof b.password !== 'string' || !(await checkPassword(b.password, u.pass_hash))) throw new HttpError(401, 'INVALID_CREDENTIALS');
    q.delUser.run(u.id); // supprime aussi session, codes et rendez-vous (ON DELETE CASCADE)
    sendJson(res, 200, { ok: true }, { 'Set-Cookie': cookieHeader('', 0) });
  });

  async function handleApi(req, res, url) {
    const ctx = { url, ip: clientIp(req) };
    if (req.method === 'OPTIONS') throw new HttpError(405, 'BAD_REQUEST');
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      // Protection CSRF : cookie SameSite=Strict + en-tête personnalisé + contrôle de l'origine.
      if (req.headers['x-requested-with'] !== 'rey-fetch') throw new HttpError(403, 'FORBIDDEN');
      const origin = req.headers.origin;
      if (origin) {
        let host = '';
        try { host = new URL(origin).host; } catch (_) { /* invalide */ }
        if (host !== req.headers.host) throw new HttpError(403, 'FORBIDDEN');
      }
    }
    const fn = routes[req.method + ' ' + url.pathname];
    if (!fn) throw new HttpError(404, 'NOT_FOUND');
    await fn(req, res, ctx);
  }

  /* ----- Pages et fichiers statiques ----- */
  const partialCache = {};
  const partial = (n) => (partialCache[n] = partialCache[n] || fs.readFileSync(path.join(VIEWS_DIR, 'partials', n + '.html'), 'utf8'));
  const pageCache = {};
  function renderPage(name) {
    if (pageCache[name] && PROD) return pageCache[name];
    let html = fs.readFileSync(path.join(VIEWS_DIR, name + '.html'), 'utf8');
    html = html.replace(/<!--#include (\w+)-->/g, (_, n) => partial(n));
    const entry = { html: Buffer.from(html), etag: '"' + sha256(html).slice(0, 20) + '"' };
    pageCache[name] = entry;
    return entry;
  }
  function serveBuffer(req, res, buf, etag, type, cache) {
    if (req.headers['if-none-match'] === etag) { res.writeHead(304, { ETag: etag, 'Cache-Control': cache }); return res.end(); }
    res.writeHead(200, { 'Content-Type': type, 'Content-Length': buf.length, ETag: etag, 'Cache-Control': cache });
    res.end(req.method === 'HEAD' ? undefined : buf);
  }
  function serveStatic(req, res, pathname) {
    let rel;
    try { rel = decodeURIComponent(pathname); } catch (_) { throw new HttpError(400, 'BAD_REQUEST'); }
    if (rel.includes('\0') || rel.split('/').some((seg) => seg.startsWith('.'))) throw new HttpError(404, 'NOT_FOUND');
    const file = path.normalize(path.join(PUBLIC_DIR, rel));
    if (!file.startsWith(PUBLIC_DIR + path.sep)) throw new HttpError(404, 'NOT_FOUND');
    let st;
    try { st = fs.statSync(file); } catch (_) { throw new HttpError(404, 'NOT_FOUND'); }
    if (!st.isFile()) throw new HttpError(404, 'NOT_FOUND');
    const ext = path.extname(file).toLowerCase();
    if (!MIME[ext]) throw new HttpError(404, 'NOT_FOUND');
    const etag = `"${st.size.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}"`;
    const cache = ext === '.woff2' ? 'public, max-age=31536000, immutable' : 'no-cache';
    serveBuffer(req, res, fs.readFileSync(file), etag, MIME[ext], cache);
  }

  const server = http.createServer(async (req, res) => {
    securityHeaders(res);
    try {
      const url = new URL(req.url, 'http://localhost');
      if (url.pathname.startsWith('/api/')) return await handleApi(req, res, url);
      if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'BAD_REQUEST');
      const clean = url.pathname.length > 1 ? url.pathname.replace(/\/+$/, '') : '/';
      if (PAGES[clean]) {
        const p = renderPage(PAGES[clean]);
        return serveBuffer(req, res, p.html, p.etag, MIME['.html'], 'no-cache');
      }
      serveStatic(req, res, url.pathname);
    } catch (e) {
      const isApi = String(req.url).startsWith('/api/');
      const status = e instanceof HttpError ? e.status : 500;
      if (!(e instanceof HttpError)) console.error('Erreur serveur :', e && e.message);
      if (isApi) return sendJson(res, status, { error: e instanceof HttpError ? e.code : 'SERVER_ERROR' });
      if (status === 404) {
        const p = renderPage('hors-ligne');
        res.writeHead(404, { 'Content-Type': MIME['.html'], 'Cache-Control': 'no-store' });
        return res.end(p.html);
      }
      res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Erreur');
    }
  });
  server.headersTimeout = 15000;
  server.requestTimeout = 20000;
  server.on('close', () => { clearInterval(purgeTimer); try { db.close(); } catch (_) { /* déjà fermée */ } });
  return { server, db, outbox };
}

if (require.main === module) {
  const { server } = createApp();
  const port = Number(process.env.PORT) || 3000;
  server.listen(port, process.env.HOST || '0.0.0.0', () => console.log(`Rey Coiffure : http://localhost:${port}`));
}
module.exports = { createApp, outbox };
