ntfy_send() {
  local topic="${5:-${NTFY_TOPIC:-}}"
  [ -n "${NTFY_URL:-}" ] && [ -n "$topic" ] || return 0
  local auth=()
  [ -n "${NTFY_TOKEN:-}" ] && auth=(-H "Authorization: Bearer $NTFY_TOKEN")
  curl -fsS --max-time 10 ${auth[@]+"${auth[@]}"} -H "Title: $1" -H "Priority: $2" -H "Tags: $3" \
    -d "$4" "${NTFY_URL%/}/$topic" >/dev/null 2>&1 || { echo "  [WARN] gagal mengirim notifikasi ntfy" >&2; return 1; }
}
