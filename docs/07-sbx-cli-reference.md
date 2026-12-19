# 7. Справка: команды Docker Sandboxes CLI и поведение

Материал для реализации: полный перечень команд `sbx`, где каждая представлена в приложении, форматы JSON и подводные камни.

## 7.1 Условия проверки

| Что | Значение |
|---|---|
| Версия | `sbx version v0.56.0` (сборка 48145090917.1) |
| Платформа | Windows 11, установка без прав администратора |
| Дата | 14.12.2026; дополнения по проверкам 15–16.12.2026 отмечены в строках |
| Источники | Справка каждой команды (`sbx … --help`), документация Docker Sandboxes (использование, файлы окружения, киты, возможности китов), живые пробы на временной песочнице `sbxstudio-probe` (создана и удалена трижды) |
| Полнота перечня | Дерево получено обходом справки: 27 групп команд, 109 команд без подкоманд и скрытая команда `update` |

## 7.2 Полный перечень команд и покрытие

Колонка «Версия»: 0.1 — первая версия приложения; 0.2 — следующая; потом — без обязательства; «—» — в приложении не нужно.

| Команда | Что делает в sbx | Где в приложении | Версия |
|---|---|---|---|
| `sbx attach` | Attach to a cloud sandbox, starting it first if it is stopped | Облачные песочницы | потом |
| `sbx cp` | Copy files or directories between a sandbox and the host | Файлы песочницы: выгрузка и загрузка | 0.2 |
| `sbx create` | Create a sandbox for an agent | Сборка образа — операция `image.build`, экран `/images/$imageId/build`; мастер создания песочницы — `/sandboxes/new`, операция `sandbox.create`; запуск профиля — операция `profile.launch` | 0.1 |
| `sbx exec` | Execute a command inside a sandbox | Служебные команды операций: `profile.launch`, `provider.switch`, `cert.install`, `cert.uninstall`, `cert.check`; вкладки «Файлы» (просмотр) и «Журнал» карточки песочницы — `/sandboxes/$name`; сеанс оболочки — вкладка «Терминал» | 0.1 |
| `sbx inspect` | Show details for a sandbox | Карточка песочницы — `/sandboxes/$name` | 0.1 |
| `sbx ls` | List sandboxes | Список песочниц — `/sandboxes`; обзор — `/` | 0.1 |
| `sbx move` | Move a sandbox between local and cloud | Облачные песочницы: перенос | потом |
| `sbx port ls` | List published ports | Вкладка «Порты» карточки песочницы — `/sandboxes/$name` | 0.1 |
| `sbx port publish` | Publish ports | Вкладка «Порты» — `/sandboxes/$name` (публикация на `127.0.0.1`); запуск профиля — операция `profile.launch` | 0.1 |
| `sbx port unpublish` | Unpublish ports | Вкладка «Порты» — `/sandboxes/$name` | 0.1 |
| `sbx prune` | Remove all stopped sandboxes | Очистка остановленных песочниц | 0.2 |
| `sbx rm` | Remove one or more sandboxes | Удаление — операция `sandbox.remove` (`/sandboxes`, `/sandboxes/$name`) | 0.1 |
| `sbx run` | Run an agent in a sandbox | Запуск профиля — операция `profile.launch`, раздел `/runs`; команда подключения показывается в панели прогресса; сеанс агента — вкладка «Терминал» карточки, режим профиля «Терминал с агентом» и клиент `terminal` | 0.1 |
| `sbx stop` | Stop one or more sandboxes without removing them | Остановка — операция `sandbox.stop` (`/sandboxes`, `/runs`) | 0.1 |
| `sbx ttl` | Show or extend a cloud sandbox's TTL | Облачные песочницы: время жизни | потом |
| `sbx daemon log-level set` | Set a category's log level (target: proxy, general, or all) | Уровень журнала демона: прокси, общий | 0.2 |
| `sbx daemon logs` | Show the sandboxd daemon log | Журнал демона — `/diagnostics/logs` | 0.1 |
| `sbx daemon restart` | Restart the sandboxd daemon | Управление демоном — операция `system.daemon.restart` | 0.2 |
| `sbx daemon start` | Start the sandboxd daemon | Управление демоном — операция `system.daemon.start` (автозапуск при старте ядра); только с `--detach`, наличие флага — возможность `daemon_detach` (7.6) | 0.2 |
| `sbx daemon status` | Show sandboxd daemon status | «Доктор» — `/diagnostics`; состояние окружения — каркас интерфейса | 0.1 |
| `sbx daemon stop` | Stop the sandboxd daemon | Управление демоном — операция `system.daemon.stop` | 0.2 |
| `sbx df` | Show runtime disk usage | Занятое место | 0.2 |
| `sbx diagnose` | Diagnose common issues with your sbx installation | «Доктор» — `/diagnostics` (отчёт `sbx diagnose`) | 0.1 |
| `sbx mcp add` | Register an MCP server | Регистрация MCP-сервера: адрес или команда | 0.2 |
| `sbx mcp auth rm` | Remove MCP server OAuth credentials | Удаление авторизации OAuth | 0.2 |
| `sbx mcp auth status` | Show MCP server OAuth status | Состояние авторизации OAuth | 0.2 |
| `sbx mcp inspect` | Show MCP server details | Карточка MCP-сервера | 0.2 |
| `sbx mcp load` | Load an already-registered MCP server into a sandbox | Подключение сервера к песочнице | 0.2 |
| `sbx mcp ls` | List MCP servers | Список MCP-серверов | 0.2 |
| `sbx mcp rm` | Remove a registered MCP server | Удаление регистрации MCP-сервера | 0.2 |
| `sbx mcp unload` | Unload an MCP server from a running sandbox | Отключение сервера от песочницы | 0.2 |
| `sbx policy allow network` | Allow network access to specified hosts | Операция `policy.rule` — `/network`, вкладка «Сеть» карточки `/sandboxes/$name` | 0.1 |
| `sbx policy approval inspect` | Show a pending approval | Карточка входящего разрешения | 0.2 |
| `sbx policy approval ls` | List pending approvals | Очередь входящих разрешений | 0.2 |
| `sbx policy approval respond` | Respond to a pending approval | Ответ на входящее разрешение | 0.2 |
| `sbx policy check http` | Check HTTP access to a URL | «Что если»: адрес | 0.2 |
| `sbx policy check network` | Check network access to a host | «Что если»: хост | 0.2 |
| `sbx policy deny network` | Deny network access to specified hosts | Операция `policy.rule` (запрещающее правило) — `/network`, `/sandboxes/$name` | 0.1 |
| `sbx policy init` | Initialize the global network policy | Мастер первого запуска — `/onboarding`, операция `policy.apply`; глобальная политика — `/network` | 0.1 |
| `sbx policy inspect` | Show policy or rule details | Подробности правила | 0.2 |
| `sbx policy log` | Show sandbox policy logs | Журнал отсечённых обращений — `/network` | 0.1 |
| `sbx policy ls` | List sandbox policies | Правила сети — `/network`, `/sandboxes/$name` | 0.1 |
| `sbx policy profile ls` | List policy profiles | Профили управления: просмотр | 0.2 |
| `sbx policy refresh` | Force an immediate policy refresh | Применить правила немедленно | 0.2 |
| `sbx policy reset` | Reset policies to defaults | Операция `policy.apply` — `/onboarding`, `/network` | 0.1 |
| `sbx policy rm network` | Remove a network rule | Операция `policy.rule.remove` — `/network`, `/sandboxes/$name` | 0.1 |
| `sbx reset` | Reset all sandboxes and clean up state | Операция `system.reset` — `/diagnostics` (блок «Обслуживание»), третий класс опасности (10.52) | 0.2 |
| `sbx secret import` | Import secrets detected in host environment variables | Импорт ключей из переменных окружения хоста | 0.2 |
| `sbx secret ls` | List stored secrets | Список ключей — `/environment/keys`; наличие ключа провайдера — `/environment/providers` | 0.1 |
| `sbx secret rm` | Remove a secret | Операция `secret.remove` — `/environment/keys` | 0.1 |
| `sbx secret set` | Create or update a secret | Сервисные ключи; ключи реестров для хранилищ образов | 0.2 |
| `sbx secret set-custom` | (Experimental) Create or update a custom secret | Операция `secret.set` — `/environment/keys` | 0.1 |
| `sbx settings get` | Get the value of a setting | Настройки sbx — `/settings/sbx` (подтверждение операций `settings.apply`/`settings.unset`) | 0.2 |
| `sbx settings ls` | List settings | Настройки sbx — `/settings/sbx`; строка `telemetry` «Доктора» | 0.2 |
| `sbx settings set` | Set a setting override | Мастер первого запуска (телеметрия sbx) — `/onboarding` и настройки sbx — `/settings/sbx`, операция `settings.apply` | 0.1 |
| `sbx settings unset` | Remove a setting override | Настройки sbx — `/settings/sbx`, операция `settings.unset` | 0.2 |
| `sbx template inspect` | Show template details | Только для облака; для локальных шаблонов не применима | — |
| `sbx template load` | Load an image from a tar file into the sandbox runtime | Импорт тара — операция `template.load`, `/distribution/tars` | 0.1 |
| `sbx template ls` | List template images | Шаблоны sbx — `/distribution/tars`; состояние шаблона образа — `/images` | 0.1 |
| `sbx template prune` | Remove unused template images | Очистка неиспользуемых шаблонов | 0.2 |
| `sbx template rm` | Remove a template image | Операция `template.remove` — `/distribution/tars` | 0.1 |
| `sbx template save` | Save a snapshot of the sandbox as a template | Экспорт тара — операция `image.export`, `/distribution/tars` | 0.1 |
| `sbx tui` | Open the interactive TUI dashboard | Не открывается из приложения (D-26) | — |
| `sbx volume create` | Create a new persistent volume | Создание тома: нужна поддержка в образе | потом |
| `sbx volume inspect` | Show volume details | Карточка тома | 0.2 |
| `sbx volume ls` | List persistent volumes | Тома | 0.2 |
| `sbx volume rm` | Remove persistent volumes | Удаление тома | 0.2 |
| `sbx env create` | Create a sandbox environment from sbxenv.yaml | Файлы окружения sbxenv.yaml: экспорт профиля | 0.2 |
| `sbx env exec` | Execute a command inside a sandbox environment | Файлы окружения sbxenv.yaml: экспорт профиля | 0.2 |
| `sbx env plan` | Show what an environment would change outside the sandbox | Файлы окружения sbxenv.yaml: экспорт профиля | 0.2 |
| `sbx env rm` | Remove a sandbox environment and its scoped resources | Файлы окружения sbxenv.yaml: экспорт профиля | 0.2 |
| `sbx env run` | Create (if needed) and attach to a sandbox environment | Файлы окружения sbxenv.yaml: экспорт профиля | 0.2 |
| `sbx kit add` | Add a mixin to a sandbox (deprecated) | Устаревшая команда, помечена устаревшей в самом sbx | — |
| `sbx kit builder history export` | Export a kit build record into a bundle | История сборок китов: экспорт записи — не вызывается, источник записей — `docker buildx history` (D-26) | — |
| `sbx kit builder history inspect` | Show a kit build record | История сборок китов: запись — не вызывается, источник записей — `docker buildx history` (D-26) | — |
| `sbx kit builder history logs` | Show a kit build's logs | История сборок китов: журнал — не вызывается, источник записей — `docker buildx history` (D-26) | — |
| `sbx kit builder history ls` | List kit build records | История сборок китов: список — не вызывается, источник записей — `docker buildx history` (D-26) | — |
| `sbx kit builder history rm` | Remove kit build records | История сборок китов: удаление записи — не вызывается, источник записей — `docker buildx history` (D-26) | — |
| `sbx kit builder history trace` | Show the execution trace of a kit build | История сборок китов: трассировка — не вызывается, источник записей — `docker buildx history` (D-26) | — |
| `sbx kit builder rm` | Remove the kit builder sandbox and its build cache | Удаление сборщика и его кеша | 0.2 |
| `sbx kit builder status` | Show the kit builder sandbox and build-cache state | «Доктор» — `/diagnostics`; экран сборки — `/images/$imageId/build` | 0.1 |
| `sbx kit inspect` | Show kit artifact details | Содержимое кита — предпросмотр рендера (операция `image.render`) в редакторе образа, `/images`; команда для китов v3 непригодна (7.4) | — |
| `sbx kit pack` | Package a directory as a kit artifact | Упаковка кита в zip (киты v1 и v2) | 0.2 |
| `sbx kit provenance` | Show the SLSA provenance attached to a kit | Провенанс кита | потом |
| `sbx kit pull` | Pull a kit artifact from an OCI registry | Загрузка кита из реестра (киты v1 и v2) | 0.2 |
| `sbx kit push` | Push a kit artifact to an OCI registry | Публикация кита в реестр (киты v1 и v2; для v3 — проверка CH-25) | 0.2 |
| `sbx kit sign` | Sign a kit artifact | Подпись кита | потом |
| `sbx kit validate` | Validate a kit artifact | Предпроверка перед сборкой — `/images/$imageId/build` (перед операцией `image.build`) | 0.1 |
| `sbx kit verify` | Verify a kit artifact's signature | Проверка подписи кита | потом |
| `sbx setup ssh remove` | Remove SSH config and desktop targets; keep sandboxes | Отмена настройки SSH | 0.2 |
| `sbx skills add` | Add skills from a Git repository | Добавление навыков из репозитория | 0.2 |
| `sbx skills import` | Import skills from supported agent directories | Импорт навыков агентов | 0.2 |
| `sbx skills ls` | List installed skills | Навыки агентов | 0.2 |
| `sbx skills rm` | Remove installed skills | Удаление навыка | 0.2 |
| `sbx skills update` | Update skills added from repositories | Обновление навыков | 0.2 |
| `sbx completion bash` | Generate the autocompletion script for bash | Автодополнение оболочки; в приложении не нужно | — |
| `sbx completion fish` | Generate the autocompletion script for fish | Автодополнение оболочки; в приложении не нужно | — |
| `sbx completion powershell` | Generate the autocompletion script for powershell | Автодополнение оболочки; в приложении не нужно | — |
| `sbx completion zsh` | Generate the autocompletion script for zsh | Автодополнение оболочки; в приложении не нужно | — |
| `sbx login` | Sign in to Docker | Вход в Docker — `/login`, операция `system.login` | 0.1 |
| `sbx logout` | Stop running local sandboxes and sign out of Docker | Операция `system.logout` — `/diagnostics` (блок «Обслуживание», 10.52) | 0.2 |
| `sbx version` | Show Docker Sandboxes version information | «Доктор» — `/diagnostics`; выявление возможностей при старте ядра (10.25) | 0.1 |
| `sbx update` | Установить обновление sbx, скачанное демоном | Операция `system.update` — `/diagnostics` (блок «Обслуживание», 10.52) | 0.2 |
| `sbx schedule create` | Create a schedule that runs a kit on a cron cadence | Облачные песочницы: расписания | потом |
| `sbx schedule inspect` | Show schedule details | Облачные песочницы: расписания | потом |
| `sbx schedule ls` | List schedules | Облачные песочницы: расписания | потом |
| `sbx schedule rm` | Remove a schedule | Облачные песочницы: расписания | потом |
| `sbx schedule run` | Start a run of a schedule now | Облачные песочницы: расписания | потом |
| `sbx schedule runs` | List the runs of a schedule | Облачные песочницы: расписания | потом |
| `sbx schedule update` | Update a schedule's settings or what it runs | Облачные песочницы: расписания | потом |

