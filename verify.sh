#!/usr/bin/env bash
set -u
cd "$(dirname "$0")"
[ -f .env ] || { echo "FAIL: .env tidak ditemukan"; exit 1; }
set -a; . ./.env; [ -f bridge.env ] && . ./bridge.env; set +a

APP=duress_app; BRIDGE=duress_bridge; NC="${NEXTCLOUD_CONTAINER:-nextcloud_app}"
fails=0
ok()   { printf '  [ OK ] %s\n' "$1"; }
bad()  { printf '  [FAIL] %s\n' "$1"; fails=$((fails+1)); }
warn() { printf '  [WARN] %s\n' "$1"; }
check() { local d="$1"; shift; if "$@" >/dev/null 2>&1; then ok "$d"; else bad "$d"; fi; }
running() { [ "$(podman inspect -f '{{.State.Running}}' "$1" 2>/dev/null)" = "true" ]; }
occ() { podman exec -u www-data "$NC" php occ "$@"; }
bridge_call() {
  podman exec -e P="$1" -e B="$2" "$APP" node -e '
    fetch(process.env.NEXTCLOUD_BRIDGE_URL + process.env.P, {
      method: "POST",
      headers: { "content-type": "application/json", "x-bridge-token": process.env.BRIDGE_TOKEN },
      body: process.env.B, signal: AbortSignal.timeout(45000)
    }).then(async (r) => { console.log(await r.text()); process.exit(r.ok ? 0 : 1); })
      .catch((e) => { console.error(e.message); process.exit(1); });'
}

echo "== Infrastruktur =="
check "socket podman ada ($PODMAN_SOCK)" test -S "$PODMAN_SOCK"
for c in "$APP" "$BRIDGE" "$NC"; do check "container $c berjalan" running "$c"; done
check "healthz dashboard" curl -fsS --max-time 5 http://127.0.0.1:8090/healthz
ses="${SESSION_STORE:-file}"; ses="${ses,,}"
if [ "$ses" = "memory" ]; then warn "SESSION_STORE=memory: sesi hilang saat restart (tombol mati sampai login ulang)"
else check "folder /sessions dapat ditulis (sesi bertahan saat restart)" podman exec "$APP" sh -c 'test -w /sessions'; fi
rs=$(systemctl --user is-enabled podman-restart.service 2>&1)
case "$rs" in
  enabled*) ok "podman-restart.service aktif (container naik lagi setelah reboot)";;
  *"Failed to connect"*|*"bus"*) warn "tidak bisa memeriksa podman-restart.service (systemd --user tidak tersedia di sesi ini)";;
  *) bad "podman-restart.service TIDAK aktif: container tidak otomatis naik setelah reboot (systemctl --user enable --now podman-restart.service). Abaikan jika autostart Anda memakai mekanisme lain (mis. Quadlet)";;
esac
ntp=$(timedatectl show -p NTPSynchronized --value 2>/dev/null)
case "$ntp" in
  yes) ok "jam tersinkron NTP (timestamp audit dapat dipertanggungjawabkan)";;
  no) warn "jam TIDAK tersinkron NTP: timestamp audit dan notifikasi bisa salah (cek: timedatectl)";;
  *) warn "tidak bisa memeriksa sinkronisasi jam (timedatectl tidak tersedia)";;
esac

echo "== Authentik =="
check "discovery OIDC aplikasi '$AUTHENTIK_APP_SLUG'" curl -fsS --max-time 15 "${AUTHENTIK_URL%/}/application/o/$AUTHENTIK_APP_SLUG/.well-known/openid-configuration"
check "token API (izin view user)" curl -fsS --max-time 15 -H "Authorization: Bearer $AUTHENTIK_API_TOKEN" "${AUTHENTIK_URL%/}/api/v3/core/users/?page_size=1"
if curl -fsS --max-time 15 -o /dev/null -H "Authorization: Bearer $AUTHENTIK_API_TOKEN" "${AUTHENTIK_URL%/}/api/v3/core/authenticated_sessions/?page_size=1"; then
  ok "izin sesi Authentik (cabut sesi aktif)"
else
  warn "izin Authenticated Session belum ada: akun tetap nonaktif, tapi sesi lama tidak dicabut aktif"
fi
loc=$(curl -s --max-time 15 -o /dev/null -w '%{http_code} %{redirect_url}' http://127.0.0.1:8090/login)
case "$loc" in "302 ${AUTHENTIK_URL%/}/"*) ok "/login mengarah ke Authentik";; *) bad "/login tidak mengarah ke Authentik ($loc)";; esac

