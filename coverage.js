'use strict';

const args = process.argv.slice(2);
const opt = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined; };
const has = (n) => args.includes(n);
const BASE = (process.env.AUTHENTIK_URL || '').replace(/\/$/, '');
const BRIDGE = (process.env.NEXTCLOUD_BRIDGE_URL || '').replace(/\/$/, '');
const mode = (k) => (process.env[k] || '').toLowerCase() === 'bridge';
const USE = { nextcloud: mode('NEXTCLOUD_MODE'), matrix: mode('MATRIX_MODE'), vaultwarden: mode('VAULTWARDEN_MODE') };
const NC_UID_FIELD = process.env.NEXTCLOUD_UID_FIELD || 'username';
const norm = (x) => String(x || '').trim().toLowerCase();

async function ak(path) {
  const r = await fetch(`${BASE}/api/v3${path}`, { headers: { authorization: `Bearer ${process.env.AUTHENTIK_API_TOKEN}` }, signal: AbortSignal.timeout(20000) });
  if (!r.ok) throw new Error(`Authentik HTTP ${r.status}`);
  return r.json();
}
async function allUsers() {
  const users = []; let page = 1;
  while (page && page < 100) {
    const d = await ak(`/core/users/?page_size=200&page=${page}&include_groups=true`);
    users.push(...(d.results || []));
    page = (d.pagination && d.pagination.next) || 0;
  }
  return users;
}
async function bridgeCoverage(body) {
  const r = await fetch(`${BRIDGE}/coverage`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-bridge-token': process.env.BRIDGE_TOKEN },
    body: JSON.stringify(body), signal: AbortSignal.timeout(45000),
  });
  if (!r.ok) throw new Error(`bridge HTTP ${r.status}`);
  return r.json();
}

(async () => {
  if (!BASE || !process.env.AUTHENTIK_API_TOKEN) throw new Error('AUTHENTIK_URL/AUTHENTIK_API_TOKEN tidak ada');
  if (!BRIDGE || !process.env.BRIDGE_TOKEN) throw new Error('NEXTCLOUD_BRIDGE_URL/BRIDGE_TOKEN tidak ada');
  const users = await allUsers();
  const isService = (u) => (u.type && /service_account/i.test(u.type)) || /^ak-outpost-/.test(u.username);
  const humans = users.filter((u) => has('--all') || !isService(u));
  if (has('--users-only')) {
    const prot = new Set((process.env.LOCKDOWN_PROTECTED || 'akadmin').split(',').map((x) => x.trim()).filter(Boolean));
    humans.filter((u) => u.is_active && !prot.has(u.username)).forEach((u) => console.log(u.username));
    return;
  }
  const emailCount = {};
  for (const u of humans) { const e = norm(u.email); if (e) emailCount[e] = (emailCount[e] || 0) + 1; }

  let sel = humans;
  if (opt('--user')) sel = sel.filter((u) => u.username === opt('--user'));
  if (opt('--group')) {
    if (!sel.some((u) => Array.isArray(u.groups_obj))) console.error('PERINGATAN: Authentik tidak mengirim keanggotaan grup; --group diabaikan.');
    else sel = sel.filter((u) => (u.groups_obj || []).some((g) => g.name === opt('--group')));
  }
  if (!sel.length) { console.error('Tidak ada pengguna yang cocok.'); process.exit(2); }

  const rows = new Array(sel.length);
  let next = 0;
  const worker = async () => {
    while (next < sel.length) {
      const i = next++; const u = sel[i]; const e = norm(u.email);
      const row = { user: u.username, authentik: u.is_active ? 'ok' : 'nonaktif', nextcloud: 'skipped', matrix: 'skipped', vaultwarden: 'skipped' };
      if (u.is_active) {
        const guardOk = Boolean(e) && emailCount[e] === 1;
        try {
          const j = await bridgeCoverage({
            uid: USE.nextcloud ? (NC_UID_FIELD === 'uuid' ? u.uuid : u.username) : undefined,
            username: USE.matrix ? u.username : undefined, sub: u.uid,
            email: USE.vaultwarden && guardOk ? e : undefined,
          });
          if (USE.nextcloud) row.nextcloud = j.nextcloud;
          if (USE.matrix) row.matrix = j.matrix;
          if (USE.vaultwarden) row.vaultwarden = guardOk ? j.vaultwarden : 'blocked';
        } catch (err) {
          for (const k of ['nextcloud', 'matrix', 'vaultwarden']) if (USE[k]) row[k] = 'failed';
          row.error = err.message;
        }
      }
      rows[i] = row;
    }
  };
  await Promise.all([worker(), worker(), worker()]);

  const cols = ['user', 'authentik', 'nextcloud', 'matrix', 'vaultwarden'];
  const w = cols.map((c) => Math.max(c.length, ...rows.map((r) => String(r[c]).length)));
  const line = (r) => cols.map((c, i) => String(r[c]).padEnd(w[i])).join('  ').trimEnd();
  console.log(line(Object.fromEntries(cols.map((c) => [c, c.toUpperCase()]))));
  rows.forEach((r) => console.log(line(r)));

  const GAP = new Set(['notfound', 'blocked', 'failed']);
  const gaps = rows.filter((r) => r.authentik === 'ok' && ['nextcloud', 'matrix', 'vaultwarden'].some((k) => GAP.has(r[k])));
  console.log(`\n${rows.length} pengguna diperiksa; ${rows.length - gaps.length - rows.filter((r) => r.authentik !== 'ok').length} tercakup penuh; ${gaps.length} dengan celah.`);
  gaps.forEach((r) => console.log(`GAP: ${r.user} -> ${['nextcloud', 'matrix', 'vaultwarden'].filter((k) => GAP.has(r[k])).map((k) => `${k}=${r[k]}`).join(', ')}${r.error ? ` (${r.error})` : ''}`));
  if (gaps.length) {
    console.log('\nArti: notfound = akun tidak ada ATAU tidak cocok dengan identitas Authentik (belum login SSO ke sistem itu, username/email/sub berbeda);');
    console.log('      blocked = email kosong atau dipakai >1 akun Authentik; failed = sistem tidak bisa diperiksa sekarang.');
    if (rows.length > 1 && rows.filter((r) => r.matrix === 'notfound').length === rows.length) console.log('Catatan: Matrix notfound untuk SEMUA pengguna: kemungkinan mode Subject provider Authentik "synapse" berbeda dari "duress" (README 12.2).');
  }
  console.log(`GAPS=${gaps.length}`);
  process.exit(has('--strict') && gaps.length ? 1 : 0);
})().catch((e) => { console.error(`GAGAL: ${e.message}`); process.exit(2); });
