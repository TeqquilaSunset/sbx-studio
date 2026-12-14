# CH-18 — окружение дочерних процессов `sbx`

Дата прогона: 2026-12-14. `sbx` v0.56.0 (клиент и демон, api_version 0.61.0), Windows.

## Метод

`run.py` из этой папки: запуск `sbx` **списком аргументов, без оболочки** (`subprocess.run([…], shell=False)`), окружение — словарём, таймаут 20 с, stdout/stderr записываются байтами, код возврата — в метаданные. Команды: `version --json`, `ls`, `template ls`. Полное наследование — снимок окружения родителя. Python 3.12 только через uv (`uv run --no-project --python 3.12 python tools/checks/ch18_env/run.py`). Сырой вывод остаётся в `out/` (в репозиторий не входит, `.gitignore`).

## Группы переменных: нужна ли — чем доказано

| Группа (накладывается на минимальное) | Нужна ли | Доказательство (код, ошибка) |
|---|---|---|
| Полное наследование (базовый прогон) | — | Все три команды rc=0, время ~0,1 с. Эталон для сравнения. |
| Пустое окружение `{}` | Нет | Процесс стартует даже без `SystemRoot` (Go-бинарник), но все три команды rc=2: `panic: %userprofile% is not defined` (`docker-next/plugins/server/docker.init.0`, plugin.go:58). |
| `SystemRoot` (один) | Нет | rc=2, тот же panic. |
| `SystemRoot`+`windir`+`ComSpec`+`PATHEXT` | Нет | rc=2, тот же panic — ни одна не нужна для старта. |
| `SystemRoot`+`PATH` | Нет | rc=2, тот же panic — `PATH` не спасает без профиля. |
| **Минимальное: `USERPROFILE`+`LOCALAPPDATA`** | **Да, минимум** | Все три команды rc=0, stderr пуст. Вывод `version --json` и `ls` байт-в-байт равен полному окружению; `template ls` отличается только относительным временем создания («55m»→«56m»). |
| + `PATH` | Нет | rc=0; `sbx` вызывается по абсолютному пути и `PATH` не требует. |
| + профиль (`USERPROFILE`, `HOME`, `APPDATA`, `LOCALAPPDATA`, `USERNAME`, `USERDOMAIN`) | Нет | rc=0. Отдельно: один `HOME` без `USERPROFILE` — rc=2 (тот же panic), `HOME` не заменяет `USERPROFILE`. `USERPROFILE`+`APPDATA` без `LOCALAPPDATA` — rc=0, но в stderr `WARN: … resolve settings dir: %LocalAppData% is not defined` и `resolve unleash cache path: %LocalAppData% is not defined`; `USERPROFILE`+`LOCALAPPDATA` — stderr чистый. |
| + Docker (`DOCKER_HOST`, `DOCKER_CONTEXT`, `DOCKER_CONFIG`, `DOCKER_API_VERSION`, `DOCKER_TLS_VERIFY`, `DOCKER_CERT_PATH`, `DOCKER_DEFAULT_PLATFORM`, `DOCKER_SANDBOXES_PROXY` — все с заведомо нерабочими/чужими значениями) | Нет | rc=0, stderr пуст, вывод идентичен эталону — дочерний CLI переменные `DOCKER*` не читает (совпадает с камнем 43 справки: с v0.55 `DOCKER_SANDBOXES_*` игнорируются). |
| + прокси: `HTTP_PROXY`, `HTTPS_PROXY`, `NO_PROXY` — верхний регистр, нижний регистр и смешанный (`HTTP_PROXY`+`https_proxy`+`no_proxy`); адрес заведомо нерабочий `http://127.0.0.1:1` | Нет (для трёх команд) | rc=0, stderr пуст, вывод идентичен эталону во всех трёх регистровых вариантах. По описанию настройки `proxy` (`settings ls`): «empty = automatic: HTTP(S)_PROXY if set, otherwise the host OS proxy» — переменные читаются для сетевых обращений CLI, которых у этих трёх команд нет. |
| + `TEMP`, `TMP` | Нет | rc=0, stderr пуст. |
| + `SystemRoot`, `ComSpec`, `PATHEXT`, `windir` | Нет | rc=0, stderr пуст. |
| + `SBX_NO_TELEMETRY=1` | Нет (не для работы) | rc=0. Действие наблюдаемо, см. ниже. |
| + терминал (`TERM`, `COLORTERM`, `NO_COLOR`, `ConEmuANSI`) | Нет | rc=0, stderr пуст, вывод идентичен эталону. |
| + локаль (`LANG`, `LC_ALL`) | Нет | rc=0, stderr пуст, вывод идентичен эталону. |

