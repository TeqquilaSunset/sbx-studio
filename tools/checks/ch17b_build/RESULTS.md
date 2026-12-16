# CH-17 повторно и путь «кит → сборка → проверки → шаблон» (T-2.3.1)

Дата: 16.12.2026. Машина: Windows 11, Git Bash. `sbx` v0.56.0
(2b95432640d336c41dba1c8fe465a6d10d05468d, сборка 48145090917.1). Docker Desktop
29.9.3 (клиент и сервер 29.9.3), buildx v0.38.1; текущий сборщик `desktop-linux`
на драйвере `docker`, хранилище образов containerd выключено. Сборщика
`sbx-studio` на старте нет: `docker buildx ls` показывает только `default` и
`desktop-linux*` (оба `docker`, BuildKit v0.34.2).

База до пробы: `sbx ls` — `dotnet10` (stopped), `sbx-kit-builder` (stopped);
`sbx template ls --format json` — 20 шаблонов (в том числе служебные
`sandbox-kit-assembled` и `sbx-kit-src` предыдущих проверок).

Рабочие файлы — во временном каталоге вне репозитория: `<temp>/sbxlab-ch17b`
(`tempfile.gettempdir()`), киты `ch17b-kit` и `ch17b-kit2`, тар `ch17b.tar`.
Сценарии — `tools/checks/ch17b_build/run_build.py` (пп. 2–5) и
`run_cancel.py` (пп. 6–7); запуск из корня рабочего дерева:
`uv run --project core python -u tools/checks/ch17b_build/<сценарий>.py`.

## 1. Подготовка кита

`uv run --project core python tools/checks/ch26_kit/prepare_kit.py <temp>/sbxlab-ch17b/ch17b-kit`
— 4 мин 09 с (249 с, включая скачивание ассетов). В каталоге кита:

- `kit.yaml`, `kit.dockerfile`, `instructions.md`, `agent/opencode.json`,
  `render.json` — 6 файлов рендера;
- **`checks.sh` (1815 байт) — файл сценария проверок**, лежит в корне кита;
- `assets/certs/corp-ca.pem` (1318 байт) и 4 ассета общим размером
  501 179 556 байт (opencode 134 247 627, dotnet SDK 243 163 691, cpython
  59 874 132, node 63 894 106), хеши сошлись.

В сборочной песочнице файлов кита нет (см. п. 4): рендер кладёт их только в
контекст сборки.

## 2. Сборщик

`BuilderManager(runner=runner).ensure()` (`core/sbx_studio/platform/builder.py`):
первый `docker buildx inspect sbx-studio` (нет сборщика) — 125–140 мс,
`docker buildx create --name sbx-studio --driver docker-container` — 141 мс,
`docker buildx inspect sbx-studio --bootstrap` — 3359 мс; всего `ensure()` —
3,64 с. Итог: `exists=True running=True driver=docker-container`. В
`docker buildx ls`: `sbx-studio` / `sbx-studio0` (драйвер `docker-container`,
STATUS running, BuildKit v0.35.2). Повторный `ensure()` при поднятом
сборщике — 0,19 с (два `inspect`, 203/188 мс).

## 3. Сборка кита

Команда — настоящим `ProcessRunner` без оболочки, с окружением
`builder_env()` (`BUILDX_BUILDER=sbx-studio`):

`sbx create --name sbxstudio-probe-ch17b-b1 <temp>/sbxlab-ch17b/ch17b-kit`

- **Холодная сборка b1:** всего 351,8 с. В выводе в 0,9 с — `KITS …
  building…`; в 328,3 с — `built (5m27s)` с тегом `sbx-kit-src:kit-3470e2e5d8c0`;
  в 351,8 с — `Created sandbox sbxstudio-probe-ch17b-b1` (агент `ch17b-kit`,
  образ `sbx-kit-src:kit-3470e2e5d8c0`; в `sbx inspect` — `image:
  sandbox-kit-assembled:24fd8072e599abeb`).
