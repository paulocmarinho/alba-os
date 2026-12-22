# Alba OS: logging in on tty1 starts Alba's graphical session.
if [ "$(tty)" = "/dev/tty1" ] && [ -z "${WAYLAND_DISPLAY:-}" ] && [ "$(id -u)" -ne 0 ]; then
  exec /usr/bin/alba-session
fi
