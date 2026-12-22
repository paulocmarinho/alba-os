#!/usr/bin/env bash
# Alba session test in a compositor without a screen (runs in GitHub's Arch container).
# Screenshots and logs go to out/.
if [[ -z "${DBUS_SESSION_BUS_ADDRESS:-}" ]]; then exec dbus-run-session -- bash "$0" "$@"; fi
set -x
export HOME=/root ALBA_DEBUG=1
mkdir -p out
export XDG_RUNTIME_DIR=/tmp/xdg; mkdir -p $XDG_RUNTIME_DIR; chmod 700 $XDG_RUNTIME_DIR
export WLR_BACKENDS=headless WLR_RENDERER=pixman WLR_LIBINPUT_NO_DEVICES=1 WLR_HEADLESS_OUTPUTS=1
export WEBKIT_DISABLE_DMABUF_RENDERER=1 LIBGL_ALWAYS_SOFTWARE=1 WEBKIT_DISABLE_SANDBOX_THIS_IS_DANGEROUS=1
export WLR_SCENE_DEBUG_DAMAGE=rerender  # same as a session without a graphics card
for v in ${ALBA_TEST_ENV:-}; do export "$v"; done
export XKB_DEFAULT_LAYOUT=br ALBA_LANGUAGE="${ALBA_LANGUAGE:-pt-BR}"

# Install Alba in the container itself (as on a real machine).
bash system/stage-files.sh / || exit 1
echo 'root:test1234' | chpasswd
mkdir -p ~/.config/alba && echo "$ALBA_LANGUAGE" > ~/.config/alba/language
xdg-user-dirs-update 2>/dev/null || true
DOCS="$(xdg-user-dir DOCUMENTS 2>/dev/null || echo ~/Documents)"; mkdir -p "$DOCS"

export ALBA_TOKEN=test ALBA_URL=http://127.0.0.1:7070
PYTHONPATH=/usr/share/alba/server python3 -m alba_server --port 7070 --token test --web-root /usr/share/alba/web > out/server.log 2>&1 &
sleep 2
labwc -s "bash /usr/bin/alba-shell" > out/compositor.log 2>&1 &
sleep 4
export WAYLAND_DISPLAY=$(ls $XDG_RUNTIME_DIR | grep -m1 "^wayland-[0-9]$")
wlr-randr --output HEADLESS-1 --custom-mode 1920x1080
sleep 25
grim out/01-lock.png
for n in $(seq 10 29); do grim -s 0.25 out/burst-$n.jpg; sleep 0.2; done  # burst: look for half-drawn frames
wtype test1234; sleep 0.5; wtype -k Return
sleep 4
grim out/01b-password.png
alba-send unlock_test
sleep 4
grim out/02-desktop.png
alba-app files &
sleep 10
grim out/03-files.png
alba-send '{"type": "launch", "desktop": "firefox.desktop"}'  # same as clicking the dock
sleep 25
grim out/04-firefox.png
alba-send '{"type": "panel", "which": "calendar"}'
sleep 3
grim out/05-calendar.png
alba-send '{"type": "panel", "which": "calendar"}'
alba-send '{"type": "panel", "which": "control_center"}'
sleep 3
grim out/06-control-center.png
alba-send '{"type": "panel", "which": "control_center"}'
alba-app music &
sleep 10
grim out/07-sleeve.png
alba-send launchpad
sleep 4
grim out/08-launchpad.png
wtype fire
sleep 2
grim out/09-launchpad-search.png
wtype -k Escape; wtype -k Escape
sleep 2
gdbus call --session --dest org.freedesktop.Notifications --object-path /org/freedesktop/Notifications \
  --method org.freedesktop.Notifications.Notify "Firefox" 0 "" "Download finished" "report.pdf" "[]" "{}" 5000 > out/notification.txt 2>&1
sleep 1
grim out/10-notification.png
alba-app settings '{"section": "about"}' &
sleep 8
grim out/11-about.png

# ---- network, notifications, Alt+Tab, search
echo "report" > "$DOCS/annual-report.txt"
alba-send '{"type": "panel", "which": "network"}'
sleep 3
grim out/14-network.png
alba-send close_overlay; sleep 1
alba-send '{"type": "panel", "which": "calendar"}'
sleep 3
grim out/15-notifications.png
alba-send close_overlay; sleep 1
alba-send '{"type": "switcher", "direction": 1, "hold": true}'
sleep 3
grim out/16-alt-tab.png
wtype -k Escape; sleep 1
alba-send search
sleep 3
wtype "rep"
sleep 3
grim out/17-search.png
wtype -k Escape; wtype -k Escape; sleep 1
alba-send search
sleep 2
wtype "12*3+4"
sleep 2
grim out/18-calculator.png
wtype -k Escape; wtype -k Escape; sleep 1
alba-app store &
sleep 15
grim out/12-store.png
alba-app store '{"app": "com.spotify.Client"}' &
sleep 10
grim out/13-store-spotify.png
H=(-H "X-Alba-Token: $ALBA_TOKEN")
JSON=(-H "Content-Type: application/json")
curl -s "${H[@]}" "$ALBA_URL/api/store/search?q=video" > out/store-search.json

