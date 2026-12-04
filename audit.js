'use strict';

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');

const truthy = (v, d) => (v === undefined || String(v).trim() === '' ? d : /^(1|true|yes|on)$/i.test(String(v).trim()));
const ENABLED = truthy(process.env.AUDIT_ENABLED, true);
const DIR = process.env.AUDIT_LOG_DIR || '/audit';
const LOG_UA = truthy(process.env.AUDIT_LOG_UA, true);
const KEY = process.env.AUDIT_HMAC_KEY || '';
const GENESIS = '0'.repeat(64);
const MAX_FILE_BYTES = 20 * 1024 * 1024;
const FILE_RE = /^audit-(\d{4}-\d{2}-\d{2})\.log$/;
const dayOf = (f) => f.match(FILE_RE)[1];
const utcDay = (d) => d.toISOString().slice(0, 10);

function parseRetention(v) {
  if (v === undefined || String(v).trim() === '') return 3;
  const n = Number(v);
  if (Number.isInteger(n) && n >= 0 && n <= 3650) return n;
  console.error(`[audit] AUDIT_RETENTION_DAYS="${v}" tidak valid (bilangan bulat 0-3650); memakai 3`);
  return 3;
}
const RETENTION = parseRetention(process.env.AUDIT_RETENTION_DAYS);

const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const hmac = (s) => crypto.createHmac('sha256', KEY).update(s).digest('hex');

let state = { seq: 0, hash: GENESIS, day: null, note: null };
let ready = false;
let initError = null;

function init() {
  if (!ENABLED) return;
  try {
    fs.mkdirSync(DIR, { recursive: true, mode: 0o700 });
    fs.accessSync(DIR, fs.constants.W_OK);
    const files = fs.readdirSync(DIR).filter((f) => FILE_RE.test(f)).sort();
    if (files.length) state.day = dayOf(files[files.length - 1]);
    for (let i = files.length - 1; i >= 0; i--) {
      const lines = fs.readFileSync(path.join(DIR, files[i]), 'utf8').split('\n').filter(Boolean);
      if (!lines.length) continue;
      const last = lines[lines.length - 1];
      try {
        const o = JSON.parse(last);
        if (!Number.isInteger(o.seq) || !/^[0-9a-f]{64}$/.test(o.hash || '')) throw new Error('bentuk');
        state = { seq: o.seq, hash: o.hash, day: dayOf(files[files.length - 1]), note: null };
      } catch {
        state = { seq: lines.length, hash: sha(last), day: dayOf(files[files.length - 1]), note: 'tail-tidak-terbaca' };
        console.error('[audit] baris terakhir log tidak terbaca; rantai dilanjutkan dengan catatan');
      }
      break;
    }
    ready = true;
  } catch (e) {
    initError = e.message;
    console.error(`[audit] TIDAK BISA menyiapkan ${DIR}: ${e.message}. Aksi darurat tetap berjalan, tetapi TANPA jejak audit.`);
  }
}
init();

let queue = Promise.resolve();
function record(event, fields = {}) {
  if (!ENABLED) return Promise.resolve(null);
  const job = queue.then(() => write(event, fields));
  queue = job.catch(() => {});
  return job;
}

async function write(event, fields) {
  if (!ready) throw new Error(initError || 'audit belum siap');
  const now = new Date();
  const today = utcDay(now);
  const day = state.day && state.day > today ? state.day : today;
  const body = { seq: state.seq + 1, ts: now.toISOString(), event, ...fields };
  if (state.note) body.note = state.note;
  body.prev = state.hash;
  const line = JSON.stringify(body);
  const entry = { ...body, hash: sha(line) };
  if (KEY) entry.mac = hmac(line);
  const fh = await fsp.open(path.join(DIR, `audit-${day}.log`), 'a', 0o600);
  try {
    if ((await fh.stat()).size > MAX_FILE_BYTES) throw new Error('berkas audit hari ini penuh (batas 20 MB)');
    await fh.appendFile(JSON.stringify(entry) + '\n');
    await fh.sync();
  } finally { await fh.close(); }
  state = { seq: body.seq, hash: entry.hash, day, note: null };
  return entry;
}

async function prune() {
  if (!ENABLED || !ready || RETENTION === 0) return;
  const cutoff = utcDay(new Date(Date.now() - RETENTION * 86400000));
  const old = (await fsp.readdir(DIR)).filter((f) => FILE_RE.test(f) && dayOf(f) < cutoff).sort().slice(0, 60);
  if (!old.length) return;
  const purged = [];
  for (const f of old) {
    const lines = (await fsp.readFile(path.join(DIR, f), 'utf8')).split('\n').filter(Boolean);
    let first = null; let last = null;
    try { first = JSON.parse(lines[0]); last = JSON.parse(lines[lines.length - 1]); } catch {}
    purged.push({ file: f, entries: lines.length, firstSeq: first && first.seq, lastSeq: last && last.seq, lastHash: last && last.hash });
  }
  await record('retention_prune', { retentionDays: RETENTION, purged });
  for (const f of old) await fsp.unlink(path.join(DIR, f));
  console.log(`[audit] retensi ${RETENTION} hari: ${old.length} berkas lama dihapus`);
}

if (ENABLED && ready) {
  record('app_start', { retentionDays: RETENTION, hmac: Boolean(KEY), logUserAgent: LOG_UA })
    .catch((e) => console.error('[audit] gagal mencatat app_start:', e.message));
  prune().catch((e) => console.error('[audit] retensi gagal:', e.message));
  setInterval(() => prune().catch((e) => console.error('[audit] retensi gagal:', e.message)), 3600 * 1000).unref();
}

function requestInfo(req) {
  if (!LOG_UA) return {};
  return { ua: String(req.get('user-agent') || '').slice(0, 200) || undefined };
}

function describe() {
  if (!ENABLED) return 'audit: MATI (AUDIT_ENABLED=false)';
  if (!ready) return `audit: GAGAL (${initError})`;
  return `audit: aktif -> ${DIR} (tanpa IP; retensi: ${RETENTION === 0 ? 'tanpa batas' : `${RETENTION} hari`}, `
    + `hmac: ${KEY ? 'ya' : 'TIDAK - set AUDIT_HMAC_KEY'}, ua: ${LOG_UA ? 'ya' : 'tidak'}, seq terakhir: ${state.seq})`;
}

function notice() {
  if (!ENABLED) return '';
  const what = LOG_UA ? 'waktu, akun, dan jenis browser' : 'waktu dan akun';
  const keep = RETENTION === 0 ? 'disimpan tanpa batas waktu' : `dihapus otomatis setelah ${RETENTION} hari`;
  return `Aktivitas Anda di dashboard ini dicatat dalam log audit (${what}; alamat IP tidak dicatat) dan ${keep}.`;
}

module.exports = { record, requestInfo, describe, notice, ENABLED, RETENTION, GENESIS };
