# CH-16 и CH-08 — проверки на настоящем `sbx`

Дата: 15.12.2026. Машина: Windows 11 (10.0.26300 x64), `sbx` v0.56.0
(2b95432640d336c41dba1c8fe465a6d10d05468d, сборка 48145090917.1), Docker Desktop
29.9.3 (по условиям по умолчанию `docs/check-log.md`), Python 3.12 через `uv`.
Демон `sandboxd` запущен 15.12.2026 в 22:15 (+07:00) вместе с перезапуском
Docker Desktop — это ближайшее к «первому запуску после перезагрузки хоста»
условие, которое можно получить без перезагрузки хоста.

Сценарии: `run_env.py` (пункты 4, 5, 8 и сбор доказательств к пункту 9) и
`run_server.py` (пункт 6 / CH-08), запуск из корня рабочего дерева:
`uv run --project core python -u tools/checks/ch16_env/<скрипт>.py`.
Дополнение 16.12.2026 — `policy_log_restart.py` (пункт 7) и `daemon_restart.py`
(перезапуск демона и сброс политики), запуск тем же способом, но без
проектного окружения: `uv run --no-project --python 3.12 python -u tools/checks/ch16_env/<скрипт>.py`.
Полные журналы и сводки — во временном каталоге `%TEMP%/sbxlab-ch16/`
(в репозиторий не входят, личные пути заменены на `C:\Users\User`).
Значения ключей и токенов не печатались и не записывались.

Замечание о ходе работы: в 22:50:07 у демона истёк токен Docker — команды
`sbx ls`, `sbx create`, `sbx policy log`, `sbx kit builder status` стали
отвечать `error: not signed in to Docker` (журнал демона:
`token has expired: not signed in to Docker`). Пользователь выполнил
`sbx login`; с 23:12 доступ восстановлен, все пробы ниже выполнены после этого
на том же свежем демоне. `sbx login` и перезапуск демона скриптами не
выполнялись.

## Сводка по пунктам раздела 7.7

| Пункт | Итог | Где закрыто / кому приписан |
|---|---|---|
| 1. JSON входящего разрешения | не выполнялся | версия 0.2, пакет 3.2 — нужен живой запрос на входящее разрешение |
| 2. Поведение на 0.53–0.55 | не выполнялся | проверка CH-10, пакет 2.8 |
| 3. Удаление ключа в псевдотерминале | закрыт ранее | CH-03: `tools/checks/ch03_pty/s3_secret_rm.py`, `pty_util.py`, `tools/checks/ch03_pty/RESULTS.md` |
| 4. Разбор текста `sbx kit builder status` | закрыт | `parse_kit_builder_status`; живая сверка — `run_env.py` |
| 5. Переменная создания после перезапуска | закрыт | `run_env.py` — переменная видна в `sbx run --name` |
| 6 / CH-08. Время ответа сервера агента после кика с `NO_PROXY` | закрыт | `run_server.py` — три запуска, ответы 0,55–0,78 с, шума нет |
| 7. `policy log` после перезапуска демона | закрыт 16.12.2026 | `policy_log_restart.py` — журнал не переживает перезапуск демона; раздел «Пункт 7» ниже |
| 8. `SSL_CERT_FILE` и `REQUESTS_CA_BUNDLE` в песочнице | закрыт | `run_env.py` — обе заданы, как и `NODE_EXTRA_CA_CERTS` |
| 9. Настройка ЦС для демона и прокси в `sbx` | закрыт | ответ «нет»; источники ниже |
| 10–12. Взаимная TLS, доверие Java, свой клиент за прокси с подменой TLS | не выполнялись | пакет 2.7 вместе с CH-14 и CH-15 — нужен стенд с корпоративным ЦС |

## Пункт 3 — материалы на месте

