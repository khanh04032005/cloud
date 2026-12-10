#!/usr/bin/env bash
# Demo terminal driven by scripts/demo/record.mjs.
# Reads "<kind>\t<payload>" lines from $DEMO_IN and answers "done" on $DEMO_OUT.
#   cmd   : type the command like a person, then run it
#   note  : print a yellow caption line
#   hide  : run without showing (setup)
#   clear : clear the screen
cd "$(dirname "$0")/../.." || exit 1
source scripts/demo/lib.sh
shopt -s expand_aliases
export TERM=xterm-256color COLUMNS

type_out() {
  local s=$1 i
  for ((i = 0; i < ${#s}; i++)); do
    printf '%s' "${s:i:1}"
    sleep 0.012
  done
}

clear
exec 3<>"$DEMO_IN"  # read-write: the FIFO never hits EOF between commands
while IFS=$'\t' read -r kind payload <&3; do
  case $kind in
    cmd)
      printf '\e[1;32mrazzia@sydney\e[0m:\e[1;34m~/cloud\e[0m$ '
      type_out "$payload"
      sleep 0.4
      echo
      eval "$payload"
      echo
      ;;
    note) printf '\e[1;33m# %s\e[0m\n' "$payload" ;;
    hide) eval "$payload" >/dev/null 2>&1 ;;
    clear) clear ;;
  esac
  echo done >"$DEMO_OUT"
done