Итого 110 команд: 0.1 — 32, 0.2 — 57, потом — 14, — — 7. К версии 0.2 каждая команда, полезная для локальных песочниц, получает экран или действие.

Для строк 0.1 колонка «Где в приложении» называет маршрут интерфейса или операцию ядра; что они объявлены в коде, сверяет `tools/check_command_coverage.py` (задание `docs` конвейера). 16.12.2026: `sbx kit inspect` перенесён из 0.1 — на китах v3 команда не работает (7.4), содержимое кита показывает предпросмотр рендера.

## 7.3 Форматы JSON (проверено)

**`sbx ls --format json`** — массив: `name`, `id`, `agent`, `status` (`running`, `stopped`), `last_used_at`, `mounts[]` (строки вида `хост:путь-в-песочнице`, с суффиксом `:ro` для чтения), `workspaces[]`, `created_at`, `detached`; при заданных ресурсах — `cpus`, `memory`, `memory_mib`.

**`sbx inspect ИМЯ --format json`** — `id`, `created_at`, `name`, `agent`, `kits[]`, `state`, `created_version`, `uptime` (у запущенной), `image`, `image_digest`, `cpus`, `memory`, `workspace`, `additional_workspaces[]` (`dir`, `target`, `read_only`), `network`, `network_policy{scope}`, `proxy`, `detached`, `mcp_gateway`, `mcp_mode`, `mcp_servers[]`, `runtime_mounts[]`, `sessions`, `daemon_version`, `daemon_uptime`, `host_mounts[]` (`container_target`, `host_path`, `read_only`), `working_dir`, `effective_working_dir`.

**`sbx policy ls --json`** — `{rules[]}`: `id`, `name`, `policy_id`, `scope`, `applies_to`, `resource_type` (`network`, `filesystem:read`, `filesystem:write`), `decision`, `resources[]`, `origin`, `layer`, `status`, `editable`, `sandbox_id` (для правил песочницы), `provenance{created_via: default, added, provisioned, approval}`, `actions[]`.

**`sbx policy check network --json --sandbox ИМЯ ЦЕЛЬ`** — `action`, `allowed`, `context`, `deny_kind` (`implicit` при запрете по умолчанию), `governance{active}`, `reason`, `resource_type`, `resource_value`, `rule` (идентификатор сработавшего правила), `target`, `type`.

**`sbx policy log --json --limit N`** — `{allowed[], blocked[]}`; запись: `sandbox_id`, `host`, `proxy_type`, `rule`, `reason`, `count`, `first_seen`, `last_seen`. Записи агрегированы по хосту.

**`sbx secret ls [--sandbox ИМЯ] --json`** — `{secrets[], custom_secrets[], shadowed_services[], env_only_count}`; пользовательский ключ: `scope`, `targets[]`, `env`, `placeholder`, маскированное значение, `header_binding`.

**`sbx diagnose --json`** — `{version, checks[], summary{pass, warn, fail, skip}}`; проверка: `id`, `name`, `status`, `message`, `detail`, `hint`.

**`sbx template ls --json`** — массив: `id`, `repository`, `tag`, `digest`, `flavor`, `created_at`, `size`. Служебные образы сборщика (`sandbox-kit-assembled`, `sbx-kit-src`) попадают в тот же список — их нужно отфильтровывать.

**`sbx df --json`** — `{containers[], images[], summaries[]}`; сводка: `type`, `total_count`, `active`, `size`, `reclaimable`; отдельные размеры бывают `null`.

**`sbx port ls ИМЯ --format json`** — массив: `host_ip`, `host_port`, `sandbox_port`, `protocol`, `inactive`.

**`sbx volume ls --format json`** — массив: `name`, `sandbox_name`, `path`, `size`, `mode`, `mounted`, `in_use`.

**`sbx version --json`** — `{client{version, revision, build_id}, server{state, version, revision, build_id, api_version}}`: версии клиента и демона одной командой; состояние демона — до запуска остальных команд.

**`sbx settings ls --json`** — массив записей: `key`, `value`, `source` (`default`, `override`, `env`…), `default`, `type` (`bool`, `int`, `float`, `string`, `json`), `description`; у части записей `requires_restart` и `env_var`. В 0.56.0 полей `type`/`description`/`requires_restart`/`env_var` нет — приложение читает с умолчаниями. **`sbx settings get КЛЮЧ --format json`** — та же запись одной настройки (0.57.0).

**Экспортированный тар шаблона** (`sbx template save --output`) — образ в формате OCI layout: `oci-layout`, `index.json`, `manifest.json`, `blobs/`.

**Сборка кита v3 в OCI-layout тар (`docker buildx build`)** — подтверждено CH-25: `docker buildx build --builder <имя> <каталог кита> -f kit.yaml -t <тег> --output type=oci,dest=<тар>` на сборщике с драйвером `docker-container`. Приложение не передаёт `--push`: собранный образ отправляет собственный клиент OCI Distribution (`registry/oci.py`). **Реестровый выпуск** — песочница создаётся командой `sbx create --name ИМЯ --template <полная ссылка> --pull always shell`: для ссылки реестра приложение передаёт `--pull always`, для локального шаблона — `--pull never`.

