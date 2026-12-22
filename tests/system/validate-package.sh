#!/usr/bin/env bash
# Check that an update package only contains paths alba-admin accepts.
# Usage: validate-package.sh PACKAGE_DIR
# Run before publishing: alba-admin refuses the whole package if any file is somewhere it does
# not know, and an update that is refused on every computer is worse than no update.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
PACKAGE_DIR="$(realpath "${1:?Usage: validate-package.sh PACKAGE_DIR}")"
# shellcheck source=../../system/libexec/alba-admin
ALBA_ADMIN_LIBRARY=1 source "$ROOT/system/libexec/alba-admin"
check_package_paths "$PACKAGE_DIR"
[[ -f "$PACKAGE_DIR/usr/share/alba/web/index.html" && -f "$PACKAGE_DIR/usr/lib/alba/alba-admin" ]] || fail package_incomplete
echo "ok: alba-admin accepts the package"
