import { useEffect, useState } from "react";
import { type Account, type AccountAction, accounts } from "../api";
import { Switch } from "../components/ControlCenter";
import { Icon } from "../components/Icon";
import { initials, useAlba } from "../context";
import { errorText, useT } from "../i18n";

/** A login from the name: "Maria Souza" → "maria". */
function suggestedLogin(name: string) {
  return (
    name
      .trim()
      .split(/\s+/)[0]
      ?.normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9_-]/g, "")
      .replace(/^[^a-z_]+/, "")
      .slice(0, 32) || ""
  );
}

const EMPTY_FORM = { name: "", login: "", password: "", password2: "", admin: false, loginEdited: false };

/** Settings › Accounts: who uses this computer, passwords, administrators and automatic login. */
export function SettingsAccounts() {
  const t = useT();
  const { confirm, prompt, toast, power } = useAlba();
  const [list, setList] = useState<Account[] | null>(null);
  const [isAdmin, setIsAdmin] = useState(false);
  const [greeterEnabled, setGreeterEnabled] = useState(false);
  const [greeterRequested, setGreeterRequested] = useState(false);
  const [creating, setCreating] = useState(false);
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState(EMPTY_FORM);
  const [formError, setFormError] = useState("");

  const load = () =>
    accounts
      .list()
      .then((r) => {
        setList(r.accounts);
        setIsAdmin(r.is_admin);
        setGreeterEnabled(r.greeter_enabled);
        setGreeterRequested(r.greeter_requested);
      })
      .catch((e) => toast(errorText(e)));
  useEffect(() => {
    load();
  }, []);

  /** Ask for the password of whoever is using the computer (the system checks it before changing accounts). */
  const myPassword = (text = t("accounts.enterYourPassword")) => prompt({ title: t("accounts.confirmItsYou"), text, password: true, ok: t("common.next") });

  async function act(body: AccountAction, success: string) {
    setBusy(true);
    try {
      await accounts.act(body);
      toast(success);
      await load();
      return true;
    } catch (e) {
      toast(errorText(e));
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function changePassword(a: Account) {
    const current = await myPassword(a.me ? t("accounts.enterCurrentPassword") : t("accounts.enterYourPasswordFor", { name: a.name }));
    if (current === null) return;
    const next = await prompt({ title: t("accounts.newPassword"), text: t("accounts.newPasswordFor", { name: a.name }), password: true, ok: t("common.next") });
    if (!next) return;
    const again = await prompt({ title: t("accounts.newPassword"), text: t("accounts.newPasswordAgain"), password: true, ok: t("accounts.changePassword") });
    if (again === null) return;
    if (again !== next) return toast(t("accounts.passwordsDifferNothingChanged"));
    await act({ action: "password", login: a.login, current_password: current, new_password: next }, t("accounts.passwordChanged"));
  }

  async function rename(a: Account) {
    const name = await prompt({ title: t("accounts.accountName"), text: t("accounts.accountNameHint"), value: a.name, ok: t("common.next") });
    if (!name || name === a.name) return;
    const current = await myPassword();
    if (current === null) return;
    await act({ action: "name", login: a.login, name, current_password: current }, t("accounts.nameChanged"));
  }

  async function toggleAdmin(a: Account) {
    if (a.admin && a.me && !(await confirm({ title: t("accounts.stopBeingAdminTitle"), text: t("accounts.stopBeingAdminText"), ok: t("common.next"), danger: true }))) return;
    const current = await myPassword();
    if (current === null) return;
    await act(
      { action: "admin", login: a.login, admin: !a.admin, current_password: current },
      a.admin ? t("accounts.nowStandard", { name: a.name }) : t("accounts.nowAdmin", { name: a.name }),
    );
  }

  async function remove(a: Account) {
    const ok = await confirm({ title: t("accounts.removeTitle", { name: a.name }), text: t("accounts.removeText"), ok: t("accounts.removeWithFiles"), danger: true });
    if (!ok) return;
    const current = await myPassword();
    if (current === null) return;
    await act({ action: "remove", login: a.login, delete_files: true, current_password: current }, t("accounts.removed"));
  }

  async function toggleAutologin(a: Account) {
    const current = await myPassword();
    if (current === null) return;
    await act(
      { action: "autologin", login: a.autologin ? "" : a.login, current_password: current },
      a.autologin ? t("accounts.autologinOff") : t("accounts.autologinOn", { name: a.name }),
    );
  }

  async function toggleGreeter() {
    const enable = !greeterRequested;
    if (enable && !(await confirm({ title: t("accounts.greeterOnTitle"), text: t("accounts.greeterOnText"), ok: t("accounts.greeterOnOk") }))) return;
    const current = await myPassword();
    if (current === null) return;
    const me = list?.find((a) => a.me);
    await act({ action: "greeter", login: me?.login || "", enabled: enable, current_password: current }, enable ? t("accounts.greeterOnDone") : t("accounts.greeterOffDone"));
  }

  async function create(e: React.FormEvent) {
    e.preventDefault();
    setFormError("");
    if (!form.name.trim()) return setFormError(t("accounts.errorName"));
    if (!/^[a-z_][a-z0-9_-]{0,31}$/.test(form.login)) return setFormError(t("accounts.errorLogin"));
    if (list?.some((a) => a.login === form.login)) return setFormError(t("error.username_taken"));
    if (!form.password) return setFormError(t("accounts.errorPassword"));
    if (form.password !== form.password2) return setFormError(t("installer.passwordsDiffer"));
    const current = await myPassword(t("accounts.enterYourPasswordToCreate"));
    if (current === null) return;
    const ok = await act(
      { action: "create", login: form.login, name: form.name.trim(), admin: form.admin, current_password: current, new_password: form.password },
      t("accounts.created", { name: form.name.trim() }),
    );
    if (ok) {
      setCreating(false);
      setForm(EMPTY_FORM);
    }
  }

  return (
    <>
      <h2>{t("settings.accounts")}</h2>
      <p className="hint">{t("accounts.intro")}</p>

      <div className="setting-group account-list">
        {list === null && <div className="setting-row">{t("common.loading")}</div>}
        {list?.map((a) => (
          <div className="account-row" key={a.login}>
            <span className="account-avatar">{initials(a.name)}</span>
            <span className="account-info">
              <strong>
                {a.name} {a.me && <em className="account-badge">{t("accounts.you")}</em>}
              </strong>
              <small>
                {a.login} · {a.admin ? t("accounts.administrator") : t("accounts.standard")}
                {a.autologin ? ` · ${t("accounts.logsInAutomatically")}` : ""}
              </small>
            </span>
            <span className="account-actions">
              {(a.me || isAdmin) && (
                <button className="button-secondary small" disabled={busy} onClick={() => changePassword(a)}>
                  <Icon name="lock" size={14} /> {t("common.password")}
                </button>
              )}
              {isAdmin && (
                <button className="button-secondary small" disabled={busy} onClick={() => rename(a)}>
                  <Icon name="edit" size={14} /> {t("common.name")}
                </button>
              )}
              {isAdmin && !a.me && (
                <button className="button-danger small" disabled={busy} onClick={() => remove(a)} aria-label={t("accounts.removeTitle", { name: a.name })}>
                  <Icon name="trash" size={14} />
                </button>
              )}
            </span>
            {isAdmin && (
              <div className="account-options">
                <label>
                  <span>{t("accounts.administrator")}</span>
                  <Switch label={t("accounts.isAdmin", { name: a.name })} on={a.admin} onChange={() => !busy && toggleAdmin(a)} />
                </label>
                {greeterEnabled && (
                  <label>
                    <span>{t("accounts.autologin")}</span>
                    <Switch label={t("accounts.autologinFor", { name: a.name })} on={a.autologin} onChange={() => !busy && toggleAutologin(a)} />
                  </label>
                )}
              </div>
            )}
          </div>
        ))}
      </div>

      {isAdmin && !creating && (
        <button className="button-secondary" onClick={() => setCreating(true)}>
          <Icon name="plus" size={15} /> {t("accounts.add")}
        </button>
      )}
      {!isAdmin && list && <p className="hint">{t("accounts.askAdmin")}</p>}

      {creating && (
        <form className="setting-group account-new" onSubmit={create} autoComplete="off">
          <h3>{t("accounts.newAccount")}</h3>
          <label>
            <span>{t("common.name")}</span>
            <input
              autoFocus
              value={form.name}
              placeholder={t("accounts.namePlaceholder")}
              onChange={(e) => setForm((f) => ({ ...f, name: e.target.value, login: f.loginEdited ? f.login : suggestedLogin(e.target.value) }))}
            />
          </label>
          <label>
            <span>{t("installer.username")}</span>
            <input value={form.login} placeholder={t("accounts.loginPlaceholder")} onChange={(e) => setForm((f) => ({ ...f, login: e.target.value.toLowerCase(), loginEdited: true }))} />
          </label>
          <label>
            <span>{t("common.password")}</span>
            <input type="password" value={form.password} onChange={(e) => setForm((f) => ({ ...f, password: e.target.value }))} />
          </label>
          <label>
            <span>{t("installer.repeatPassword")}</span>
            <input type="password" value={form.password2} onChange={(e) => setForm((f) => ({ ...f, password2: e.target.value }))} />
          </label>
          <label className="account-new-admin">
            <span>
              {t("accounts.administrator")}
              <small>{t("accounts.adminHint")}</small>
            </span>
            <Switch label={t("accounts.adminAccount")} on={form.admin} onChange={() => setForm((f) => ({ ...f, admin: !f.admin }))} />
          </label>
          {formError && <p className="account-error">{formError}</p>}
          <div className="account-new-buttons">
            <button type="button" className="button-secondary" onClick={() => (setCreating(false), setFormError(""))}>
              {t("common.cancel")}
            </button>
            <button type="submit" className="button-accent" disabled={busy}>
              {busy ? t("accounts.creating") : t("accounts.create")}
            </button>
          </div>
        </form>
      )}

      <h3>{t("accounts.loginLogout")}</h3>
      <div className="setting-group">
        {isAdmin && (
          <div className="setting-row">
            <span>
              <Icon name="lock" /> {t("accounts.greeter")} <em className="account-badge">{t("accounts.experimental")}</em>
            </span>
            <Switch label={t("accounts.greeter")} on={greeterRequested} onChange={() => !busy && toggleGreeter()} />
          </div>
        )}
        <div className="setting-row">
          <span>
            <Icon name="user" /> {t("accounts.switchAccount")}
          </span>
          <button className="button-secondary small" onClick={() => power("logout")} disabled={!greeterEnabled}>
            {t("power.logout")}
          </button>
        </div>
        <p className="hint">{greeterEnabled ? t("accounts.logoutHintOn") : greeterRequested ? t("accounts.logoutHintPending") : t("accounts.logoutHintOff")}</p>
      </div>
    </>
  );
}
