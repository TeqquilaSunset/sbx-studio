"""Обновление эталонов рендера (T-1.6.3, NFR-MAINT-02).

Запуск из корня репозитория: `uv run --project core python tools/update_render_golden.py`
или с именами случаев: `uv run --project core python tools/update_render_golden.py opencode_tools`.

Для каждого случая рендерит `input/` чистой функцией и перезаписывает файлы в
`expected/`. Обновляй эталоны осознанно: сначала просмотри различия `git diff`,
затем коммить вместе с изменением движка или каталогов.
"""

from __future__ import annotations

import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(REPO_ROOT / "core"))

from tests.golden.render.cases import case_names, remove_stale_expected, update_case


def main(argv: list[str]) -> int:
    names = argv or case_names()
    known = set(case_names())
    for name in names:
        if name not in known:
            print(f"unknown case: {name} (known: {', '.join(sorted(known))})")
            return 1
        written = update_case(name)
        stale = remove_stale_expected(name)
        print(f"{name}: wrote {len(written)} file(s)")
        for path in written:
            print(f"  + {Path(path).relative_to(REPO_ROOT)}")
        for relative in stale:
            print(f"  - stale (removed nothing, check by hand): {relative}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
