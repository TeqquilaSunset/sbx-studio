# Записанные ответы CLI `sbx`

Фиксации для автотестов и демо-режима: поддельный `sbx` (`tools/fake_sbx.py`, WP-1.3.5) и `FakeSbx` отвечают из этого каталога вместо настоящей команды (раздел 10.5.5 технического дизайна).

## Как записано

Каждый файл создан утилитой `tools/record_sbx.py` — по одному вызову CLI:

```bash
uv run --no-project --python 3.12 python tools/record_sbx.py --out fixtures/sbx --name ls.json -- ls --format json
```

Запуск: `sbx <аргументы>` списком, без оболочки; окружение — наследование плюс `SBX_NO_TELEMETRY=1` и `NO_COLOR=1`; вывод читается как UTF-8 с заменой нечитаемых байтов; таймаут 60 секунд (при превышении `exitCode` — `null`).

Условия записи: sbx 0.56.0, Windows 11, демон запущен, дата — 14.12.2026.

## Формат записи (контракт адаптера CLI)

Один JSON-объект, порядок полей фиксирован, файл в UTF-8 с отступом 2:

| Поле | Что | Откуда |
|---|---|---|
| `tool` | всегда `"sbx"` | — |
| `version` | версия клиента | `client.version` из `sbx version --json` |
| `args` | аргументы команды | как переданы после `--` (после очистки) |
| `exitCode` | код выхода процесса | `null` при таймауте |
| `durationMs` | длительность вызова в миллисекундах | часы процесса |
| `stdout` | стандартный вывод | UTF-8, концы строк приведены к `\n` |
| `stderr` | поток ошибок | так же |
| `recordedAt` | дата записи | UTC, `YYYY-MM-DDTHH:MM:SSZ` |
| `redactions` | какие виды очистки что-то заменили | пустой список, если замен не было |

Имена полей менять нельзя: на записях строится разбор адаптера. Имя файла — по команде (`version.json`, `ls.json`, `template-ls.json`…); вариант исхода — суффикс после `--`, например `ls--exit125.json` (код 125 возникает при недоступном демоне или сбое платформы; на момент записи демон был запущен, такой вариант не воспроизводился).

## Очистка личных данных (NFR-SEC-07)

Перед записью утилита заменяет:

- **`home`** — домашний каталог (`C:\Users\<имя>`, в том числе удвоенные слэши JSON-вывода и формы `/c/Users/<имя>`, `/mnt/c/Users/<имя>`) → `C:\Users\User` в соответствующей форме;
- **`user`** — оставшиеся вхождения имени пользователя Windows → `User`;
- **`host`** — имя компьютера (из `COMPUTERNAME`/`USERDOMAIN`) → `[REDACTED:host]`;
- **`key`** — значения, похожие на ключи и токены (`sk-…`, `ghp_…`, `github_pat_…`, `dckr_pat_…`, `xox…`, `AKIA…`, JWT, длинные hex и base64) → `[REDACTED:key]`;
- **`email`**, **`mac`**, **`ip`** — адреса почты, MAC-адреса и IP (кроме петлевых `127.0.0.1`, `0.0.0.0`, `255.255.255.255`) → `[REDACTED:<вид>]`.

Не заменяются (не секреты, нужны для разбора): хеш-суммы образов `sha256:…`, идентификаторы сборки в полях `revision`/`build_id` и в строке версии вида `v0.56.0 <hex> (build …)`, UUID песочниц. Значения заменённых секретов никуда не выводятся — ни в файлы, ни в сообщения утилиты.

## Состав записей

