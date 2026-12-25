#!/usr/bin/env bash
# Safe updates: an Alba update is installed whole or not at all.
# Runs alba-admin's update functions against a scratch file system (no root needed):
#   1. the power goes out in the middle of the install  -> at boot the old version is back, intact
#   2. a complete update                               -> new files in, removed files gone, kept once confirmed
#   3. an update whose new version never starts        -> rollback puts the old version back
# Usage: tests/system/update-transaction.sh
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
ADMIN="$ROOT/system/libexec/alba-admin"
WORK="$(mktemp -d)"
trap 'rm -rf -- "${WORK:?}"' EXIT

failures=0
check() {  # check <description> <command…>
  local what="$1"
  shift
  if "$@"; then echo "  ok: $what"; else echo "  FAILED: $what"; failures=$((failures + 1)); fi
}

# admin <fs root> <command> [stop after N files]: run one alba-admin function in a subshell, as
# the real helper would (a failure or a cut ends only that run).
admin() {
  local fs="$1" cmd="$2" stop="${3:-}"
  (
    export ALBA_ADMIN_LIBRARY=1 ALBA_TEST_ROOT="$fs" ALBA_TEST_STOP_AFTER="$stop"
    # shellcheck source=../../system/libexec/alba-admin
    source "$ADMIN"
    "$cmd" "${@:4}"
  )
}

# The installed version: 0.1, with a file the next version no longer ships.
make_old() {
  local fs="$1"
  mkdir -p "$fs/var/lib/alba" "$fs/usr/share/alba/web" "$fs/usr/share/alba/server/alba_server" \
    "$fs/usr/bin" "$fs/usr/lib/alba" "$fs/etc/sudoers.d"
  echo "old index" >"$fs/usr/share/alba/web/index.html"
  echo "old app" >"$fs/usr/share/alba/web/app.js"
  echo "dropped in 0.2" >"$fs/usr/share/alba/web/legacy.js"
  echo "old server" >"$fs/usr/share/alba/server/alba_server/main.py"
  printf '#!/usr/bin/env bash\necho old session\n' >"$fs/usr/bin/alba-session"
  printf '#!/usr/bin/env bash\necho old admin\n' >"$fs/usr/lib/alba/alba-admin"
  echo "%wheel ALL=(root) NOPASSWD: /usr/lib/alba/alba-admin" >"$fs/etc/sudoers.d/20-alba-admin"
  chmod 755 "$fs/usr/bin/alba-session" "$fs/usr/lib/alba/alba-admin"
}

# The update: 0.2, changes everything above, adds files, drops legacy.js.
PKG="$WORK/package"
mkdir -p "$PKG/usr/share/alba/web/assets" "$PKG/usr/share/alba/server/alba_server" "$PKG/usr/bin" \
  "$PKG/usr/lib/alba" "$PKG/etc/sudoers.d"
echo "new index" >"$PKG/usr/share/alba/web/index.html"
echo "new app" >"$PKG/usr/share/alba/web/app.js"
echo "new asset" >"$PKG/usr/share/alba/web/assets/sun.svg"
echo "new server" >"$PKG/usr/share/alba/server/alba_server/main.py"
echo "new module" >"$PKG/usr/share/alba/server/alba_server/extra.py"
printf '#!/usr/bin/env bash\necho new session\n' >"$PKG/usr/bin/alba-session"
printf '#!/usr/bin/env bash\necho new admin\n' >"$PKG/usr/lib/alba/alba-admin"
echo "%wheel ALL=(root) NOPASSWD: /usr/lib/alba/alba-admin" >"$PKG/etc/sudoers.d/20-alba-admin"

snapshot() {  # every file with its content and mode, for exact comparisons
  (cd "$1" && find usr etc -type f -printf '%p %m\n' | LC_ALL=C sort | while read -r f m; do echo "$f $m $(sha256sum <"$f")"; done)
}
same_as() { [[ "$(snapshot "$1")" == "$(cat "$2")" ]]; }
content() { cat "$1/$2" 2>/dev/null; }
phase() { cat "$1/var/lib/alba/update-transaction/phase" 2>/dev/null || echo none; }

echo "1. Power cut in the middle of the install"
FS="$WORK/cut"
make_old "$FS"
snapshot "$FS" >"$WORK/cut.before"
set +e
admin "$FS" install_package "3" "$PKG" >"$WORK/cut.log" 2>&1
code=$?
set -e
check "the install stopped where the power went out" test "$code" -eq 99
check "the system is half updated at that moment" grep -q "new session" "$FS/usr/bin/alba-session"
check "  (the interface was not reached yet)" test "$(content "$FS" usr/share/alba/web/index.html)" = "old index"
check "the transaction says it was installing" test "$(phase "$FS")" = installing
admin "$FS" cmd_recover_update >/dev/null
check "after recovery every file is exactly as before (content and mode)" same_as "$FS" "$WORK/cut.before"
check "files the update added are gone" test ! -e "$FS/usr/share/alba/web/assets/sun.svg"
check "no half-written files are left" test -z "$(find "$FS" -name '*.alba-new')"
check "the transaction is gone" test "$(phase "$FS")" = none