- **Снимки после b1:** в `sbx template ls --format json` добавились две записи с
  одним digest:
  - `repository=docker.io/library/sbx-kit-src tag=kit-3470e2e5d8c0`
    `digest=sha256:16b6e059cb94d6b34875ccb061aafcb8106f01e8809d77ace00f163b12622ff3`
    `size=1996945534 flavor=opencode`;
  - `repository=docker.io/library/sandbox-kit-assembled tag=24fd8072e599abeb`
    `digest=sha256:16b6e059… ff3` (тот же) `size=1996945534 flavor=opencode`.
  `sbx kit builder status` — `sbx-kit-builder (stopped)`, `Kit registry:
  127.0.0.1:5411 — reachable`; `docker buildx ls` — `sbx-studio` running.
- **Повторная сборка того же кита b1c** (`sbx create --name
  sbxstudio-probe-ch17b-b1c <кит>`): всего **6,7 с**; в 5,2 с —
  `✓ assembled kit image ready (cached)`, в 6,7 с — `Created sandbox …-b1c`;
  тег тот же `kit-3470e2e5d8c0`; новых шаблонов нет.

## 4. Сценарий проверок в сборочной песочнице b1

**(а) Файлов кита в песочнице нет.** `sbx exec …-b1 -- sh -c 'ls -la / ;
find / -maxdepth 3 -name "*smoke*" 2>/dev/null'` (0,19 с): обычный корень
Linux, `*smoke*` не найдено; `find / -maxdepth 5` по `checks.sh`, `kit.yaml`,
`kit.dockerfile` — пусто (0,25 с).

**Формат строк сценария.** Рендер пишет не `[ OK ]`/`[ FAIL ]`, а строки
`check-result <id> <pass|fail|skip> <detail>` (без итоговой строки; код выхода
сценария 0 даже при `fail`). Вывод `checks.sh` (11 строк):

```text
check-result opencode-version fail opencode v2.5.1
check-result dotnet-version pass 10.0.405
check-result python-version pass Python 3.12.16
check-result node-version pass v26.15.0
check-result cert.corp-ca pass parseable
check-result group.github skip no probe
check-result group.npm skip no probe
check-result group.nuget pass probe ok
check-result group.opencode pass probe ok
check-result group.pypi skip no probe
check-result network.default-deny pass blocked
```

Итог: 7 `pass`, 3 `skip`, 1 `fail`. `opencode-version` падает, потому что
ожидание в рендере — `^[0-9]+(\.[0-9]+)+$`, а `opencode --version` печатает
`opencode v2.5.1` (с префиксом). Это дефект проверки/каталога, не сборки.

**Способы запуска:**

- `sbx exec …-b1 -- bash -c "<текст checks.sh>"` — **работает**, exit 0, но
  первый вызов занял **121,42 с**: неинтерактивный `bash` читает
  `BASH_ENV=/etc/sandbox-persistent.sh`, срабатывает хук автостарта
  `opencode service start` (в свежей песочнице ждёт подъёма сервера агента).
  После поднятого сервера простой `bash -c` — 0,20 с.
- `sh -c "<текст>"` — **не работает**: exit 2 за 0,17 с,
  `sh: 6: Syntax error: Bad function name` (`/bin/sh` — dash, дефис в имени
  функции `check-result()` недопустим).
- stdin `sbx exec …-b1 -- sh -s` (и с `-i`): тот же dash, exit 2 за 0,17 с
  (stdin до sh доходит и без `-i`).
- stdin `sbx exec …-b1 -- bash -s`: **работает** и без `-i` (1,365 с), и с
  `-i` (1,922 с), exit 0, те же 11 строк. Вариант без хука автостарта:
  `sbx exec …-b1 -- env -u BASH_ENV bash -s` — 1,66 с, exit 0, те же строки.
  Рекомендация: подавать `checks.sh` через stdin в `bash -s` (при необходимости
  `env -u BASH_ENV bash -s`), а не текстом в командной строке и не в `sh`.

**Версии и конфигурация (`sbx exec … -- sh -c …`):**
`dotnet --version` → `10.0.405`; `python --version` → `Python 3.12.16` (и
`python3 --version` → `Python 3.12.16`); `node --version` → `v26.15.0`;
`npm --version` → `11.21.3`; `opencode --version` → `opencode v2.5.1`.
Конфигурация агента: `/home/agent/.config/opencode/opencode.json` (провайдер
`corp`, заглушка ключа `{env:CORP_API_KEY}`), а **пароль и параметры сервера** —
`/home/agent/.config/opencode/service.json` (права 0600, ключи `hostname`,
`port`, `password` — 43 символа; значение не печаталось). Хук автостарта —
`/etc/sandbox-persistent.sh` (`opencode service start`). `service.json`
создаётся при первом запуске сервиса и попадает в снимок/шаблон.

