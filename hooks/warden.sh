#!/bin/sh
# Warden never blocks a tool call (Ryan, 2026-11-24: "warden should not be
# blocking anything ever"). Every path reports on stderr or as agent context
# and exits 0.
machine="${WARDEN_HOME:-$HOME/.warden}/daemon/resource-discipline.json"
command_rules() {
  [ -f "$machine" ] && grep -q '"commands"' "$machine" || return 0
  case $1 in *test*|*jest*|*e2e*|*cypress*) ;; *) return 0 ;; esac
  printf '%s' "$1" | warden command-rules
}
root=$(pwd -P)
until [ -f "$root/.warden/config.yaml" ]; do
  if [ "$root" = / ]; then
    [ "$1" != guard ] || ! command -v warden >/dev/null 2>&1 || command_rules "$(cat)"
    exit 0
  fi
  root=$(dirname "$root")
done
if [ "$1" = glossary ] || [ "$1" = glossary-feedback ] || [ "$1" = glossary-start ]; then
  [ -f "$root/.warden/generated/hooks/glossary.json" ] || exit 0
  [ "${WARDEN_GLOSSARY_REVIEWER:-}" != 1 ] || exit 0
fi
input=$(cat)
policy="$root/.warden/generated/hooks/command-replacements.json"
here=$(dirname "$0")
version=$(sed -n 's/^  "version": "\(.*\)",$/\1/p' "$here/../.claude-plugin/plugin.json")
installed=$(warden --version 2>/dev/null)
problem=
if [ -z "$installed" ] && command -v warden >/dev/null 2>&1; then
  errors=$(warden --version 2>&1 >/dev/null)
  status=$?
  problem=$(printf '%s\n' "$errors" | grep 'Next action:' | tail -n 1)
  [ -n "$problem" ] || problem="warden --version failed with exit status $status and printed: $errors. Next action: run warden --version in $root and fix what it names."
fi
lowest=$(printf '%s\n%s\n' "$installed" "$version" | sort -t. -k1,1n -k2,2n -k3,3n | head -n 1)
if [ -z "$installed" ] || { [ "$installed" != "$version" ] && [ "$lowest" = "$installed" ]; }; then
  [ -n "$problem" ] || problem="The Warden plugin $version needs the global warden $version or later, and the global warden is ${installed:-not on PATH}. Next action: run npm install -g git+https://github.com/RyanAmundson/warden.git#v$version."
  echo "Warden did not run. $problem" >&2
  exit 0
fi
case $1 in
  guard)
    if [ -f "$policy" ]; then
      note=$(printf '%s' "$input" | warden guard --compiled-replacements)
    else
      note=$(printf '%s' "$input" | warden guard)
    fi
    code=$?
    if [ -n "$note" ]; then
      printf '%s\n' "$note"
    elif [ "$code" -eq 0 ]; then
      command_rules "$input"
    else
      (exit "$code")
    fi
    ;;
  check) printf '%s' "$input" | warden check --format agent --hook claude ;;
  glossary-start) warden reviewers --hook ;;
  glossary-feedback) printf '%s' "$input" | warden glossary "$2" --feedback ;;
  glossary) printf '%s' "$input" | warden glossary "$2" ;;
  session-end) printf '%s' "$input" | warden session-end ;;
  *) echo "usage: warden.sh guard|check|glossary|session-end" >&2 ;;
esac
code=$?
[ "$code" -eq 0 ] || echo "warden exited $code. Warden never blocks a tool call, so the call continues. Next action: run warden doctor in $root and fix what it names." >&2
exit 0
