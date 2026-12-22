# Alba OS — engineering notes

How Alba is put together, the conventions the code follows, and the work still needed to take it from a
working prototype to a dependable operating system.

## Architecture

```
GRUB ─ Plymouth ─ systemd
                    ├─ getty tty1 (autologin) ─ /etc/profile.d/alba.sh ─┐
                    └─ greetd ─ alba-greeter (cage + alba_shell.greeter) ┤   (opt-in, experimental)
                                                                         ▼
                                                              /usr/bin/alba-session
                                         ┌───────────────────────────────┴──────────────────────────┐
                              alba_server (Python, 127.0.0.1:7070)                         labwc (compositor)
                              REST + WebSocket, session token                               └─ alba-shell
                                         ▲                                                       └─ alba_shell (GTK 4)
                                         │  fetch / WebSocket                                        ├─ wallpaper, bar, dock, overlay (layer-shell)
                                         └──────────────────── web UI (React) in WebKitGTK ◀─────────┤
                                                                                                     └─ alba-app → alba_shell.app (one window per app)
```

* **Server** (`server/alba_server`): one module per area (files, trash, settings, network, store, apps,
  updates, accounts, music…). Routes are registered with `@route`, `@raw_route` and `@socket`. Everything
  that needs root goes through `/usr/lib/alba/alba-admin` (sudo, allowed for the `wheel` group only).
* **Shell** (`shell/alba_shell`): draws Alba's surfaces as layer-shell windows, tracks open windows through
  `wlr-foreign-toplevel`, owns `org.freedesktop.Notifications`, and opens each Alba app in its own window.
* **Interface** (`web/`): React + TypeScript, built with esbuild. The same bundle renders the shell
  surfaces (`?shell=1&surface=…`), a standalone app (`?app=…`), the login screen (`?greeter=1`) and a
  single-page desktop for a plain browser.

## Conventions

* **English everywhere in code**: identifiers, file names, API routes and fields, event names, commands,
  comments and logs. User-facing text never lives in code.
* **Languages**: messages live in `web/src/i18n/messages/<area>.ts`, one column per language, and
  TypeScript fails the build if a key is missing in any language. Use `t("key", params)` in components;
  plurals use `key_one` / `key_other`. To add a language, add it to `LANGUAGES` and `LOCALES` in
  `web/src/i18n/index.ts`, to `LANGUAGES` in `server/alba_server/settings.py`, to the locale map in
  `system/install.sh` and `system/bin/alba-session`, and a column to every catalogue.
* **Errors** are codes, never sentences: the server answers `{"error": {"code", "message", "params"}}`
  (`message` is for logs only), `alba-admin` and the installer print `ERROR <code> [detail]`, and the
  interface shows `error.<code>` from the catalogue.
* **Events** between parts are JSON objects with a `type` field (`settings`, `notification`, `store`,
  `update_progress`, `files_changed`…). Shell ↔ page messages use the same shape.
* **Notifications from Alba itself** carry an i18n `key` and `params` instead of text, so they appear in
  the user's language.
* **Paths**: commands in `/usr/bin/alba-*`, internal helpers in `/usr/lib/alba/`, data in
  `/usr/share/alba/`, system state in `/var/lib/alba/`, user settings in `~/.config/alba/`, user caches and
  logs in `~/.cache/alba/`.

## Quality gates

| Check | Where |
|---|---|
| Server unit tests (pytest, temporary HOME) | `tests/server`, CI |
| Shell modules compile | CI |
| Shell scripts: `bash -n` and `shellcheck --severity=error` | CI |
| Interface: TypeScript type-check and build | CI, update and ISO workflows |
| Update package only contains paths `alba-admin` accepts | `tests/system/validate-package.sh`, CI and before publishing |
| Graphical session in a headless compositor, with screenshots | `tests/system/session.sh` (session-test workflow) |

## Roadmap (identified improvements)

Ordered by how much they reduce risk for users.

1. **Boot test in CI.** Boot the ISO in QEMU (`-nographic`, OVMF), run the installer non-interactively
   against a virtual disk, reboot into the installed system and wait for `alba-session` to report ready.
   This would have caught the greetd black screen before it reached a real machine.
2. **Staged, atomic updates.** Unpack the update next to the current version and switch a symlink
   (`/usr/share/alba/current`) only after it validates; keep the previous version for an automatic rollback
   when the new session fails to start (internal safety net, not a user-facing "go back" feature).
3. **Sign the update package.** Today integrity relies on HTTPS plus a SHA-256 file from the same release.
   Sign `alba-update.tar.gz` (minisign/ssh-keygen -Y) and ship the public key in the ISO.
4. **Proper packaging.** Build Alba as an Arch package (`alba-os`) in a signed pacman repository instead of
   copying files; updates then go through pacman, with file ownership and clean removals.
5. **systemd user units** instead of bash supervisors: `alba-server.service`, `alba-shell.service` with
   `Restart=on-failure`, journald logging and proper ordering against the compositor.
6. **Per-user socket** instead of the fixed TCP port 7070, so two logged-in users never collide and other
   local users can't reach the API (UNIX socket with peer credentials, or a per-session random port).
7. **Reproducible ISO**: pin the Arch Linux Archive snapshot date used by archiso so the same commit always
   builds the same system; record it in `build-info.json`.
8. **LTS kernel** as the default (`linux-lts`) with `linux` as a fallback entry, for fewer regressions.
9. **Root-cause the greetd black screen on Hyper-V** (cage + pixman + WebKit) before making the login
   screen the default; until then it stays opt-in with the safe-mode entry as the way out.
10. **Interface tests**: component tests for the i18n catalogue (no empty strings, same placeholders in
    every language) and end-to-end checks of the main flows on the session test's screenshots.
