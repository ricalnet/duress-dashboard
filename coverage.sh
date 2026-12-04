#!/usr/bin/env bash
set -u
cd "$(dirname "$0")"
[ -f .env ] || { echo "FAIL: .env tidak ditemukan"; exit 1; }
set -a; . ./.env; set +a
. ./ntfy.sh
args=(); notify=0
for a in "$@"; do case "$a" in --notify) notify=1;; *) args+=("$a");; esac; done
out=$(podman exec duress_app node coverage.js ${args[@]+"${args[@]}"} 2>&1); rc=$?
printf '%s\n' "$out"
gaps=$(printf '%s\n' "$out" | sed -n 's/^GAPS=//p')
if [ "$notify" -eq 1 ] && [ "${gaps:-0}" -gt 0 ]; then
  ntfy_send "Duress: cakupan tidak penuh" 4 "warning" "$(printf '%s\n' "$out" | grep '^GAP:' | head -10)
Jalankan ./coverage.sh di $(hostname) untuk rincian." "${NTFY_TOPIC_OPS:-${NTFY_TOPIC:-}}"
fi
exit $rc
