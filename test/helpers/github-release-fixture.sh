# Preserve every argument boundary, even inside command substitutions.
gh() {
  printf '%s\0' "$@" >&3
  case "$1 $2" in
    "release view")
      [[ -n "$EXISTING_RELEASE" ]] || return 1
      printf '%s\n' "$EXISTING_RELEASE"
      ;;
    "release create") ;;
    *) return 64 ;;
  esac
}

node() { "$NODE_EXE" "$@"; }
