#!/usr/bin/env bash
# Installation session test (live mode): the installer must open by itself, full screen.
if [[ -z "${DBUS_SESSION_BUS_ADDRESS:-}" ]]; then exec dbus-run-session -- bash "$0" "$@"; fi
set -x
export HOME=/root ALBA_DEBUG=1
mkdir -p out /run/archiso
export XDG_RUNTIME_DIR=/tmp/xdg; mkdir -p $XDG_RUNTIME_DIR; chmod 700 $XDG_RUNTIME_DIR
export WLR_BACKENDS=headless WLR_RENDERER=pixman WLR_LIBINPUT_NO_DEVICES=1 WLR_HEADLESS_OUTPUTS=1
export WEBKIT_DISABLE_DMABUF_RENDERER=1 LIBGL_ALWAYS_SOFTWARE=1 WEBKIT_DISABLE_SANDBOX_THIS_IS_DANGEROUS=1
bash system/stage-files.sh / --live || exit 1
export ALBA_TOKEN=test ALBA_URL=http://127.0.0.1:7070
PYTHONPATH=/usr/share/alba/server python3 -m alba_server --port 7070 --token test --web-root /usr/share/alba/web --live > out/server.log 2>&1 &
sleep 2
labwc -s "bash /usr/bin/alba-shell" > out/compositor.log 2>&1 &
sleep 4
export WAYLAND_DISPLAY=$(ls $XDG_RUNTIME_DIR | grep -m1 "^wayland-[0-9]$")
wlr-randr --output HEADLESS-1 --custom-mode 1920x1080
sleep 30
grim out/L1-installer.png
alba-send '{"type": "panel", "which": "menu"}'
sleep 4
grim out/L2-menu.png
