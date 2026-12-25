from pathlib import Path

from alba_server import user_folders


def test_read_user_dirs(tmp_path):
    f = tmp_path / "user-dirs.dirs"
    f.write_text('# comment\nXDG_DOCUMENTS_DIR="$HOME/Documentos"\nXDG_PUBLICSHARE_DIR="$HOME/"\nXDG_MUSIC_DIR="/abs/Músicas"\n')
    dirs = user_folders.read_user_dirs(f, home=tmp_path)
    assert dirs == {"DOCUMENTS": tmp_path / "Documentos", "MUSIC": Path("/abs/Músicas")}


def test_duplicate_folders_merge_into_the_users_language(tmp_path):
    home = tmp_path
    english = {"DOCUMENTS": home / "Documents", "DESKTOP": home / "Desktop"}
    portuguese = {"DOCUMENTS": home / "Documentos", "DESKTOP": home / "Área de trabalho"}
    for folder in [*english.values(), *portuguese.values()]:
        folder.mkdir()
    (home / "Desktop" / "notes.txt").write_text("hi")
    (home / "Documents" / "same.txt").write_text("english")
    (home / "Documentos" / "same.txt").write_text("portuguese")

    moves = user_folders.plan(current=english, others=[english], wanted=portuguese, home=home)
    assert sorted(moves) == sorted([(home / "Documents", home / "Documentos"), (home / "Desktop", home / "Área de trabalho")])
    for old, new in moves:
        user_folders.merge_folder(old, new)

    assert not (home / "Desktop").exists()
    assert (home / "Área de trabalho" / "notes.txt").read_text() == "hi"
    # nothing is overwritten: the clashing file stays in the old folder
    assert (home / "Documentos" / "same.txt").read_text() == "portuguese"
    assert (home / "Documents" / "same.txt").read_text() == "english"


def test_nothing_to_do_when_names_match(tmp_path):
    folders = {"DOCUMENTS": tmp_path / "Documentos"}
    folders["DOCUMENTS"].mkdir()
    assert user_folders.plan(folders, [{"DOCUMENTS": tmp_path / "Documents"}], folders, home=tmp_path) == []