| Файл | Команда | Вывод |
|---|---|---|
| `version.json` | `version --json` | JSON: версии клиента и демона |
| `ls.json` | `ls --format json` | JSON: массив песочниц |
| `inspect.json` | `inspect dotnet10 --format json` | JSON: карточка остановленной песочницы |
| `template-ls.json` | `template ls --json` | JSON: массив шаблонов |
| `policy-ls.json` | `policy ls --json` | JSON: правила сети |
| `policy-log.json` | `policy log --json --limit 20` | JSON: журнал отсечённых (на момент записи пуст) |
| `policy-check-network-global.json` | `policy check network --json api.openai.com` | JSON: отказ по умолчанию (`allowed: false`, `deny_kind: implicit`), код выхода 1 (0.57.0, 20.12.2026) |
| `policy-check-network-allowed.json` | `policy check network --json --sandbox dotnet10 api.nuget.org` | JSON: разрешено (`allowed: true`, `rule` — идентификатор сработавшего правила), код выхода 0 (0.57.0) |
| `policy-check-http.json` | `policy check http --json https://api.openai.com/v1/models` | JSON: проверка HTTP-запроса (`type: http`, `method`, адрес цели), отказ по умолчанию (0.57.0) |
| `policy-inspect-rule.json` | `policy inspect <идентификатор правила> --json` | JSON: подробности правила (`selected: rule`, политика, полный набор полей, `remove_command`) (0.57.0) |
| `policy-inspect-missing.json` | `policy inspect local --json` | текст: «policy or rule not found», код выхода 1 (0.57.0) |
| `policy-approval-ls.json` | `policy approval ls --json` | JSON: пустой список — ожидающих запросов на момент записи не было; форма непустого элемента не записана (CH-07) (0.57.0) |
| `policy-profile-ls.json` | `policy profile ls --json` | JSON: `{profiles: [], policy_rules_unavailable: false}` — без удалённого управления; форма элемента профиля не записана (0.57.0) |
| `mcp-ls.json` | `mcp ls --json` | JSON: пустой массив — на машине зарегистрированных MCP-серверов нет; форма элемента непустого списка не записана (0.57.0, 20.12.2026) |
| `mcp-auth-status.json` | `mcp auth status --all --format json` | JSON: пустой массив — OAuth-серверов нет; форма элемента не записана (0.57.0, 20.12.2026) |
| `mcp-inspect-missing.json` | `mcp inspect <нет такого имени> --json` | текст: `error: mcp server not found`, код выхода 1 (0.57.0, 20.12.2026) |
| `mcp-add--exit0.json` | `mcp add example --url https://mcp.example.test/mcp --skip-auth` | синтетическая запись успеха (T-3.7.6); команда меняет состояние `sbx`, вживую не записывалась — текст составлен по справке `sbx mcp add --help` (0.57.0, 20.12.2026) |
| `mcp-add--exit1.json` | `mcp add example --url https://mcp.example.test/mcp --skip-auth` | синтетическая запись неудачи (код 1: сервер уже зарегистрирован); команда меняет состояние `sbx`, вживую не записывалась — текст по справке `sbx mcp add --help` (0.57.0, 20.12.2026) |
| `mcp-rm--exit0.json` | `mcp rm example --force` | синтетическая запись успеха (T-3.7.6); команда меняет состояние `sbx`, вживую не записывалась — текст по справке `sbx mcp rm --help` (0.57.0, 20.12.2026) |
| `mcp-rm--exit1.json` | `mcp rm example --force` | синтетическая запись неудачи (код 1: сервер не найден); команда меняет состояние `sbx`, вживую не записывалась — текст по справке `sbx mcp rm --help` (0.57.0, 20.12.2026) |
| `mcp-load--exit0.json` | `mcp load example --sandbox demo-tls` | синтетическая запись успеха (T-3.7.6); команда меняет состояние `sbx`, вживую не записывалась — текст по справке `sbx mcp load --help` (0.57.0, 20.12.2026) |
| `mcp-load--exit1.json` | `mcp load example --sandbox demo-tls` | синтетическая запись неудачи (код 1: песочница не найдена); команда меняет состояние `sbx`, вживую не записывалась — текст по справке `sbx mcp load --help` (0.57.0, 20.12.2026) |
| `mcp-unload--exit0.json` | `mcp unload example --sandbox demo-tls` | синтетическая запись успеха (T-3.7.6); команда меняет состояние `sbx`, вживую не записывалась — текст по справке `sbx mcp unload --help` (0.57.0, 20.12.2026) |
| `mcp-unload--exit1.json` | `mcp unload example --sandbox demo-tls` | синтетическая запись неудачи (код 1: песочница не работает); команда меняет состояние `sbx`, вживую не записывалась — текст по справке `sbx mcp unload --help` (0.57.0, 20.12.2026) |
| `mcp-inspect--exit1.json` | `mcp inspect example --json` | синтетическая запись «не найдено» (код 1: `error: mcp server not found`); команда — чтение, но запись синтетическая — форма текста повторяет `mcp-inspect-missing.json` (0.57.0, 20.12.2026) |
| `mcp-auth-rm--exit0.json` | `mcp auth rm demo-remote --force` | синтетическая запись успеха (T-3.7.7); команда меняет состояние `sbx`, вживую не записывалась — текст составлен по справке `sbx mcp auth rm --help` (0.57.0, 20.12.2026): удаление сохранённых учётных данных OAuth без удаления регистрации |
| `mcp-auth-rm--exit1.json` | `mcp auth rm demo-remote --force` | синтетическая запись неудачи (T-3.7.7); команда меняет состояние `sbx`, вживую не записывалась — отказ `error: mcp server not found`, код выхода 1 (по образцу настоящей записи `mcp-inspect-missing.json`) |
| `mcp-auth-status--exit1.json` | `mcp auth status demo-remote --format json` | синтетическая запись неудачи (T-3.7.7); чтение состояния одного сервера вживую не записывалось (на машине серверов нет) — отказ `error: mcp server not found`, код выхода 1 (по образцу `mcp-inspect-missing.json`) |
| `policy-refresh--exit0.json`, `policy-refresh--exit1.json` | `policy refresh` | синтетические записи успеха и неудачи (T-3.2.4); команда меняет состояние `sbx`, вживую не записывалась — тексты составлены по справке `sbx policy refresh --help` (0.57.0, 20.12.2026): принудительное применение правил удалённого управления без перезапуска демона, действует на новые соединения |
| `policy-reset--exit0.json`, `policy-reset--exit1.json` | `policy reset --force` | синтетические записи успеха и неудачи (T-3.2.4); команда меняет состояние `sbx`, вживую не записывалась — перечень шагов составлен по справке `sbx policy reset --help` и камню 61: удаление локальных правил, остановка песочниц и перезапуск демона |
| `policy-init--exit0.json`, `policy-init--exit1.json` | `policy init deny-all` | синтетические записи успеха и неудачи (T-3.2.4); команда меняет состояние `sbx`, вживую не записывалась — текст успеха составлен по справке `sbx policy init --help`, текст неудачи — по пробе 0.56.0 (камень 61: поверх инициализированной политики init завершается ошибкой «already initialized; reset it first»); у `init` есть аргумент-режим, запись хранит `deny-all` |

