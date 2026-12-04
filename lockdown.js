'use strict';

const emailGuard = require('./email-guard');
const { notify } = require('./ntfy');

const args = process.argv.slice(2);
const username = args.find((a) => !a.startsWith('--'));
const LOOKUP = args.includes('--lookup');
const FORCE = args.includes('--force');
const AK = (process.env.AUTHENTIK_URL || '').replace(/\/$/, '');
const BRIDGE = (process.env.NEXTCLOUD_BRIDGE_URL || '').replace(/\/$/, '');
const mode = (k) => (process.env[k] || '').toLowerCase() === 'bridge';
const USE = { nextcloud: mode('NEXTCLOUD_MODE'), matrix: mode('MATRIX_MODE'), vaultwarden: mode('VAULTWARDEN_MODE') };
const SAFE_UID = /^[A-Za-z0-9][A-Za-z0-9._@-]{0,127}$/;
const PROTECTED = new Set((process.env.LOCKDOWN_PROTECTED || 'akadmin').split(',').map((s) => s.trim()).filter(Boolean));
const ACTOR = (process.env.ACTOR || 'admin').slice(0, 80);
const REASON = (process.env.REASON || '').slice(0, 200);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function ak(path, opts = {}) {
  const r = await fetch(`${AK}/api/v3${path}`, {
    ...opts, signal: AbortSignal.timeout(15000),
    headers: { Authorization: `Bearer ${process.env.AUTHENTIK_API_TOKEN}`, 'Content-Type': 'application/json' },
  });
  if (!r.ok) throw new Error(`Authentik API ${r.status} pada ${opts.method || 'GET'} ${path.split('?')[0]}`);
  return r.status === 204 ? null : r.json();
}
async function bridge(path, body, timeout = 45000) {
  try {
    const r = await fetch(`${BRIDGE}${path}`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-bridge-token': process.env.BRIDGE_TOKEN },
      body: JSON.stringify(body), signal: AbortSignal.timeout(timeout),
    });
    return r.ok ? await r.json() : null;
  } catch (e) { console.error(`bridge ${path}: ${e.message}`); return null; }
}
const statusOf = async (path, body) => { const j = await bridge(path, body); return j && ['ok', 'notfound'].includes(j.status) ? j.status : 'failed'; };
const mark = (s) => ({ ok: ' OK ', notfound: 'WARN', skipped: 'INFO' }[s] || 'FAIL');
const explain = (s) => ({ ok: 'dinonaktifkan', notfound: 'akun tidak ditemukan (tidak ada yang dinonaktifkan)', blocked: 'DILEWATI: email tidak aman dicocokkan', failed: 'GAGAL', skipped: 'integrasi mati' }[s]);

(async () => {
  if (!AK || !process.env.AUTHENTIK_API_TOKEN) throw new Error('AUTHENTIK_URL/AUTHENTIK_API_TOKEN tidak ada');
  if (!username || !SAFE_UID.test(username)) { console.error('username tidak valid'); process.exit(2); }
  const d = await ak(`/core/users/?username=${encodeURIComponent(username)}&page_size=5`);
  const hits = (d.results || []).filter((u) => u.username === username);
  if (hits.length !== 1) { console.error('pengguna tidak ditemukan di Authentik'); process.exit(2); }
  const user = hits[0];
  const isProtected = (user.type && /service_account/i.test(user.type)) || /^ak-outpost-/.test(username) || PROTECTED.has(username);
  const guard = USE.vaultwarden ? await emailGuard(ak, user, user.email).catch((e) => ({ ok: false, reason: `cek email gagal (${e.message})` })) : { ok: true };

  if (LOOKUP) {
    console.log(`Pengguna  : ${username} (${user.is_active ? 'aktif' : 'sudah nonaktif'})`);
    console.log(`Dilindungi: ${isProtected ? 'YA (akun admin/layanan; butuh --force)' : 'tidak'}`);
    if (USE.vaultwarden) console.log(`Vaultwarden: ${guard.ok ? 'email cocok, akan dinonaktifkan' : `akan DILEWATI (${guard.reason})`}`);
    console.log(`Sistem    : authentik${USE.nextcloud ? ', nextcloud' : ''}${USE.matrix ? ', matrix' : ''}${USE.vaultwarden ? ', vaultwarden' : ''}`);
    return;
  }
  if (isProtected && !FORCE) {
    console.error(`DITOLAK: '${username}' dilindungi (akun admin/layanan). Pakai --force bila memang disengaja.`);
    await bridge('/audit/note', { event: 'lockdown_refused', user: username, actor: ACTOR, reason: REASON });
    process.exit(3);
  }

  const results = { authentik: 'failed', nextcloud: 'skipped', matrix: 'skipped', vaultwarden: 'skipped' };
  const patch = () => ak(`/core/users/${user.pk}/`, { method: 'PATCH', body: JSON.stringify({ is_active: false }) });
  await Promise.all([
    (async () => { try { try { await patch(); } catch { await sleep(400); await patch(); } results.authentik = 'ok'; } catch (e) { console.error(e.message); } })(),
    USE.nextcloud ? statusOf('/disable', { uid: process.env.NEXTCLOUD_UID_FIELD === 'uuid' ? user.uuid : username }).then((s) => { results.nextcloud = s; }) : null,
    USE.matrix ? statusOf('/matrix/lock', { username, sub: user.uid }).then((s) => { results.matrix = s; }) : null,
    USE.vaultwarden ? (guard.ok ? statusOf('/vaultwarden/disable', { email: guard.email }) : Promise.resolve('blocked')).then((s) => { results.vaultwarden = s; }) : null,
  ].filter(Boolean));

  if ((process.env.REVOKE_SESSIONS || 'true') === 'true' && results.authentik === 'ok') {
    try {
      const s = await ak(`/core/authenticated_sessions/?user__username=${encodeURIComponent(username)}&page_size=100`);
      for (const row of s.results || []) {
        if (row.user && (row.user.pk === user.pk || row.user.username === username)) await ak(`/core/authenticated_sessions/${row.uuid}/`, { method: 'DELETE' }).catch(() => {});
      }
    } catch {}
  }

  await bridge('/audit/note', { event: 'lockdown', user: username, actor: ACTOR, reason: REASON, results }, 10000);
  const failed = Object.entries(results).filter(([, v]) => v === 'failed' || v === 'blocked').map(([k]) => k);
  const nf = Object.entries(results).filter(([, v]) => v === 'notfound').map(([k]) => k);
  await notify({
    title: failed.length ? 'DURESS (admin): sebagian GAGAL' : 'DURESS (admin): akun dikunci',
    message: `${username} dikunci oleh ${ACTOR}${REASON ? ` (alasan: ${REASON})` : ''}. ${Object.entries(results).map(([k, v]) => `${k} ${v}`).join(', ')}.`
      + (failed.length ? ` Perlu perhatian: ${failed.join(', ')}${guard.ok ? '' : ` (vaultwarden: ${guard.reason})`}. Yang lewat bridge dicoba ulang otomatis.` : '')
      + (nf.length ? ` Tidak ada akun yang cocok di: ${nf.join(', ')}.` : ''),
    priority: 5, tags: [failed.length ? 'warning' : 'lock'],
  });
  for (const [k, v] of Object.entries(results)) console.log(`  [${mark(v)}] ${k}: ${explain(v)}`);
  process.exit(failed.length ? 1 : 0);
})().catch((e) => { console.error(`GAGAL: ${e.message}`); process.exit(2); });
