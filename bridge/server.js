'use strict';
const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const nodePath = require('path');
if (['recover', 'recovery'].includes(process.argv[2])) process.env.AUDIT_ENABLED = 'false';
const audit = require('./audit');
const { notify, describe: ntfyDescribe } = require('./ntfy');
const shown = (n) => (process.env.LOG_USERNAMES === 'false' ? '***' : n);

const { BRIDGE_TOKEN = '', NEXTCLOUD_CONTAINER = '', PODMAN_SOCKET = '/run/podman.sock', PORT = 8080 } = process.env;
const SAFE_CONTAINER = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;
const SAFE_UID = /^[A-Za-z0-9][A-Za-z0-9._@-]{0,127}$/;

if (BRIDGE_TOKEN.length < 32) { console.error('BRIDGE_TOKEN minimal 32 karakter'); process.exit(1); }
if (!SAFE_CONTAINER.test(NEXTCLOUD_CONTAINER)) { console.error('NEXTCLOUD_CONTAINER tidak valid'); process.exit(1); }

const { SYNAPSE_URL = '', SYNAPSE_SERVER_NAME = '', SYNAPSE_ADMIN_TOKEN = '', SYNAPSE_OIDC_PROVIDER = '', SYNAPSE_ACTION = 'lock' } = process.env;
const MATRIX_ON = Boolean(SYNAPSE_URL && SYNAPSE_SERVER_NAME && SYNAPSE_ADMIN_TOKEN);
const SAFE_SUB = /^[\x21-\x7e]{1,255}$/;
if (MATRIX_ON && !['lock', 'deactivate'].includes(SYNAPSE_ACTION)) { console.error('SYNAPSE_ACTION harus lock atau deactivate'); process.exit(1); }
if (MATRIX_ON && !/^[A-Za-z0-9.:-]+$/.test(SYNAPSE_SERVER_NAME)) { console.error('SYNAPSE_SERVER_NAME tidak valid'); process.exit(1); }

