'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const args = process.argv.slice(2);
const show = args.includes('--show');
const target = args.find((a) => !a.startsWith('--')) || process.env.AUDIT_LOG_DIR || '/audit';
const KEY = process.env.AUDIT_HMAC_KEY || '';
const GENESIS = '0'.repeat(64);
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const mac = (s) => crypto.createHmac('sha256', KEY).update(s).digest('hex');
const safeEq = (a, b) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));

if (!fs.existsSync(target)) { console.error(`tidak ada: ${target}`); process.exit(2); }
const files = fs.statSync(target).isDirectory()
  ? fs.readdirSync(target).filter((f) => /^audit-\d{4}-\d{2}-\d{2}\.log$/.test(f)).sort().map((f) => path.join(target, f))
  : [target];
if (!files.length) { console.log('OK 0 entri; belum ada log'); process.exit(0); }

let prevHash = null; let prevSeq = null; let prevTs = null; let count = 0;
let first = null; let macChecked = 0; let macSkipped = 0; let clockBack = 0; let bad = null;
const purgedHashes = new Set();

outer:
for (const f of files) {
  const lines = fs.readFileSync(f, 'utf8').split('\n').filter(Boolean);
  for (let i = 0; i < lines.length; i++) {
    const where = `${path.basename(f)}:${i + 1}`;
    let o;
    try { o = JSON.parse(lines[i]); } catch { bad = `${where}: bukan JSON`; break outer; }
    const { hash, mac: m, ...body } = o;
    const line = JSON.stringify(body);
    if (prevSeq !== null && o.seq !== prevSeq + 1) { bad = `${where}: seq ${o.seq} tidak menyambung dengan ${prevSeq} (entri/berkas hilang atau disisipkan)`; break outer; }
    if (prevHash !== null && o.prev !== prevHash) { bad = `${where} (seq ${o.seq}): prev tidak cocok dengan hash entri sebelumnya`; break outer; }
    if (typeof hash !== 'string' || !safeEq(hash, sha(line))) { bad = `${where} (seq ${o.seq}): hash tidak cocok (isi diubah)`; break outer; }
    if (m !== undefined) {
      if (KEY) { if (!safeEq(String(m), mac(line))) { bad = `${where} (seq ${o.seq}): HMAC tidak cocok (dipalsukan atau kunci berbeda)`; break outer; } macChecked++; }
      else macSkipped++;
    } else if (KEY) { bad = `${where} (seq ${o.seq}): HMAC hilang padahal kunci diset`; break outer; }
    if (prevTs && o.ts < prevTs) clockBack++;
    if (o.event === 'retention_prune' && Array.isArray(o.purged)) o.purged.forEach((p) => p.lastHash && purgedHashes.add(p.lastHash));
    if (!first) first = o;
    prevHash = hash; prevSeq = o.seq; prevTs = o.ts; count++;
    if (show) {
      const extra = o.results ? JSON.stringify(o.results) : o.reason || o.error || (o.purged ? `dihapus ${o.purged.length} berkas` : '');
      console.log(`${o.seq}\t${o.ts}\t${o.event}\t${o.user || ''}\t${extra}`);
    }
  }
}
if (bad) { console.error(`RUSAK: ${bad}`); process.exit(1); }

const notes = [];
if (first && first.prev !== GENESIS) {
  notes.push(purgedHashes.has(first.prev)
    ? 'awal rantai terdokumentasi oleh catatan retensi (entri lebih lama dihapus sesuai retensi)'
    : 'PERINGATAN: awal rantai tidak terdokumentasi oleh catatan retensi (berkas lama dihapus manual?)');
}
if (clockBack) notes.push(`PERINGATAN: waktu mundur ${clockBack}x (periksa sinkronisasi NTP)`);
if (macSkipped) notes.push(`${macSkipped} HMAC TIDAK diverifikasi (AUDIT_HMAC_KEY kosong)`);
if (macChecked) notes.push(`${macChecked} HMAC valid`);
console.log(`OK ${count} entri di ${files.length} berkas (seq ${first.seq}..${prevSeq}, awal ${first.ts}); head=${prevHash}${notes.length ? `; ${notes.join('; ')}` : ''}`);