**Сборка кита (`sbx create --name ИМЯ <каталог кита>`, текст)** — строки хода: `KITS … building…` в первую секунду; `built (5m27s)` с тегом кита `sbx-kit-src:kit-<хеш>`; при сборке из кеша — `✓ assembled kit image ready (cached)`; последняя строка — `Created sandbox ИМЯ`. Готовый кит попадает в `template ls --format json` двумя записями с одним digest: `docker.io/library/sbx-kit-src` с тегом `kit-<хеш>` и `docker.io/library/sandbox-kit-assembled` с тегом `<хеш>`; тот же digest возвращает `image_digest` в `sbx inspect`. При сборке из кеша новых записей в списке не появляется.

**Сценарий проверок образа (`checks.sh` в корне каталога кита)** — по строке на проверку: `check-result <идентификатор> <pass|fail|skip> <деталь>`; итоговой строки нет, код выхода всегда 0, в том числе при `fail`.

**`sbx template save ПЕСОЧНИЦА ТЕГ`** — текст: `Saved template docker.io/library/<образ>:<тег>`; с `--output ФАЙЛ` дополнительно пишется тар. **`sbx stop ИМЯ`** — `Stopped sandbox ИМЯ`, код выхода 0 и для уже остановленной. **`sbx rm --force ИМЯ`** для отсутствующей — код 1, `error: sandbox 'ИМЯ' not found`. **`sbx policy reset --force`** — `Reset policies`, `Stopped daemon`, предупреждение `the global network policy is not initialized`. **`sbx policy init deny-all`** — `Initialized global network policy deny-all`. **`sbx settings set telemetry.disabled true`** — значение меняется сразу, в выводе предупреждение `this setting takes effect only after a daemon restart` и подсказка `try: sbx daemon restart`.

**Глобальная политика в `sbx diagnose --json`** — проверка `global-network-policy`; сообщение `initialized (<режим>)`, режимы — `allow-all`, `balanced`, `deny-all`; без политики — сообщение о том, что политика не инициализирована.

Не отдают JSON: `sbx kit builder status` (флаг `--format` отсутствует, разбор текста), `sbx template inspect` (без `--cloud` сообщает, что для локальных шаблонов нужна команда `template ls`), `sbx template save`, `sbx template load`, `sbx policy init`, `sbx policy reset`, `sbx settings set` — итог читается по коду выхода и строкам вывода.

## 7.4 Проверенные факты и числа

