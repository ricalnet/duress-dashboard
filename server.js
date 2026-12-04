'use strict';
require('dotenv').config();
const crypto = require('crypto');
const { execFile } = require('child_process');
const { promisify } = require('util');
const execFileP = promisify(execFile);
const express = require('express');
const session = require('express-session');
const helmet = require('helmet');
const { Issuer, generators, custom } = require('openid-client');
const audit = require('./audit');
const ui = require('./ui');
const { notify, describe: ntfyDescribe } = require('./ntfy');
const emailGuard = require('./email-guard');
const fs = require('fs');
const nodePath = require('path');
const shown = (n) => (process.env.LOG_USERNAMES === 'false' ? '***' : n);

custom.setHttpOptionsDefaults({ timeout: 15000 });

const {
  PORT = 3000, BASE_URL, AUTHENTIK_URL, AUTHENTIK_APP_SLUG,
  OIDC_CLIENT_ID, OIDC_CLIENT_SECRET, AUTHENTIK_API_TOKEN,
  SESSION_SECRET, REVOKE_SESSIONS = 'true', SESSION_TTL_MINUTES = '30',
} = process.env;

for (const k of ['BASE_URL', 'AUTHENTIK_URL', 'AUTHENTIK_APP_SLUG', 'OIDC_CLIENT_ID',
  'OIDC_CLIENT_SECRET', 'AUTHENTIK_API_TOKEN', 'SESSION_SECRET']) {
  if (!process.env[k]) { console.error(`Env ${k} belum diisi`); process.exit(1); }
}
const AK = AUTHENTIK_URL.replace(/\/$/, '');

const NC_MODE = (process.env.NEXTCLOUD_MODE || '').toLowerCase();
const NC = (process.env.NEXTCLOUD_URL || '').replace(/\/$/, '');
const NC_USER = process.env.NEXTCLOUD_SVC_USER || '';
const NC_PASS = process.env.NEXTCLOUD_SVC_PASSWORD || '';
const NC_CONTAINER = process.env.NEXTCLOUD_CONTAINER || '';
const NC_RUNTIME = process.env.CONTAINER_RUNTIME || 'podman';
const NC_UID_FIELD = process.env.NEXTCLOUD_UID_FIELD || 'username';
const BRIDGE_URL = (process.env.NEXTCLOUD_BRIDGE_URL || '').replace(/\/$/, '');
const BRIDGE_TOKEN = process.env.BRIDGE_TOKEN || '';
const MATRIX_MODE = (process.env.MATRIX_MODE || '').toLowerCase();
const VAULTWARDEN_MODE = (process.env.VAULTWARDEN_MODE || '').toLowerCase();
if (NC_MODE && !['bridge', 'occ', 'api'].includes(NC_MODE)) { console.error('NEXTCLOUD_MODE harus bridge, occ, atau api'); process.exit(1); }
if (NC_MODE === 'bridge' && !(BRIDGE_URL && BRIDGE_TOKEN)) { console.error('NEXTCLOUD_BRIDGE_URL/BRIDGE_TOKEN belum diisi'); process.exit(1); }
if (NC_MODE === 'occ' && !NC_CONTAINER) { console.error('NEXTCLOUD_CONTAINER belum diisi'); process.exit(1); }
if (NC_MODE === 'api' && !(NC && NC_USER && NC_PASS)) { console.error('NEXTCLOUD_URL/SVC_USER/SVC_PASSWORD belum diisi'); process.exit(1); }
if (MATRIX_MODE && MATRIX_MODE !== 'bridge') { console.error('MATRIX_MODE harus kosong atau bridge'); process.exit(1); }
if (MATRIX_MODE === 'bridge' && !(BRIDGE_URL && BRIDGE_TOKEN)) { console.error('MATRIX_MODE=bridge butuh NEXTCLOUD_BRIDGE_URL dan BRIDGE_TOKEN'); process.exit(1); }
if (VAULTWARDEN_MODE && VAULTWARDEN_MODE !== 'bridge') { console.error('VAULTWARDEN_MODE harus kosong atau bridge'); process.exit(1); }
if (VAULTWARDEN_MODE === 'bridge' && !(BRIDGE_URL && BRIDGE_TOKEN)) { console.error('VAULTWARDEN_MODE=bridge butuh NEXTCLOUD_BRIDGE_URL dan BRIDGE_TOKEN'); process.exit(1); }
const SESSION_TTL_MS = (Number(SESSION_TTL_MINUTES) >= 5 && Number(SESSION_TTL_MINUTES) <= 1440 ? Number(SESSION_TTL_MINUTES) : 30) * 60 * 1000;
const secure = BASE_URL.startsWith('https://');

