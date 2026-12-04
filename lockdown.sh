#!/usr/bin/env bash
set -u
cd "$(dirname "$0")"
[ -f .env ] || { echo "FAIL: .env tidak ditemukan"; exit 1; }
set -a; . ./.env; set +a
APP=duress_app
U=""; REASON=""; YES=0; FORCE=()
while [ $# -gt 0 ]; do
  case "$1" in
    --yes) YES=1;;
    --force) FORCE=(--force);;
    --reason) shift; REASON="${1:-}";;
    -*) echo "opsi tidak dikenal: $1"; exit 1;;
    *) [ -z "$U" ] && U="$1";;
  esac
  shift
done
[ -n "$U" ] || { echo "Pemakaian: $0 <username> [--reason \"teks\"] [--yes] [--force]"; exit 1; }
[[ "$U" =~ ^[A-Za-z0-9][A-Za-z0-9._@-]*$ ]] || { echo "username tidak valid"; exit 1; }
ACTOR="$(id -un)@$(hostname)"

echo "== Penonaktifan oleh admin: '$U' (oleh $ACTOR) =="
podman exec -e ACTOR="$ACTOR" "$APP" node lockdown.js "$U" --lookup ${FORCE[@]+"${FORCE[@]}"} || { echo "FAIL: tidak bisa memeriksa pengguna"; exit 1; }
[ -n "$REASON" ] && echo "Alasan    : $REASON" || echo "Alasan    : (tidak diisi; disarankan --reason \"...\" untuk jejak audit)"
if [ "$YES" -ne 1 ]; then
  echo
  echo "Ini MENONAKTIFKAN akun di semua sistem di atas. Pemulihan: ./recover.sh $U"
  read -r -p "Ketik username untuk konfirmasi: " c
  [ "$c" = "$U" ] || { echo "Dibatalkan."; exit 1; }
fi
echo
podman exec -e ACTOR="$ACTOR" -e REASON="$REASON" "$APP" node lockdown.js "$U" ${FORCE[@]+"${FORCE[@]}"}
rc=$?
echo
case $rc in
  0) echo "Selesai. Tercatat di audit bridge; notifikasi ntfy dikirim. Sesi dashboard pengguna itu, jika masih terbuka, tidak berbahaya (hanya bisa menonaktifkan lagi)." ;;
  1) echo "Sebagian GAGAL. Yang lewat bridge dicoba ulang otomatis (./verify.sh menampilkan antrean); Authentik tidak diulang otomatis: jalankan lagi skrip ini bila perlu." ;;
  3) echo "Ditolak oleh perlindungan akun." ;;
  *) echo "Gagal dijalankan (kode $rc)." ;;
esac
exit $rc