Проверено наличие файлов `tools/checks/ch03_pty/s3_secret_rm.py`,
`tools/checks/ch03_pty/pty_util.py`, `tools/checks/ch03_pty/RESULTS.md`
(сценарий 3: `sbx secret rm` в ConPTY, меню выбора по номеру, подтверждение `y`,
код 0, список пуст). Повтор не запускался — пункт закрыт проверкой CH-03
(запись CH-03 в `docs/check-log.md`).

## Пункт 4 — разбор `sbx kit builder status`

Материалы: функция `parse_kit_builder_status` в
`core/sbx_studio/sbx/parsers.py`, её тесты в
`core/tests/unit/sbx/test_parsers.py`, вызов через
`SbxClient.kit_builder_status()` в `core/sbx_studio/sbx/client.py`.

Живой вывод `sbx kit builder status` 15.12.2026:

```text
  Builder:       sbx-kit-builder (stopped)
  Created:       2d ago
  Build cache:   engine store volume; `sbx kit builder rm` reclaims it
  Builder kit:   docker.io/docker/sbx-kit-builder:1
  Kit registry:  127.0.0.1:5411 — reachable
```

`SbxClient.kit_builder_status()` вернул:

- `builder_name = sbx-kit-builder`
- `state = stopped`
- `created_age = 2d ago`
- ``build_cache = engine store volume; `sbx kit builder rm` reclaims it``
- `builder_kit = docker.io/docker/sbx-kit-builder:1`
- `kit_registry = 127.0.0.1:5411 — reachable`
- `registry_reachable = true`

Независимый разбор тех же строк в `run_env.py` совпал по всем полям. Пункт
закрыт.

## Пункт 5 — переменная, заданная при создании, в сеансе `sbx run --name`

Шаблон из `sbx template ls --format json`: наименьший подходящий локальный
(без `synth` и образов меньше 10 МБ) —
`docker.io/library/sandbox-kit-assembled:3e09f411a663a519` (165,9 МБ,
`sha256:4ec245bd…`).

1. Создание:
   `sbx create --name sbxstudio-probe-ch16-env --template docker.io/library/sandbox-kit-assembled:3e09f411a663a519 --pull never -e CH16_VAR=ch16-value shell`
   — код 0, 7,06 с (первый прогон после восстановления доступа — 19,53 с);
   `sbx` вывел `info: "shell" now ships as a kit; resolving docker.io/sbx/shell:latest`,
   песочница сразу в статусе `running`.
2. `sbx exec sbxstudio-probe-ch16-env -- printenv CH16_VAR` — код 0, stdout
   `ch16-value`, 0,16 с.
3. `sbx stop sbxstudio-probe-ch16-env` — код 0, 0,42 с
   (`Stopped sandbox sbxstudio-probe-ch16-env`).
4. `sbx run --name sbxstudio-probe-ch16-env` в псевдотерминале (pywinpty 3.1.2,
   ConPTY, 40×120): приглашение `bash-5.2$` получено через 1,50–1,56 с.
   Что печатает `sbx run` при старте:

   ```text
       ✓ sandbox sbxstudio-probe-ch16-env — started
       ○ shell — starting in sandbox sbxstudio-probe-ch16-env…
           workspace none · no workspace bind mount

   bash-5.2$
   ```

   На запрос `printenv CH16_VAR` выведено `ch16-value` (найдено). Команда
   `exit` завершила сеанс за 0,02 с, код возврата 0.
   **Итог: переменная сохраняется для сеанса `sbx run --name` после
   остановки и повторного запуска песочницы.** Старт после остановки до
   приглашения — 1,50–1,56 с.

## Пункт 6 / CH-08 — кик сервера агента с `NO_PROXY`, три запуска