| Факт | Значение |
|---|---|
| Создание песочницы из шаблона до состояния «работает» | 5,0 с; 7,9 с; 11,1 с (три замера) |
| Ресурсы по умолчанию на машине с 12 потоками и 32 ГБ | 12 CPU, 15,8 ГБ (половина памяти хоста) |
| Одна команда `sbx exec` (обмен) | Около 0,1 с |
| Завершение сеанса `sbx exec` (отмена CLI) | Дерево процессов CLI разбирается за 0,00–0,02 с, сирот нет; команда внутри песочницы продолжает работать: демон пишет `session disconnected, deferring auto-stop` и через 30 с после разрыва последнего сеанса останавливает песочницу (`auto-stopped runtime after last session disconnected`); `sbx exec` над остановленной песочницей запускает её (M-3, 15.12.2026) |
| `sbx create` с агентом `shell` | CLI сам разрешает кит `docker.io/sbx/shell:latest` и добавляет в `template ls` тег того же digest (M-3, 15.12.2026) |
| Нативные дополнительные папки с путём внутри песочницы и `ro` | Работают: `C:/папка:/home/agent/extra`, `C:/папка:/home/agent/ref:ro`; запись в `ro` отклоняется |
| Переменные, заданные при создании, видны в `sbx exec` | Да |
| Разовая переменная команды | Флаги ставятся до имени песочницы: `sbx exec -e К=З ИМЯ -- …` |
| Загрузка шаблона из реестра | `sbx` сам загружает шаблон при создании песочницы: `sbx run --template <полная ссылка>`, `--pull always\|missing\|never`; для приватных реестров нужны ключи `sbx secret set --registry`. Приложение создаёт песочницу реестрового выпуска `sbx create --name ИМЯ --template <ссылка> --pull always shell` и само проверяет доступность и digest (`11-registries.md`, 11.6 R-4). Подробно — `11-registries.md`, раздел 11.2 |
| Публикация китов | `sbx kit push`, `pull`, `pack` — только киты v1 и v2; киты v3 — через Docker Buildx: `docker buildx build --builder <имя> <каталог кита> -f kit.yaml -t <тег> --output type=oci,dest=<тар>` (CH-25), отправка — собственным OCI-клиентом |
| Файл `/etc/sandbox-persistent.sh` | Подключается через `BASH_ENV`: любая оболочка bash через `sbx exec` выполняет хук автостарта |
| Кик сервера без исключения прокси для адреса привязки | Около 120 с ожидания, затем сообщение о занятом порту, хотя сервер работает; поток отсечённых обращений `0.0.0.0:4096` — 9611 за 5 минут |
| Тот же кик с `NO_PROXY` и `no_proxy`, включающими `0.0.0.0` | 5,5 с от старта кика до ответа 200 на хосте; новых отсечённых нет. Повтор 15.12.2026 (CH-08, шаблон `dotnet10-kit:1.0.0`, три новых песочницы): сервер поднимает хук `/etc/sandbox-persistent.sh` при первом `bash -lc`, ответ 200 — через 0,55–0,78 с, новых отсечённых нет |
| `sbx run --name` над остановленной песочницей | Запускает песочницу и агента: приглашение `bash-5.2$` через 1,5–1,6 с; переменные, заданные при создании (`-e`), сохраняются; печатает `✓ sandbox … — started`, `○ shell — starting in sandbox …`, `workspace none` (CH-16) |
| Переменные доверия в песочнице из шаблона | `SSL_CERT_FILE`, `REQUESTS_CA_BUNDLE` и `NODE_EXTRA_CA_CERTS` — все `/etc/ssl/certs/ca-certificates.crt`; `SSL_CERT_DIR`, `CURL_CA_BUNDLE`, `GIT_SSL_CAINFO` не заданы (CH-16) |
| Настройка удостоверяющего центра для демона и прокси | Нет: из 62 настроек `sbx` к TLS относятся только `tls.allowNegativeSerial` и `tls.postQuantumKeyExchange`; для хоста доверие — на уровне ОС (CH-16) |
| Срок входа в Docker | Токен истекает: 15.12.2026 в 22:50 (через двое суток после входа) команды вернули 401 «not signed in to Docker»; помогает повторный `sbx login` (CH-16) |
| Исключения прокси по умолчанию | `localhost,127.0.0.1,::1,gateway.docker.internal` — адреса привязки `0.0.0.0` нет |
| Шаблон из сборки | Несёт конфигурацию сервиса агента с паролем, заданным при сборке |
| Публикация порта | `sbx port publish ИМЯ 14096:4096` работает на 0.56.0; привязка `127.0.0.1` |
| Секрет в области песочницы | `sbx secret set-custom --sandbox …` работает; удаляется вместе с песочницей |
| Удаление ключа по заглушке без терминала | `sbx secret rm --placeholder … -f` возвращает успех, запись остаётся |
| Песочница из шаблона с агентом `shell` | Правил кита нет; журнал политики показывает запрет по умолчанию |
| Переменные окружения песочницы | Заданы `HTTP_PROXY`, `HTTPS_PROXY`, `NO_PROXY` (без `0.0.0.0`), `BASH_ENV`, `NODE_EXTRA_CA_CERTS` на системный пакет сертификатов, `JAVA_TOOL_OPTIONS` с параметрами прокси, `PROXY_CA_CERT_B64`; присутствует заглушка ключа GitHub |
| Проверка правила | `sbx policy check network` для разрешённого возвращает идентификатор правила, для запрещённого — `deny_kind: implicit` и причину |
| Журнал политики | Записи агрегированы по хосту с числом обращений; остаются после остановки песочниц, но не переживают перезапуск демона |
| Журнал политики после перезапуска демона | Не сохраняется: запись об отсечённом обращении (`example.com:443`, «No matching allow rule (default deny)») была до `sbx daemon restart` и исчезла после — журнал живёт в памяти демона. Запрещённое обращение из песочницы получает ответ 403 за 1,5 с; в записи `sandbox_id` — имя песочницы (16.12.2026, пункт 7 справки 7.7, `tools/checks/ch16_env/policy_log_restart.py`) |
| Тар от `sbx template save` и `docker load` | Docker 27.5.1 не принимает тар обратно: `docker load -i` через 63 с даёт «duplicates of file paths not supported», образ не загружен — вариант с `docker push` для шаблонов не работает |
| Пулл шаблона из приватного реестра | `--template 127.0.0.1:8083/…` по HTTP с секретом: тёплый пулл 7,3 с, холодный 1,19 ГБ — 19,9 с (~60 МБ/с); ключ секрета привязан к точному имени хоста |
| Недоступный реестр или 401 при `--pull always` | Молчаливый откат к кешу (4,2–4,8 с), предупреждений в выводе нет; без секрета и без кеша — `error: pull failed`, код выхода 1 |
| Учётные данные реестра | Basic принимается без Bearer-обмена; по HTTP на loopback креды отправляются (несмотря на `secret.allowPlaintextHTTP=none`), по HTTPS с недоверенным сертификатом — нет; демон кеширует креды после `secret rm` до перезапуска демона |
| `--template` и `kit.allowedSources` | Шаблон от настройки не зависит (пулл при дефолтном `["docker.io/","dhi.io/"]`); китовые операции (`kit pull`, `kit inspect`) — зависят: кит из Nexus отклоняется с подсказкой добавить префикс издателя |
| `sbx kit push` и `kit validate` | `kit push` — только киты v1/v2 со `spec.yaml`, требует доверенный HTTPS (HTTP-стенд и самоподписанный сертификат отклоняются); `kit validate` каталога v3 зависает (запускает сборку buildx); образ кита из Buildx, отправленный своим клиентом, годится как шаблон (песочница за 15,5 с) |
| Сборка кита v3 на собственном сборщике (`BUILDX_BUILDER=sbx-studio`) | Холодная — 351,8 с (тег кита готов через 328 с, `built (5m27s)`); повторная того же кита — 6,7 с из кеша, тег тот же, новых записей в `template ls` нет. Создание сборщика в первый раз — 3,64 с, при поднятом — 0,19 с (CH-17 повторно, 16.12.2026) |
| Сценарий проверок в сборочной песочнице | Файлов кита в песочнице нет; текст `checks.sh` подаётся на вход `sbx exec ИМЯ -- env -u BASH_ENV bash -s` — 1,4–1,9 с, 11 строк. `bash -c "<текст>"` работает, но первый вызов занимает 121 с (хук `BASH_ENV` стартует сервер агента); `sh` — это dash, синтаксическая ошибка на функции `check-result()` (CH-17 повторно) |
| Шаблон из сборочной песочницы | `sbx stop` — 0,41 с; `sbx template save … <образ>:<версия>` — 2,77 с, тар OCI layout 1 997 297 664 байта; `sbx template load <тар>` — 4,5–4,7 с; песочница из шаблона (`--pull never`, агент `shell`) — 4,30 с; содержимое то же: версии инструментов, хук автостарта, конфигурация агента (CH-17 повторно) |
| Песочница напрямую из образа кита | `sbx create --name ИМЯ --template docker.io/library/sbx-kit-src:kit-<хеш> --pull never shell` — 4,31 с (CH-17 повторно) |
| Отмена сборки и загрузки тара | Разбор дерева CLI 0,00–0,02 с. После отмены сборки нет ни песочницы назначения, ни тега кита, после отмены загрузки — частичного шаблона; повторная сборка и загрузка успешны. Сборочная песочница `sbx-kit-builder` после попытки сборки остаётся запущенной (CH-17 повторно) |
| Конфигурация агента в образе | `/home/agent/.config/opencode/opencode.json` — провайдер; пароль и параметры сервера — `/home/agent/.config/opencode/service.json` (права 0600); файл создаётся при первом запуске сервиса и попадает в шаблон (CH-17 повторно) |
| Глобальная политика: повторная инициализация | `sbx policy reset --force` — 1,9–2,2 с, удаляет локальные правила (в пробе 40 правил стали 4), останавливает демона и запущенные песочницы; следующая команда сама поднимает демона: `sbx policy init deny-all` сразу после сброса проходит за 0,14 с, `version --json` отвечает через 0,16 с. Переопределения настроек (`telemetry.disabled`) сброс не трогает. `sbx policy init` над уже инициализированной политикой завершается ошибкой «global network policy is already initialized; reset it first» (14.12 и 16.12.2026) |
| `sbx settings set telemetry.disabled` | Значение применяется сразу и переживает сброс политики; в выводе предупреждение о перезапуске демона; в `sbx settings ls --json` у настройки поле `requires_restart: true` (16.12.2026) |
| `sbx stop` над остановленной песочницей | Код выхода 0, `Stopped sandbox ИМЯ` (16.12.2026) |
| Сборка образа через приложение (конвейер `image.build`) | Образ `opencode` без инструментов. Первый прогон: сборщик поднят за 4,1 с (повторно 2,1 с), `sbx create` — 140,9 с; ассет 134 МБ качался через прокси со скоростью 140–350 КБ/с и на 206-й секунде оборвался (`ReadError`); повторная сборка докачала остаток за 41 с. После правок (тот же кит): сборка из кеша 29,7 с, проверки 3 из 3 менее чем за 1 с, шаблон `docker.io/library/opencode:0.1.0` сохранён за 2,1 с, вся операция 33 с; повторная сборка — 8,3 с (`sbx create` из кеша 5,0 с, кит не изменился). Экспорт тара из чистой песочницы — 12,5 с (создание 6,1 с, `template save --output` 2,0 с, сумма и паспорт 2,1 с; тар 1,26 ГБ); удаление шаблона с проверкой использования — 2,1 с; импорт с проверкой суммы — 4,1 с. Сборочные песочницы после операций удаляются; при создании песочницы из шаблона `sbx` сам добавляет записи `sandbox-kit-assembled:<хеш>` (16.12.2026, `tools/checks/pipeline/RESULTS.md`) |
| Команды от root и сертификаты в песочнице | `sbx exec -u root ИМЯ -- <команда>` работает (`uid=0`); пользователь по умолчанию — `agent` (группы `sudo`, `docker`); в ките opencode (Ubuntu 26.04) есть `update-ca-certificates`, `openssl`, `curl`. Центр ставится в работающую песочницу без пересборки: `tee /usr/local/share/ca-certificates/<имя>.crt` (PEM стандартным вводом), затем `update-ca-certificates` — 1,1 с, `2 added`; `openssl verify` до — ошибка 20, после — `OK`; сервер агента при этом продолжает работать. `opencode service` не требует пароля на опубликованном порту (16.12.2026, `tools/checks/sandbox_certs/RESULTS.md`, `tools/checks/f01_server/RESULTS.md`) |
| Правила одной песочницы | `sbx policy allow network --sandbox ИМЯ хост:443` — 0,12–0,16 с, правило действует сразу, без перезапуска песочницы (запрещённое обращение получало 403, после команды — 200 за 0,56 с). Несколько ресурсов одной командой дают по отдельному правилу на каждый. Противоположное решение тому же хосту отклоняется: код 1, «conflicts with existing allow rule». Удаление по идентификатору с `--force` — 0,12–0,14 с, после удаления обращение снова 403. В записи правила `sandbox_id` — имя песочницы, `scope` — `sandbox:<имя>`, `provenance.created_via` — `added` (добавлено), `provisioned` (пришло с китом), `editable` для правил кита — `false`. В журнале политики есть и разрешённые обращения (16.12.2026) |
| Кит и шаблон: правила сети | Песочница из каталога кита (`sbx create --name ИМЯ <каталог>`, 13,8 с из кеша) получает правило кита: одно `allow` на все хосты группы, `scope: sandbox:<имя>`, `origin: scoped`, `editable: false`, `created_via: provisioned`. Песочница из шаблона, снятого с неё (`template save` 0,25 с; `create --template … --pull never shell` 5,8 с), — 0 правил (CH-09) |
| Исключение прокси переменными создания | `-e NO_PROXY=…,0.0.0.0` и `-e no_proxy=…` при создании перекрывают заданные `sbx` значения (`printenv` показывает переданные); первый `bash -lc` в свежей песочнице — 0,50 с с ответом `200` от сервера агента: хук автостарта срабатывает без двухминутного ожидания. Без них первый вызов оборван на 90-й секунде (CH-09) |
| Запуск профиля операцией приложения (`tools/checks/launch/RESULTS.md`) | Холодный запуск (шаблон в хранилище, песочницы нет) — 7,4 с, под нагрузкой 9,9 с; почти всё — создание из шаблона. Тёплый (песочница работает) — 1,2 с, без новых правил и пароля. После `sbx stop` (0,4 с) `sbx run --name ИМЯ --detach` (0,75 с) поднимает песочницу, но сервер агента не запускается — его поднимает только хук при вызове оболочки; повторный запуск профиля — 7,9 с. Хук `/etc/sandbox-persistent.sh`: если `curl http://127.0.0.1:4096/` не ответил, выполняет `opencode service start`; на работающем сервере вызов `bash -lc true` — 0,16 с, процесс тот же. Правила сети: 4 `allow` одной командой, десятые доли секунды; пароль (`opencode service set` через сценарий-читатель) — 0,6 с; `opencode service set port N` — сервер слушает новый порт после следующего запуска (проверка защиты на `/session` отвечает 200 и с паролем); `sbx port publish ИМЯ 127.0.0.1:14100:4100` добавляет публикацию к работающей песочнице |
| Порт хоста, занятый другой песочницей | Работающая песочница держит публикацию `127.0.0.1:4096`; создание второй с той же публикацией падает ошибкой публикации без указания, кто держит порт. Простое TCP-соединение с портом хоста и список портов работающих песочниц (`sbx port ls`) находят владельца за 0,6 с — до создания (16.12.2026) |
| Пользовательские ключи (`tools/checks/secrets/RESULTS.md`) | `sbx secret set-custom --host … --env … --value-stdin` — 0,3 с; повтор с теми же хостом и переменной заменяет значение, запись остаётся одна, заглушка сохраняется; `--placeholder` задаёт заглушку явно. В новой песочнице переменная равна заглушке — значение подменяет прокси в запросах к целевому хосту, в песочницу не попадает. `sbx secret ls --json`: `custom_secrets[]` с полями `scope`, `targets`, `env`, `placeholder`, `secret` (маска значения вида `sbxstu******...******7e20`), `header_binding`. Удаление: интерактивное меню `sbx secret rm` (`Choice [1-N]:`, `(y/N)`) из псевдотерминала — 0,8 с; `sbx secret rm --placeholder <заглушка> -f` — 0,12 с, `Removed 1 custom secret` |
| Переменные песочницы | В песочнице из кита opencode 31 переменная: от `sbx` — `NO_PROXY`, `no_proxy`, `BASH_ENV=/etc/sandbox-persistent.sh`, `HTTP(S)_PROXY=http://gateway.docker.internal:3128`, `SSL_CERT_FILE`, `REQUESTS_CA_BUNDLE`, `NODE_EXTRA_CA_CERTS=/etc/ssl/certs/ca-certificates.crt`, `JAVA_TOOL_OPTIONS`, `MCP_GATEWAY_URL`; от кита — `PATH`, `HOME`, `NPM_CONFIG_PREFIX`, `SBX_AGENT`, `SANDBOX_ID`. Похожие на ключи (`GH_TOKEN`, `MCP_SENTINEL_TOKEN_NAME`, `PROXY_CA_CERT_B64`, `GIT_CONFIG_KEY_0`) приходят с маркером ключа (16.12.2026) |
| Сертификаты через приложение (`tools/checks/certificates/RESULTS.md`) | Установка центра в работающую песочницу — 1,4–1,9 с; `update-ca-certificates` даёт ссылку `/etc/ssl/certs/sbx-studio-<имя>.pem`. Промежуточный центр, поставленный раньше корневого, в хранилище, но `openssl verify` его отклоняет (ошибка 20), пока нет корневого; после обоих лист `corp.test` — `OK`. После удаления файла (`rm -f` и обновление хранилища) ссылка остаётся висячей, доверие снято. Установка и удаление с перезапуском сервера агента — 2,9–3,6 с |
| Смена провайдера в работающей песочнице (`tools/checks/provider/RESULTS.md`) | Файл конфигурации агента `/home/agent/.config/opencode/opencode.json` пишется от пользователя без оболочки (`tee`, содержимое стандартным вводом) за 0,17 с; работающий сервер подхватывает его сам — `/api/provider` показывает нового провайдера без перезапуска. Перезапуск, если нужен: `pkill -u agent -f '[o]pencode serve'` — порт закрывается за 0,3 с, вызов оболочки входа — ответ через 0,45 с (на холодной песочнице 5,6–6,8 с), сразу после старта список провайдеров неполный до 0,5 с. `opencode models` (CLI) перечисляет модели по текущему файлу. API сервера: `/api/…`, Basic `opencode:<пароль>` |
| Доступ к службе хоста из песочницы (`tools/checks/tls/RESULTS.md`) | `localhost:<порт>` в песочнице — её собственная петля, а не хост (соединение отклоняется). Служба хоста открывается правилом `sbx policy allow network --sandbox ИМЯ localhost:<порт>` (0,12–0,34 с) и доступна как `host.docker.internal:<порт>` — и через прокси, и напрямую; без правила через прокси — 403, напрямую — пустой ответ. Прокси `sbx` — простой туннель: цепочка через прокси и напрямую одинаковая (16.12.2026) |
| Проверка цепочки TLS в песочнице (`tools/checks/tls/RESULTS.md`) | Цепочку проверяет клиент в песочнице по системному хранилищу `/etc/ssl/certs/ca-certificates.crt` (`SSL_CERT_FILE`, `REQUESTS_CA_BUNDLE`, `NODE_EXTRA_CA_CERTS` указывают на него). Без доверия: `curl` — код 60, `SSL certificate OpenSSL verify result: unable to get local issuer certificate (20)`; `openssl s_client` — `Verify return code: 21`; Node (`fetch`) — `UNABLE_TO_VERIFY_LEAF_SIGNATURE`. После установки центра операцией приложения (3,4 с с перезапуском сервера агента) curl и Node дают 200. На хосте без доверия — `SSLCertVerificationError` с локализованным текстом системы. В образе `opencode` есть `curl 8.18.0` (OpenSSL 3.5.5), `openssl 3.5.5`, `node v22.23.4`; задан `NODE_USE_ENV_PROXY=1` — `fetch` в Node ходит через прокси по переменным окружения (16.12.2026) |
| `sbx kit inspect` и киты v3 | Команде нужен `spec.yaml` (киты v1 и v2). На отрендеренный каталог кита v3: с `--offline` — «is a v3 source kit and this load path has no kit builder configured», код 1; без `--offline` — собирает кит («building…») и на драйвере `docker` падает: «OCI exporter is not supported for the docker driver». Для просмотра кита приложением команда непригодна — содержимое кита показывает предпросмотр рендера (16.12.2026) |
| Сертификат из образа в песочнице (`tools/checks/manual_release`, строка 14) | С сертификатом `<имя>.crt` в ките песочница из шаблона доверяет ему сразу: `openssl verify` листа, подписанного этим центром, — `OK` без установки (сборка образа с сертификатом — 29–31 с из кеша, проверки `cert.<имя>` проходят). С файлом `.pem` — «unable to get local issuer certificate»; установка центра в работающую песочницу из приложения лечит за 4,3–4,4 с (17.12.2026) |
| Проверка TLS операцией приложения (`tools/checks/tls/run_app.py`, 17.12.2026) | `POST /sandboxes/{имя}/tls-check` — 2,1–4,2 с на проверку, восемь команд в песочнице (`sbx exec`: curl, openssl ×2, node, printenv). Публичный адрес (`example.com`): без правила из песочницы 403 (curl и Node), с правилом — 200 у обоих, издатель через прокси и напрямую одинаковый. Служба стенда (`host.docker.internal:18443`, тестовый центр): хост не доверяет — результат 20 (текст OpenSSL, английский); без правила curl — код 60 «no alternative certificate subject name matches target hostname», Node — `ERR_TLS_CERT_ALTNAME_INVALID`; с правилом `localhost:18443` — результат 20 и `UNABLE_TO_VERIFY_LEAF_SIGNATURE`; после `cert.install` — 200. Без правила прямое соединение `openssl s_client` не проходит: имя разрешает прокси («No address associated with hostname»). На хосте `host.docker.internal` разрешается в адрес машины в локальной сети, служба стенда слушает все интерфейсы |
| Песочницы без Docker Desktop (17.12.2026) | Для запуска песочниц из готовых шаблонов Docker Desktop не нужен: нужны платформа гипервизора Windows (`sbx diagnose`: `WHvCapabilityCodeHypervisorPresent is true`) и демон `sbx` — после перезагрузки машины демон остановлен, диагностика подсказывает `sbx daemon start`, Docker Desktop в перечне не фигурирует. При выключенном Docker Desktop: демон healthy, вход и политика на месте; `sbx create --name ИМЯ --template docker.io/library/sandbox-kit-assembled:<хеш> --pull never shell` — 8,4 с; `sbx exec` выполнил команду (в песочнице собственное ядро `7.0.14-sailor`); `sbx stop` и `sbx rm --force` — без остатка. Docker Desktop нужен только сборке китов: единственный движок Docker на машине — контекст `desktop-linux`, без него `docker buildx ls` показывает все сборщики в состоянии ошибки |
| Выход новой версии `sbx` (17.12.2026) | `sbx diagnose`: «update available: v0.57.0 (running v0.56.0)» со ссылкой на репозиторий выпусков `docker/sbx-releases`. Затем на машине разработки установлен 0.57.0 (файл от 16.12.2026); CH-19 повторён 17.12.2026, проверенный диапазон приложения расширен до 0.55.2–0.57.0 (7.6) |
| Просмотр папок песочницы (17.12.2026, `sbx` 0.57.0) | Одна команда в песочнице — `find -H ПУТЬ -maxdepth 1 -printf` (0,15 с); через службу с проверкой состояния — 0,3 с; первая строка вывода — сам путь; ошибки — код 1, `No such file or directory`, `Permission denied` |
| Журнал агента OpenCode (17.12.2026, `sbx` 0.57.0) | Файл `/home/agent/.local/share/opencode/log/opencode.log`; до старта сервера файла нет (`tail` возвращает ошибку, вкладка показывает `exists: false`) |
| Внешний терминал из приложения (17.12.2026, `sbx` 0.57.0) | Окно Windows Terminal открывается за 0,13–0,16 с; `sbx run --name` держит сеанс, после `sbx stop` процесс сеанса завершается сам, вкладка закрывается, остатка нет; `sbx exec -it ИМЯ bash` — то же |

