# The test owns the temporary working directory and removes it on exit.
mktemp() { pwd; }
rm() { :; }

npm() {
  case "$*" in
    --version) echo '12.0.0' ;;
    "publish $TARBALL "*) echo publish >&2 ;;
    "init --yes"|"install "*) ;;
    "audit signatures --json --include-attestations "*)
      echo audit >&2
      printf '%s\n' "$AUDIT_REPORT"
      return "$AUDIT_STATUS"
      ;;
    *) return 64 ;;
  esac
}

node() {
  [[ "$1" == scripts/verify-release.mjs ]] || return 64
  echo "$2" >&2
  case "$2" in
    publication-state) echo unpublished ;;
    registry-metadata) ;;
    attestation) "$NODE_EXE" "$VERIFY_SCRIPT" "$2" "$3" ;;
    *) return 64 ;;
  esac
}
