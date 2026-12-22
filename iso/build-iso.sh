#!/usr/bin/env bash
# Build the Alba OS ISO (live session + Alba's own installer) with archiso.
# Must run as root on Arch Linux or in an archlinux container, with the archiso package, and with
# the interface already built in web/dist (npm ci && npm run build inside web/).
# The project's GitHub Actions workflow does all of this on its own.
#
# Usage: sudo ./iso/build-iso.sh [output_dir]
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OUTPUT="${1:-$ROOT/out}"
WORK="${ALBA_WORK_DIR:-/tmp/alba-iso}"
PROFILE="$WORK/profile"
VERSION="$(cat "$ROOT/VERSION")"

echo "==> Alba OS $VERSION"
[[ $EUID -eq 0 ]] || { echo "Run as root."; exit 1; }
[[ -d /usr/share/archiso/configs/releng ]] || { echo "Install the archiso package."; exit 1; }
[[ -f "$ROOT/web/dist/index.html" ]] || { echo "Build the interface first: cd web && npm ci && npm run build"; exit 1; }

rm -rf "$WORK"
mkdir -p "$WORK" "$OUTPUT"
cp -r /usr/share/archiso/configs/releng "$PROFILE"

echo "==> Packages"
sed -e 's/#.*//' -e 's/[[:space:]]*$//' "$ROOT/iso/packages.txt" | awk 'NF' >>"$PROFILE/packages.x86_64"
sed -i '/^cloud-init$/d' "$PROFILE/packages.x86_64"
sort -u -o "$PROFILE/packages.x86_64" "$PROFILE/packages.x86_64"
sed -i '/^#\[multilib\]/{s/^#//;n;s/^#//}' "$PROFILE/pacman.conf"

echo "==> ISO identity"
sed -i -E \
  -e 's/^iso_name=.*/iso_name="alba-os"/' \
  -e "s/^iso_label=.*/iso_label=\"ALBA_${VERSION//./}\"/" \
  -e 's/^iso_publisher=.*/iso_publisher="Alba OS"/' \
  -e 's/^iso_application=.*/iso_application="Alba OS"/' \
  -e "s/^iso_version=.*/iso_version=\"$VERSION\"/" \
  "$PROFILE/profiledef.sh"
# Permissions of Alba's executables and privileged files inside the ISO.
perms='  ["/etc/sudoers.d/10-alba-live"]="0:0:440"\n  ["/etc/sudoers.d/20-alba-admin"]="0:0:440"\n  ["/usr/share/alba/system/install.sh"]="0:0:755"\n  ["/usr/share/alba/system/41_alba-safe-mode"]="0:0:755"'
for f in "$ROOT"/system/bin/* "$ROOT"/system/libexec/*; do
  case "$f" in */bin/*) dir=/usr/bin ;; *) dir=/usr/lib/alba ;; esac
  perms+="\n  [\"$dir/$(basename "$f")\"]=\"0:0:755\""
done
perms="${perms//\//\\/}"
sed -i "s/^file_permissions=(/file_permissions=(\n$perms/" "$PROFILE/profiledef.sh"
grep -A40 '^file_permissions=(' "$PROFILE/profiledef.sh" | head -40

echo "==> Boot menu"
for dir in efiboot syslinux grub; do
  [[ -d "$PROFILE/$dir" ]] || continue
  find "$PROFILE/$dir" -type f \( -name '*.conf' -o -name '*.cfg' \) -print0 | while IFS= read -r -d '' file; do
    sed -i -E \
      -e 's/Arch Linux install medium/Alba OS/g' \
      -e 's/Arch Linux/Alba OS/g' \
      -e '/^[[:space:]]*(options|APPEND|linux) .*archisobasedir/ s/$/ cow_spacesize=4G copytoram=n quiet splash loglevel=3 rd.udev.log_level=3 vt.global_cursor_default=0/' \
      "$file"
  done
done

echo "==> Alba files"
cp -a "$ROOT/iso/airootfs/." "$PROFILE/airootfs/"
bash "$ROOT/system/stage-files.sh" "$PROFILE/airootfs" --live

echo "==> Boot splash"
# The rising sun on the ISO boot too: Plymouth inside the ISO's initramfs.
ARCHISO_CONF="$PROFILE/airootfs/etc/mkinitcpio.conf.d/archiso.conf"
if [[ -f "$ARCHISO_CONF" ]] && ! grep -q plymouth "$ARCHISO_CONF"; then
  sed -i -E '/^HOOKS=\(/ { /\bsystemd\b/ s/\bsystemd\b/systemd plymouth/; t; s/\budev\b/udev plymouth/ }' "$ARCHISO_CONF"
fi
grep -n HOOKS "$ARCHISO_CONF" || true

echo "==> Services"
W="$PROFILE/airootfs/etc/systemd/system"
mkdir -p "$W/multi-user.target.wants" "$W/network-online.target.wants"
rm -rf "$W/multi-user.target.wants/systemd-networkd.service" \
       "$W/multi-user.target.wants/iwd.service" \
       "$W/network-online.target.wants/systemd-networkd-wait-online.service" \
       "$W/sockets.target.wants/systemd-networkd.socket" \
       "$W/systemd-networkd-wait-online.service.d"
find "$W" -name 'cloud-*' -exec rm -rf {} + 2>/dev/null || true
ln -sf /usr/lib/systemd/system/NetworkManager.service "$W/multi-user.target.wants/NetworkManager.service"
ln -sf /usr/lib/systemd/system/NetworkManager-dispatcher.service "$W/dbus-org.freedesktop.nm-dispatcher.service"
ln -sf /usr/lib/systemd/system/NetworkManager-wait-online.service "$W/network-online.target.wants/NetworkManager-wait-online.service"
ln -sf /etc/systemd/system/alba-live-setup.service "$W/multi-user.target.wants/alba-live-setup.service"

echo "==> Building (this takes a while)"
mkarchiso -v -w "$WORK/build" -o "$OUTPUT" "$PROFILE"
ls -lh "$OUTPUT"/*.iso