## Минимальное рабочее окружение

`USERPROFILE` + `LOCALAPPDATA`. Без `USERPROFILE` — panic при старте любой команды; без `LOCALAPPDATA` — работа с предупреждениями (нет каталога настроек и кеша). Даже `SystemRoot` не требуется: процесс стартует с полностью пустым окружением.

## Ответ на вопрос проверки

**Наследования достаточно.** Разрешающий список не нужен. Аргументы:

1. Все три команды работают на окружении из двух переменных; в Windows-сессии обе всегда присутствуют, так что полное наследование их гарантирует.
2. Ни одна группа реальных переменных окружения не ломает `sbx`: прогоны с заведомо нерабочими значениями (`DOCKER_HOST=tcp://127.0.0.1:1`, прокси на закрытый порт в любом регистре, чужие `LANG`/`TERM`/`ConEmuANSI`) дали rc=0 и байт-в-байт тот же вывод, что эталон. Конфликтующих с `sbx` переменных не обнаружено.
3. `sbx` читает лишь `USERPROFILE`, `LOCALAPPDATA` и (для сетевых обращений) прокси-переменные; `DOCKER_SANDBOXES_*` из окружения дочернего CLI не действуют (оценка настроек на стороне демона — `settings ls` не изменился при подмене).
4. Разрешающий список требует угадать обязательные переменные (риск не включить `USERPROFILE` — а без него `sbx` падает) и не даёт выигрыша, так как вредных переменных нет. Решение TD-04 подтверждено: окружение наследуется, добавляются две переменные.

## Перечень переменных для TD-04