echo "2. A complete update, confirmed by the new version"
FS="$WORK/ok"
make_old "$FS"
admin "$FS" install_package "" "$PKG" >/dev/null
check "new version installed" test "$(content "$FS" usr/share/alba/web/index.html)" = "new index"
check "new files added" test "$(content "$FS" usr/share/alba/server/alba_server/extra.py)" = "new module"
check "files the new version dropped are removed" test ! -e "$FS/usr/share/alba/web/legacy.js"
check "programs stay executable" test -x "$FS/usr/lib/alba/alba-admin" -a -x "$FS/usr/bin/alba-session"
check "sudoers keeps mode 440" test "$(stat -c %a "$FS/etc/sudoers.d/20-alba-admin")" = 440
check "waits for the new version to start" test "$(phase "$FS")" = installed
check "the installed files are recorded" grep -qx usr/share/alba/web/assets/sun.svg "$FS/var/lib/alba/installed-files"
admin "$FS" cmd_confirm_update
check "confirming drops the backup" test "$(phase "$FS")" = none
snapshot "$FS" >"$WORK/ok.after"
admin "$FS" cmd_recover_update >/dev/null
check "a later boot changes nothing" same_as "$FS" "$WORK/ok.after"
# A second update removes what the first one recorded and the second no longer ships.
rm "$PKG/usr/share/alba/web/assets/sun.svg"
admin "$FS" install_package "" "$PKG" >/dev/null
admin "$FS" cmd_confirm_update
check "the next update removes files by the recorded list" test ! -e "$FS/usr/share/alba/web/assets/sun.svg"
echo "new asset" >"$PKG/usr/share/alba/web/assets/sun.svg"

echo "3. The new version does not start"
FS="$WORK/broken"
make_old "$FS"
snapshot "$FS" >"$WORK/broken.before"
admin "$FS" install_package "" "$PKG" >/dev/null
check "rollback reports it undid the update" test "$(admin "$FS" cmd_rollback_update)" = ROLLED_BACK
check "the old version is back, exactly" same_as "$FS" "$WORK/broken.before"
check "the dropped file is back too" test "$(content "$FS" usr/share/alba/web/legacy.js)" = "dropped in 0.2"
check "a rollback with nothing pending does nothing" test -z "$(admin "$FS" cmd_rollback_update)"

echo "4. Package checks"
BAD="$WORK/bad"
cp -a "$PKG" "$BAD"
printf '#!/usr/bin/env bash\nif then\n' >"$BAD/usr/lib/alba/alba-admin"
check "a package with a broken script is refused" test "$(admin "$WORK/ok" check_package "" "$BAD" 2>&1 | tail -1 | cut -d' ' -f1-2)" = "ERROR package_incomplete"
rm "$BAD/etc/sudoers.d/20-alba-admin"
check "a package without the sudoers rule is refused" bash -c "! (ALBA_ADMIN_LIBRARY=1 source '$ADMIN'; check_package '$BAD') >/dev/null"

echo "5. Signature and version"
openssl genpkey -algorithm ed25519 -out "$WORK/test.key" 2>/dev/null
openssl genpkey -algorithm ed25519 -out "$WORK/other.key" 2>/dev/null
head -c 200000 /dev/urandom >"$WORK/pkg.tar.gz"
openssl pkeyutl -sign -inkey "$WORK/test.key" -rawin -in "$WORK/pkg.tar.gz" -out "$WORK/good.sig"
openssl pkeyutl -sign -inkey "$WORK/other.key" -rawin -in "$WORK/pkg.tar.gz" -out "$WORK/other.sig"
verify() {  # verify <file> <signature>, against the test key's public half
  (
    ALBA_ADMIN_LIBRARY=1 source "$ADMIN"
    UPDATE_PUBLIC_KEY="$(openssl pkey -in "$WORK/test.key" -pubout)"
    verify_signature "$1" "$2"
  )
}
check "a package signed with the update key is accepted" verify "$WORK/pkg.tar.gz" "$WORK/good.sig"
check "a package signed with another key is refused" bash -c "! (ALBA_ADMIN_LIBRARY=1 source '$ADMIN'; UPDATE_PUBLIC_KEY=\"\$(openssl pkey -in '$WORK/test.key' -pubout)\"; verify_signature '$WORK/pkg.tar.gz' '$WORK/other.sig')"
cp "$WORK/pkg.tar.gz" "$WORK/tampered.tar.gz"
printf x >>"$WORK/tampered.tar.gz"
check "a package changed after signing is refused" bash -c "! (ALBA_ADMIN_LIBRARY=1 source '$ADMIN'; UPDATE_PUBLIC_KEY=\"\$(openssl pkey -in '$WORK/test.key' -pubout)\"; verify_signature '$WORK/tampered.tar.gz' '$WORK/good.sig')"
check "the real public key is a valid Ed25519 key" bash -c "(ALBA_ADMIN_LIBRARY=1 source '$ADMIN'; printf '%s\n' \"\$UPDATE_PUBLIC_KEY\" | openssl pkey -pubin -noout -text | grep -q ED25519)"
FS="$WORK/version"
make_old "$FS"
echo '{"version": "0.10.0", "build": 12}' >"$FS/usr/share/alba/build-info.json"
mkdir -p "$WORK/v/usr/share/alba"
echo '{"version": "0.10.0", "build": 11}' >"$WORK/v/usr/share/alba/build-info.json"
check "an older build is refused" test "$(admin "$FS" check_not_older "" "$WORK/v" | cut -d' ' -f1-2)" = "ERROR package_older"
echo '{"version": "0.10.0", "build": 12}' >"$WORK/v/usr/share/alba/build-info.json"
check "the same build is accepted (repairs)" test -z "$(admin "$FS" check_not_older "" "$WORK/v")"
echo '{"version": "0.11.0", "build": 13}' >"$WORK/v/usr/share/alba/build-info.json"
check "a newer build is accepted" test -z "$(admin "$FS" check_not_older "" "$WORK/v")"

if ((failures)); then
  echo "$failures check(s) failed"
  exit 1
fi
echo "All update checks passed."
