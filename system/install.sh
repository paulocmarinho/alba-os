#!/usr/bin/env bash
# Alba OS installer (runs as root, started by the interface in the live session).
# Reads the answers as JSON on standard input:
#   {"disk", "full_name", "user", "password", "hostname", "timezone", "keyboard", "language"}
# Reports "PROGRESS <0-100> <step>" lines for the interface, and "ERROR <code> <detail>" on failure.
set -euo pipefail

TARGET=/mnt/alba
SQUASHFS=/run/archiso/bootmnt/arch/x86_64/airootfs.sfs
KERNEL=/run/archiso/bootmnt/arch/boot/x86_64/vmlinuz-linux
SHARE=/usr/share/alba/system

progress() { echo "PROGRESS $1 $2${3:+ $3}"; }
fail() {  # fail <code> [detail]
  echo "ERROR $1 ${2:-}"
  exit 1
}
unmount_all() { umount -R "$TARGET" 2>/dev/null || true; }
trap 'echo "ERROR install_stopped line $LINENO"; unmount_all' ERR

[[ $EUID -eq 0 ]] || fail needs_root
ANSWERS="$(cat)"
answer() { python3 -c 'import json, sys; print(json.loads(sys.argv[1]).get(sys.argv[2], ""))' "$ANSWERS" "$1"; }

DISK="$(answer disk)"
FULL_NAME="$(answer full_name)"
USERNAME="$(answer user)"
PASSWORD="$(answer password)"
HOSTNAME_="$(answer hostname)"
TIMEZONE="$(answer timezone)"
KEYBOARD="$(answer keyboard)"
LANGUAGE="$(answer language)"

# Checks before erasing anything
[[ -b "$DISK" ]] || fail disk_not_found "$DISK"
[[ "$(lsblk -dno TYPE "$DISK")" == "disk" ]] || fail not_a_whole_disk "$DISK"
[[ "$USERNAME" =~ ^[a-z_][a-z0-9_-]{0,31}$ && "$USERNAME" != "root" && "$USERNAME" != "alba" ]] || fail invalid_username
[[ "$HOSTNAME_" =~ ^[a-zA-Z0-9][a-zA-Z0-9-]{0,62}$ ]] || fail invalid_hostname
[[ ${#PASSWORD} -ge 4 ]] || fail password_too_short 4
[[ -f "/usr/share/zoneinfo/$TIMEZONE" ]] || TIMEZONE="America/Sao_Paulo"
case "$KEYBOARD" in br | us | us-intl | pt | es | gb) ;; *) KEYBOARD=br ;; esac
case "$LANGUAGE" in pt-BR) LOCALE=pt_BR.UTF-8 ;; en) LOCALE=en_US.UTF-8 ;; *) LANGUAGE=pt-BR LOCALE=pt_BR.UTF-8 ;; esac
[[ -f "$SQUASHFS" ]] || fail live_image_missing "$SQUASHFS"
[[ -f "$KERNEL" ]] || fail live_kernel_missing "$KERNEL"
grep -q "^$DISK" <(findmnt -rno SOURCE /run/archiso/bootmnt 2>/dev/null || true) && fail disk_is_install_media

if [[ -d /sys/firmware/efi ]]; then UEFI=1; else UEFI=0; fi
partition() { if [[ "$DISK" =~ [0-9]$ ]]; then echo "${DISK}p$1"; else echo "${DISK}$1"; fi; }

echo "Installing on $DISK ($([[ $UEFI == 1 ]] && echo UEFI || echo BIOS))."

progress 3 preparing_disk
unmount_all
for p in $(lsblk -lnpo NAME "$DISK" | tail -n +2); do umount "$p" 2>/dev/null || true; swapoff "$p" 2>/dev/null || true; done
wipefs -af "$DISK"
sgdisk --zap-all "$DISK"
sgdisk -n1:0:+1M -t1:ef02 -c1:BIOS \
       -n2:0:+512M -t2:ef00 -c2:EFI \
       -n3:0:0 -t3:8304 -c3:Alba "$DISK"