Числа из прежних проверок (13–14.12.2026): сборка из кеша 32–58 с; smoke 19 из 19; загрузка тара шаблона 3–4 с; экспорт 2 с; тар 1,26–1,54 ГБ; выдача 35 правил сети около 10 с; первая загрузка образа сборщика на медленном канале — десятки минут.

## 7.5 Подводные камни и обработка

| № | Камень | Как обрабатывает приложение |
|---|---|---|
| 1 | Шаблон не перевозит сетевую политику кита: песочница из каталога кита получает правило кита (`created_via: provisioned`, неизменяемое), песочница из шаблона — ни одного (CH-09) | После создания выдаёт правила из разобранной конфигурации образа, пропуская уже имеющиеся |
| 2 | Имя агента `opencode` подключает штатный кит с собственным списком доменов даже при замене образа | Для шаблонов всегда агент `shell` |
| 3 | Неполная ссылка на шаблон вместо полного референса приводит к зависанию | Всегда полный референс `docker.io/library/<образ>:<версия>` |
| 4 | Локальный кит по относительному пути без `./` считается именем агента | Явный путь к каталогу |
| 5 | Флаги после имени песочницы в `sbx exec` считаются командой | Флаги собираются до имени |
| 6 | Сеанс `sbx exec` не отсоединяется; первый вызов оболочки запускает сервер агента и блокируется: без исключения адреса привязки из прокси хук ждёт около 120 с (CH-09: оборван на 90-й секунде) | `NO_PROXY` и `no_proxy` с `0.0.0.0` задаются при создании песочницы (переживают перезапуск, CH-16): первый вызов оболочки занимает 0,5 с (CH-09); интерфейс не ждёт его, а опрашивает адрес сервера |
| 7 | Самопинг сервиса агента на адрес привязки — шум в журнале политики | Фильтр шума в журнале отсечённых |
| 8 | Неинтерактивное удаление ключей молча не удаляет | Удаление через интерактивный выбор в псевдотерминале с проверкой списком |
| 9 | `--value-stdin` без потока на входе ждёт бесконечно | Значение всегда подаётся потоком |
| 10 | Обновлённый ключ действует со следующего запроса, без перезапусков | При проверке ключа повторный запрос выполняется сразу |
| 11 | Заглушка ключа в конфигурации агента должна собираться из имени переменной | Ядро собирает её программно; в файлах приложения значение не хранится |
| 12 | Локальный шаблон нельзя просмотреть через `template inspect` | Используется `template ls --json` |
| 13 | Статус сборщика китов — только текст | Разбор текста; при сбое разбора показывается исходный текст |
| 14 | Группа команд `ports` устарела в 0.56, вместо неё `port` | Проверка возможности при старте; для старых версий — прежняя форма (на этапе проверок) |
| 15 | Набор папок фиксируется при создании песочницы | Изменение папок в профиле предлагает создать песочницу с новым именем |
| 16 | Рабочая папка внутри песочницы имеет путь Linux (`/c/…`); клиент открывает `/home/agent` | Связь `/home/agent/ws` с основной папкой |
| 17 | Опрос `127.0.0.1` на хосте системным клиентом уходит в корпоративный прокси | Опрос без системного прокси |
| 18 | Публикация порта требует привязки сервиса к `0.0.0.0` внутри песочницы; сама публикация доступна только на `127.0.0.1` | Привязка задаётся при первом запуске; в интерфейсе указана область доступности |
| 19 | API сервера агента живёт под `/api` и защищён паролем: `GET /api/config`, `/api/provider` без пароля — `401 UnauthorizedError`; открывается заголовком `Authorization: Basic` с именем пользователя `opencode` и паролем из `service.json` (с пустым именем пользователя — 401). Публичные страницы веб-интерфейса (`/`, `/session`, `/config`) отвечают 200 без пароля — поэтому первая проба решила, что защиты нет (opencode 2.5.1; уточнение 16.12.2026, `tools/checks/provider/RESULTS.md`) | Пароль генерируется и хранится приложением (FR-PRF-06); проверка защиты запуска профиля идёт по `/api/config`: `401` — защищён, и тем же запросом с паролем профиля сверяется сам пароль; страницы интерфейса в браузере открываются без пароля, API — с ним; доступ к порту — только с этой машины |
| 20 | Шаблон несёт пароль из сборки; `opencode service set <ключ> <значение>` принимает значение только аргументом; `opencode service stop` и `restart` через `sbx exec` не действуют на сервер, поднятый хуком образа | Пароль задаётся приложением до первого запуска сервера значением через стандартный ввод (сценарий-читатель в `bash -c`). Перезапуск сервера, поднятого хуком, проверен 16.12.2026: `sbx exec ИМЯ -- pkill -u agent -f '[o]pencode serve'` (порт закрывается за 0,3 с) и `sbx exec ИМЯ -- bash -lc true` (ответ через 0,45 с); так же применяется и смена пароля на работающей песочнице |
| 21 | Снимок рабочей песочницы содержит личные данные и авторизации | Тар снимается только со свежей песочницы |
| 22 | Сборщик: ошибка канала Docker Desktop — сборщик остановлен; код 125 — платформа гипервизора или реестр; 502 — сеть или прокси; «failed to create network: already exists» — лечится только сбросом | Справочник ошибок с действиями |
| 23 | На этапе сборки у сборщика нет сети | Ассеты загружаются на хосте при рендере |
| 24 | Первая сборка на машине загружает образ сборщика | Прогресс со скоростью и вердиктом |
| 25 | `agent-sessions@1` — только объявление, `agent-interactive-sessions@1` не используется | На эти возможности кита поведение приложения не опирается |
| 26 | Имя песочницы: 2–63 символа, буквы, цифры, дефисы, точки; `default` и имена устройств Windows зарезервированы | Проверка при вводе |
| 27 | `sbx rm` требует остановленной песочницы или `--force`; удаляет секреты её области | Удаление — через остановку; предупреждение о секретах области |
| 28 | Имена mDNS и `.local` не разрешаются со стороны хоста | Подсказка при вводе адреса провайдера |
| 29 | Корпоративный прокси требует настроек и перезапуска демона | Карточки настроек с предупреждением |
| 30 | У встроенных агентов штатный кит приносит собственные разрешения сети | Предупреждение после создания песочницы |
| 31 | Где проверяется TLS: на пути через прокси `sbx` с расшифровкой — на хосте, в хранилище ОС; для адресов, исключённых из прокси, — клиентом внутри песочницы | Карта доверия; диагностика TLS по шагам |
| 32 | Экспортировать нужно сертификат удостоверяющего центра, а не лист сайта: лист не является удостоверяющим центром | Проверка назначения ключа при импорте |
| 33 | Оснастка Windows по умолчанию экспортирует DER, а приложениям в песочнице нужен PEM | Приведение к PEM при импорте |
| 34 | Экспорт переменных окружения перед запуском сервера агента теряется при перезапуске супервайзером; переменные доверия уже указывают на системный пакет сертификатов | Установка только в системное хранилище доверия |
| 35 | Проверка отзыва сертификата бывает недоступна (schannel), тогда как прокси `sbx` отзыв не проверяет | В объяснениях: ошибка отзыва — не ошибка доверия |
| 36 | Правило сети должно совпадать с именем, по которому выполняется соединение: короткое имя и полное имя — разные правила | Диагностика показывает оба варианта имени |
| 37 | Ответ 401 после исправления TLS — признак успеха: цепочка проверена, не хватает ключа | Расшифровка кодов в диагностике |
| 38 | Адрес прокси с учётными данными хранится `sbx` на диске в открытом виде | Маска и предупреждение в настройках |
| 39 | Переменная окружения с сертификатом прокси `sbx` и параметры прокси для Java задаются самим `sbx` | Образ их не переопределяет; предупреждение при вводе в переменные |
| 40 | `sbx kit push`, `pull`, `pack` работают только с китами v1 и v2 (`spec.yaml`); киты v3 публикуются через Docker Buildx | Формат кита определяется до публикации (FR-DST-06, подтверждено CH-25) |
| 41 | Ключ реестра нужен и `sbx` (загрузка шаблона), и приложению (каталог, публикация); приложение ключи `sbx` не читает | Значение вводится один раз и записывается в оба хранилища одной операцией |
| 42 | `kit.allowedSources` по умолчанию разрешает киты только из Docker Hub | Для китов из корпоративного реестра источник добавляется в настройках `sbx`; на шаблоны не действует (проверено CH-23) |
| 43 | С v0.55 переменные окружения `DOCKER_SANDBOXES_*` игнорируются | Настройки меняются только через `sbx settings set`; в окружении дочерних процессов выставляется лишь `SBX_NO_TELEMETRY=1` |
| 44 | Отправить шаблон в реестр командой `sbx` нельзя | Отправку выполняет само приложение (`11-registries.md`, раздел 11.9) |
| 45 | `docker load` не принимает тар от `sbx template save`: Docker 27.5.1 — «duplicates of file paths not supported», образ не загружается | Публикация таров шаблонов — только собственный клиент OCI Distribution (вариант А); Docker CLI для загрузки таров не используется |
| 46 | При недоступном реестре или 401 `sbx` молча использует кеш даже с `--pull always` — его выводу о свежести шаблона доверять нельзя | Приложение само проверяет доступность реестра и digest; запуск из кеша помечается состоянием «запущено из кеша — реестр недоступен» |
| 47 | Учётные данные реестра: демон `sbx` кеширует сессию после `secret rm` до перезапуска демона; по HTTPS с недоверенным сертификатом креды не отправляются, настроек доверия ЦС в `sbx` нет | После смены ключей приложение предлагает перезапуск демона; корпоративный ЦС должен быть доверенным на уровне ОС — приложение показывает объяснение и инструкцию |
| 48 | `--template` не зависит от `kit.allowedSources`, а китовые операции (`kit pull`, `kit inspect`) — зависят: кит из Nexus отклоняется, пока источника нет в allowlist | Для шаблонов настройка не требуется; для китов из Nexus источник добавляется в `kit.allowedSources` (FR-REG-10) |
| 49 | `sbx kit push` принимает только киты v1/v2 со `spec.yaml` и требует доверенный HTTPS; `sbx kit validate` каталога v3 зависает (запускает buildx) | Киты v3 публикуются через Docker Buildx и собственный клиент; `kit validate` для v3 не применяется (FR-DST-06, CH-25) |
| 50 | Старый клиент против нового демона (0.55.2 против 0.56.0): `version --json` отвечает без предупреждений, а любая команда, требующая демона (даже `ls`), отказывает и предлагает перезапустить демон с остановкой всех песочниц; при терминальном стандартном вводе запрос может быть подтверждён, при закрытом вводе демон не трогается. Шесть подкоманд `kit builder history …` обращаются к демону даже с `--help` | Стандартный ввод CLI — всегда канал, никогда терминал; несовпадение версий клиента и демона — предупреждение, операции не выполняются; справку снимают через `sbx help <команда>` (CH-19) |
| 51 | `sbx secret rm` без имени показывает нумерованное меню выбора; с именем требует подтверждения в терминале (вне терминала — ошибка), `--force` снимает подтверждение | Удаление по имени идёт с `--force` только после подтверждения действием класса 2; интерактивный выбор воспроизводится псевдотерминалом (CH-03) |
| 52 | Сборка кита v3 (`sbx create` из каталога кита, `kit validate`, `sbx run` с каталогом кита) не стартует, если текущий сборщик buildx работает на драйвере `docker` (в Docker Desktop по умолчанию, пока не включено хранилище образов containerd): `ERROR: OCI exporter is not supported for the docker driver`, падение за 0,4–1,5 с. Попытка сборки сама запускает сборочную песочницу `sbx-kit-builder`, и демон держит её запущенной после падения или отмены CLI; песочница назначения при этом не создаётся. Флага или настройки сборщика у `sbx` нет — выбор только через обычный механизм buildx: переменная `BUILDX_BUILDER` в окружении процесса или текущий сборщик `docker buildx use` (проверено, `tools/checks/builder_driver/RESULTS.md`) | Приложение пользуется собственным сборщиком на драйвере `docker-container` и передаёт его имя переменной `BUILDX_BUILDER` в окружении процессов `sbx` (TD-14) — настройки Docker Desktop и текущий сборщик пользователя не трогаются, хранилище containerd не требуется; «Доктор» (этап 2, пакет 2.1) проверяет, что сборщик создаётся и поднимается, и объясняет, что делать иначе |
| 53 | При создании песочницы `sbx` вносит собственный центр (`proxy-ca.crt`) и обновляет хранилище доверия; корпоративный сертификат, запечённый в образ кита файлом `.pem`, внутри песочницы не доверен — `openssl verify` даёт ошибку 18, ссылки в `/etc/ssl/certs` нет (CH-26). Причина выяснена 17.12.2026 (`tools/checks/manual_release/run.py`, строка 14): `update-ca-certificates` читает в `/usr/local/share/ca-certificates` только файлы `*.crt`; повторный запуск в песочнице ничего не добавляет, а тот же файл с расширением `.crt` даёт «Adding …» и становится доверенным. `sbx` здесь ни при чём | Рендер кладёт сертификаты в хранилище файлами `<имя>.crt`, а проверка сборки `cert.<имя>` — доверие через системный пакет (`openssl verify -CAfile /etc/ssl/certs/ca-certificates.crt`), а не «файл разбирается»: прежняя проверка проходила, хотя доверия не было. Образы, собранные до правки (16.12.2026 и раньше), нужно пересобрать; для уже созданных песочниц — установка сертификата в работающую песочницу (`cert.install`) |
| 54 | Сборка на внешнем сборщике (драйвер `docker-container`) идёт мимо песочницы `sbx-kit-builder`, поэтому записи в `kit builder history` не пишутся вовсе; успешная сборка при этом поднимает эту песочницу. Отмена сборки доходит до BuildKit (`Solve … Canceled`), сборка не переживает CLI, посторонних следов нет (CH-17). Точечной чистки реестра китов у `sbx` нет — теги `kit-…` остаются в демоне | Признак завершённости сборки — код выхода CLI и тег кита в реестре, не история сборок; после отмены операция сверяет, что песочница назначения и тег кита не появились; место в реестре китов показывает «Доктор» |
| 55 | Оборванный или отменённый сеанс `sbx exec` не останавливает команду внутри песочницы: демон держит её до авто-остановки через 30 с после разрыва последнего сеанса; `sbx exec` над остановленной песочницей запускает её (M-3) | Отмена терминала и служебных команд значит «сеанс закрыт», а не «команда остановлена»: интерфейс говорит об этом прямо; состояние песочницы после отмены приходит событием `sandbox.updated`; состояние читают через `inspect`, а не через `exec` |
| 56 | Вход в Docker истекает во время работы: команды возвращают 401 «not signed in to Docker» (токен жил около двух суток) | «Доктор» и панель здоровья узнают это по проверке `authentication` в `sbx diagnose` и предлагают «Войти»; при ошибке 401 операция даёт то же действие (справочник ошибок) |
| 57 | Файлов кита в сборочной песочнице нет, а сценарий проверок нельзя передать ни текстом команды, ни через `sh`: `bash -c "<текст>"` при первом вызове ждёт до 121 с (неинтерактивный bash читает `BASH_ENV`, хук автостарта поднимает сервер агента), `sh` — это dash с синтаксической ошибкой на функции `check-result()`. Сценарий всегда выходит с кодом 0, итог есть только в строках `check-result` (CH-17 повторно) | Сценарий подаётся на вход `sbx exec … -- env -u BASH_ENV bash -s`; результат читается по строкам `check-result`; ни одной строки — ошибка «проверки не выполнены», а не успех |
| 58 | `sbx template save` требует тег вторым аргументом (`save ПЕСОЧНИЦА ТЕГ`) и остановленной песочницы: запущенную не снимает — вне терминала отказ, в терминале вопрос. `--output` необязателен: без него шаблон появляется только в хранилище | Перед снятием шаблона приложение останавливает песочницу; экспорт тара — отдельный шаг с `--output` |
| 59 | Попытка сборки кита — успешная или отменённая — поднимает сборочную песочницу `sbx-kit-builder`, и демон держит её запущенной; `sbx create` из шаблона или образа кита сам добавляет в `template ls` записи `sandbox-kit-assembled:<хеш>` (CH-17 повторно) | Приложение песочницу сборщика не останавливает; в списках шаблонов служебные записи `sandbox-kit-assembled` и `sbx-kit-src` фильтруются; перезапуск демона останавливает её |
| 60 | Сборка из кеша не добавляет записей в `template ls` и не меняет тег кита; `kit builder history` на внешнем сборщике пуста (камень 54) | Признак готовности — код выхода CLI; тег кита берётся из вывода, а если его нет — по digest песочницы из `template ls` |
| 61 | `sbx policy init` над уже инициализированной политикой завершается ошибкой; перейти в другой режим можно только через `sbx policy reset --force`, который удаляет локальные правила песочниц, останавливает демона и запущенные песочницы. Следующая команда сама поднимает демона — в пробе через 0,14–0,16 с; переопределения настроек сброс не трогает (16.12.2026) | Операция `policy.apply` сбрасывает политику только после подтверждения, предупреждает о потере локальных правил, после сброса ждёт готовности демона (страховка на случай медленного подъёма, до 60 с) и лишь затем инициализирует deny-all |
| 62 | `sbx settings set` для настроек с перезапуском печатает предупреждение: настройка действует только после перезапуска демона. Тот же признак есть в `sbx settings ls --json` — поле `requires_restart`. Сам перезапуск (`sbx daemon restart`) останавливает запущенные песочницы, занимает 1,9–3,6 с, и демон готов сразу после команды (16.12.2026) | Операция `settings.apply` помечает шаг перезапуска как пропущенный с пояснением; интерфейс предупреждает до действия (FR-ONB-06); в версии 0.1 приложение демона не перезапускает — команда показывается пользователю |
| 63 | Журнал политики живёт в памяти демона: `sbx daemon restart` и `policy reset` очищают его, записи отсечённых обращений теряются (16.12.2026) | Пустое состояние журнала отсечённых объясняет, что демон очищает журнал при перезапуске (пакет 2.6); сохранять записи для разбора нужно до действий, перезапускающих демона |
| 64 | Оболочка от root в ките с хуком автостарта (`sbx exec -u root ИМЯ … bash -c`) запускает хук от root: его журнал `/tmp/opencode-service.log` получает владельца root, и сервер агента от пользователя больше не запускается — `Permission denied`, 60 с без ответа (16.12.2026, `tools/checks/sandbox_certs/RESULTS.md`) | Команды от root приложение выполняет без оболочки — `sbx exec -u root ИМЯ -- <команда>`, файлы передаёт стандартным вводом (`tee`); центр сертификата ставится в работающую песочницу так за 1,1 с (`update-ca-certificates`), не задевая сервер агента |
| 65 | После `sbx stop` сервера агента в песочнице нет, и `sbx run --name … --detach` его не поднимает: сервер стартует только хуком при вызове оболочки. Операция запуска, пропустившая этот вызов для существующей песочницы, ждала ответа до таймаута (60 с) — 16.12.2026, `tools/checks/launch/RESULTS.md` | Запуск профиля в режиме сервера при каждом запуске вызывает оболочку входа (`sbx exec ИМЯ -- bash -lc true`): на работающем сервере это 0,16 с без смены процесса; пароль и порт сервера задаются, пока сервер не работает |
| 66 | Хук автостарта проверяет порт образа — `http://127.0.0.1:4096/`. С портом сервера из профиля, отличным от 4096, хук при каждом входе в оболочку вызывает `opencode service start`; на работающем сервере команда завершается за 0,30 с и ничего не меняет (вход в оболочку 0,25–0,27 с) | Порт из профиля задаётся командой `opencode service set port` до запуска сервера и публикуется на `127.0.0.1`; у работающей песочницы другой порт не применяется — запуск падает с пояснением остановить песочницу |
| 67 | Публикация порта хоста, занятого другой работающей песочницей, падает при создании (`sbx create`) ошибкой публикации без указания, кто держит порт; две песочницы с сервером на 4096 одновременно не запускаются | Перед созданием песочницы (запуск профиля и мастер) приложение проверяет порты хоста соединением и называет мешающую песочницу — `launch.port_busy`, `sandbox.port_busy`; в профиле задается другой порт хоста (`sandbox.ports`) |
| 68 | Переменная пользовательского ключа (заглушка) попадает в песочницу только при её создании: ключ, записанный `sbx secret set-custom` после создания — хотя команда и печатает `Applied secret updates to sandbox` — не появляется ни в новых сеансах, ни после остановки и запуска песочницы, ни в окружении перезапущенного сервера агента (16.12.2026, `tools/checks/provider/RESULTS.md`) | Ключ провайдера записывается до создания песочницы; запуск профиля с провайдером, которому нужен ключ, без такой записи падает с пояснением (`provider.key_missing`); для уже созданной песочницы переменную добавить нельзя — нужна новая |
| 69 | `localhost` в песочнице — её собственная петля: служба хоста по адресу `localhost:<порт>` из песочницы недостижима. Она открывается правилом `localhost:<порт>` и доступна под именем `host.docker.internal:<порт>`; без правила запрос через прокси получает 403, прямой — пустой ответ (16.12.2026, `tools/checks/tls/RESULTS.md`) | Для служб хоста правило создаётся с именем `localhost`; в проверке TLS такое правило считается подходящим для `host.docker.internal`. Ответ 403 из песочницы при свободном пути с хоста объясняется отсутствием правила, а не сертификатом |
| 70 | `sbx exec` над остановленной песочницей запускает её | Вкладки «Файлы» и «Журнал» читают только работающую песочницу; над остановленной служба отвечает `sandbox.not_running` с подсказкой `sandbox.hint.start_first` (чтение через `sbx exec` разбудило бы её) |
| 71 | `sbx run --name` для песочницы приложения (агент `shell`) открывает оболочку, а не интерфейс OpenCode | Отдельный сеанс `opencode` (`sbx exec -it ИМЯ -- opencode`) — для образов с OpenCode; сеанс `agent` — `sbx run --name`, `shell` — `sbx exec -it ИМЯ bash` |
| 72 | Повторная публикация того же порта переиспользует порт, при каждом запуске песочницы выделяется новый (0.57.0) | Применять к публикациям профиля, привязку хоста держать явной |
| 73 | 17.12.2026 после перезагрузки машины все команды демона (`ls`, `volume ls`, `kit builder history ls`) отвечали `not signed in to Docker`; `sbx daemon restart` и запуск Docker Desktop не помогли, `sbx diagnose` показывает «Authentication — not signed in». Без входа работают `sbx skills …` (хранилище на хосте), `sbx diagnose`, `sbx daemon status`, `sbx daemon logs` и справка | Для записей ответов CLI и проб после перезагрузки нужен `sbx login` (подтверждение в браузере владельца). В приложении «Доктор» и панель здоровья показывают «нет авторизации» и действие — войти |
| 74 | История сборок на сборщике приложения: `sbx kit builder history` пуст (камень 54), а `docker buildx history ls --builder sbx-studio` перечисляет записи сборок приложения (17.12.2026: шесть записей, сборки 16–36 часов назад; более старых сборок в списке не было). `history inspect --format json` даёт имя, время начала и конца, длительность, состояние, шаги (выполнено, всего, из кеша), материалы с digest, вложения (манифест образа, провенанс SLSA); `history logs` и `history trace` отвечают; есть `export` и `rm`. В поле `Context` записи — локальный путь каталога сборки с именем пользователя | История сборок (FR-IMG-18) читается из `docker buildx history` сборщика `sbx-studio`; локальные пути в записях закрываются фильтром сокрытия; срок хранения записей уточнить пробой. Материалы: `tools/checks/build_history/RESULTS.md` |
| 75 | Навыки: хранилище общее для всех песочниц и лежит на хосте (`<состояние sbx>/agent-skills`); при старте песочницы записи хранилища линкуются в каталог навыков агента только для чтения, сам каталог остаётся записываемым; `sbx skills ls` и `sbx skills import --dry-run` работают без входа в Docker; все подкоманды помечены EXPERIMENTAL | Список, добавление, импорт, обновление и удаление навыков (FR-SKL) не требуют работающей песочницы; режим доступа песочницы задаётся при создании (`--skills=off\|readonly\|readwrite`); в интерфейсе — пометка «экспериментально» |
| 76 | `sbx skills ls --format json` даёт объект `{"store": "<хранилище>", "skills": [<имя>, …]}` — только имена, без источника; `skills add` существующего навыка без терминала на стандартном вводе отвечает `stdin is not a terminal`, `skills rm` без `--force` — `prompts are disabled by --no-input`; `skills update` работает только для навыков, добавленных из репозитория (для импортированных — ошибка `was not installed from a repository`); `skills import --dry-run` печатает по строке `Would import skill "<имя>"` и итог `Dry run: N skills would be imported into …` (CH-29) | Стандартный ввод процессов ядра — канал, поэтому замена и удаление идут с `--force` после диалога приложения; перечень навыков импорта разбирается по строкам сухого прогона; признак «из репозитория» хранить в данных приложения нельзя — обновление пробуется и объясняет отказ |
| 77 | `sbx daemon start` без `--detach` остаётся на переднем плане (справка 0.57.0); живых проб команды на машине разработки нет — работает настоящий демон владельца. Поведение `--detach` (что печатает, завершается ли сразу, переживает ли поднятый демон закрытие запустившего его процесса) проверяется живьём на стенде | Приложение запускает демон только с `--detach` и через процесс без привязки к жизненному циклу ядра (без объекта задания Windows и без отмены дерева): поднятый демон переживает отмену операции и остановку приложения; готовность — опрос `daemon status` до `running`, не дольше 60 с (10.49) |
| 78 | Команды `settings` сами поднимают остановленный демон (справка: «use the local daemon … starting it if necessary») — чтение таблицы настроек без работающего демона меняет состояние машины | Перед каждым чтением и изменением приложение проверяет демон тем же источником, что строка `daemon` «Доктора» (`sbx version --json`); демон не работает — `daemon.not_running` без вызова команд, подъём остаётся за автозапуском и кнопкой «Запустить демон» (10.49, 10.51) |
| 79 | Переменные окружения `DOCKER_SANDBOXES_*` сильнее пользовательских переопределений (справка: «Environment variables take precedence over user overrides»), администраторская политика отвергает конфликтующие значения («Administrator constraints apply; conflicting values are rejected») | Строки с источниками `env`, `admin` и `policy` помечены «заблокировано» и не редактируются из приложения; отказ политики виден в выводе операции `settings.apply` (`sbx_setting.apply_failed`) |
| 80 | Значение настройки с учётными данными (`scheme://user:password@host`) показывается в `settings ls` как есть — `sbx` хранит адрес прокси на диске в открытом виде | Приложение отдаёт наружу только маску пароля (`••••••`) и в таблице, и в журнале операций; маска во вводе отвергается — пользователь вводит значение целиком (FR-SET-05) |
| 81 | `sbx update` перезапускает демон — работающие песочницы останавливаются; сигнала «обновление скачано и готово к установке» нет ни в `version --json`, ни в `diagnose`: источник истины — только итог самой команды; частый отказ — «обновления нет» (справка 0.57.0, 19.12.2026; живых проб нет — команда меняет состояние) | Операция `system.update` (10.52): проверка демона на подаче (`daemon.not_running`), ожидание готовности демона после команды (`daemon.not_ready`), версии после обновления — из `version --json`; отказ показывается карточкой с выводом CLI |
| 82 | `sbx reset` уничтожает всё состояние `sbx`: песочницы, кеш образов, реестры, правила политики, управляемую SSH-настройку, сеансы ассистента, сохранённые ключи (без `--preserve-secrets`), вход в Docker, сам демон и каталоги состояния, кеша и конфигурации; отмены нет (справка 0.57.0; живых проб нет) | Операция `system.reset` (10.52): третий класс опасности с двойным подтверждением в интерфейсе; шаг `refresh` сбрасывает в приложении шаги мастера `login`, `policy`, `telemetry`, `ssh`, кеши «Доктора», входа и возможностей, публикует события перечитывания; при включённом автозапуске демон поднимается операцией `system.daemon.start` после сброса |
| 83 | `sbx logout` останавливает работающие песочницы и отзывает вход в Docker — после него понадобится вход через браузер; подтверждение снимается `--yes` (справка 0.57.0; живых проб нет) | Операция `system.logout` (10.52): подтверждение второго класса с числом работающих песочниц; выход подтверждается проверкой `authentication` отчёта `diagnose`, сохранённая сессия входа приложения сбрасывается |

