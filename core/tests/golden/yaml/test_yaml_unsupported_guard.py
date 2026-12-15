"""CH-04/10.7.2: сохранение не переписывает конструкции вне обратного круга.

Детектор в записи сравнивает `dump_bytes(load_bytes(raw))` с исходными байтами
файла: расхождение значит, что первое же сохранение через форму переписало бы
конструкцию молча. Такое сохранение отклоняется (`yaml.unsupported`), а чтение,
списки и проверка продолжают работать. Эталон — по каждой из 9 конструкций
CH-04; на поддерживаемом корпусе детектор молчит.
"""

from __future__ import annotations

from pathlib import Path

import pytest

from sbx_studio.library.service import Library, LibraryService
from sbx_studio.library.yaml_io import YamlReadError, dump_bytes, load_bytes
from sbx_studio.shared.problems import CodeError
from sbx_studio.store.settings import SettingsStore

REPO_ROOT = Path(__file__).resolve().parents[4]
CORPUS = REPO_ROOT / "fixtures" / "yaml-corpus"
UNSUPPORTED = CORPUS / "unsupported"

# Поведение детектора по каждой из 9 конструкций CH-04 на ruamel.yaml 0.19.1:
# flagged — круг не воспроизводит исходник (запись отклоняется);
# load_error — файл не читается вовсе (ошибка чтения с файлом и местом);
# silent — круг воспроизводит байты, правка через форму безопасна.
BEHAVIOR_BY_CONSTRUCT: dict[str, str] = {
    "dash-alone-map.yaml": "flagged",  # тире на отдельной строке -> compact-стиль
    "mixed-eol.yaml": "flagged",  # смешанные переводы строк -> один вид
    "mixed-seq-styles.yaml": "flagged",  # смешанные стили списков -> стиль первого
    "multi-document.yaml": "load_error",  # поток из двух документов
    "null-values.yaml": "flagged",  # null/~ -> пустое значение
    "only-comments.yaml": "load_error",  # файла-документа нет
    "scalar-tag-dropped.yaml": "flagged",  # явный тег скаляра -> опущен
    "tab-in-quoted-scalar.yaml": "silent",  # ruamel 0.19.1 воспроизводит байты
    "wrapped-plain-scalar.yaml": "flagged",  # ручной перенос plain-скаляра -> склейка
}


def round_trip_differs(raw: bytes) -> bool:
    """Детектор записи: круг не воспроизводит исходные байты."""
    node, formatting = load_bytes(raw)
    return dump_bytes(node, formatting) != raw


@pytest.mark.parametrize(("name", "behavior"), sorted(BEHAVIOR_BY_CONSTRUCT.items()))
def test_unsupported_constructs_are_detected(name: str, behavior: str) -> None:
    raw = (UNSUPPORTED / name).read_bytes()
    if behavior == "load_error":
        with pytest.raises(YamlReadError):
            load_bytes(raw)
        return
    detected = round_trip_differs(raw)
    if behavior == "flagged":
        assert detected, f"{name}: круг воспроизводит байты, хотя конструкция вне круга"
    else:
        assert not detected, f"{name}: круг перестал воспроизводить байты"


@pytest.mark.parametrize(
    "path",
    sorted((CORPUS / "app").glob("*.yaml")) + sorted((CORPUS / "manual").glob("*.yaml")),
    ids=lambda path: path.name,
)
def test_detector_is_silent_on_supported_corpus(path: Path) -> None:
    assert not round_trip_differs(path.read_bytes()), f"{path.name}: ложное срабатывание"


# --- Запись через службу: файл с неподдерживаемой конструкцией не переписывается ---


@pytest.fixture()
def library(tmp_path: Path) -> Library:
    service = LibraryService(SettingsStore(tmp_path / "settings.json"))
    service.create_library(tmp_path / "demo")
    return service.current()


def test_write_rejects_file_with_unsupported_constructs(library: Library) -> None:
    groups = library.root / "groups"
    (groups / "with-null.yaml").write_bytes(
        b"# gruppa\nschema: 1\ntitle: Gruppa\nhosts:\n  - example.org\nprobe: null\n"
    )
    original = (groups / "with-null.yaml").read_bytes()
    document = library.read_document("group", "with-null")  # чтение продолжает работать
    with pytest.raises(CodeError) as caught:
        library.write_document("group", "with-null", document.document_json(), document.hash)
    assert caught.value.body.code == "yaml.unsupported"
    assert caught.value.body.hints == ["yaml.edit_source"]
    assert caught.value.body.params["file"] == "groups/with-null.yaml"
    assert (groups / "with-null.yaml").read_bytes() == original  # файл не переписан
    # Проверка библиотеки по-прежнему работает.
    result = library.validate()
    assert not any(issue.file == "groups/with-null.yaml" for issue in result.issues)


def test_write_accepts_file_round_trip_identical(library: Library) -> None:
    data = {"schema": 1, "title": "Chistaya", "hosts": ["example.org"]}
    saved = library.write_document("group", "clean", data, None)
    assert saved.model.title == "Chistaya"
    document = library.read_document("group", "clean")
    data["title"] = "Pereimennovannaya"
    again = library.write_document("group", "clean", data, document.hash)
    assert again.model.title == "Pereimennovannaya"  # детектор своё сохранение не отверг