async function ak(path, opts = {}) {
  const r = await fetch(`${AK}/api/v3${path}`, {
    ...opts,
    signal: AbortSignal.timeout(15000),
    headers: { Authorization: `Bearer ${AUTHENTIK_API_TOKEN}`, 'Content-Type': 'application/json', ...(opts.headers || {}) },
  });
  if (!r.ok) throw new Error(`Authentik API ${r.status} pada ${opts.method || 'GET'} ${path.split('?')[0]}`);
  return r.status === 204 ? null : r.json();
}

const retry = async (fn) => { try { return await fn(); } catch { await new Promise((r) => setTimeout(r, 400)); return fn(); } };

async function findOwnUser(username) {
  const data = await ak(`/core/users/?username=${encodeURIComponent(username)}&page_size=5`);
  const hits = (data.results || []).filter((u) => u.username === username);
  return hits.length === 1 ? hits[0] : null;
}

const SAFE_UID = /^[A-Za-z0-9][A-Za-z0-9._@-]{0,127}$/;
const occ = (args) => execFileP(NC_RUNTIME, ['exec', '-u', 'www-data', NC_CONTAINER, 'php', 'occ', ...args], { timeout: 30000 });

async function disableNextcloudOcc(uid) {
  if (!SAFE_UID.test(uid)) return 'failed';
  try {
    await occ(['user:disable', uid]);
  } catch (e) {
    const out = `${e.stdout || ''}${e.stderr || ''}`;
    if (/does not exist/i.test(out)) return 'notfound';
    console.error('[duress] occ user:disable gagal:', out.trim().slice(0, 200));
    return 'failed';
  }
  try {
    await occ(['user:auth-tokens:delete', uid, '--last-used-before=2099-01-01']);
  } catch (e) {
    console.error('[duress] occ auth-tokens:delete gagal:', `${e.stdout || ''}${e.stderr || ''}`.trim().slice(0, 200));
  }
  return 'ok';
}

async function disableNextcloudApi(uid) {
  const auth = Buffer.from(`${NC_USER}:${NC_PASS}`).toString('base64');
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const r = await fetch(`${NC}/ocs/v2.php/cloud/users/${encodeURIComponent(uid)}/disable?format=json`, {
        method: 'PUT',
        headers: { Authorization: `Basic ${auth}`, 'OCS-APIRequest': 'true', Accept: 'application/json' },
        signal: AbortSignal.timeout(15000),
      });
      if (r.ok) return 'ok';
      if (r.status === 404) return 'notfound';
      console.error(`[duress] Nextcloud HTTP ${r.status}`);
    } catch (e) { console.error('[duress] Nextcloud error:', e.message); }
  }
  return 'failed';
}

async function disableNextcloudBridge(uid) {
  try {
    const r = await fetch(`${BRIDGE_URL}/disable`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-bridge-token': BRIDGE_TOKEN },
      body: JSON.stringify({ uid }),
      signal: AbortSignal.timeout(45000),
    });
    if (!r.ok) { console.error(`[duress] bridge HTTP ${r.status}`); return 'failed'; }
    const j = await r.json();
    return ['ok', 'notfound'].includes(j.status) ? j.status : 'failed';
  } catch (e) { console.error('[duress] bridge error:', e.message); return 'failed'; }
}

async function disableNextcloud(uid) {
  if (!NC_MODE) return 'skipped';
  if (NC_MODE === 'bridge') return disableNextcloudBridge(uid);
  return NC_MODE === 'occ' ? disableNextcloudOcc(uid) : disableNextcloudApi(uid);
}

async function disableMatrix(username, sub) {
  if (MATRIX_MODE !== 'bridge') return 'skipped';
  try {
    const r = await fetch(`${BRIDGE_URL}/matrix/lock`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-bridge-token': BRIDGE_TOKEN },
      body: JSON.stringify({ username, sub }),
      signal: AbortSignal.timeout(30000),
    });
    if (!r.ok) { console.error(`[duress] bridge matrix HTTP ${r.status}`); return 'failed'; }
    const j = await r.json();
    return ['ok', 'notfound'].includes(j.status) ? j.status : 'failed';
  } catch (e) { console.error('[duress] bridge matrix error:', e.message); return 'failed'; }
}