partprobe "$DISK" 2>/dev/null || partx -u "$DISK" || true
udevadm settle
sleep 1
EFI_PART="$(partition 2)"
ROOT_PART="$(partition 3)"

progress 8 formatting
mkfs.fat -F 32 -n EFI "$EFI_PART"
mkfs.ext4 -F -q -L Alba "$ROOT_PART"
mkdir -p "$TARGET"
mount "$ROOT_PART" "$TARGET"
mkdir -p "$TARGET/boot/efi"
mount "$EFI_PART" "$TARGET/boot/efi"

progress 12 copying_system 0
if unsquashfs -help 2>&1 | grep -q -- "-percentage"; then
  last=-1
  unsquashfs -f -d "$TARGET" -percentage "$SQUASHFS" | while read -r pct; do
    if [[ "$pct" =~ ^[0-9]+$ && "$pct" != "$last" ]]; then
      last="$pct"
      progress $((12 + pct * 58 / 100)) copying_system "$pct"
    fi
  done
else
  unsquashfs -f -d "$TARGET" -no-progress "$SQUASHFS"
fi

progress 71 copying_kernel
cp "$KERNEL" "$TARGET/boot/vmlinuz-linux"
genfstab -U "$TARGET" >"$TARGET/etc/fstab"

progress 75 configuring
arch-chroot "$TARGET" /bin/bash -s -- "$USERNAME" "$FULL_NAME" "$HOSTNAME_" "$TIMEZONE" "$KEYBOARD" "$LANGUAGE" "$LOCALE" <<'CHROOT'
set -euo pipefail
USERNAME="$1"; FULL_NAME="$2"; HOSTNAME_="$3"; TIMEZONE="$4"; KEYBOARD="$5"; LANGUAGE="$6"; LOCALE="$7"

# Remove what only exists on the live image
rm -f /etc/sudoers.d/10-alba-live \
      /etc/systemd/system/alba-live-setup.service \
      /etc/systemd/system/multi-user.target.wants/alba-live-setup.service \
      /usr/lib/alba/alba-live-setup \
      /etc/mkinitcpio.conf.d/archiso.conf \
      /etc/systemd/system/pacman-init.service \
      /etc/systemd/system/etc-pacman.d-gnupg.mount \
      /etc/systemd/system/choose-mirror.service \
      /etc/systemd/system/livecd-*.service \
      /etc/ssh/sshd_config.d/10-archiso.conf \
      /etc/systemd/logind.conf.d/do-not-suspend.conf \
      /etc/systemd/journald.conf.d/volatile-storage.conf \
      /root/.automated_script.sh /root/.zlogin /etc/motd
rm -rf /etc/systemd/system/systemd-networkd-wait-online.service.d
find /etc/systemd/system -xtype l -delete 2>/dev/null || true

# A normal initramfs (the live image uses its own preset)
cat >/etc/mkinitcpio.d/linux.preset <<'PRESET'
ALL_kver="/boot/vmlinuz-linux"
PRESETS=('default' 'fallback')
default_image="/boot/initramfs-linux.img"
fallback_image="/boot/initramfs-linux-fallback.img"
fallback_options="-S autodetect"
PRESET

# Region, language and keyboard
ln -sf "/usr/share/zoneinfo/$TIMEZONE" /etc/localtime
hwclock --systohc 2>/dev/null || true
echo "LANG=$LOCALE" >/etc/locale.conf
case "$KEYBOARD" in
  br) CONSOLE_MAP=br-abnt2 ;; us) CONSOLE_MAP=us ;; us-intl) CONSOLE_MAP=us-acentos ;; pt) CONSOLE_MAP=pt-latin1 ;;
  es) CONSOLE_MAP=es ;; gb) CONSOLE_MAP=uk ;; *) CONSOLE_MAP=br-abnt2 ;;
esac
echo "KEYMAP=$CONSOLE_MAP" >/etc/vconsole.conf
mkdir -p /etc/alba
echo "$KEYBOARD" >/etc/alba/keyboard
echo "$LANGUAGE" >/etc/alba/language

