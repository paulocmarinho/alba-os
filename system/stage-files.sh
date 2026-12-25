#!/usr/bin/env bash
# Stage Alba's file tree into DEST (as if DEST were the root "/").
# Used by the ISO build (DEST = airootfs) and by the update package (DEST = a temporary folder).
#   system/stage-files.sh DEST [--live]
#
# Installed layout:
#   /usr/bin/alba-*                 commands users and the session run
#   /usr/lib/alba/                  internal helpers (alba-admin runs as root through sudo)
#   /usr/share/alba/{server,shell,web,system}  the system server, the shell, the web UI, system files
#   /etc/xdg/labwc, /usr/share/themes/Alba     window manager configuration and theme
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DEST="${1:?Usage: stage-files.sh DEST [--live]}"
MODE="${2:-}"
[[ -z "$MODE" || "$MODE" == "--live" ]] || { echo "Unknown option: $MODE" >&2; exit 2; }
[[ -f "$ROOT/web/dist/index.html" ]] || { echo "web/dist is missing (run npm run build in web/)." >&2; exit 1; }

SHARE="$DEST/usr/share/alba"
mkdir -p "$SHARE/web" "$SHARE/server" "$SHARE/shell" "$SHARE/system"
cp -a "$ROOT/web/dist/." "$SHARE/web/"
# Python packages, without caches.
for pkg in server/alba_server shell/alba_shell; do
  mkdir -p "$SHARE/$pkg"
  find "$ROOT/$pkg" -maxdepth 1 -name '*.py' -exec install -m644 {} "$SHARE/$pkg/" \;
done

# Build identity (version + commit + date), used to tell whether an update is available.
if [[ -f "$ROOT/build-info.json" ]]; then
  install -m644 "$ROOT/build-info.json" "$SHARE/build-info.json"
else
  printf '{"version": "%s", "commit": "", "date": 0}\n' "$(cat "$ROOT/VERSION")" >"$SHARE/build-info.json"
fi
# Packages this version needs (the updater installs any that are missing).
install -Dm644 "$ROOT/iso/packages.txt" "$SHARE/packages.txt"

for f in "$ROOT"/system/bin/*; do
  install -Dm755 "$f" "$DEST/usr/bin/$(basename "$f")"
done
for f in "$ROOT"/system/libexec/*; do
  [[ "$(basename "$f")" == alba-live-setup && "$MODE" != --live ]] && continue
  install -Dm755 "$f" "$DEST/usr/lib/alba/$(basename "$f")"
done
install -m755 "$ROOT/system/install.sh" "$SHARE/system/install.sh"
install -m755 "$ROOT/system/grub/41_alba-safe-mode" "$SHARE/system/41_alba-safe-mode"

# Window manager.
for f in "$ROOT"/system/labwc/*; do
  install -Dm644 "$f" "$DEST/etc/xdg/labwc/$(basename "$f")"
done
mkdir -p "$DEST/usr/share/themes/Alba/labwc"
cp -a "$ROOT/system/labwc-theme/." "$DEST/usr/share/themes/Alba/labwc/"
install -Dm644 "$ROOT/system/mimeapps.list" "$DEST/etc/xdg/mimeapps.list"

# Login on tty1, privileges, pacman hook, browser policies.
install -Dm644 "$ROOT/system/profile.d/alba.sh" "$DEST/etc/profile.d/alba.sh"
install -Dm440 "$ROOT/system/sudoers/20-alba-admin" "$DEST/etc/sudoers.d/20-alba-admin"
install -Dm644 "$ROOT/system/pacman/alba-identity.hook" "$DEST/etc/pacman.d/hooks/alba-identity.hook"
install -Dm644 "$ROOT/system/chromium/alba.json" "$DEST/etc/chromium/policies/managed/alba.json"
install -Dm644 "$ROOT/system/pam/alba" "$SHARE/system/pam/alba"
install -Dm644 "$ROOT/system/firefox/policies.json" "$SHARE/system/firefox/policies.json"

# Boot splash (Plymouth): the theme ships with Alba; alba-splash-setup installs it on the system.
for f in "$ROOT"/system/plymouth/alba/*; do
  install -Dm644 "$f" "$SHARE/system/plymouth/alba/$(basename "$f")"
done
# Boot-time recovery of an update that did not finish; alba-admin installs and enables it.
install -Dm644 "$ROOT/system/systemd/alba-update-recover.service" "$SHARE/system/alba-update-recover.service"
# The permission rule ships with Alba; alba-admin (and the ISO) puts it in /etc/polkit-1.
install -Dm644 "$ROOT/system/polkit/50-alba.rules" "$SHARE/system/50-alba.rules"

if [[ "$MODE" == "--live" ]]; then
  for f in "$ROOT"/system/plymouth/alba/*; do
    install -Dm644 "$f" "$DEST/usr/share/plymouth/themes/alba/$(basename "$f")"
  done
  install -d "$DEST/etc/plymouth"
  printf '[Daemon]\nTheme=alba\nShowDelay=0\nDeviceTimeout=8\n' >"$DEST/etc/plymouth/plymouthd.conf"
  install -Dm644 "$ROOT/system/polkit/50-alba.rules" "$DEST/etc/polkit-1/rules.d/50-alba.rules"
  install -Dm644 "$ROOT/system/pam/alba" "$DEST/etc/pam.d/alba"
  install -Dm644 "$ROOT/system/firefox/policies.json" "$DEST/usr/lib/firefox/distribution/policies.json"
fi