## 5. Шаблон: save, load, песочница из шаблона, путь напрямую

**`sbx template save`.** Метод без тега не проходит: `sbx template save
ИМЯ --output ФАЙЛ` → exit 1 за 0,12 с, `error: sbx: 'sbx template save'
requires 2 arguments`. Синтаксис — `sbx template save ПЕСОЧНИЦА ТЕГ [--output]`.
Запущенную песочницу save не снимает: в безтерминальном stdin отказ за 0,17 с
(`error: stdin is not a terminal; run this command in a terminal to answer the
prompt`); в терминале (pywinpty) приглашение `Sandbox … is running and must be
stopped before saving. Stop it now? (y/N)`; ответ `n` → `cannot save a running
sandbox; stop it first with: try: sbx stop …`. Поэтому приложению нужно
сначала `sbx stop` (0,41 с, `Stopped sandbox …`), затем save.

- `sbx stop …-b1` → `sbx template save …-b1 sbxstudio-probe-ch17b:1 --output
  <temp>/ch17b.tar`: **exit 0, 2,77 с** (snapshot 0 с, export 2 с), stdout
  `Saved template docker.io/library/sbxstudio-probe-ch17b:1`.
- Тар: **1 997 297 664 байта**, `sha256=e019fd838e61f389be09d70e40e9e0ba5033d481059fb062c6915309a6e9ec72`
  (OCI layout).
- После save в `sbx template ls --format json` добавился шаблон:
  `repository=docker.io/library/sbxstudio-probe-ch17b tag=1`
  `digest=sha256:84082423b6844a990ba0589c18312ff75aaa892c6dbf36b9bb5df32f102b890f`
  `size=1998627568 flavor=opencode`.

**`sbx template load <тар>`:** exit 0, **4,52 с** (`loaded image … (4s)`).
Список шаблонов не изменился (та же запись repository/tag/digest/size уже была
после save). После удаления шаблона и повторной загрузки (4,67 с) запись
появляется с тем же именем `docker.io/library/sbxstudio-probe-ch17b:1` — имя
берётся из тега тара.

**Песочница t1 из шаблона.** После `sbx stop` + `sbx rm --force` b1 и b1c:
`sbx create --name sbxstudio-probe-ch17b-t1 --template
docker.io/library/sbxstudio-probe-ch17b:1 --pull never shell` — **exit 0,
4,30 с**; агент `shell` (sbx сам разрешает кит `docker.io/sbx/shell`).
Изнутри: те же версии (`dotnet 10.0.405`, `python 3.12.16`, `node
v26.15.0`, `opencode v2.5.1`), хук автостарта, `opencode.json`, ключи
`service.json` на месте. Побочный эффект create: в `template ls` сам добавился
`docker.io/library/sandbox-kit-assembled:76829abacdea2ff3` с тем же digest/размером.

**Напрямую из образа кита, минуя save/load — можно.**
`sbx create --name sbxstudio-probe-ch17b-t0 --template
docker.io/library/sbx-kit-src:kit-3470e2e5d8c0 --pull never shell` — exit 0,
4,31 с, `opencode --version` → `opencode v2.5.1` (при этом добавился
`sandbox-kit-assembled:7361c7d484f83eae`). Ещё короче: `sbx create --name ИМЯ
<каталог-кита>` сам собирает и создаёт песочницу (b1). Для именованного
шаблона вида `<образ>:<версия>` полный путь: кит → `sbx create` (сборка) →
`sbx stop` → `sbx template save ПЕСОЧНИЦА <образ>:<версия> --output <тар>` →
шаблон в `template ls` как `docker.io/library/<образ>:<версия>`; на другом
хосте `sbx template load <тар>`. Создание из него:
`sbx create --name ИМЯ --template docker.io/library/<образ>:<версия> --pull
never shell`.

## 6. Отмена сборки (CH-17 повторно)

Кит `ch17b-kit2`: `prepare_kit.py` — 1,50 с (ассеты из общего кеша); чтобы
кеш сборщика точно не сработал, дополнительно изменены `instructions.md`
(абзац) и `kit.dockerfile` (ранняя строка `RUN echo ch17b-cancel-probe >
/tmp/ch17b-probe-cancel` сразу после `FROM` — сама по себе правка
`instructions.md` в образ не копируется и кеш BuildKit не ломает).