if dres=$(podman exec "$APP" node -e '
  (async () => {
    const base = process.env.AUTHENTIK_URL.replace(/\/$/, ""); const h = { authorization: "Bearer " + process.env.AUTHENTIK_API_TOKEN };
    let page = 1; const seen = {}; let n = 0;
    while (page && page < 50) {
      const r = await (await fetch(base + "/api/v3/core/users/?page_size=200&page=" + page, { headers: h })).json();
      for (const u of r.results || []) { const e = (u.email || "").trim().toLowerCase(); if (e) { seen[e] = (seen[e] || 0) + 1; n++; } }
      page = (r.pagination && r.pagination.next) || 0;
    }
    console.log(JSON.stringify({ users: n, duplicates: Object.values(seen).filter((c) => c > 1).length }));
  })().catch((e) => { console.error(e.message); process.exit(1); });' 2>&1); then
  case "$dres" in *'"duplicates":0'*) ok "tidak ada email ganda di Authentik ($dres)";; *) warn "ada email ganda di Authentik: Vaultwarden akan DILEWATI (blocked) untuk akun terkait: $dres";; esac
else warn "gagal memeriksa email ganda: $dres"; fi

echo "== Nextcloud (lewat bridge) =="
if bridge_call /check '{}' >/dev/null 2>&1; then ok "bridge -> occ status"; else bad "bridge tidak bisa menjalankan occ (cek: podman logs $BRIDGE)"; fi
if qres=$(bridge_call /queue/status '{}' 2>&1); then
  case "$qres" in *'"pending":0'*) ok "antrean retry kosong";; *) warn "ada penonaktifan TERTUNDA di antrean retry: $qres";; esac
else bad "bridge /queue/status gagal: $qres"; fi

if [ "${MATRIX_MODE:-}" = "bridge" ]; then
  echo "== Matrix Synapse (lewat bridge) =="
  if bridge_call /matrix/check '{}' >/dev/null 2>&1; then ok "bridge -> Synapse admin API (token admin valid)"; else bad "bridge tidak bisa memakai admin API Synapse (cek SYNAPSE_URL/TOKEN, jaringan; podman logs $BRIDGE)"; fi
  if [ -n "${2:-}" ]; then
    mres=$(podman exec -e U="$2" "$APP" node -e '
      (async () => {
        const base = process.env.AUTHENTIK_URL.replace(/\/$/, "");
        const l = await (await fetch(base + "/api/v3/core/users/?username=" + encodeURIComponent(process.env.U), { headers: { authorization: "Bearer " + process.env.AUTHENTIK_API_TOKEN } })).json();
        const u = (l.results || []).find((x) => x.username === process.env.U);
        if (!u) { console.log("user tidak ada di Authentik"); process.exit(2); }
        const r = await fetch(process.env.NEXTCLOUD_BRIDGE_URL + "/matrix/check", { method: "POST", headers: { "content-type": "application/json", "x-bridge-token": process.env.BRIDGE_TOKEN }, body: JSON.stringify({ username: u.username, sub: u.uid }) });
        console.log(await r.text()); process.exit(r.ok ? 0 : 1);
      })().catch((e) => { console.error(e.message); process.exit(1); });' 2>&1)
    case "$mres" in
      *'"ok"'*) ok "user Matrix '$2' ditemukan (hanya cek, tidak ada yang diubah)";;
      *notfound*) warn "user Matrix '$2' tidak ditemukan: login SSO ke Matrix sekali dulu, atau periksa SYNAPSE_OIDC_PROVIDER / mode sub Authentik";;
      *) bad "cek user Matrix: $mres";;
    esac
  fi
fi

if [ "${VAULTWARDEN_MODE:-}" = "bridge" ]; then
  echo "== Vaultwarden (lewat bridge) =="
  if bridge_call /vaultwarden/check '{}' >/dev/null 2>&1; then ok "bridge -> login panel admin Vaultwarden"; else bad "bridge tidak bisa login admin Vaultwarden (cek VAULTWARDEN_URL/TOKEN, ADMIN_TOKEN aktif, jaringan; podman logs $BRIDGE)"; fi
  if [ -n "${3:-}" ]; then
    if ! [[ "$3" =~ ^[^\"\\[:space:]]+@[^\"\\[:space:]]+$ ]]; then bad "email uji tidak valid"
    else
      vres=$(bridge_call /vaultwarden/check "{\"email\":\"$3\"}" 2>&1)
      case "$vres" in
        *'"ok"'*) ok "user Vaultwarden '$3' ditemukan (hanya cek, tidak ada yang diubah)";;
        *notfound*) warn "user Vaultwarden '$3' tidak ditemukan: email harus sama dengan email di Authentik";;
        *) bad "cek user Vaultwarden: $vres";;
      esac
    fi
  fi
fi

