# Сертификаты в работающей песочнице и перезапуск сервера агента (FR-CRT-06)

Дата: 16.12.2026. Машина: Windows 11, `sbx` v0.56.0 (сборка 48145090917.1), Docker
Desktop 29.9.3; кит — собранный приложением образ `opencode` без инструментов
(агент opencode 2.5.1, Ubuntu 26.04.1 LTS), сборщик `sbx-studio`. Песочница
создавалась с `NO_PROXY`/`no_proxy` (CH-09) и опубликованным портом
`127.0.0.1:14197 → 4096`. Тестовый центр и лист `corp.test` сгенерированы
`cryptography` на хосте (на машине нет корпоративного центра — проверка
механизма, не конкретного центра). Скрипты (из корня репозитория):

```text
uv run --project core python -u tools/checks/sandbox_certs/run.py <каталог кита>
uv run --project core python -u tools/checks/sandbox_certs/run_noshell.py <каталог кита>
```

## 1. Права и инструменты

| Что | Результат |
|---|---|
| `sbx exec -u root ИМЯ -- id` | `uid=0(root)` — команды от root работают |
| пользователь по умолчанию | `uid=1000(agent)`, группы `sudo`, `docker` |
| инструменты в образе | `/usr/sbin/update-ca-certificates`, `/usr/bin/openssl`, `/usr/bin/curl` |

## 2. Установка центра в работающую песочницу — работает

`run_noshell.py`, команды от root **без оболочки**, файл — через стандартный ввод:

| Шаг | Результат |
|---|---|
| до установки: `openssl verify -CAfile /etc/ssl/certs/ca-certificates.crt /tmp/sbx-test.pem` | `error 20 at 0 depth lookup: unable to get local issuer certificate` |
| `sbx exec -u root ИМЯ -- tee /usr/local/share/ca-certificates/sbx-studio-test-ca.crt` (stdin — PEM центра) | 0,16 с |
| `sbx exec -u root ИМЯ -- update-ca-certificates` | 1,11 с; `2 added, 0 removed`, `Adding debian:proxy-ca.pem`, `Adding debian:sbx-studio-test-ca.pem`; зависимость `ca-certificates-java` обновляет и хранилище Java |
| после установки: та же `openssl verify` | `/tmp/sbx-test.pem: OK` |
| сервер агента после команд root | отвечает `200`; владелец `/tmp/opencode-service.log` — `agent:agent`, не изменился |

`sbx` при создании песочницы вносит собственный центр (`proxy-ca.pem`) — он
также присутствует в хранилище (подводный камень 53). Установка без пересборки
не требует ничего, кроме прав root и стандартного ввода.

## 3. Оболочка от root ломает запуск сервера агента — не делать так

Первый прогон (`run.py`) выполнял команды от root через `bash -c`: хук
автостарта `/etc/sandbox-persistent.sh` срабатывает и для root, и его журнал
`/tmp/opencode-service.log` получает владельца root. Последующие вызовы
оболочки от пользователя печатают `/etc/sandbox-persistent.sh: line 5:
/tmp/opencode-service.log: Permission denied`, и сервер агента не запускается
(60 с без ответа). Верный способ — команды от root без оболочки (пункт 2);
для уже «сломанной» песочницы — вернуть владельца журнала
(`sbx exec -u root ИМЯ -- chown agent:agent /tmp/opencode-service.log`) —
в пробе не проверялся.

## 4. Перезапуск сервера завершением процесса — не выяснен

`sbx exec ИМЯ -- pgrep -a -u agent opencode` → `183 /usr/local/share/npm-global/bin/opencode serve --service`;
`sbx exec ИМЯ -- pkill -f '[o]pencode serve'` (шаблон без самосовпадения) —
код 0, но порт не закрылся за 30 с; повторный кик — без ответа за 60 с, при
этом одиночный запрос в конце отвечал `200`. В том же прогоне и первый старт
сервера после кика занял больше минуты (раньше — 0,02–0,52 с): машина была
загружена тремя параллельными прогонами тестов. Замер повторяется без
нагрузки; до его результата перезапуск сервера агента после смены сертификатов
или провайдера считается открытым вопросом (как и `opencode service restart`,
который не действует на сервер хука — `tools/checks/f01_server/RESULTS.md`).

## Очистка

Пробные песочницы удалены (`sbx rm --force`, код 0); шаблоны, добавленные
`sbx` при создании из кита (`…/sbx-kit-src:kit-4450fb204b24`,
`…/sandbox-kit-assembled:fb0a4bb2912cdaae`), удалены (`sbx template rm --force`);
`sbx template ls` — 19 записей, как до проб. Тестовые ключи созданы и удалены
во временном каталоге хоста.