Все шесть записей `policy-refresh*`/`policy-reset*`/`policy-init*` — варианты исхода (суффикс `--exit0`/`--exit1`), а не базовые: базовой записи у этих команд нет намеренно. Подделка демо-режима ищет записи по аргументам без варианта, поэтому в демо смена режима и применение честно отказывают `sbx.demo_no_record` (контракт пакета 3.2); записи извлекаются тестами явно — `store.find(аргументы, variant="exit0")`.
| `secret-ls.json` | `secret ls --json` | JSON: имена ключей, значения замаскированы самим `sbx` («(stored)») |
| `diagnose.json` | `diagnose --json` | JSON: отчёт диагностики |
| `port-ls.json` | `port ls dotnet10 --format json` | JSON: порты песочницы |
| `kit-builder-status.json` | `kit builder status` | текст без машинного флага (у команды нет `--format`/`--json`) |
| `kit-validate.json` | `kit validate ./definitely-missing-kit --offline` | ошибка: пути не существует, код 1 (записан запасной исход — валидация существующего кита v3 запускает сборку) |
| `inspect-demo-tls.json` | `inspect demo-tls --format json` | синтетическая карточка работающей демо-песочницы для сквозного сценария проверки TLS (T-2.7.18); структура повторяет `inspect.json` |
| `inspect-sbx-kit-builder.json` | `inspect sbx-kit-builder --format json` | синтетическая карточка системной песочницы сборщика китов (T-3.11.9: карточка сборщика нужна вкладке «Сеть» в демо-режиме), вживую не записывалась: идентификатор, агент, даты и ресурсы — из `ls.json`, кит — `docker.io/docker/sbx-kit-builder:1` из `kit-builder-status.json`, рабочей папки нет (как в `ls.json`); образ и digest не совпадают ни с одним шаблоном `template-ls.json`, поэтому сборщик показан «вне приложения» — при правке записи это соответствие надо сохранять |
| `volume-ls.json` | `volume ls --format json` | JSON: массив томов (два тома песочницы `dotnet10`); запись составлена по справке 7.x, сверить с настоящим выводом после входа в Docker |
| `settings-get.json` | `settings get telemetry.disabled --format json` | JSON: полная запись одной настройки (0.57.0) |
| `settings-set.json` | `settings set telemetry.disabled true` | синтетическая запись; команда меняет состояние `sbx`, вживую не записывалась — вывод составлен по известному тексту предупреждения о перезапуске демона (проба 0.56.0, 7.4) |
| `settings-set--exit1.json` | `settings set telemetry.disabled true` | синтетическая запись того же исхода-неудачи; команда меняет состояние `sbx`, вживую не записывалась — текст отказа составлен по справке («Administrator constraints apply; conflicting values are rejected») |
| `settings-unset.json` | `settings unset telemetry.disabled` | синтетическая запись; команда меняет состояние `sbx`, вживую не записывалась — вывод пустой |
| `settings-unset--exit1.json` | `settings unset telemetry.disabled` | синтетическая запись неудачи; команда меняет состояние `sbx`, вживую не записывалась — текст ошибки составлен по справке (`settings unset`) |
| `logout.json` | `logout --yes` | синтетическая запись; команда меняет состояние `sbx`, вживую не записывалась. Текст составлен по справке `sbx logout --help` (0.57.0, 19.12.2026) и по виду настоящих ответов CLI: остановка песочниц и отзыв входа |
| `logout--exit1.json` | `logout --yes` | синтетический вариант неудачи (код 1): отзыв входа не удался; см. `logout.json` |
| `update.json` | `update --yes` | синтетическая запись; команда меняет состояние `sbx`, вживую не записывалась. Текст по справке `sbx update --help` (0.57.0, 19.12.2026): установка скачанного демоном обновления с перезапуском демона |
| `update--exit1.json` | `update --yes` | синтетический вариант неудачи (код 1): демон не скачал обновление — частый отказ этой команды; см. `update.json` |
| `reset.json` | `reset --force` | синтетическая запись; команда меняет состояние `sbx`, вживую не записывалась. Перечень шагов повторяет описание из справки `sbx reset --help` (0.57.0, 19.12.2026) |
| `reset--exit1.json` | `reset --force` | синтетический вариант неудачи (код 1): каталог состояния не удалился; см. `reset.json` |
| `reset-preserve-secrets.json` | `reset --force --preserve-secrets` | синтетическая запись успеха с сохранёнными ключами; см. `reset.json` |
| `df.json` | `df --format json` | JSON: сводки по типам (`summaries`), образы, контейнеры, тома; у части измерений `null` (записано 19.12.2026, sbx 0.57.0) |
| `prune-dry-run.json` | `prune --dry-run --format json` | JSON: `would_remove` (две остановленные песочницы) и пустой `skipped_unknown_stop` |
| `prune-force.json` | `prune --force` | синтетическая запись; команда меняет состояние `sbx`, вживую не записывалась — текст вывода составлен по виду сухой прогонки |
| `prune-force--exit1.json` | `prune --force` | синтетическая запись неудачи (занятая песочница); команда меняет состояние `sbx`, вживую не записывалась |
| `daemon-log-level.json` | `daemon log-level` | текст: таблица `CATEGORY LEVEL` (`general`/`proxy` — `info`); машинного флага у команды нет |
| `daemon-log-level-set.json` | `daemon log-level set general info` | синтетическая запись; команда меняет состояние `sbx`, вживую не записывалась |
| `daemon-log-level-set--exit2.json` | `daemon log-level set general silly` | синтетическая запись неудачи (неизвестный уровень); команда меняет состояние `sbx`, вживую не записывалась |
| `policy-approval-ls-pending.json` | `policy approval ls --json` | синтетическая запись; живой запрос из песочницы недоступен (проверка CH-07 открыта), форма элемента составлена по официальному описанию и смешивает возможные имена полей (`id`/`approval_id`, `sandbox_id`/`sandboxId`, `title`/`resource`, `detail`/`reason`, `id`/`option_id`, `label`/`name`) — по ней проверяется толерантный разбор. Базовой записью этих аргументов остаётся `policy-approval-ls.json` (пустой список): у двух записей одни аргументы, выбирается файл с более коротким именем (0.57.0, 20.12.2026) |
| `policy-approval-inspect.json` | `policy approval inspect network:ZGVtby0x --json` | синтетическая запись карточки; форма не записана живьём (CH-07) — составлена по официальному описанию: подробности и варианты `allow`/`dismiss` (0.57.0, 20.12.2026) |
| `policy-approval-respond.json` | `policy approval respond network:ZGVtby0x --option allow` | синтетическая запись; команда меняет состояние `sbx`, вживую не записывалась — текст вывода составлен по описанию ответа: сам запрос остаётся отклонённым, разрешение действует на позднейшие обращения (0.57.0, 20.12.2026) |