# Computer name
echo "$HOSTNAME_" >/etc/hostname
cat >/etc/hosts <<HOSTS
127.0.0.1   localhost
::1         localhost
127.0.1.1   $HOSTNAME_.localdomain $HOSTNAME_
HOSTS

# The user's account (logs straight into the session; the lock screen asks for the password)
useradd -m -G wheel,audio,video,input -s /bin/bash -c "$FULL_NAME" "$USERNAME"
echo "%wheel ALL=(ALL:ALL) ALL" >/etc/sudoers.d/10-wheel
chmod 440 /etc/sudoers.d/10-wheel
passwd -l root >/dev/null
mkdir -p /etc/systemd/system/getty@tty1.service.d
cat >/etc/systemd/system/getty@tty1.service.d/autologin.conf <<GETTY
[Service]
ExecStart=
ExecStart=-/sbin/agetty -o '-p -f -- \\\\u' --noclear --noissue --nohostname --autologin $USERNAME %I \$TERM
GETTY
install -d -o "$USERNAME" -g "$USERNAME" "/home/$USERNAME/.config/alba"
echo "$KEYBOARD" >"/home/$USERNAME/.config/alba/keyboard"
echo "$LANGUAGE" >"/home/$USERNAME/.config/alba/language"
printf '{"language": "%s", "keyboard": "%s"}\n' "$LANGUAGE" "$KEYBOARD" >"/home/$USERNAME/.config/alba/settings.json"
# Standard folders (Documents, Downloads…) named in the chosen language
runuser -u "$USERNAME" -- env LANG="$LOCALE" xdg-user-dirs-update --force >/dev/null 2>&1 || true
chown -R "$USERNAME:$USERNAME" "/home/$USERNAME/.config"

# Services
systemctl enable NetworkManager.service systemd-timesyncd.service >/dev/null 2>&1 || true
systemctl disable systemd-networkd.service iwd.service >/dev/null 2>&1 || true
systemctl set-default multi-user.target >/dev/null

# Boot splash (the rising sun) instead of the boot messages
/usr/lib/alba/alba-splash-setup --theme-only || true

# pacman keys for updates
rm -rf /etc/pacman.d/gnupg
pacman-key --init >/dev/null 2>&1
pacman-key --populate archlinux >/dev/null 2>&1
CHROOT

echo "$USERNAME:$PASSWORD" | arch-chroot "$TARGET" chpasswd

progress 85 initramfs
arch-chroot "$TARGET" mkinitcpio -P

progress 93 bootloader
sed -i -e 's/^GRUB_DISTRIBUTOR=.*/GRUB_DISTRIBUTOR="Alba OS"/' \
       -e 's/^GRUB_TIMEOUT=.*/GRUB_TIMEOUT=3/' \
       -e 's/^#\?GRUB_TIMEOUT_STYLE=.*/GRUB_TIMEOUT_STYLE=menu/' \
       -e 's/^GRUB_CMDLINE_LINUX_DEFAULT=.*/GRUB_CMDLINE_LINUX_DEFAULT="quiet splash loglevel=3 rd.udev.log_level=3 systemd.show_status=auto vt.global_cursor_default=0"/' \
       "$TARGET/etc/default/grub"
if [[ $UEFI == 1 ]]; then
  arch-chroot "$TARGET" grub-install --target=x86_64-efi --efi-directory=/boot/efi --bootloader-id=alba --removable
  arch-chroot "$TARGET" grub-install --target=x86_64-efi --efi-directory=/boot/efi --bootloader-id=alba 2>/dev/null || true
else
  arch-chroot "$TARGET" grub-install --target=i386-pc "$DISK"
fi
# "Alba OS (safe mode)" in the boot menu (no splash, no login screen).
install -m 755 "$SHARE/41_alba-safe-mode" "$TARGET/etc/grub.d/41_alba-safe-mode"
install -d "$TARGET/var/lib/alba" && touch "$TARGET/var/lib/alba/safe-mode-entry"
arch-chroot "$TARGET" grub-mkconfig -o /boot/grub/grub.cfg

progress 98 finishing
sync
unmount_all
progress 100 done
echo "Alba OS installed on $DISK."
