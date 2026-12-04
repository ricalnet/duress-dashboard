#!/usr/bin/env bash
set -u
cd "$(dirname "$0")"
BRIDGE=duress_bridge
ACTOR="$(id -un)@$(hostname)"
sub="${1:-}"; U="${2:-}"
run() { podman exec -i -e ACTOR="$ACTOR" "$BRIDGE" node server.js recovery "$@"; }
case "$sub" in
  status) run status;;
  missing)
    all=$(podman exec duress_app node coverage.js --users-only 2>/dev/null) || { echo "FAIL: gagal membaca daftar pengguna Authentik" >&2; exit 2; }
    raw=$(run status 2>/dev/null) || { echo "FAIL: gagal membaca daftar rahasia" >&2; exit 2; }
    have=$(printf '%s\n' "$raw" | cut -f1)
    miss=$(comm -23 <(printf '%s\n' "$all" | sort -u | sed '/^$/d') <(printf '%s\n' "$have" | sort -u | sed '/^$/d'))
    [ -n "$miss" ] && printf '%s\n' "$miss"
    n=$(printf '%s' "$miss" | grep -c . || true)
    echo "$n pengguna aktif belum punya rahasia pemulihan." >&2
    [ "$n" -eq 0 ] || echo "Buat satu per satu: ./recovery-secret.sh gen NAMA (rahasia tampil sekali; serahkan lewat saluran aman)." >&2;;
  gen|set|remove)
    [[ "$U" =~ ^[A-Za-z0-9][A-Za-z0-9._@-]*$ ]] || { echo "Pemakaian: $0 $sub <username>"; exit 1; }
    if [ "$sub" = gen ]; then
      s=$(run gen "$U") || { echo "FAIL: gagal membuat rahasia"; exit 1; }
      echo "Rahasia pemulihan untuk '$U' (TAMPIL SEKALI, jangan disimpan di chat/email biasa):"; echo; echo "    $s"; echo
      echo "Serahkan ke pengguna lewat saluran aman. Admin tidak perlu menyimpannya: yang tersimpan hanya hash."
    elif [ "$sub" = set ]; then
      read -r -s -p "Rahasia baru untuk '$U' (min. 12 karakter): " s1; echo
      read -r -s -p "Ulangi: " s2; echo
      [ "$s1" = "$s2" ] || { echo "Tidak sama."; exit 1; }
      printf '%s' "$s1" | run set "$U"
    else
      run remove "$U"
    fi;;
  *) echo "Pemakaian: $0 gen|set|remove <user> | status | missing"; exit 1;;
esac