if [ -n "${1:-}" ]; then
  U="$1"
  echo "== Uji nyata: nonaktifkan lalu aktifkan lagi '$U' =="
  if ! [[ "$U" =~ ^[A-Za-z0-9][A-Za-z0-9._@-]*$ ]]; then bad "nama user tidak valid"
  elif ! occ user:info "$U" >/dev/null 2>&1; then bad "user '$U' tidak ada di Nextcloud (login SSO sekali dulu)"
  else
    trap 'occ user:enable "$U" >/dev/null 2>&1' EXIT
    resp=$(bridge_call /disable "{\"uid\":\"$U\"}" 2>&1)
    case "$resp" in *'"ok"'*) ok "bridge: disable -> ok";; *) bad "bridge: $resp";; esac
    if occ user:info "$U" 2>/dev/null | grep -Eiq 'enabled: *(false|no)'; then ok "enabled: false"; else bad "user masih enabled"; fi
    toks=$(occ user:auth-tokens:list "$U" --output=json 2>/dev/null | tr -d '[:space:]')
    if [ "$toks" = "[]" ]; then ok "token sesi terhapus"; else warn "token sesi tidak terkonfirmasi kosong: $toks"; fi
    occ user:enable "$U" >/dev/null 2>&1
    if occ user:info "$U" 2>/dev/null | grep -Eiq 'enabled: *(true|yes)'; then ok "diaktifkan kembali"; else bad "GAGAL mengaktifkan kembali: jalankan: podman exec -u www-data $NC php occ user:enable $U"; fi
  fi
fi

echo "== Pengaman pemulihan =="
rsr="${RECOVERY_SECRET_REQUIRED:-true}"; rsr="${rsr,,}"
if [ "$rsr" = "false" ]; then warn "RECOVERY_SECRET_REQUIRED=false: recover.sh TIDAK memeriksa identitas pemohon"
else
  nsec=$(podman exec "$BRIDGE" node server.js recovery status 2>/dev/null | grep -c .)
  if [ "${nsec:-0}" -gt 0 ]; then ok "$nsec pengguna punya rahasia pemulihan"; else warn "belum ada rahasia pemulihan terdaftar: recover.sh akan menolak semua pemulihan (buat: ./recovery-secret.sh gen USER, atau pakai --no-secret --reason)"; fi
  if miss=$(./recovery-secret.sh missing 2>/dev/null); then
    if [ -z "$miss" ]; then ok "semua pengguna aktif sudah punya rahasia pemulihan"
    else warn "$(printf '%s\n' "$miss" | grep -c .) pengguna aktif BELUM punya rahasia pemulihan (hanya bisa dipulihkan lewat break-glass): $(printf '%s' "$miss" | tr '\n' ' ')"; fi
  else warn "tidak bisa memeriksa pengguna tanpa rahasia (./recovery-secret.sh missing)"; fi
fi

echo "== Sesi dan tampilan =="
ttl="${SESSION_TTL_MINUTES:-30}"
if [[ "$ttl" =~ ^[0-9]+$ ]] && [ "$ttl" -ge 120 ]; then ok "masa sesi dashboard ${ttl} menit"
else warn "masa sesi dashboard ${ttl} menit: setelah itu tombol mati sampai pengguna login ulang (pertimbangkan SESSION_TTL_MINUTES=720;"; fi
case "${BASE_URL,,}" in *duress*) warn "BASE_URL memuat kata 'duress': nama host terlihat di riwayat peramban dan log sertifikat";; *) ok "nama host tidak memuat kata 'duress'";; esac
[ -n "${APP_TITLE:-}" ] && ok "judul halaman: '${APP_TITLE}'" || warn "APP_TITLE kosong: judul tab dan bilah atas memakai 'Mode darurat'"

echo "== Notifikasi (ntfy) =="
if [ -n "${NTFY_URL:-}" ] && [ -n "${NTFY_TOPIC:-}" ]; then
  check "ntfy terjangkau (${NTFY_URL%/}/v1/health)" curl -fsS --max-time 10 "${NTFY_URL%/}/v1/health"
  [ -n "${NTFY_TOKEN:-}" ] || warn "NTFY_TOKEN kosong: publikasi tanpa autentikasi"
  echo "  [INFO] kirim pesan uji dengan: ./monitor.sh --test"
else
  warn "ntfy belum dikonfigurasi (NTFY_URL/NTFY_TOPIC): admin TIDAK akan diberi tahu saat tombol ditekan"
fi

echo "== Log audit =="
aen="${AUDIT_ENABLED:-true}"; aen="${aen,,}"
if [[ "$aen" =~ ^(0|false|no|off)$ ]]; then
  warn "log audit DIMATIKAN (AUDIT_ENABLED=false): tidak ada jejak yang dicatat"
else
  check "folder /audit dapat ditulis" podman exec "$APP" sh -c 'test -w /audit'
  if ares=$(podman exec "$APP" node audit-verify.js 2>&1); then ok "rantai audit utuh: $ares"; else bad "rantai audit: $ares"; fi
  printf '  [INFO] retensi: %s hari (0 = tanpa batas)\n' "${AUDIT_RETENTION_DAYS:-3}"
  if bres=$(podman exec "$BRIDGE" node audit-verify.js 2>&1); then ok "rantai audit bridge utuh: $bres"; else bad "rantai audit bridge: $bres"; fi
  [ -n "${AUDIT_HMAC_KEY:-}" ] || warn "AUDIT_HMAC_KEY kosong: rantai hanya hash (mudah ditulis ulang oleh siapa pun yang bisa menulis berkas)"
fi

echo
if [ "$fails" -eq 0 ]; then echo "Semua pemeriksaan lolos."; else echo "$fails pemeriksaan GAGAL."; exit 1; fi
