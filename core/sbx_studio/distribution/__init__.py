"""Шаблоны и тары (T-2.3.6..10, T-3.5.1..3): шаблоны, тары, копирование, релиз GitHub, zip кита.

Пакет `dist`: `passport.py` читает и пишет паспорт и файл суммы; `github.py` —
клиент API GitHub и проверка `gh`; `service.py` собирает списки и подаёт
операции `template.remove`, `image.export`, `template.load`, `dist.copy`,
`dist.publish`, сообщает статус `gh` и упаковывает кит; `operations.py` — их
обработчики; `rename.py` — переименование таров образа вместе с суммой и паспортом.
"""