const { VAULTWARDEN_URL = '', VAULTWARDEN_ADMIN_TOKEN = '' } = process.env;
const VW_ON = Boolean(VAULTWARDEN_URL && VAULTWARDEN_ADMIN_TOKEN);
const SAFE_EMAIL = /^[^\s@\/\\?#%"']{1,64}@[A-Za-z0-9.-]{1,190}$/;
const SAFE_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const digest = (s) => crypto.createHash('sha256').update(String(s)).digest();
const tokenOk = (t) => crypto.timingSafeEqual(digest(t || ''), digest(BRIDGE_TOKEN));

function podman(method, path, body, timeoutMs = 20000) {
  return new Promise((resolve, reject) => {
    const data = body ? Buffer.from(JSON.stringify(body)) : null;
    const headers = data ? { 'content-type': 'application/json', 'content-length': data.length } : {};
    const req = http.request({ socketPath: PODMAN_SOCKET, method, path: `/v1.41${path}`, headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.setTimeout(timeoutMs, () => req.destroy(new Error('timeout socket podman')));
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

const NC_USER_MISSING = /does not exist|user[^\n]*not found/i;

async function occ(args) {
  const created = await podman('POST', `/containers/${NEXTCLOUD_CONTAINER}/exec`, {
    Cmd: ['php', 'occ', ...args], User: 'www-data', AttachStdout: true, AttachStderr: true, Tty: true,
  });
  if (created.status !== 201) throw new Error(`exec create HTTP ${created.status}: ${created.body.slice(0, 150)}`);
  const { Id } = JSON.parse(created.body);
  const started = await podman('POST', `/exec/${Id}/start`, { Detach: false, Tty: true }, 20000);
  if (started.status >= 300) throw new Error(`exec start HTTP ${started.status}`);
  for (let i = 0; i < 15; i++) {
    const info = JSON.parse((await podman('GET', `/exec/${Id}/json`)).body);
    if (!info.Running) return { code: info.ExitCode, out: started.body };
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error('exit code occ tidak diketahui');
}

async function disable(uid) {
  const r = await occ(['user:disable', uid]);
  if (r.code !== 0) {
    if (NC_USER_MISSING.test(r.out)) return 'notfound';
    console.error('[bridge] user:disable gagal:', r.out.trim().slice(0, 200));
    return 'failed';
  }
  try {
    const t = await occ(['user:auth-tokens:delete', uid, '--last-used-before=2099-01-01']);
    if (t.code !== 0) console.error('[bridge] auth-tokens:delete gagal:', t.out.trim().slice(0, 200));
  } catch (e) { console.error('[bridge] auth-tokens:delete error:', e.message); }
  return 'ok';
}

async function syn(method, path, body) {
  const r = await fetch(`${SYNAPSE_URL.replace(/\/$/, '')}${path}`, {
    method,
    headers: { authorization: `Bearer ${SYNAPSE_ADMIN_TOKEN}`, 'content-type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(15000),
  });
  let json = null;
  try { json = await r.json(); } catch { }
  return { status: r.status, json };
}

async function resolveMxid(username, sub) {
  if (SYNAPSE_OIDC_PROVIDER) {
    if (!sub) return 'failed';
    const r = await syn('GET', `/_synapse/admin/v1/auth_providers/${encodeURIComponent(SYNAPSE_OIDC_PROVIDER)}/users/${encodeURIComponent(sub)}`);
    if (r.status === 200 && r.json && r.json.user_id) return r.json.user_id;
    if (r.status === 404) return 'notfound';
    console.error(`[bridge] lookup external id HTTP ${r.status}`);
    return 'failed';
  }
  const lp = username.toLowerCase();
  if (!/^[a-z0-9._-]+$/.test(lp)) { console.error('[bridge] username tidak bisa jadi localpart Matrix; set SYNAPSE_OIDC_PROVIDER'); return 'failed'; }
  return `@${lp}:${SYNAPSE_SERVER_NAME}`;
}

async function matrixAct(username, sub, mutate) {
  const mxid = await resolveMxid(username, sub);
  if (mxid === 'notfound' || mxid === 'failed') return mxid;
  const path = `/_synapse/admin/v2/users/${encodeURIComponent(mxid)}`;
  const g = await syn('GET', path);
  if (g.status === 404) return 'notfound';
  if (g.status !== 200) { console.error(`[bridge] GET user HTTP ${g.status}`); return 'failed'; }
  if (!mutate) return 'ok';
  const want = SYNAPSE_ACTION === 'deactivate' ? { deactivated: true } : { locked: true };
  const p = await syn('PUT', path, want);
  const key = Object.keys(want)[0];
  if (p.status !== 200 || !p.json || p.json[key] !== true) {
    console.error(`[bridge] PUT ${key} gagal: HTTP ${p.status} (Synapse minimal 1.91 untuk "locked")`);
    return 'failed';
  }
  return 'ok';
}

let vwCookie = null; let vwCookieAt = 0; let vwLoginP = null;
const vwBase = () => VAULTWARDEN_URL.replace(/\/$/, '');

async function vwLogin() {
  const r = await fetch(`${vwBase()}/admin`, {
    method: 'POST', redirect: 'manual',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ token: VAULTWARDEN_ADMIN_TOKEN }).toString(),
    signal: AbortSignal.timeout(15000),
  });
  const pair = r.headers.getSetCookie().map((c) => c.split(';')[0]).find((c) => c.startsWith('VW_ADMIN='));
  if (!pair) throw new Error(`login admin Vaultwarden gagal (HTTP ${r.status})`);
  vwCookie = pair; vwCookieAt = Date.now();
}
async function vwSession(force) {
  if (!force && vwCookie && Date.now() - vwCookieAt < 10 * 60 * 1000) return vwCookie;
  if (!vwLoginP) vwLoginP = vwLogin().finally(() => { vwLoginP = null; });
  await vwLoginP;
  return vwCookie;
}
async function vw(method, path, again = true) {
  const cookie = await vwSession(!again);
  const post = method === 'POST';
  const r = await fetch(`${vwBase()}${path}`, {
    method, redirect: 'manual',
    headers: post ? { cookie, 'content-type': 'application/json' } : { cookie },
    body: post ? '{}' : undefined,
    signal: AbortSignal.timeout(15000),
  });
  const type = r.headers.get('content-type') || '';
  const text = await r.text();
  const sessionLost = [401, 403].includes(r.status) || (r.status >= 300 && r.status < 400) || (r.status === 200 && type.includes('text/html'));
  if (again && sessionLost) return vw(method, path, false);
  let json = null;
  try { json = JSON.parse(text); } catch { }
  return { status: r.status, json, text };
}

async function vaultwardenAct(email, mutate) {
  const path = `/admin/users/by-mail/${encodeURIComponent(email)}`;
  const g = await vw('GET', path);
  if (g.status === 404 || (g.status === 400 && /exist/i.test(g.text))) return 'notfound';
  if (g.status !== 200 || !g.json || !SAFE_UUID.test(String(g.json.id))) { console.error(`[bridge] vaultwarden GET user HTTP ${g.status}`); return 'failed'; }
  if (g.json.email && String(g.json.email).toLowerCase() !== email) { console.error('[bridge] vaultwarden: email tidak cocok'); return 'failed'; }
  if (!mutate) return 'ok';
  const d = await vw('POST', `/admin/users/${g.json.id}/disable`);
  if (d.status < 200 || d.status >= 300) { console.error(`[bridge] vaultwarden disable HTTP ${d.status}`); return 'failed'; }
  await vw('POST', `/admin/users/${g.json.id}/deauth`).catch(() => {});
  const v = await vw('GET', path);
  if (v.status === 200 && v.json && 'userEnabled' in v.json && v.json.userEnabled !== false) { console.error('[bridge] vaultwarden: user masih enabled'); return 'failed'; }
  return 'ok';
}

const BACKOFF = (process.env.RETRY_BACKOFF || '30,60,120,300,600,900,1800,3600,7200,14400,21600')
  .split(',').map((x) => Number(x) * 1000).filter((n) => n > 0);
const RETRY_MAX_MS = (Number(process.env.RETRY_MAX_HOURS) > 0 ? Number(process.env.RETRY_MAX_HOURS) : 24) * 3600 * 1000;
const TICK_MS = Number(process.env.RETRY_TICK_MS) > 0 ? Number(process.env.RETRY_TICK_MS) : 10000;
const QUEUE_FILE = process.env.QUEUE_FILE || '/data/queue.json';
if (!BACKOFF.length) BACKOFF.push(30000);

let jobs = [];
function loadQueue() {
  try { const j = JSON.parse(fs.readFileSync(QUEUE_FILE, 'utf8')); if (Array.isArray(j)) jobs = j; }
  catch (e) { if (e.code !== 'ENOENT') console.error('[queue] gagal membaca antrean:', e.message); }
}
function saveQueue() {
  fs.mkdirSync(nodePath.dirname(QUEUE_FILE), { recursive: true, mode: 0o700 });
  const tmp = `${QUEUE_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(jobs), { mode: 0o600 });
  fs.renameSync(tmp, QUEUE_FILE);
}
const persist = () => { try { saveQueue(); } catch (e) { console.error('[queue] gagal menyimpan antrean:', e.message); } };
const who = (system, p) => (system === 'vaultwarden' ? p.email.replace(/^[^@]*/, '***') : (p.username || p.uid));

const RUNNERS = {
  nextcloud: (p) => disable(p.uid),
  matrix: (p) => matrixAct(p.username, p.sub, true),
  vaultwarden: (p) => vaultwardenAct(p.email, true),
};

function enqueue(system, payload) {
  const key = JSON.stringify(payload);
  if (jobs.some((j) => j.system === system && JSON.stringify(j.payload) === key)) return;
  const job = { id: crypto.randomBytes(6).toString('hex'), system, payload, createdAt: Date.now(), attempts: 0, nextAt: Date.now() + BACKOFF[0] };
  jobs.push(job);
  persist();
  audit.record('retry_enqueued', { system, who: who(system, payload), job: job.id }).catch(() => {});
  console.log(`[bridge] antrean ulang: ${system} ${shown(who(system, payload))}`);
}

async function runOrQueue(system, payload) {
  let status;
  try { status = await RUNNERS[system](payload); } catch (e) { console.error(`[bridge] ${system} error:`, e.message); status = 'failed'; }
  if (status === 'failed') enqueue(system, payload);
  return status;
}

let ticking = false;
async function tick() {
  if (ticking) return;
  ticking = true;
  try {
    for (const job of jobs.filter((j) => j.nextAt <= Date.now())) {
      if (!jobs.includes(job)) continue;
      let status;
      try { status = await RUNNERS[job.system](job.payload); } catch (e) { console.error(`[queue] ${job.system} error:`, e.message); status = 'failed'; }
      if (!jobs.includes(job)) continue;
      const label = who(job.system, job.payload);
      if (status !== 'failed') {
        jobs = jobs.filter((j) => j !== job); persist();
        await audit.record('retry_done', { system: job.system, who: label, job: job.id, status, attempts: job.attempts + 1 }).catch(() => {});
        console.log(`[bridge] retry ${job.system} ${shown(label)}: ${status}`);
        if (status === 'ok') notify({ title: 'DURESS: retry berhasil', message: `${job.system} untuk ${label} akhirnya berhasil dinonaktifkan (percobaan ke-${job.attempts + 1}).`, priority: 3, tags: ['white_check_mark'] });
        continue;
      }
      job.attempts += 1;
      if (Date.now() - job.createdAt > RETRY_MAX_MS) {
        jobs = jobs.filter((j) => j !== job); persist();
        await audit.record('retry_exhausted', { system: job.system, who: label, job: job.id, attempts: job.attempts }).catch(() => {});
        console.error(`[bridge] retry ${job.system} ${shown(label)}: MENYERAH setelah ${job.attempts} percobaan`);
        notify({ title: 'DURESS: PERLU TINDAKAN MANUAL', message: `${job.system} untuk ${label} GAGAL dinonaktifkan setelah ${job.attempts} percobaan selama ${+(RETRY_MAX_MS / 3600000).toFixed(1)} jam. Nonaktifkan manual sekarang.`, priority: 5, tags: ['rotating_light', 'x'] });
      } else {
        job.nextAt = Date.now() + BACKOFF[Math.min(job.attempts, BACKOFF.length - 1)];
        persist();
        await audit.record('retry_failed', { system: job.system, who: label, job: job.id, attempt: job.attempts }).catch(() => {});
      }
    }
  } finally { ticking = false; }
}

async function matrixUnlock(username, sub) {
  const mxid = await resolveMxid(username, sub);
  if (mxid === 'notfound' || mxid === 'failed') return mxid;
  const p = `/_synapse/admin/v2/users/${encodeURIComponent(mxid)}`;
  const g = await syn('GET', p);
  if (g.status === 404) return 'notfound';
  if (g.status !== 200) return 'failed';
  if (g.json && g.json.deactivated === true) return 'manual (akun dinonaktifkan permanen: set ulang lewat Synapse)';
  const r = await syn('PUT', p, { locked: false });
  return r.status === 200 && r.json && r.json.locked === false ? 'ok' : 'failed';
}
async function vaultwardenEnable(email) {
  const p = `/admin/users/by-mail/${encodeURIComponent(email)}`;
  const g = await vw('GET', p);
  if (g.status === 404 || (g.status === 400 && /exist/i.test(g.text))) return 'notfound';
  if (g.status !== 200 || !g.json || !SAFE_UUID.test(String(g.json.id))) return 'failed';
  const e = await vw('POST', `/admin/users/${g.json.id}/enable`);
  if (e.status < 200 || e.status >= 300) return 'failed';
  const v = await vw('GET', p);
  return v.status === 200 && v.json && 'userEnabled' in v.json && v.json.userEnabled !== true ? 'failed' : 'ok';
}
async function recoverCli() {
  const [username, email, sub] = process.argv.slice(3).map((x) => (x && x !== '-' ? x : undefined));
  if (!username || !SAFE_UID.test(username)) throw new Error('username tidak valid');
  if (email && !SAFE_EMAIL.test(email.toLowerCase())) throw new Error('email tidak valid');
  if (sub && !SAFE_SUB.test(sub)) throw new Error('sub tidak valid');
  const results = {};
  if (MATRIX_ON) results.matrix = await matrixUnlock(username, sub).catch((e) => `failed: ${e.message}`);
  if (VW_ON) results.vaultwarden = email ? await vaultwardenEnable(email.toLowerCase()).catch((e) => `failed: ${e.message}`) : 'dilewati (email kosong)';
  try {
    const r = await fetch(`http://127.0.0.1:${PORT}/queue/cancel`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-bridge-token': BRIDGE_TOKEN },
      body: JSON.stringify({ username, email, results, actor: process.env.ACTOR, reason: process.env.REASON }), signal: AbortSignal.timeout(10000),
    });
    results.queue = r.ok ? `retry dibatalkan: ${(await r.json()).removed}` : `HTTP ${r.status}`;
  } catch (e) { results.queue = `gagal: ${e.message}`; }
  console.log(JSON.stringify(results));
  process.exit(Object.values(results).some((v) => /^(failed|HTTP|gagal)/.test(String(v))) ? 1 : 0);
}

const NOTE_EVENTS = new Set(['lockdown', 'lockdown_refused', 'recover_denied', 'recover_bypass', 'recovery_secret_set', 'recovery_secret_removed']);
const clip = (v, n) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, n) : undefined);

const RECOVERY_FILE = process.env.RECOVERY_FILE || '/data/recovery.json';
const MAX_FAILS = 5; const LOCK_MS = 15 * 60 * 1000;
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function genSecret() {
  let bits = ''; for (const x of crypto.randomBytes(10)) bits += x.toString(2).padStart(8, '0');
  let out = ''; for (let i = 0; i < 80; i += 5) out += B32[parseInt(bits.slice(i, i + 5), 2)];
  return out.match(/.{4}/g).join('-');
}
function loadRecovery() { try { return JSON.parse(fs.readFileSync(RECOVERY_FILE, 'utf8')); } catch (e) { if (e.code === 'ENOENT') return {}; throw e; } }
function saveRecovery(o) {
  fs.mkdirSync(nodePath.dirname(RECOVERY_FILE), { recursive: true, mode: 0o700 });
  const tmp = `${RECOVERY_FILE}.tmp`; fs.writeFileSync(tmp, JSON.stringify(o), { mode: 0o600 }); fs.renameSync(tmp, RECOVERY_FILE);
}
const hashSecret = (secret, salt) => crypto.scryptSync(secret, salt, 32);
const readStdin = () => new Promise((resolve) => { let d = ''; process.stdin.setEncoding('utf8'); process.stdin.on('data', (c) => (d += c)); process.stdin.on('end', () => resolve(d)); process.stdin.on('error', () => resolve(d)); });
async function noteLocal(event, fields) {
  try {
    await fetch(`http://127.0.0.1:${PORT}/audit/note`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-bridge-token': BRIDGE_TOKEN },
      body: JSON.stringify({ event, actor: process.env.ACTOR, reason: process.env.REASON, ...fields }), signal: AbortSignal.timeout(5000),
    });
  } catch (e) { console.error(`(catatan audit gagal: ${e.message})`); }
}
async function recoveryCli() {
  const sub = process.argv[3]; const user = process.argv[4];
  const o = loadRecovery();
  if (sub === 'status') {
    Object.entries(o).forEach(([u, e]) => console.log(`${u}\tdibuat ${e.createdAt}\tgagal=${e.fails}${e.lockedUntil > Date.now() ? '\tTERKUNCI' : ''}`));
    process.exit(0);
  }
  if (sub === 'note') {
    if (process.argv[4] !== 'recover_bypass' || !SAFE_UID.test(process.argv[5] || '')) throw new Error('catatan tidak diizinkan');
    await noteLocal('recover_bypass', { user: process.argv[5] }); process.exit(0);
  }
  if (!user || !SAFE_UID.test(user)) throw new Error('username tidak valid');
  if (sub === 'gen' || sub === 'set') {
    let secret = genSecret();
    if (sub === 'set') {
      secret = (await readStdin()).replace(/\r?\n$/, '');
      if (secret.length < 12 || secret.length > 128) throw new Error('rahasia harus 12-128 karakter');
    }
    const salt = crypto.randomBytes(16);
    o[user] = { salt: salt.toString('hex'), hash: hashSecret(secret, salt).toString('hex'), createdAt: new Date().toISOString(), fails: 0, lockedUntil: 0 };
    saveRecovery(o);
    await noteLocal('recovery_secret_set', { user, mode: sub });
    console.log(sub === 'gen' ? secret : 'tersimpan');
    process.exit(0);
  }
  if (sub === 'remove') { delete o[user]; saveRecovery(o); await noteLocal('recovery_secret_removed', { user }); console.log('dihapus'); process.exit(0); }
  if (sub === 'verify') {
    const e = o[user];
    if (!e) { console.log(JSON.stringify({ status: 'not-enrolled' })); process.exit(4); }
    if (e.lockedUntil > Date.now()) {
      await noteLocal('recover_denied', { user, reason: 'akun terkunci setelah salah berulang' });
      console.log(JSON.stringify({ status: 'locked', retryAfterSec: Math.ceil((e.lockedUntil - Date.now()) / 1000) })); process.exit(3);
    }
    const secret = (await readStdin()).replace(/\r?\n$/, '');
    const ok = crypto.timingSafeEqual(hashSecret(secret, Buffer.from(e.salt, 'hex')), Buffer.from(e.hash, 'hex'));
    if (ok) { e.fails = 0; e.lockedUntil = 0; saveRecovery(o); console.log(JSON.stringify({ status: 'ok' })); process.exit(0); }
    e.fails += 1; let locked = false;
    if (e.fails >= MAX_FAILS) { e.lockedUntil = Date.now() + LOCK_MS; e.fails = 0; locked = true; }
    saveRecovery(o);
    await noteLocal('recover_denied', { user, reason: locked ? 'rahasia salah (dikunci 15 menit)' : 'rahasia salah' });
    console.log(JSON.stringify({ status: 'wrong', locked })); process.exit(1);
  }
  throw new Error('subperintah: gen|set|remove|status|verify');
}