Шаблон с `flavor: opencode` из локального реестра, наименьший:
`127.0.0.1:8083/dotnet10-kit:1.0.0` (1332,9 МБ,
`sha256:70eb4d61…`); кандидат побольше — `127.0.0.1:8083/dotnet10:1.0.0`
(1395,8 МБ). В общем списке есть также
`docker.io/library/corp-opencode-serve:v1` (1263,3 МБ, flavor `opencode`), но
он не из локального реестра стенда; выбран шаблон стенда по примеру задания.
Агент — `shell`. Для каждого запуска — новая песочница
`sbxstudio-probe-ch16-srv`; команда создания 4,70–5,30 с, публикация порта
`sbx port publish sbxstudio-probe-ch16-srv 4096:4096` — 0,14–0,16 с
(`Published 127.0.0.1:4096 -> 4096/tcp4`, `port ls` подтверждает).

Кик через настоящий `ProcessRunner` (таймаут 60 с):
`sbx exec -e NO_PROXY=localhost,127.0.0.1,::1,gateway.docker.internal,0.0.0.0 -e no_proxy=… sbxstudio-probe-ch16-srv -- bash -lc "echo kicked"`.
Опрос `http://127.0.0.1:4096/` через `http.client` (без системного прокси) с
интервалом 0,25 с, предел 180 с от старта кика.

| Запуск | До создания, с | Публикация порта, с | Кик: exit / длительность | До ответа 200 от старта кика, с | Запрос `/config` | Новых записей policy log | Новых с `0.0.0.0` |
|---|---|---|---|---|---|---|---|
| R1 | 5,11 | 0,14 | 0 / 750 мс | 0,78 | 200 | 0 | 0 |
| R2 | 4,70 | 0,14 | 0 / 594 мс | 0,55 | 200 | 0 | 0 |
| R3 | 5,30 | 0,16 | 0 / 609 мс | 0,55 | 200 | 0 | 0 |

- Кик возвращался штатно (`stdout=kicked`, `stderr` пуст), отменять дерево
  не понадобилось. Первые попытки опроса до появления сервера получали
  `ConnectionResetError`/`ConnectionAbortedError` (порт опубликован, сервер
  ещё не поднят); затем код 200.
- Контроль «холодности» (отдельная песочница из того же шаблона): сразу после
  `create` + `port publish`, до любого `bash`, `ps aux` показывает только
  `sleep infinity` и `/usr/local/bin/clipboard-bridge`, опрос 127.0.0.1:4096
  за 2 с даёт только сбросы соединения; сервер запускается хуком
  `/etc/sandbox-persistent.sh` при первом `bash -lc` (`opencode service start`,
  в `ps` появляется `/usr/local/bin/opencode serve --service`).
- Снимки `sbx policy log --json --limit 100` до и после кика: в обоих случаях
  `allowed=[]`, `blocked=[]`; новых строк 0, новых обращений 0, записей с
  `0.0.0.0:4096`/`0.0.0.0` нет. **Итог CH-08: работает** — во всех трёх
  запусках сервер ответил 200 и API `/config` ответил 200, новых отсечённых
  записей нет.

## Пункт 8 — переменные доверия в песочнице из шаблона

В песочнице из шага 5 (до остановки), `sbx exec sbxstudio-probe-ch16-env -- env`
— код 0, переменных 31:

| Переменная | Значение |
|---|---|
| `SSL_CERT_FILE` | `/etc/ssl/certs/ca-certificates.crt` |
| `REQUESTS_CA_BUNDLE` | `/etc/ssl/certs/ca-certificates.crt` |
| `NODE_EXTRA_CA_CERTS` | `/etc/ssl/certs/ca-certificates.crt` |
| `PROXY_CA_CERT_B64` | задана: base64-сертификат прокси, 1844 символа |
| `JAVA_TOOL_OPTIONS` | `-Dhttp.proxyHost=gateway.docker.internal -Dhttp.proxyPort=3128 -Dhttps.proxyHost=gateway.docker.internal -Dhttps.proxyPort=3128 -Dhttp.nonProxyHosts=localhost\|127.*\|[::1]\|gateway.docker.internal` |
| `SSL_CERT_DIR`, `CURL_CA_BUNDLE`, `GIT_SSL_CAINFO` | не заданы |
| `HTTP_PROXY`, `HTTPS_PROXY` | `http://gateway.docker.internal:3128` |
| `NO_PROXY`, `no_proxy` | `localhost,127.0.0.1,::1,gateway.docker.internal` (без `0.0.0.0`) |
| `BASH_ENV` | в выводе `env` не задана |