# ---- Settings › Apps and updates
curl -s "${H[@]}" "$ALBA_URL/api/apps" > out/apps.json
curl -s "${H[@]}" "$ALBA_URL/api/apps/defaults" > out/apps-defaults.json
curl -s "${H[@]}" "$ALBA_URL/api/update/all" > out/update-all.json
curl -s "${H[@]}" "${JSON[@]}" -X POST -d '{"id": "alba.notes", "enabled": true}' "$ALBA_URL/api/apps/autostart" > out/autostart.json
ls ~/.config/autostart >> out/autostart.json 2>&1
{ /usr/lib/alba/alba-admin remove-package firefox; echo "exit $?"
  pacman -S --noconfirm --needed cowsay >/dev/null 2>&1; /usr/lib/alba/alba-admin remove-package cowsay; echo "exit $?"
  pacman -Qq cowsay; echo "still installed? $?"; } > out/remove-package.txt 2>&1
alba-app settings '{"section": "apps"}' &
sleep 8
grim out/24-apps.png
alba-app settings '{"section": "about"}' &
sleep 12
grim out/25-updates.png

# ---- appearance: wallpaper credit, live network header, dark theme and automatic accent
alba-app settings '{"section": "appearance"}' &
sleep 6
grim out/23-wallpaper-credit.png
alba-app settings '{"section": "network"}' &
sleep 5
grim out/26-network-settings.png
curl -s "${H[@]}" "${JSON[@]}" -X POST -d '{"theme": "dark", "accent_auto": true}' "$ALBA_URL/api/settings" > out/settings-dark.json
alba-app settings '{"section": "appearance"}' &
sleep 8
grim out/27-dark.png
curl -s "${H[@]}" "${JSON[@]}" -X POST -d '{"theme": "light", "accent_auto": false}' "$ALBA_URL/api/settings" > /dev/null
sleep 4
cp ~/.local/share/themes/Alba/labwc/themerc out/user-themerc.txt 2>/dev/null

# ---- custom dock: new order, Monitor pinned, Firefox out; right-click menu
curl -s "${H[@]}" "${JSON[@]}" -X POST -d '{"dock": ["settings", "monitor", "files", "terminal", "music", "notes", "store"]}' "$ALBA_URL/api/settings" > out/settings-dock.json
sleep 4
grim out/28-custom-dock.png
alba-send '{"type": "dock_menu", "item": {"key": "monitor", "kind": "alba", "app": "monitor", "name": "Activity Monitor", "pin": "monitor", "windows": [], "active": false, "pinned": true}, "x": 820}'
sleep 3
grim out/29-dock-menu.png
alba-send close_overlay; sleep 1
curl -s "${H[@]}" "${JSON[@]}" -X POST -d '{"theme": "dark"}' "$ALBA_URL/api/settings" > /dev/null
alba-send launchpad
sleep 4
grim out/30-launchpad-dark.png
wtype -k Escape; sleep 1
curl -s "${H[@]}" "${JSON[@]}" -X POST -d '{"theme": "light", "dock": null}' "$ALBA_URL/api/settings" > /dev/null
sleep 2

# ---- English: the whole interface follows the language setting
curl -s "${H[@]}" "${JSON[@]}" -X POST -d '{"language": "en"}' "$ALBA_URL/api/settings" > out/settings-english.json
alba-app settings '{"section": "language"}' &
sleep 8
grim out/39-english.png
curl -s "${H[@]}" "${JSON[@]}" -X POST -d "{\"language\": \"$ALBA_LANGUAGE\"}" "$ALBA_URL/api/settings" > /dev/null

# ---- Activity Monitor
alba-app monitor &
sleep 2; alba-app files &
sleep 9
grim out/20-monitor.png
alba-app monitor '{"tab": "performance"}' &
sleep 8
grim out/21-monitor-performance.png
curl -s "${H[@]}" "$ALBA_URL/api/monitor" > out/monitor.json