- **Обязательные, должны наследоваться от родителя** (это и есть «переменные, без которых `sbx` не работает»): `USERPROFILE`, `LOCALAPPDATA`.
- **Добавляемые приложением** (10.5.2): `SBX_NO_TELEMETRY=1` (действие наблюдаемо, см. ниже), `NO_COLOR=1` (в канале действие не подтвердилось, оставить по конвенции и TD-04).
- **Читает также, действий не требует**: `HTTP_PROXY`/`HTTPS_PROXY`/`NO_PROXY` (выбор прокси «automatic», любое написание регистра), `SSH_AUTH_SOCK` (настройка `ssh.agentSocketPath`: «Empty uses each client's current SSH_AUTH_SOCK»), `DOCKER_SANDBOXES_PROXY`/`DOCKER_SANDBOXES_NO_PROXY`/`DOCKER_SANDBOXES_ALLOW_EXPERIMENTAL_FEATURES`/`DOCKER_SANDBOXES_TLS_ALLOW_NEGATIVE_SERIAL` (поля `env_var` в `sbx settings ls --format json`; действуют на стороне демона, дочерним CLI не читаются).

## Что `sbx` читает (справка, настройки, прогон — без выдумывания)

| Переменная | Назначение | Источник факта |
|---|---|---|
| `USERPROFILE` | Домашний каталог | Прогон: без неё panic `%userprofile% is not defined` во всех командах, включая `settings ls`. |
| `LOCALAPPDATA` | Каталог настроек и кешей | Прогон: без неё `WARN … resolve settings dir: %LocalAppData% is not defined`, `resolve unleash cache path`, `cannot open the settings store`. Файл настроек на диске: `%LOCALAPPDATA%\DockerSandboxes\sandboxes\config\settings.json`. |
| `HOME` | Не используется как домашний каталог | Прогон: один `HOME` без `USERPROFILE` — тот же panic. |
| `HTTP_PROXY`, `HTTPS_PROXY`, `NO_PROXY` | Прокси CLI при пустой настройке `proxy` | `sbx settings ls`, описание `proxy` («empty = automatic: HTTP(S)_PROXY if set…»). |
| `SSH_AUTH_SOCK` | Сокет SSH-агента при пустой настройке | `sbx settings ls`, описание `ssh.agentSocketPath`. |
| `SBX_NO_TELEMETRY=1` | Отключает телеметрию | `sbx settings ls`, описание `telemetry.disabled` («SBX_NO_TELEMETRY=1 also disables telemetry») + наблюдаемо в прогоне (см. ниже). |
| `DOCKER_SANDBOXES_PROXY/NO_PROXY/ALLOW_EXPERIMENTAL_FEATURES/TLS_ALLOW_NEGATIVE_SERIAL` | Сопоставлены с настройками `proxy.sandbox`, `no_proxy.sandbox`, `platform.allowExperimentalFeatures`, `tls.allowNegativeSerial` | `sbx settings ls --format json` (поля `env_var`). В окружении дочернего CLI не действуют (прогон: `settings ls` не изменился). |
| Журнал | Ротация `daemon.log` (`daemon.log.maxSizeMB` и др.); файл демона `%LOCALAPPDATA%\DockerSandboxes\sandboxes\state\sandboxd\daemon.log` | `sbx settings ls`; каталог на диске. От окружения дочернего CLI не зависит. |

В справках (`sbx --help`, `sbx settings --help`) и настройках **нет** переменных окружения для пути настроек, домашнего каталога или журнала сверх перечисленного: путь задаётся через `USERPROFILE`/`LOCALAPPDATA`, других `SBX_*` переменных CLI не имеет.

## Кодировка вывода в канал

**UTF-8**, не локальная кодировка. Доказательства по байтам:

- stderr ошибки `sbx привет` (неизвестная команда) содержит слово «привет» ровно 12 байтами UTF-8 (`d0 bf d1 80 d0 b8 d0 b2 d0 b5 d1 82`; в cp1251 было бы 6 байт);
- справка `sbx --help` содержит em-dash `e2 80 94`;
- вывод `ls` содержит символы «○» статуса (по 3 байта UTF-8).

Все три файла декодируются строго как UTF-8 без замен.

## SBX_NO_TELEMETRY и NO_COLOR

- **`SBX_NO_TELEMETRY=1` — действие наблюдаемо.** В окружении без `LOCALAPPDATA` обычный запуск печатает в stderr `WARN: analytics: cannot resolve local settings; telemetry disabled`, а с `SBX_NO_TELEMETRY=1` этой строки нет (движок аналитики не инициализируется вовсе). Действует строго значение `1`: с `0` и `yes` строка остаётся. Отдельного отладочного журнала телеметрии нет: `-D` в stderr ничего не пишет.
- **`NO_COLOR=1` — ненаблюдаемо.** В канал ANSI-последовательностей нет ни с `NO_COLOR=1`, ни без (выводы `ls` и `template ls` байт-в-байт идентичны): CLI не окрашивает вывод при перенаправлении. Действие переменной в прогонах не подтверждено.

## Прочее

- Значения ключей и секретов в выводах проверяемых команд не появляются: `settings ls` печатает типы, источники и маски; `version`/`ls`/`template ls` секретов не содержат (выводы просмотрены).
- Личные данные в этом документе заменены (`C:\Users\User`); сырой вывод с реальными путями остался в `out/` и в репозиторий не входит.
- Соседние песочницы `dotnet10` и `sbx-kit-builder` не изменялись (команды только читающие).