async function disableVaultwarden(email) {
  if (VAULTWARDEN_MODE !== 'bridge') return 'skipped';
  if (!email) { console.error('[duress] claim email tidak ada; Vaultwarden tidak bisa dicocokkan'); return 'failed'; }
  try {
    const r = await fetch(`${BRIDGE_URL}/vaultwarden/disable`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-bridge-token': BRIDGE_TOKEN },
      body: JSON.stringify({ email }),
      signal: AbortSignal.timeout(45000),
    });
    if (!r.ok) { console.error(`[duress] bridge vaultwarden HTTP ${r.status}`); return 'failed'; }
    const j = await r.json();
    return ['ok', 'notfound'].includes(j.status) ? j.status : 'failed';
  } catch (e) { console.error('[duress] bridge vaultwarden error:', e.message); return 'failed'; }
}

async function deactivateSelf(username, sub, email) {
  const user = await findOwnUser(username);
  if (!user) throw new Error('Pengguna tidak ditemukan');
  const ncUid = NC_UID_FIELD === 'uuid' ? user.uuid : username;
  if (NC_MODE && !ncUid) throw new Error('ID Nextcloud tidak bisa ditentukan');

  let vwNote = '';
  const vwTask = VAULTWARDEN_MODE !== 'bridge' ? Promise.resolve('skipped') : (async () => {
    const g = await emailGuard(ak, user, email).catch((e) => ({ ok: false, reason: `cek email gagal (${e.message})` }));
    if (!g.ok) { vwNote = g.reason; console.error(`[duress] Vaultwarden DILEWATI: ${g.reason}`); return 'blocked'; }
    return disableVaultwarden(g.email);
  })();

  const [akRes, ncRes, mxRes, vwRes] = await Promise.allSettled([
    retry(() => ak(`/core/users/${user.pk}/`, { method: 'PATCH', body: JSON.stringify({ is_active: false }) })),
    disableNextcloud(ncUid),
    disableMatrix(username, sub),
    vwTask,
  ]);
  const settled = (r) => (r.status === 'fulfilled' ? r.value : 'failed');
  const nextcloud = settled(ncRes);
  const matrix = settled(mxRes);
  const vaultwarden = settled(vwRes);
  if (akRes.status === 'rejected') {
    const err = akRes.reason instanceof Error ? akRes.reason : new Error(String(akRes.reason));
    err.partial = { nextcloud, matrix, vaultwarden, vwNote };
    throw err;
  }

  if (REVOKE_SESSIONS === 'true') {
    try {
      const s = await ak(`/core/authenticated_sessions/?user__username=${encodeURIComponent(username)}&page_size=100`);
      for (const row of s.results || []) {
        if (row.user && (row.user.pk === user.pk || row.user.username === username)) {
          await ak(`/core/authenticated_sessions/${row.uuid}/`, { method: 'DELETE' }).catch(() => {});
        }
      }
    } catch { }
  }
  return { nextcloud, matrix, vaultwarden, vwNote };
}

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use(helmet({
  contentSecurityPolicy: { directives: {
    defaultSrc: ["'none'"], styleSrc: ["'unsafe-inline'"], scriptSrc: ["'unsafe-inline'"],
    connectSrc: ["'self'"], formAction: ["'self'", AK], baseUri: ["'none'"], frameAncestors: ["'none'"],
  } },
}));
app.use((req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
app.use(express.json({ limit: '1kb' }));

let sessionStore;
if ((process.env.SESSION_STORE || 'file').toLowerCase() !== 'memory') {
  const SESSION_FILE = process.env.SESSION_FILE || '/sessions/sessions.json';
  try {
    fs.mkdirSync(nodePath.dirname(SESSION_FILE), { recursive: true, mode: 0o700 });
    fs.accessSync(nodePath.dirname(SESSION_FILE), fs.constants.W_OK);
    sessionStore = require('./session-store')(session, { file: SESSION_FILE, defaultTtlMs: SESSION_TTL_MS });
    console.log(`sesi: tersimpan di ${SESSION_FILE} (bertahan saat restart)`);
  } catch (e) {
    console.error(`[session] penyimpanan berkas tidak tersedia (${e.message}); memakai memori: sesi HILANG saat restart`);
  }
}
app.use(session({
  name: 'duress.sid', secret: SESSION_SECRET, resave: false, saveUninitialized: false, store: sessionStore,
  cookie: { httpOnly: true, sameSite: 'lax', secure, maxAge: SESSION_TTL_MS },
}));

let client;
async function getClient() {
  if (client) return client;
  const issuer = await Issuer.discover(`${AK}/application/o/${AUTHENTIK_APP_SLUG}/`);
  client = new issuer.Client({
    client_id: OIDC_CLIENT_ID, client_secret: OIDC_CLIENT_SECRET,
    redirect_uris: [`${BASE_URL}/callback`], response_types: ['code'],
  });
  return client;
}

app.get('/', (req, res) => {
  const u = req.session.user;
  if (!u) return res.type('html').send(ui.loginPage());
  res.type('html').send(ui.dashboardPage(u, req.session.csrf, audit.notice()));
});

app.get('/login', async (req, res, next) => {
  try {
    const c = await getClient();
    const code_verifier = generators.codeVerifier();
    req.session.oidc = { code_verifier, state: generators.state(), nonce: generators.nonce() };
    res.redirect(c.authorizationUrl({
      scope: 'openid profile email', state: req.session.oidc.state, nonce: req.session.oidc.nonce,
      code_challenge: generators.codeChallenge(code_verifier), code_challenge_method: 'S256',
    }));
  } catch (e) { next(e); }
});

app.get('/callback', async (req, res, next) => {
  try {
    const c = await getClient();
    const o = req.session.oidc;
    if (!o) return res.redirect('/');
    const params = c.callbackParams(req);
    const tokens = await c.callback(`${BASE_URL}/callback`, params, {
      code_verifier: o.code_verifier, state: o.state, nonce: o.nonce,
    });
    const claims = tokens.claims();
    if (!claims.preferred_username) throw new Error('Claim preferred_username tidak ada');
    req.session.regenerate((err) => {
      if (err) return next(err);
      req.session.user = { username: claims.preferred_username, name: claims.name || claims.preferred_username, sub: claims.sub, email: claims.email };
      req.session.csrf = crypto.randomBytes(24).toString('hex');
      safeAudit('login', { user: claims.preferred_username, sub: claims.sub, ...audit.requestInfo(req) });
      res.redirect('/');
    });
  } catch (e) { next(e); }
});

async function safeAudit(event, fields) {
  try {
    return await Promise.race([
      audit.record(event, fields),
      new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 2000).unref()),
    ]);
  } catch (e) { console.error(`[audit] gagal mencatat ${event} (aksi darurat tetap dilanjutkan): ${e.message}`); return null; }
}