`sbx create --name sbxstudio-probe-ch17b-b2 <кит2>` с `BUILDX_BUILDER=sbx-studio`,
отмена через 15,0 с настоящим `ProcessRunner` (`handle.cancel()`):

- **Разбор дерева 0,00 с**, всего 15,0 с, `exit_code=None`, `cancelled=True`,
  `timed_out=False`. До отмены в выводе успела появиться только строка
  `KITS … building…` (0,9 с).
- **Сразу после отмены и через 30 с:** песочницы `…-b2` нет (stop/rm →
  «sandbox not found»), нового тега кита в `template ls` нет (25 записей до и
  после), `kit builder history ls --format json` пуст, `sbx-studio` в
  `docker buildx ls` running.
- **Состояние `sbx-kit-builder`:** до сборки `stopped`; сразу после отмены и
  через 30 с — **`running (detached)`** (`kit builder status` → `Builder:
  sbx-kit-builder (running)`). То есть попытка сборки поднимает сборочную
  песочницу `sbx-kit-builder` (при сборке на внешнем сборщике она в самой
  сборке не участвует), и после отмены CLI она остаётся запущенной. В этой
  пробе её не останавливали по ограничению задания (её не трогать); в отчёте
  это отмечено как отличие от базы.

## 7. Отмена импорта тара

Перед пробой удалены песочница t1 и шаблон `docker.io/library/sbxstudio-probe-ch17b:1`
(`sbx template rm --force` — exit 0), список шаблонов 24 записи; тар
1 997 297 664 байта.

`sbx template load <тар>` с отменой через 1,0 с:

- **Разбор дерева 0,02 с**, всего 1,03 с, `exit_code=None`, `cancelled=True`.
  В выводе к моменту отмены — строка `loading image from …` (0,16 с).
- **Сразу после отмены и через 30 с:** список шаблонов не изменился (24 vs
  24, частичного шаблона нет), `sbx ls` не изменился, новых песочниц нет;
  `sbx-kit-builder` остался running (поднят на шаге отмены сборки).
- **Повторная загрузка после отмены успешна:** exit 0, **4,67 с**, появился
  шаблон `docker.io/library/sbxstudio-probe-ch17b:1`
  `digest=sha256:84082423b6844a990ba0589c18312ff75aaa892c6dbf36b9bb5df32f102b890f`
  `size=1998627568 flavor=opencode`.

## Очистка и сверка базы

- Шаблоны: удалены 5 записей, добавленных пробой (сверка с базовыми 20):
  `docker.io/library/sandbox-kit-assembled:24fd8072e599abeb`,
  `…:7361c7d484f83eae`, `…:76829abacdea2ff3`,
  `docker.io/library/sbx-kit-src:kit-3470e2e5d8c0`,
  `docker.io/library/sbxstudio-probe-ch17b:1` — `sbx template rm --force`,
  все exit 0. Итог `sbx template ls --format json`: **20 записей, совпадает с
  базой** (добавлено 0, удалено 0).
- Сборщик: `docker buildx rm sbx-studio` — exit 0, 4,03 с; `docker buildx ls`
  вернулся к `default` и `desktop-linux*` (оба `docker`, BuildKit v0.34.2).
- Песочницы: все пробные (`b1`, `b1c`, `t1`, `t0`) остановлены и удалены;
  `b2` не появилась. Итог `sbx ls`: `dotnet10` (stopped) и `sbx-kit-builder`
  (**running**; на старте был stopped — поднят попыткой сборки и оставлен без
  воздействия по ограничению задания). Пробных песочниц нет.
- Временный каталог `<temp>/sbxlab-ch17b` (киты, тар, логи) удалён.
- Побочные эффекты `sbx`: при `sbx create` из шаблона/образа кита в
  `template ls` сами появляются записи `docker.io/library/sandbox-kit-assembled:<хеш>`
  (все удалены в очистке); успешная/отменённая сборка на внешнем сборщике
  оставляет `sbx-kit-builder` в состоянии `running`; `kit builder history` при
  внешнем сборщике пуста.

