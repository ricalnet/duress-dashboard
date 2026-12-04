#!/usr/bin/env bash
set -u
cd "$(dirname "$0")"
[ -f .env ] || { echo "FAIL: .env tidak ditemukan"; exit 1; }
set -a; . ./.env; set +a
. ./ntfy.sh
APP=duress_app; BRIDGE=duress_bridge; NC="${NEXTCLOUD_CONTAINER:-nextcloud_app}"

U=""; EMAIL=""; YES=0; NOSECRET=0; REASON=""
while [ $# -gt 0 ]; do
  case "$1" in
    --yes) YES=1;;
    --no-secret) NOSECRET=1;;
    --reason) shift; REASON="${1:-}";;
    -*) echo "opsi tidak dikenal: $1"; exit 1;;
    *) if [ -z "$U" ]; then U="$1"; elif [ -z "$EMAIL" ]; then EMAIL="$1"; fi;;
  esac
  shift
done
[ -n "$U" ] || { echo "Pemakaian: $0 <username> [email] [--yes] [--reason \"teks\"] [--no-secret --reason \"teks\"]"; exit 1; }
ACTOR="$(id -un)@$(hostname)"; OPS_TOPIC="${NTFY_TOPIC_OPS:-${NTFY_TOPIC:-}}"
[[ "$U" =~ ^[A-Za-z0-9][A-Za-z0-9._@-]*$ ]] || { echo "username tidak valid"; exit 1; }

fails=0
ok()   { printf '  [ OK ] %s\n' "$1"; }
bad()  { printf '  [FAIL] %s\n' "$1"; fails=$((fails+1)); }
warn() { printf '  [WARN] %s\n' "$1"; }

ak() {
  podman exec -e U="$U" -e MODE="$1" "$APP" node -e '
    (async () => {
      const base = process.env.AUTHENTIK_URL.replace(/\/$/, "");
      const h = { authorization: "Bearer " + process.env.AUTHENTIK_API_TOKEN, "content-type": "application/json" };
      const l = await (await fetch(base + "/api/v3/core/users/?username=" + encodeURIComponent(process.env.U), { headers: h })).json();
      const u = (l.results || []).find((x) => x.username === process.env.U);
      if (!u) { console.log(JSON.stringify({ error: "notfound" })); process.exit(2); }
      if (process.env.MODE === "enable") {
        const r = await fetch(base + "/api/v3/core/users/" + u.pk + "/", { method: "PATCH", headers: h, body: JSON.stringify({ is_active: true }) });
        console.log(JSON.stringify({ enabled: r.ok, status: r.status })); process.exit(r.ok ? 0 : 1);
      }
      console.log(JSON.stringify({ pk: u.pk, uid: u.uid, email: u.email || "", is_active: u.is_active }));
    })().catch((e) => { console.error(e.message); process.exit(1); });' 2>&1
}

echo "== Pemulihan '$U' =="
info=$(ak lookup) || { echo "FAIL: pengguna tidak ditemukan / Authentik tidak terjangkau: $info"; exit 1; }
SUBJ=$(printf '%s' "$info" | sed -n 's/.*"uid":"\([^"]*\)".*/\1/p')
MAIL_AK=$(printf '%s' "$info" | sed -n 's/.*"email":"\([^"]*\)".*/\1/p')
ACTIVE=$(printf '%s' "$info" | sed -n 's/.*"is_active":\(true\|false\).*/\1/p')
[ -n "$EMAIL" ] || EMAIL="$MAIL_AK"
echo "  Authentik: is_active=$ACTIVE · email untuk Vaultwarden: ${EMAIL:-<kosong, Vaultwarden dilewati>}"

SECRET_REQ="${RECOVERY_SECRET_REQUIRED:-true}"; SECRET_REQ="${SECRET_REQ,,}"
if [ "$NOSECRET" -eq 1 ]; then
  [ -n "$REASON" ] || { echo "FAIL: --no-secret wajib disertai --reason \"alasan\" (dicatat di audit)"; exit 1; }
  echo "  [WARN] BREAK-GLASS: pemulihan TANPA rahasia pemulihan. Alasan: $REASON"
  podman exec -e ACTOR="$ACTOR" -e REASON="$REASON" "$BRIDGE" node server.js recovery note recover_bypass "$U" >/dev/null 2>&1 || warn "catatan audit break-glass gagal"
  ntfy_send "Duress: pemulihan TANPA rahasia" 5 "rotating_light" "Admin $ACTOR memulihkan '$U' TANPA rahasia pemulihan (break-glass). Alasan: $REASON" "$OPS_TOPIC"
