import pytest

from alba_server import files, trash
from alba_server.errors import ApiError
from alba_server.paths import HOME, free_name


def test_free_name(tmp_path):
    (tmp_path / "photo.jpg").write_text("x")
    assert free_name(tmp_path, "photo.jpg").name == "photo (2).jpg"
    assert free_name(tmp_path, "other.jpg").name == "other.jpg"


def test_create_rename_and_name_taken():
    files.new_folder({}, {"parent": "~", "name": "Projects"})
    with pytest.raises(ApiError) as e:
        files.new_folder({}, {"parent": "~", "name": "Projects"})
    assert e.value.code == "name_taken"
    files.rename({}, {"path": str(HOME / "Projects"), "name": "Work"})
    assert (HOME / "Work").is_dir()


def test_invalid_names_are_refused():
    for name in ("", "..", "a/b"):
        with pytest.raises(ApiError) as e:
            files.new_file({}, {"parent": "~", "name": name})
        assert e.value.code == "invalid_name"


def test_writing_outside_home_is_refused():
    with pytest.raises(ApiError) as e:
        files.new_folder({}, {"parent": "/usr", "name": "x"})
    assert e.value.code == "outside_home"


def test_copy_into_itself_is_refused():
    (HOME / "A").mkdir(exist_ok=True)
    with pytest.raises(ApiError) as e:
        files.paste({}, {"target": str(HOME / "A"), "action": "copy", "items": [str(HOME)]})
    assert e.value.code in ("cannot_paste_into_itself", "outside_home")


def test_text_round_trip():
    path = HOME / "note.txt"
    files.write_text({}, {"path": str(path), "content": "olá"})
    assert files.read_text({"path": str(path)}, {})["content"] == "olá"


def test_trash_and_restore():
    victim = HOME / "old.txt"
    victim.write_text("bye")
    trash.move_to_trash({}, {"path": str(victim)})
    assert not victim.exists()
    items = trash.list_trash({}, {})["items"]
    restored = next(i for i in items if i["name"] == "old.txt")
    trash.restore({}, {"path": restored["path"]})
    assert victim.read_text() == "bye"