**Ответ: `SSL_CERT_FILE` и `REQUESTS_CA_BUNDLE` предзаданы** (оба указывают на
системный пакет `/etc/ssl/certs/ca-certificates.crt`, как и
`NODE_EXTRA_CA_CERTS`). Значения переменных, похожих на ключи/токены, не
записывались — только имена; в выводе `env` таких переменных не было.

## Пункт 9 — есть ли в настройках `sbx` способ добавить ЦС для демона и прокси

**Ответ: нет.** Просмотренные источники:

- `sbx settings ls --json` — 62 ключа. TLS-связанные: только
  `tls.allowNegativeSerial` (`env_var=DOCKER_SANDBOXES_TLS_ALLOW_NEGATIVE_SERIAL`,
  «Accept server certificates with a negative serial number (needed by some
  TLS-inspecting proxies)») и `tls.postQuantumKeyExchange`. Есть ключи прокси и
  исключений: `proxy`, `proxy.daemon`, `proxy.sandbox`, `no_proxy`,
  `no_proxy.daemon`, `no_proxy.sandbox`, `proxy.integratedAuth`,
  `proxy.sshDirect`; ключа добавления ЦС / доверенного сертификата /
  хранилища доверия нет. `platform.images.registryMirror` задаёт зеркало
  реестра («provided the sandbox trusts its certificate»), а не импорт ЦС.
  В списке выходных переменных `settings ls` также нет переменной ЦС;
  действующие `DOCKER_SANDBOXES_PROXY/NO_PROXY/TLS_ALLOW_NEGATIVE_SERIAL`
  к доверию ЦС не относятся, остальные `DOCKER_SANDBOXES_*` с v0.55
  игнорируются (перечень retired на странице settings).
- `sbx settings --help` — только `get`, `ls`, `set`, `unset`; упоминаний
  cert/TLS/CA нет. `sbx daemon --help` — `log-level`, `logs`, `restart`,
  `start`, `status`, `stop`; параметров сертификатов/ЦС нет.
- Документация Docker (только чтение страниц):
  - `https://docs.docker.com/ai/sandboxes/configuration/settings/` — про
    `tls.allowNegativeSerial` прямо сказано: «It relaxes certificate validation
    to accept those serial numbers. It doesn't make an untrusted certificate
    authority trusted or resolve other certificate errors. For an untrusted
    internal CA, see certificate troubleshooting.» Настройки доверия ЦС нет.
  - `https://docs.docker.com/ai/sandboxes/configuration/upstream-proxy/` —
    описаны `proxy`, `no_proxy`, `proxy.integratedAuth`; про сертификаты —
    только ссылка на troubleshooting «installing an internal root CA when your
    proxy inspects HTTPS traffic».
  - `https://docs.docker.com/ai/sandboxes/troubleshooting/` — при ошибках
    сертификатов предлагается установить корневой ЦС организации **внутри
    песочницы** (mixin-кит с `.crt` + `update-ca-certificates`, либо `sbx cp` →
    `sudo install … /usr/local/share/ca-certificates/…` → `sudo update-ca-certificates`);
    «Don't override the sandbox's TLS trust variables (such as `SSL_CERT_FILE`)
    to point at only your internal CA». Способа задать ЦС для демона или
    прокси `sbx` на хосте нет.
  - `https://docs.docker.com/ai/sandboxes/configuration/environment-files/` —
    предзаданных переменных сертификатов/ЦС не описано.
  - `https://docs.docker.com/ai/sandboxes/architecture/` и
    `https://docs.docker.com/ai/sandboxes/security/` — TLS/ЦС/доверия не
    описывают.

