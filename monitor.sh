#!/usr/bin/env bash
set -u
cd "$(dirname "$0")"
[ -f .env ] || { echo "FAIL: .env tidak ditemukan"; exit 1; }
set -a; . ./.env; [ -f bridge.env ] && . ./bridge.env; set +a
. ./ntfy.sh
TOPIC_OPS="${NTFY_TOPIC_OPS:-${NTFY_TOPIC:-}}"

if [ "${1:-}" = "--test" ]; then
  if [ -z "${NTFY_URL:-}" ] || [ -z "$TOPIC_OPS" ]; then echo "NTFY_URL/NTFY_TOPIC belum diisi"; exit 1; fi
  ntfy_send "Duress: tes notifikasi" 3 "bell" "Tes dari monitor.sh di $(hostname) pada $(date -u +%FT%TZ). Jika Anda membaca ini, ntfy berfungsi." "$TOPIC_OPS" \
    && echo "Terkirim ke topik ops." || { echo "Gagal mengirim (periksa NTFY_URL, topik, token)"; exit 1; }
  exit 0
fi

STATE="${XDG_STATE_HOME:-$HOME/.local/state}/duress-monitor.state"
mkdir -p "$(dirname "$STATE")"

out=$(./verify.sh "" "${MONITOR_MATRIX_USER:-}" "${MONITOR_VW_EMAIL:-}" 2>&1); rc=$?
if ! curl -fsS --max-time 10 "${BASE_URL%/}/healthz" >/dev/null 2>&1; then
  out="$out"$'\n'"  [FAIL] healthz publik ${BASE_URL%/}/healthz tidak terjangkau dari host"; rc=1
fi

now=$(date +%s)
last_status=unknown; last_ts=0
[ -f "$STATE" ] && read -r last_status last_ts < "$STATE"
status=ok; [ "$rc" -ne 0 ] && status=fail

notify=""
if [ "$status" = fail ]; then
  { [ "$last_status" != fail ] || [ $((now - last_ts)) -ge 21600 ]; } && notify=fail
else
  [ "$last_status" = fail ] && notify=recover
fi

if [ "$notify" = fail ]; then
  fails=$(printf '%s\n' "$out" | grep -E '^\s*\[FAIL\]' | sed 's/^ *//' | head -8)
  ntfy_send "Duress: pemeriksaan GAGAL" 4 "warning" "Tombol darurat mungkin TIDAK berfungsi penuh di $(hostname):
$fails
Jalankan ./verify.sh di host untuk rincian." "$TOPIC_OPS"
elif [ "$notify" = recover ]; then
  ntfy_send "Duress: pulih" 3 "white_check_mark" "Semua pemeriksaan kembali lolos di $(hostname)." "$TOPIC_OPS"
fi
{ [ -n "$notify" ] || [ "$status" != "$last_status" ]; } && echo "$status $now" > "$STATE"

if [ "$status" = ok ] && [ -n "${MONITOR_PING_URL:-}" ]; then
  curl -fsS --max-time 10 "$MONITOR_PING_URL" >/dev/null 2>&1 || echo "gagal ping $MONITOR_PING_URL" >&2
fi
printf '%s\n' "$out"
[ "$status" = ok ]