async function ncUserCheck(uid) {
  const r = await occ(['user:info', uid]);
  if (r.code === 0) return 'ok';
  return NC_USER_MISSING.test(r.out) ? 'notfound' : 'failed';
}

const server = http.createServer((req, res) => {
  const send = (code, obj) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); };
  if (req.method !== 'POST' || !['/disable', '/check', '/matrix/lock', '/matrix/check', '/vaultwarden/disable', '/vaultwarden/check', '/queue/status', '/queue/cancel', '/coverage', '/audit/note'].includes(req.url)) return send(404, {});
  if (!tokenOk(req.headers['x-bridge-token'])) return send(401, {});
  const chunks = []; let size = 0;
  req.on('data', (c) => { size += c.length; if (size > 4096) req.destroy(); else chunks.push(c); });
  req.on('end', async () => {
    try {
      if (req.url === '/check') {
        const r = await occ(['status']);
        return send(r.code === 0 ? 200 : 502, { status: r.code === 0 ? 'ok' : 'failed' });
      }
      if (req.url === '/queue/status') {
        const by = {}; jobs.forEach((j) => { by[j.system] = (by[j.system] || 0) + 1; });
        const oldest = jobs.length ? Math.round((Date.now() - Math.min(...jobs.map((j) => j.createdAt))) / 1000) : 0;
        return send(200, { pending: jobs.length, oldestAgeSec: oldest, systems: by });
      }
      if (req.url === '/queue/cancel') {
        const b = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
        const uname = typeof b.username === 'string' && SAFE_UID.test(b.username) ? b.username : null;
        const mail = typeof b.email === 'string' && SAFE_EMAIL.test(b.email.toLowerCase()) ? b.email.toLowerCase() : null;
        if (!uname && !mail) return send(400, { status: 'invalid' });
        const before = jobs.length;
        jobs = jobs.filter((j) => !((uname && (j.payload.username === uname || j.payload.uid === uname)) || (mail && j.payload.email === mail)));
        const removed = before - jobs.length;
        if (removed) persist();
        const results = {};
        if (b.results && typeof b.results === 'object') {
          for (const [k, v] of Object.entries(b.results).slice(0, 8)) results[String(k).slice(0, 20)] = String(v).slice(0, 60);
        }
        await audit.record('recovery', { user: uname || undefined, actor: clip(b.actor, 80), reason: clip(b.reason, 200), removedJobs: removed, results }).catch(() => {});
        return send(200, { removed });
      }
      if (req.url === '/audit/note') {
        const b = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
        if (!NOTE_EVENTS.has(b.event)) return send(400, { status: 'invalid' });
        const results = {};
        if (b.results && typeof b.results === 'object') for (const [k, v] of Object.entries(b.results).slice(0, 8)) results[clip(String(k), 20)] = clip(String(v), 80);
        await audit.record(b.event, {
          user: typeof b.user === 'string' && SAFE_UID.test(b.user) ? b.user : undefined,
          actor: clip(b.actor, 80), reason: clip(b.reason, 200), mode: clip(b.mode, 20),
          results: Object.keys(results).length ? results : undefined,
        }).catch(() => {});
        return send(200, { ok: true });
      }
      if (req.url === '/coverage') {
        const b = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
        const bad = (v, re) => v !== undefined && !(typeof v === 'string' && re.test(v));
        if (bad(b.uid, SAFE_UID) || bad(b.username, SAFE_UID) || bad(b.sub, SAFE_SUB)
          || (b.email !== undefined && bad(String(b.email).toLowerCase(), SAFE_EMAIL))) return send(400, { status: 'invalid' });
        const safe = (p) => p.catch((e) => { console.error('[bridge] cakupan error:', e.message); return 'failed'; });
        const [nextcloud, matrix, vaultwarden] = await Promise.all([
          b.uid ? safe(ncUserCheck(b.uid)) : 'skipped',
          MATRIX_ON && b.username ? safe(matrixAct(b.username, b.sub, false)) : 'skipped',
          VW_ON && b.email ? safe(vaultwardenAct(String(b.email).toLowerCase(), false)) : 'skipped',
        ]);
        return send(200, { nextcloud, matrix, vaultwarden });
      }
      if (req.url.startsWith('/vaultwarden/')) {
        if (!VW_ON) return send(503, { status: 'disabled' });
        const b = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
        if (req.url === '/vaultwarden/check' && b.email === undefined) {
          await vwSession(true);
          return send(200, { status: 'ok' });
        }
        const email = typeof b.email === 'string' ? b.email.toLowerCase() : '';
        if (!SAFE_EMAIL.test(email)) return send(400, { status: 'invalid' });
        const status = req.url === '/vaultwarden/disable' ? await runOrQueue('vaultwarden', { email }) : await vaultwardenAct(email, false);
        console.log(`[bridge] ${new Date().toISOString()} vaultwarden ${req.url.slice(13)} ${email.replace(/^[^@]*/, '***')}: ${status}`);
        return send(200, { status });
      }
      if (req.url.startsWith('/matrix/')) {
        if (!MATRIX_ON) return send(503, { status: 'disabled' });
        const b = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
        if (req.url === '/matrix/check' && b.username === undefined) {
          const r = await syn('GET', '/_synapse/admin/v1/server_version');
          return send(r.status === 200 ? 200 : 502, { status: r.status === 200 ? 'ok' : 'failed' });
        }
        if (typeof b.username !== 'string' || !SAFE_UID.test(b.username)
          || (b.sub !== undefined && (typeof b.sub !== 'string' || !SAFE_SUB.test(b.sub)))) return send(400, { status: 'invalid' });
        const status = req.url === '/matrix/lock' ? await runOrQueue('matrix', { username: b.username, sub: b.sub }) : await matrixAct(b.username, b.sub, false);
        console.log(`[bridge] ${new Date().toISOString()} matrix ${req.url.slice(8)} ${shown(b.username)}: ${status}`);
        return send(200, { status });
      }
      const { uid } = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
      if (typeof uid !== 'string' || !SAFE_UID.test(uid)) return send(400, { status: 'invalid' });
      const status = await runOrQueue('nextcloud', { uid });
      console.log(`[bridge] ${new Date().toISOString()} disable ${shown(uid)}: ${status}`);
      send(200, { status });
    } catch (e) { console.error('[bridge] error:', e.message); send(500, { status: 'failed' }); }
  });
});
if (process.argv[2] === 'recover') {
  recoverCli().catch((e) => { console.error(e.message); process.exit(1); });
} else if (process.argv[2] === 'recovery') {
  recoveryCli().catch((e) => { console.error(e.message); process.exit(1); });
} else {
  loadQueue();
  server.listen(PORT, () => {
    console.log(`nc-bridge di :${PORT} -> container ${NEXTCLOUD_CONTAINER}`);
    console.log(MATRIX_ON ? `matrix: aktif (${SYNAPSE_ACTION}) -> ${SYNAPSE_URL}` : 'matrix: mati');
    console.log(VW_ON ? `vaultwarden: aktif -> ${VAULTWARDEN_URL}` : 'vaultwarden: mati');
    console.log(`antrean ulang: ${jobs.length} tertunda; menyerah setelah ${+(RETRY_MAX_MS / 3600000).toFixed(1)} jam`);
    console.log(audit.describe().replace('audit:', 'audit (bridge):'));
    console.log(ntfyDescribe());
  });
  setInterval(() => tick().catch((e) => console.error('[queue] tick error:', e.message)), TICK_MS).unref();
  for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => { server.close(() => process.exit(0)); setTimeout(() => process.exit(0), 2000).unref(); });
}