Для трафика, проверяемого на хосте (демон и прокси), остаётся доверие на
уровне ОС (как записано в 7.5 п. 47); для песочницы — установка ЦС в её
системное хранилище через `update-ca-certificates`.

## Пункт 7 — `policy log` после перезапуска демона (16.12.2026)

Доначально пункт оставляли открытым: перезапуск демона мешал другим работам.
16.12.2026, по разрешению пользователя работать с `sbx`, прогон выполнен двумя
сценариями из корня рабочего дерева (только стандартная библиотека, без
проектного окружения):

```text
uv run --no-project --python 3.12 python -u tools/checks/ch16_env/policy_log_restart.py dotnet10
uv run --no-project --python 3.12 python -u tools/checks/ch16_env/daemon_restart.py
```

**Журнал не переживает перезапуск демона.** `policy_log_restart.py`:

| Снимок | `allowed` | `blocked` |
|---|---|---|
| A. до | 0 | 0 |
| после обращения | 0 | 1 — `sandbox_id dotnet10`, `host example.com:443`, `count 1`, `No matching allow rule (default deny)` |
| B. до перезапуска | 0 | 1 |
| C. после `sbx daemon restart` | 0 | 0 |

- Обращение: `sbx exec dotnet10 -- curl -sS -m 10 -o /dev/null -w http=%{http_code} https://example.com`
  — код выхода 0 за 1,45–1,52 с, внутри песочницы ответ **403**; `sbx exec`
  печатает `✓ sandbox dotnet10 — started` (остановленная песочница
  запускается). Другие способы (`wget`, `python3`) не понадобились.
- `sbx daemon restart` — 2,22–2,25 с; сразу после него `policy log` пуст.
  Журнал живёт в памяти демона: записи отсечённых обращений теряются при
  любом перезапуске демона (в том числе при `policy reset`, который его
  останавливает).
- В записи `sandbox_id` — имя песочницы, не идентификатор.

**Перезапуск демона и сброс политики** (`daemon_restart.py`; два проба, числа
совпали):

| Действие | Время | Результат |
|---|---|---|
| `sbx policy reset --force` | 1,91–2,22 с | `Reset policies`, `Stopped daemon`, предупреждение `the global network policy is not initialized`; локальные правила удалены (в первом пробе 40 → 4), переопределение `telemetry.disabled` (source `override`, значение `true`) сохранено |
| `sbx version --json` сразу после сброса | 0,14–0,16 с | `server.state = running` — следующая команда сама поднимает демона |
| `sbx policy init deny-all` сразу после сброса, без ожидания | 0,14 с | код 0, `Initialized global network policy deny-all` |
| `sbx daemon restart` | 1,92–3,55 с | `Stopped daemon`, `✓ daemon — started (PID …)`; сразу после — `server.state = running` |

- Запущенные песочницы останавливаются: в первом пробе `sbx-kit-builder` была
  `running`, после сброса — `stopped`.
- Вывод для приложения: ожидание демона после сброса политики в операции
  `policy.apply` — страховка на случай медленного подъёма, а не необходимость;
  обещание «10–20 с» в текстах интерфейса не подтвердилось и убрано.

Очистка: `dotnet10` остановлена (`sbx stop`, код 0); `sbx ls` —
`dotnet10`/stopped, `sbx-kit-builder`/stopped; политика возвращена в
`deny-all` (`diagnose`: `initialized (deny-all)`), 4 правила глобальной
политики. Отличие от базы 15.12: 36 локальных правил песочниц, выданных
пробами 15–16.12, удалены сбросом.

## Пункты 1, 2, 10–12 — кто и почему

- **Пункт 1** (формат JSON входящего разрешения) — версия 0.2, пакет 3.2:
  нужен живой запрос на входящее разрешение.
- **Пункт 2** (поведение на версиях 0.53–0.55) — проверка CH-10 в пакете 2.8.
- **Пункт 7** (`policy log` после перезапуска демона) — закрыт 16.12.2026,
  результат и числа — в разделе «Пункт 7» выше.