## 7.6 Выявление возможностей и деградация

| Возможность | Как выявляется | Если нет |
|---|---|---|
| Группа команд `port` | `sbx port --help` выполняется | `sbx ports ИМЯ --publish` и разбор текста (на этапе проверок) |
| JSON в `policy log` | Флаг `--json` принят | Разбор журнала демона, разбор журнала демона |
| JSON в `policy approval ls` | Флаг `--json` принят | Разбор текста (на этапе проверок) |
| Дополнительные папки с путём внутри песочницы | Проверка на этапе проверок | Обходной приём: монтирование общего родителя со связями на папки |
| `--cpus`, `--memory` | Флаги в справке `sbx create` | Параметры ресурсов скрыты |
| `-e`, `--env-file` | Флаги в справке (с версии 0.39.0) | Переменные песочницы через файл постоянного окружения |
| `kit validate --offline` | Команда выполняется | Только собственная проверка рендера |
| `secret ls --json` | Флаг принят | Разбор таблицы (на этапе проверок) |
| Загрузка шаблона из реестра | `--template` и `--pull` в справке `sbx run` | Только локальные шаблоны и тары |
| Машиночитаемая версия | Флаг `--json` принят в `sbx version` | Разбор текста версии |
| Запуск демона в фоне | Флаг `--detach` в справке `sbx daemon start` (ключ `daemon_detach`) | Операция отвечает `daemon.detach_unsupported` с подсказкой о команде для терминала |