const lastHit = new Map();
app.post('/duress', async (req, res) => {
  const u = req.session.user;
  if (!u) return res.status(401).json({ ok: false });
  const sent = Buffer.from(String(req.get('x-csrf-token') || ''));
  const real = Buffer.from(req.session.csrf || '');
  if (sent.length !== real.length || !crypto.timingSafeEqual(sent, real)) {
    await safeAudit('duress_rejected', { user: u.username, sub: u.sub, reason: 'csrf', ...audit.requestInfo(req) });
    return res.status(403).json({ ok: false });
  }
  if (Date.now() - (lastHit.get(u.username) || 0) < 3000) {
    await safeAudit('duress_rejected', { user: u.username, sub: u.sub, reason: 'ratelimit', ...audit.requestInfo(req) });
    return res.status(429).json({ ok: false });
  }
  lastHit.set(u.username, Date.now());
  const trig = await safeAudit('duress_triggered', { user: u.username, sub: u.sub, ...audit.requestInfo(req) });
  notify({ title: 'DURESS: tombol darurat ditekan', message: `${u.username} menekan tombol darurat pada ${new Date().toISOString()}. Penonaktifan sedang berjalan.`, priority: 5, tags: ['rotating_light'] });
  try {
    const { nextcloud, matrix, vaultwarden, vwNote } = await deactivateSelf(u.username, u.sub, u.email);
    await safeAudit('duress_result', { user: u.username, ref: trig && trig.seq, results: { authentik: 'ok', nextcloud, matrix, vaultwarden }, note: vwNote || undefined });
    const failedSys = Object.entries({ nextcloud, matrix, vaultwarden }).filter(([, v]) => v === 'failed' || v === 'blocked').map(([k]) => k);
    const notFoundSys = Object.entries({ nextcloud, matrix, vaultwarden }).filter(([, v]) => v === 'notfound').map(([k]) => k);
    notify({
      title: failedSys.length ? 'DURESS: sebagian GAGAL' : (notFoundSys.length ? 'DURESS: selesai (cakupan tidak penuh)' : 'DURESS: selesai'),
      message: `${u.username}: authentik ok, nextcloud ${nextcloud}, matrix ${matrix}, vaultwarden ${vaultwarden}.`
        + (failedSys.length ? ` Perlu perhatian: ${failedSys.join(', ')}${vwNote ? ` (vaultwarden diblokir: ${vwNote})` : ''}. Yang gagal dicoba ulang otomatis; yang diblokir perlu tindakan admin.` : '')
        + (notFoundSys.length ? ` Akun TIDAK ditemukan di: ${notFoundSys.join(', ')} (tidak tercakup; cek ./coverage.sh).` : ''),
      priority: failedSys.length || notFoundSys.length ? 4 : 3, tags: [failedSys.length ? 'warning' : 'white_check_mark'],
    });
    console.log(`[duress] ${new Date().toISOString()} akun dinonaktifkan: ${shown(u.username)} (nextcloud: ${nextcloud}, matrix: ${matrix}, vaultwarden: ${vaultwarden})`);
    req.session.destroy(() => {
      res.clearCookie('duress.sid');
      res.json({ ok: true, nextcloud, matrix, vaultwarden });
    });
  } catch (e) {
    console.error('[duress] gagal:', e.message);
    await safeAudit('duress_failed', { user: u.username, ref: trig && trig.seq, error: String(e.message).slice(0, 200) });
    notify({
      title: 'DURESS: GAGAL (Authentik)',
      message: `${u.username}: akun Authentik GAGAL dinonaktifkan (${String(e.message).slice(0, 120)}). Sistem lain: ${JSON.stringify(e.partial || {})}. Pengguna bisa menekan lagi; periksa dan nonaktifkan manual bila perlu.`,
      priority: 5, tags: ['x', 'rotating_light'],
    });
    res.status(500).json({ ok: false });
  }
});