- **Пункты 10–12** (взаимная TLS с сертификатом клиента через прокси,
  доверие Java системному хранилищу после `update-ca-certificates`, поведение
  собственного клиента за прокси с подменой TLS) — пакет 2.7 вместе с
  проверками CH-14 и CH-15; нужен стенд с корпоративным центром.

## Побочные эффекты и очистка

- Создано и удалено шесть пробных песочниц с префиксом
  `sbxstudio-probe-ch16` (`-env` — два прогона `run_env.py`, `-srv` — три
  прогона `run_server.py` и одна контрольная песочница); каждая остановлена
  и удалена `sbx stop` + `sbx rm --force` (коды 0).
- Сверка с базой после прогонов: `sbx ls --format json` —
  `dotnet10`/`stopped`, `sbx-kit-builder`/`stopped` (как в базе); пробных
  песочниц нет. `sbx secret ls --json` — пусто, как в базе.
  `sbx policy log --json --limit 100` — `allowed=[]`, `blocked=[]`.
  `sbx policy ls --json` — 40 правил (как в базе; новых/удалённых нет).
- `sbx` сам добавил шаблон
  `docker.io/library/sandbox-kit-assembled:cf556520e4db600a` (digest
  `sha256:70eb4d6151290db8409e666539cb34d5ff7e791107d8175bacef06b2e7a77a2e`,
  flavor `opencode`, 1397,7 МБ — тот же digest, что у
  `127.0.0.1:8083/dotnet10-kit:1.0.0`): появился при создании песочниц из
  этого шаблона в `run_server.py`. Шаблоны не удалялись (удаление шаблонов
  запрещено ограничениями задачи). До проб было 19 ссылок, после — 20.
- Прочие побочные наблюдения: `sbx create` разрешает кит `shell`
  (`docker.io/sbx/shell@sha256:070d866b…`) и оставляет созданную песочницу в
  статусе `running`; после выхода из `sbx run --name` песочница остаётся
  `running` до авто-остановки/ручной остановки (в очистке остановлена).

## Наблюдения для раздела 7.4/7.5 (не править здесь)

1. `sbx run --name` для остановленной песочницы печатает
   `✓ sandbox <имя> — started`, `○ shell — starting in sandbox <имя>…`,
   `workspace none · no workspace bind mount` и даёт приглашение `bash-5.2$`
   (до приглашения 1,5–1,6 с); переменные, заданные при создании через `-e`,
   в сеансе видны.
2. В песочнице из шаблона предзаданы не только `NODE_EXTRA_CA_CERTS`, но и
   `SSL_CERT_FILE`, `REQUESTS_CA_BUNDLE` — все три указывают на
   `/etc/ssl/certs/ca-certificates.crt`; также заданы `PROXY_CA_CERT_B64`
   (base64-сертификат, 1844 символа) и `JAVA_TOOL_OPTIONS` с прокси и
   `nonProxyHosts` без `0.0.0.0`.
3. Хук `/etc/sandbox-persistent.sh` проверяет `curl http://127.0.0.1:4096/` и
   запускает `opencode service start`; при кике с `NO_PROXY`/`no_proxy`,
   включающими `0.0.0.0`, время от старта кика до ответа 200 на хосте —
   0,55–0,78 с (локальный шаблон `127.0.0.1:8083/dotnet10-kit:1.0.0`),
   новых отсечённых записей в `policy log` нет. До запуска сервера
   опубликованный порт даёт `ConnectionResetError`/`ConnectionAbortedError`.
4. Создание песочницы из `127.0.0.1:8083/dotnet10-kit:1.0.0` само добавляет
   в список шаблонов тег `sandbox-kit-assembled:cf556520e4db600a` с тем же
   digest.
5. `sbx kit builder status` в текущей версии печатает
   `Kit registry: 127.0.0.1:5411 — reachable` (порт 5411); разбор
   `parse_kit_builder_status` с этим выводом совпадает.
