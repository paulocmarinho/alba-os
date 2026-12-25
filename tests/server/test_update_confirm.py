from alba_server import admin, updates


def _run(monkeypatch, tmp_path, phase):
    calls = []
    file = tmp_path / "phase"
    if phase is not None:
        file.write_text(phase + "\n")
    monkeypatch.setattr(updates, "UPDATE_PHASE", file)
    monkeypatch.setattr(updates.os.path, "exists", lambda path: True)
    monkeypatch.setattr(updates.os, "getuid", lambda: 1000)
    monkeypatch.setattr(admin, "run_detached", lambda *args: calls.append(args))
    updates.confirm_update_in_background()
    return calls


def test_a_started_update_is_confirmed(monkeypatch, tmp_path):
    assert _run(monkeypatch, tmp_path, "installed") == [("confirm-update",)]


def test_nothing_to_confirm(monkeypatch, tmp_path):
    assert _run(monkeypatch, tmp_path, None) == []
    # an install still in progress (or cut off) is never confirmed: the boot undoes it
    assert _run(monkeypatch, tmp_path, "installing") == []