# Light reload after an update: the shell comes back without the lock screen; windows stay.
mkdir -p ~/.cache/alba && touch ~/.cache/alba/keep-unlocked
pkill -f "python3 -m alba_shell$"
sleep 10
grim out/19-reloaded.png
ls -la ~/.config/labwc ~/.local/share/themes/Alba/labwc > out/window-theme.txt 2>&1
cp ~/.cache/alba/*.log out/ 2>/dev/null

# ---- Restart from search: the confirmation dialog must make the overlay clickable
alba-send search; sleep 2; wtype "Reiniciar"; sleep 2; wtype -k Return; sleep 3
grim out/22-confirm-restart.png
grep -o "overlay → {[^}]*dialog[^}]*}" out/compositor.log > out/dialog.txt 2>/dev/null || true
wtype -k Escape; sleep 1; alba-send close_overlay; sleep 1

# ---- desktop: app shortcuts, folder, file and folder shortcut
for body in '{"alba_app": "notes"}' '{"desktop": "firefox.desktop"}' "{\"path\": \"$DOCS\"}"; do
  curl -s "${H[@]}" "${JSON[@]}" -X POST -d "$body" "$ALBA_URL/api/desktop/shortcut" >> out/desktop.txt; echo >> out/desktop.txt
done
DESKTOP=$(curl -s "${H[@]}" "$ALBA_URL/api/desktop" | python3 -c 'import json,sys; print(json.load(sys.stdin)["path"])')
mkdir -p "$DESKTOP/Projects" && echo hi > "$DESKTOP/shopping list.txt" && cp /usr/share/alba/web/wallpapers/rio-mini.jpg "$DESKTOP/photo.jpg"
curl -s "${H[@]}" "$ALBA_URL/api/desktop" >> out/desktop.txt
pkill -f "python3 -m alba_shell.app"; pkill firefox
sleep 6
grim out/31-desktop.png
curl -s "${H[@]}" "${JSON[@]}" -X POST -d '{"theme": "dark"}' "$ALBA_URL/api/settings" > /dev/null
sleep 3
grim out/32-desktop-dark.png
# ---- desktop icons at chosen places (as after dragging)
curl -s "${H[@]}" "${JSON[@]}" -X POST -d '{"theme": "light", "desktop_positions": {"alba-notes.desktop": [3, 2], "Projects": [6, 4], "photo.jpg": [0, 5]}}' "$ALBA_URL/api/settings" > /dev/null
sleep 4
grim out/33-desktop-arranged.png

# ---- accounts: the root helper (create, wrong password, admin, remove)
useradd -m -G wheel -c "Paulo Test" paulo && echo 'paulo:secret12' | chpasswd
ADMIN=/usr/lib/alba/alba-admin
{
  echo "== create maria"; printf 'secret12\nmariaPass\n' | SUDO_USER=paulo bash $ADMIN account create maria "Maria Souza" 0; echo "exit=$?"
  echo "== wrong password"; printf 'wrong\nx\n' | SUDO_USER=paulo bash $ADMIN account create joao "João" 0; echo "exit=$?"
  echo "== invalid login"; printf 'secret12\nx\n' | SUDO_USER=paulo bash $ADMIN account create "Joao Silva" "João" 0; echo "exit=$?"
  echo "== maria becomes admin"; printf 'secret12\n\n' | SUDO_USER=paulo bash $ADMIN account admin maria 1; echo "exit=$?"; id maria
  echo "== remove admin from the only other one"; printf 'secret12\n\n' | SUDO_USER=paulo bash $ADMIN account admin maria 0; echo "exit=$?"; id maria
  echo "== remove yourself"; printf 'secret12\n\n' | SUDO_USER=paulo bash $ADMIN account remove paulo 1; echo "exit=$?"
  echo "== maria's password works?"; printf 'mariaPass' | PYTHONPATH=/usr/share/alba/server python3 -m alba_server.pam maria; echo "exit=$?"
  echo "== automatic login"; printf 'secret12\n\n' | SUDO_USER=paulo bash $ADMIN account autologin maria; echo "exit=$?"; cat /etc/greetd/config.toml
  echo "== login screen off"; SUDO_USER=paulo bash $ADMIN login-screen off; echo "exit=$?"; cat /etc/systemd/system/getty@tty1.service.d/autologin.conf; ls /var/lib/alba
  echo "== login screen on"; bash $ADMIN login-screen on; echo "exit=$?"; ls /var/lib/alba; cat /etc/systemd/system/greetd.service.d/alba.conf
  echo "== diagnostics"; alba-diagnose 5
} > out/accounts.txt 2>&1
curl -s "${H[@]}" "$ALBA_URL/api/accounts" > out/accounts.json
alba-app settings '{"section": "accounts"}' &
sleep 6
grim out/34-accounts.png

# ---- login screen (without greetd: the password "alba" logs in)
ALBA_GREETER_TEST=1 ALBA_SCALE=1 PYTHONPATH=/usr/share/alba/shell python3 -m alba_shell.greeter > out/greeter.log 2>&1 &
sleep 8
grim out/35-greeter.png
wtype -k Tab; sleep 0.3; wtype -k Return; sleep 1.5
grim out/36-greeter-password.png
wtype wrong; wtype -k Return; sleep 1.5
grim out/37-greeter-error.png
wtype alba; wtype -k Return; sleep 1.5
grim out/38-greeter-ok.png