elif [ "$SECRET_REQ" != "false" ]; then
  SECRET="${RECOVERY_SECRET:-}"
  if [ -z "$SECRET" ]; then read -r -s -p "  Rahasia pemulihan dari pemohon: " SECRET; echo; fi
  [ -n "$SECRET" ] || { echo "FAIL: rahasia kosong. Ditolak."; exit 1; }
  vout=$(printf '%s' "$SECRET" | podman exec -i -e ACTOR="$ACTOR" "$BRIDGE" node server.js recovery verify "$U" 2>&1); vrc=$?
  unset SECRET
  case $vrc in
    0) ok "Rahasia pemulihan cocok";;
    1) echo "  [FAIL] Rahasia pemulihan SALAH. Pemulihan ditolak ($vout)"
       ntfy_send "Duress: pemulihan DITOLAK" 5 "x,rotating_light" "Percobaan pemulihan '$U' oleh admin $ACTOR: rahasia SALAH. Waspadai pemohon yang tidak sah." "$OPS_TOPIC"; exit 1;;
    3) echo "  [FAIL] Terkunci setelah salah berulang. Tunggu atau verifikasi pemohon dengan cara lain ($vout)"
       ntfy_send "Duress: pemulihan terkunci" 5 "x,rotating_light" "Percobaan pemulihan '$U' ditolak: akun pemulihan TERKUNCI setelah rahasia salah berulang." "$OPS_TOPIC"; exit 1;;
    4) echo "  [FAIL] '$U' belum punya rahasia pemulihan. Buat dengan ./recovery-secret.sh gen $U, atau pakai --no-secret --reason \"...\" (break-glass)."; exit 1;;
    *) echo "  [FAIL] Pemeriksaan rahasia gagal: $vout"; exit 1;;
  esac
fi

if [ "$YES" -ne 1 ]; then
  echo "  Akan mengaktifkan kembali akun ini di Nextcloud, Matrix, Vaultwarden dan Authentik, serta membatalkan retry yang tertunda."
  echo "  Pastikan identitas pemohon sudah diverifikasi sesuai prosedur."
  read -r -p "  Ketik username untuk konfirmasi: " c
  [ "$c" = "$U" ] || { echo "Dibatalkan."; exit 1; }
fi

out=$(podman exec -u www-data "$NC" php occ user:enable "$U" 2>&1); rc=$?
if [ $rc -eq 0 ]; then ok "Nextcloud: diaktifkan"
elif printf '%s' "$out" | grep -qiE 'does not exist|user.*not found'; then warn "Nextcloud: user belum pernah ada (dilewati)"
else bad "Nextcloud: $out"; fi

res=$(podman exec -e AUDIT_ENABLED=false -e ACTOR="$ACTOR" -e REASON="$REASON" "$BRIDGE" node server.js recover "$U" "${EMAIL:--}" "${SUBJ:--}" 2>&1); rc=$?
if [ $rc -eq 0 ]; then ok "Matrix/Vaultwarden/antrean: $res"; else bad "Matrix/Vaultwarden/antrean: $res"; fi

out=$(ak enable); rc=$?
if [ $rc -eq 0 ]; then ok "Authentik: diaktifkan"; else bad "Authentik: $out"; fi

echo
if [ "$fails" -eq 0 ]; then
  echo "Pemulihan selesai. Tindakan Authentik tercatat di event Authentik; bridge mencatat 'recovery' di log audit bridge."
  ntfy_send "Duress: akun dipulihkan" 3 "unlock" "Akun $U dipulihkan oleh $ACTOR pada $(date -u +%FT%TZ)${REASON:+. Alasan: $REASON}." "$OPS_TOPIC"
  [ "$SECRET_REQ" != "false" ] && [ "$NOSECRET" -ne 1 ] && echo "Saran: rahasia pemulihan tadi sudah diketahui admin; buat yang baru: ./recovery-secret.sh gen $U"
else
  echo "$fails langkah GAGAL. Periksa pesan di atas lalu ulangi atau pulihkan manual (README 18)."; exit 1
fi