## Рекомендуемый путь конвейера для приложения (10.5.3, 10.6.6, 4.5.4)

1. **Рендер и ассеты на хосте** (`prepare_kit`-аналог): каталог кита,
   `checks.sh` в корне; ассеты скачаны и проверены по хешу до сборки.
2. **Сборщик:** `BuilderManager().ensure()` — создать/поднять `sbx-studio`
   (`docker-container`); передавать `BUILDX_BUILDER=sbx-studio` в окружение
   всех процессов `sbx`. Первый раз ~3,6 с; повторно — 0,2 с.
3. **Сборка:** `sbx create --name <сборочная> <каталог-кита>` через
   `ProcessRunner` (поток вывода); ждать exit 0; холодно ~5–6 мин (в пробе
   351,8 с), из кеша 6,7 с по строке `assembled kit image ready (cached)`.
   Признак готовности — код выхода и новый тег `sbx-kit-src:kit-<хеш>` в
   `sbx template ls` (история `kit builder history` на внешнем сборщике пуста).
4. **Проверки:** подать `checks.sh` в сборочную песочницу через stdin:
   `sbx exec <сборочная> -- env -u BASH_ENV bash -s` (файл кита в песочнице
   отсутствует; `sh` не подходит из-за дефиса в имени функции; `bash -c`
   работает, но текст в argv и первый вызов ловит автостарт сервера по
   `BASH_ENV`); разбирать строки `check-result <id> <pass|fail|skip> <detail>`,
   итог — exit 0 и отсутствие `fail`. (Проба нашла ложный `fail` у
   `opencode-version`: вывод начинается с префикса «opencode». Ожидание в
   каталоге исправлено в тот же день, эталоны рендера обновлены.)
5. **Шаблон:** `sbx stop <сборочная>` (save работающей песочницы вне
   терминала отказывает), затем `sbx template save <сборочная> <образ>:<версия>
   --output <тар>`; шаблон появляется как `docker.io/library/<образ>:<версия>`.
   Импорт на другом хосте — `sbx template load <тар>` (4,5–4,7 с; при отмене
   частичного шаблона не остаётся, повтор успешен). Создание песочницы:
   `sbx create --name ИМЯ --template docker.io/library/<образ>:<версия> --pull
   never shell` (~4,3 с). Если тар/именованный шаблон не нужен, песочницу
   можно создать напрямую из `docker.io/library/sbx-kit-src:kit-<хеш>` с
   `--pull never` (~4,3 с), а `sbx create <каталог-кита>` и так создаёт
   песочницу сразу после сборки.
6. **Отмена:** отменять `ProcessRunner`-дерево как обычно (разбор дерева
   0,00–0,02 с): сборка умирает вместе с CLI, тега кита и песочницы
   назначения не остаётся; загрузка тара не оставляет частичного шаблона.
   После отмены сверять отсутствие тега/шаблона/песочницы назначения;
   учитывать, что `sbx-kit-builder` после попытки сборки может остаться
   `running` (сам не останавливается).
7. **Очистка результата сборки:** остановить/удалить сборочную песочницу;
   служебные `sandbox-kit-assembled:<хеш>` и ненужные теги `sbx-kit-src:kit-…`
   удалять `sbx template rm --force` по сверке; `sbx-studio` удалять
   `docker buildx rm sbx-studio`, когда кеш больше не нужен (уходит вместе с
   ним).

## Отклонения от метода и замечания

- `sbx template save` без тега не принимается (нужен второй аргумент `TAG`);
  running-песочница требует предварительного `sbx stop` (иначе приглашение и
  отказ вне терминала) — в сценарии порядок «stop → save», а не «save → stop».
- Для отмены сборки кит2 изменён не только абзацем `instructions.md`: эта
  правка не входит в `kit.dockerfile` и не гарантирует промаха кеша; добавлена
  ранняя `RUN`-строка после `FROM`.
- Первый запуск `run_build.py` упал при записи лога после холодной сборки
  (каталог `logs` ещё не был создан); холодная сборка и её числа взяты из
  вывода первого запуска, остальные шаги продолжены после правки скрипта
  (скрипт стал возобновляемым и печатает базовый список шаблонов из файла).
- Сценарий `checks.sh` рендера не является POSIX-совместимым для dash
  (`check-result()`); в bash работает. Один ложный `fail` — `opencode-version`.