Минимальная поддерживаемая версия и сама таблица проверяются на версиях 0.53–0.55 на этапе проверок. 16.12.2026 (T-2.8.1, CH-10): установочных файлов `sbx` 0.53–0.55 на машине нет — проверка не выполнена, минимальная версия не определена. Приложение рассчитано на 0.55.2–0.57.0 (NFR-CMP-02); отсутствующие возможности выявляются при старте (`version --json`, 10.25) и скрываются либо заменяются. Что известно по справкам: `version --json` и структура справок стабильны между 0.55.2, 0.56.0 и 0.57.0 (CH-19, повтор 17.12.2026 на 0.57.0): команд 110, набор ключей `version --json` тот же, ни одного флага не удалено. Отличия 0.57.0 — только добавления: облачный флаг `--type` (`create`, `run`, `template load`, `env create`, `env run`, `schedule create`, `schedule update`), изменён usage `env run`, сужено описание шаблонов `policy allow network` (только `*` и `**`), дополнено описание `port publish` (повторная публикация той же спецификации переиспользует порт; при каждом запуске песочницы выделяется новый), остальные — формулировки описаний. Переменные `DOCKER_SANDBOXES_*` игнорируются с v0.55 (камень 43), `-e` и `--env-file` — с 0.39.0. Материалы повтора — `tools/checks/ch19_capabilities/RESULTS.md`, раздел 6.1; захваты 0.57.0 — `captures/0.57.0/`, разбор — `parsed/0.57.0.json`, сравнение с 0.56.0 — `comparison.json`/`comparison.txt`.

