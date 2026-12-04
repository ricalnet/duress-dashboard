'use strict';

module.exports = async function emailGuard(ak, user, claimEmail) {
  const norm = (x) => String(x || '').trim().toLowerCase();
  const email = norm(claimEmail);
  if (!email) return { ok: false, reason: 'claim email kosong' };
  if (norm(user.email) !== email) return { ok: false, reason: 'email berubah sejak login' };
  const data = await ak(`/core/users/?search=${encodeURIComponent(email)}&page_size=50`);
  const owners = (data.results || []).filter((u) => norm(u.email) === email);
  if (owners.length !== 1) return { ok: false, reason: `email dimiliki ${owners.length} akun Authentik` };
  if (owners[0].pk !== user.pk) return { ok: false, reason: 'email dimiliki akun Authentik lain' };
  return { ok: true, email };
};