app.post('/logout', async (req, res) => {
  const u = req.session.user;
  if (u) await safeAudit('logout', { user: u.username, sub: u.sub, ...audit.requestInfo(req) });
  req.session.destroy(() => { res.clearCookie('duress.sid'); res.json({ ok: true }); });
});
app.get('/session', (req, res) => {
  res.set('Cache-Control', 'no-store');
  if (!req.session.user) return res.status(401).json({ ok: false });
  res.json({ ok: true });
});
const covCache = new Map();
async function coverageFor(u) {
  const out = { authentik: 'ok', nextcloud: 'skipped', matrix: 'skipped', vaultwarden: 'skipped' };
  const useNc = NC_MODE === 'bridge'; const useMx = MATRIX_MODE === 'bridge'; const useVw = VAULTWARDEN_MODE === 'bridge';
  if (!useNc && !useMx && !useVw) return out;
  const user = await findOwnUser(u.username);
  if (!user) return { ...out, authentik: 'notfound' };
  let vwEmail;
  if (useVw) {
    const g = await emailGuard(ak, user, u.email).catch(() => ({ ok: false }));
    if (g.ok) vwEmail = g.email; else out.vaultwarden = 'blocked';
  }
  const r = await fetch(`${BRIDGE_URL}/coverage`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-bridge-token': BRIDGE_TOKEN },
    body: JSON.stringify({
      uid: useNc ? (NC_UID_FIELD === 'uuid' ? user.uuid : u.username) : undefined,
      username: useMx ? u.username : undefined, sub: u.sub, email: vwEmail,
    }),
    signal: AbortSignal.timeout(40000),
  });
  if (!r.ok) throw new Error(`bridge HTTP ${r.status}`);
  const j = await r.json();
  if (useNc) out.nextcloud = j.nextcloud;
  if (useMx) out.matrix = j.matrix;
  if (useVw && out.vaultwarden !== 'blocked') out.vaultwarden = j.vaultwarden;
  return out;
}
app.get('/coverage', async (req, res) => {
  const u = req.session.user;
  if (!u) return res.status(401).json({ ok: false });
  const hit = covCache.get(u.username);
  if (hit && Date.now() - hit.at < 30000) return res.json(hit.data);
  try {
    const data = await coverageFor(u);
    covCache.set(u.username, { at: Date.now(), data });
    res.json(data);
  } catch (e) { console.error('[duress] cakupan gagal:', e.message); res.status(502).json({ ok: false }); }
});
app.get('/healthz', (_q, r) => r.send('ok'));
app.use((err, _q, res, _n) => { console.error(err.message); res.status(500).type('html').send(ui.errorPage()); });

const srv = app.listen(PORT, () => {
  console.log(audit.describe());
  console.log(ntfyDescribe());
  console.log(`Duress dashboard di :${PORT}`);
  getClient().then(() => console.log('Discovery Authentik OK')).catch((e) => console.error('Discovery Authentik gagal:', e.message));
});

for (const sig of ['SIGTERM', 'SIGINT']) {
  process.on(sig, () => { if (sessionStore) sessionStore.flushSync(); srv.close(() => process.exit(0)); setTimeout(() => process.exit(0), 3000).unref(); });
}