Команды обслуживания (`logout`, `update`, `reset`) в выявлении возможностей не участвуют: обходных путей у приложения нет — операции доступны всегда, ограничение только одно: обновление требует работающего демона (`daemon.not_running` на подаче, 10.52).


## 7.7 Что проверить на этапе проверок

1. Формат JSON входящего разрешения: получить живой запрос, записать форму ответа.
2. Поведение на 0.53–0.55: какие команды и флаги отсутствуют. — Не проверено: установочных файлов этих версий на машине нет (CH-10, 16.12.2026); см. 7.6.
3. Удаление ключа в псевдотерминале: выбор по номеру и подтверждение из Python; кодировки вывода. — Проверено операцией приложения на настоящем `sbx` 16.12.2026 (`tools/checks/secrets/RESULTS.md`): 0,8 с, код 0; без приглашений работает `sbx secret rm --placeholder … -f`.
4. Разбор текста `sbx kit builder status`.
5. Сохраняется ли переменная, заданная при создании, для сеанса `sbx run --name` после перезапуска песочницы. — Сохраняется (CH-16).
6. Время ответа сервера агента после кика с `NO_PROXY` на холодной песочнице и при первом запуске после перезагрузки хоста. — После остановки и запуска песочницы — 0,03 с после вызова оболочки (`tools/checks/launch`); после перезагрузки хоста не измерено.
7. Условие появления записей в `policy log` после перезапуска демона (сохраняется ли журнал). — Не сохраняется: журнал живёт в памяти демона (подводный камень 63).
8. Предзаданы ли в песочнице из шаблона `SSL_CERT_FILE` и `REQUESTS_CA_BUNDLE`, кроме `NODE_EXTRA_CA_CERTS`. — Заданы, все три указывают на `/etc/ssl/certs/ca-certificates.crt` (16.12.2026, `tools/checks/secrets`).
9. Есть ли в настройках `sbx` способ добавить удостоверяющий центр для демона и прокси — там, где TLS проверяется на хосте. — Нет: из 62 настроек к TLS относятся только `tls.allowNegativeSerial` и `tls.postQuantumKeyExchange` (CH-16); хост доверяет через хранилище ОС.
10. Возможна ли взаимная TLS-аутентификация с сертификатом клиента через прокси `sbx`.
11. Доверяет ли среда Java в базовом образе системному хранилищу после `update-ca-certificates`.
12. Поведение собственного клиента за прокси с подменой TLS при использовании системного хранилища доверия. — Стенд с подменой TLS не строился. На локальном стенде (16.12.2026, `tools/checks/tls/RESULTS.md`) прокси `sbx` — простой туннель: цепочка через прокси и напрямую одинаковая, проверяет её клиент в песочнице; проверка собственного клиента за подменяющим прокси — версия 0.2 (NFR-CMP-06).

    Пункты, добавленные для хранилищ образов (номера проверок — в `09-implementation-plan.md`, WP-1.1):

13. Публикация кита v3: принимает ли `sbx kit push` каталог `kit.yaml`; годится ли опубликованный через Buildx образ как шаблон (CH-25).
14. Загрузка шаблона из приватного реестра через `sbx`: время, прогресс, поведение без сети и без ключа (CH-21).
15. Зависит ли `--template` от `kit.allowedSources`; доверяет ли демон внутреннему центру реестра (CH-23).
16. Каталог реестра: `/v2/_catalog`, список тегов и размеры на стенде Nexus и в GHCR (CH-24).
