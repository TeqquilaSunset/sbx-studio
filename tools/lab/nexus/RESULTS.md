# Результаты проверок CH-20…CH-25 на стенде Nexus Repository 3

Дата: 14.12.2026. Стенд: `sonatype/nexus3:latest` = **Nexus Repository 3.99.2-01**
(repo digest `sha256:a42004464801b1d873efade58fc8b9a974bd2855362b0fd034eed9102a92c94b`, Java 25),
Docker Desktop 27.5.1, Windows 11, `sbx` v0.56.0 (server v0.56.0, api 0.61.0).
Описание стенда — `README.md` рядом. Значения паролей нигде не приведены (в `.lab.env`, в выводе — `***`).

## Сводка

| Проверка | Статус | Результат одной строкой |
|---|---|---|
| CH-20 Пуш тара без Docker Desktop | **работает** | Свой stdlib-клиент: 1,46 ГБ / 36 блобов, ~42 с суммарно (~35 МБ/с), digest сохраняется; `docker load` того же тара **не работает** («duplicates of file paths not supported») |
| CH-21 Пулл шаблона `sbx` из приватного реестра | **работает** | `--template 127.0.0.1:8083/…` по HTTP с секретом: тёплый пулл 7,3 с, холодный 1,19 ГБ — 19,9 с (~60 МБ/с); при сбое реестра — **молчаливый** откат к кешу |
| CH-22 Факты стенда | **собраны** | 3.99.2-01; OCI-репозитории **без коннектора** (только path-based/subdomain); raw: PUT 1,46 ГБ 17 с, GET 6 с, ranged GET → 206, sha256 совпал |
| CH-23 `--template` и allowedSources; внутренний ЦС | **ответы есть** | `--template` НЕ зависит от `kit.allowedSources` (работает с дефолтом); китовые операции — зависят; самоподписанный сертификат: TLS sbx принимает на loopback, но **учётные данные не отправляет**; настройки доверия/CA в `sbx settings` нет |
| CH-24 Каталог, подписи, referrers | **работает** | `_catalog`, `tags/list` ок; конфиг с 202 метками (~18 КБ) кладётся и читается — паспорт в подписях вмещается; Referrers API **есть в OCI-репозитории** (200 + `OCI-Subject`), **404 на docker-коннекторе** |
| CH-25 Кит v3 | **работает, с оговорками** | `kit push`/`validate` каталога `kit.yaml` не принимают (нужен `spec.yaml`; validate v3 зависает); buildx-путь: сборка+пуш через свой клиент работает, **образ кита годен как шаблон** (`--template` → песочница с dotnet 10.0.405 за 15,5 с); `kit pull/inspect` китов из Nexus блокирует allowlist |

## CH-20 — отправка OCI-layout тара в реестр без Docker Desktop

### Вариант А — собственный клиент (`push_oci.py`, только stdlib) — работает

Клиент читает тар (`oci-layout`, `index.json`, `blobs/sha256/*`) потоково, без распаковки на диск;
на каждый блоб: `HEAD /v2/<имя>/blobs/<digest>` (200 → скип), `POST /v2/<имя>/blobs/uploads/` (202 + Location),
затем монолитный `PUT <Location>&digest=…` (201) или chunked `PATCH` c `Content-Range` (проверено кусками 100 и 200 МБ),
в конце `PUT /v2/<имя>/manifests/<тег>`. Аутентификация — прямой Basic; Bearer-танец не понадобился
(Nexus-коннектор принимает Basic сразу, аноним получает 401 c `WWW-Authenticate: Bearer`).

Замеры реального тара `dotnet10-1.0.0.tar` (1 462 979 072 Б, 36 блобов, манифест
`sha256:8b2fc542416369026e1d438ad35bc7ba47f099ce05778942e5654a10250e0a08`, 7 432 Б):

| Пуш | Куда | Время | Скорость | Скип | По сети |
|---|---|---|---|---|---|
| 1 (chunked 100 МБ) | OCI-репо `sbx-templates` (path-based, 8081) | 40 с, оборвался на 26-м блобе | 60–80 МБ/с | — | ~1,37 ГБ |
| 2 (докачка) | туда же | 2,4 с | 42 МБ/с | 24 | 94,9 МБ (12 блобов) |
| 3 (chunked 100 МБ) | docker-репо `sbx-docker` (коннектор 8083) | 19 с | 77 МБ/с | 0 | 1 462,9 МБ (36) |
| 4 (образ кита, 1,37 ГБ, chunked 200 МБ) | `sbx-docker` | 5,5 с | 74,6 МБ/с | 18 | 411,8 МБ |

- Обрыв пуша 1: `WinError 10060` на uploads без ошибки на стороне Nexus (контейнер жив, логи чистые) —
  сбой прокси-порта Docker Desktop на длинных передачах. Докачка через HEAD-чек сработала
  идеально (вторая попытка догрузила только недостающее).
- Digest: `GET /v2/dotnet10/manifests/1.0.0` возвращает тело, чей sha256 равен `Docker-Content-Digest`
  и digest'у пуша (`8b2fc542…`), 200. Идентично на обоих репозиториях.
- Исходный тег: тар несёт legacy `RepoTags: [dotnet10:1.0.0]` и аннотацию
  `io.containerd.image.name: docker.io/library/dotnet10:1.0.0`. Новые ссылки назначаются клиентом при пуше:
  `127.0.0.1:8081/repository/sbx-templates/dotnet10:1.0.0` (OCI path-based) и `127.0.0.1:8083/dotnet10:1.0.0`
  (коннектор). Digest не меняется — тег/пространство — чисто клиентская операция.
- Дедупликация между репозиториями: при пуше в `sbx-docker` после `sbx-templates` — 0 скип
  (между форматами `oci` и `docker` блобы не переиспользуются по HEAD); в том же репозитории
  `sbx-docker` пуш кит-образа с общими слоями — 18 скип. Повторная публикация того же тара
  в другой репозиторий блобов не экономит.

### Вариант Б — `docker load` + `docker push` — не работает

`docker load -i dotnet10-1.0.0.tar` (Docker Desktop 27.5.1) через 63 с:
`duplicates of file paths not supported` — образ не загружен, пушить нечего.
Тар от `sbx template save` Docker 27.5.1 обратно не принимает. Вариант Б для шаблонов
отпадает без пересборки тара.

## CH-21 — загрузка шаблона из приватного реестра через `sbx`

Секрет: `sbx secret set --registry 127.0.0.1:8083 --username labpush --password-stdin`
→ «Saved registry secret 127.0.0.1:8083 (host only)». Строка «✓ registry 127.0.0.1:8083 —
using stored credentials» появляется в выводе при фактической загрузке.

Хосты (пулл выполняется на хосте, не в песочнице; публиковать 8083 на 0.0.0.0 не нужно):

| Ссылка | Итог |
|---|---|
| `127.0.0.1:8083/dotnet10:1.0.0` | работает |
| `localhost:8083/…` | работает; ключ секрета привязан к точному имени хоста (для `localhost` нужен свой секрет; без него 403) |
| `gateway.docker.internal:8083/…` | не резолвится на Windows-хосте → `error: pull failed` |
| `host.docker.internal:8083/…` | не резолвится на Windows-хосте → `error: pull failed` |
| `127.0.0.1:8081/repository/sbx-templates/…` (OCI path-based) | стандартным клиентом не работает: `/v2/` в корне главного порта — 404 |

Замеры (`sbx create --name sbxstudio-probe-reg --template … --pull … shell`):

| Сценарий | Время | Наблюдение |
|---|---|---|
| Тёплый пулл dotnet10:1.0.0 (35 блобов уже в хранилище, скачано 65 МБ) | 7,3 с | построчный прогресс «downloaded»/«already present» с размерами |
| Холодный пулл свежего образа 1,19 ГБ (1 слой) | 19,9 с | ~60 МБ/с включая распаковку erofs; `--no-progress` подавляет прогресс |
| Холодный пулл «слоя» из случайных байт без tar-структуры | ~7 с | скачивание ок, распаковка отклонена: `erofs: tarerofs_parse_tar() … invalid chksum` — sbx валидирует слои |
| `--pull never`, Nexus остановлен | 4,4 с | кеш используется, ошибки нет |
| `--pull missing`, Nexus остановлен | 4,7 с | кеш используется |
| `--pull always`, Nexus остановлен, образ в кеше | 4,2–4,8 с | **молчаливый** откат к кешу: в access-логе Nexus 401/недоступность, в выводе sbx предупреждений нет |
| `--pull always`, без секрета, образ в кеше | 4,2 с | сразу после `secret rm` пулл шёл с учётными данными (демон кеширует сессию; в access-логе labpush); после `sbx daemon restart` — анонимный 401 и снова молчаливый кеш |
| `--pull always`, без секрета, свежий образ | 3,6 с | `error: request failed: 403 Forbidden: pull failed for image "127.0.0.1:8083/synth:1"`, код выхода 1 |
| С секретом, свежий образ (не песочница) | 3,6 с | блобы скачаны, image ready, старт контейнера не удался — синтетический образ не является rootfs песочницы (пулл корректен) |

HTTPS (локальный TLS-терминатор `tls_proxy.py` на 8443, самоподписанный сертификат CN=localhost):

- TLS-рукопожатие sbx принимает без предупреждений (на loopback сертификат не проверяется —
  согласуется с описанием `platform.images.registryMirror`: «loopback … without certificate verification»).
- Анонимные запросы идут, но после 401-челленджа sbx **не отправляет учётные данные**: ни запроса токена,
  ни Basic-повтора (в логе прокси только анонимные HEAD). С `--registry-auth-endpoint https://127.0.0.1:8443`
  поведение не меняется. Итог: `error: pull failed`.
- При этом по **чистому HTTP на loopback** учётные данные отправляются, несмотря на дефолт
  `secret.allowPlaintextHTTP=none` (в access-логе Nexus запросы с labpush по http://127.0.0.1:8083).

## CH-22 — факты стенда

- Версия: Nexus Repository **3.99.2-01** (образ `sonatype/nexus3:latest`); первый старт до готовности ~30 с,
  рестарт с существующими данными ~1 мин (реконсилиация).
- EULA: до принятия `POST /service/rest/v1/system/eula {"accepted":true,"disclaimer":"<текст из GET>"}`
  **все** репозиторные и UI-эндпоинты отдают 403 «You must accept the End User License Agreement…»;
  коннекторы слушают порты, но отвечают пустым ответом. Обязательный шаг развёртывания 3.99.
- Форматы: `oci` (hosted), `docker` (hosted), `raw` (hosted) созданы через REST API
  (`POST /service/rest/v1/repositories/{oci,docker,raw}/hosted`). Обязательные поля OCI:
  `storage.writePolicy`, `oci.forceBasicAuth`, `oci.v1Enabled` (без них 400).
- Маршрутизация:
  - Формат **docker**: коннектор-порт (8083) — `/v2/` в корне, ссылка `хост:порт/<образ>:<тег>`;
    также path-based на главном порту `http://127.0.0.1:8081/repository/sbx-docker/v2/…`.
  - Формат **oci**: **коннектор-порт не поддерживается** — `docker.httpPort` принимается при создании,
    но не сохраняется и порт не слушается (проверено netstat и PUT-апдейтом). Доступны
    path-based `…/repository/<имя>/v2/…` и subdomain. Для стандартных клиентов (всегда ходят на `/v2/`
    корня) OCI-репозиторий без своего домена недоступен — для sbx-шаблонов в Nexus нужен
    docker-формат с коннектором.
  - `/v2/…` в корне главного порта 8081 — 404 для всех путей.
- Аутентификация: Basic (имя+пароль) работает и на главном порту, и на коннекторе; Bearer-танец
  не обязателен. Анонимный доступ выключен глобально → 401 с Bearer-челленджем. Включены realm'ы
  `DockerToken` и `OciBearerToken` (в 3.99 это два разных realm'а).
- Пользователь: `labpush` с ролью на 3 репозитория (`nx-repository-view-<формат>-<репо>-read/browse/add/edit`).
- Raw: `PUT /repository/sbx-tars/dotnet10-1.0.0.tar` → 201, 1 462 979 072 Б за **17 с** (~86 МБ/с).
  `HEAD` отдаёт корректный `Content-Length` и ETag (заголовка `Accept-Ranges` нет).
  `GET` с `Range: bytes=0-1048575` → **206**, 1 МБ — докачка при чтении поддерживается.
  Полный `GET` 1,46 ГБ — **6 с** (~244 МБ/с), sha256 совпал с исходником
  (`97fd67a31ea9196b67d4514c7a0320a224271e2fdc971794a65b1e8ab40a0253`).

## CH-23 — `--template` и `kit.allowedSources`; внутренний ЦС

- `--template` от `kit.allowedSources` **не зависит**: пулл шаблона `127.0.0.1:8083/dotnet10:1.0.0`
  выполнен при дефолтном `kit.allowedSources = ["docker.io/","dhi.io/"]`, настройка не менялась.
- Китовые операции — зависят: `sbx kit inspect` / `sbx kit pull` артефакта
  `127.0.0.1:8083/dotnet10-kit:1.0.0` отклоняются: «its source is not in your allowlist;
  current kit.allowedSources: docker.io/, dhi.io/» с подсказкой добавить префикс издателя.
- Доверие к внутреннему ЦС: настроек CA/доверия для реестров в `sbx settings ls` нет
  (есть только `tls.allowNegativeSerial`, `tls.postQuantumKeyExchange`, `secret.allowPlaintextHTTP`,
  `platform.images.registryMirror`). Поведение с самоподписанным сертификатом — см. CH-21:
  на loopback TLS принимается без проверки, но учётные данные не отправляются; `kit push` строже —
  жёсткий `x509: certificate signed by unknown authority`. Для Nexus за корпоративным ЦС сертификат
  должен быть доверенным на уровне ОС; приложению нужно объяснение и инструкция (как в 11.8).

## CH-24 — каталог и паспорт

- `GET /v2/_catalog` → `{"repositories":["bigclean","dotnet10","labels","synth","tiny"]}` (коннектор 8083).
- `GET /v2/dotnet10/tags/list` → `{"name":"dotnet10","tags":["1.0.0"]}`. Размеры образов через
  registry API не отдаются (`_catalog` и `tags/list` без размеров; манифест — 7 432 Б).
- Подписи конфигурации: синтетический конфиг с 202 метками (`io.sbx-studio.*`, из них 200 по ~60 Б)
  — 18 068 Б — отправлен и прочитан обратно без потерь. **Паспорт в подписях конфига вмещается с запасом** (11.5.2).
- Referrers:
  - OCI-репозиторий (path-based): `GET /v2/<имя>/referrers/<digest>` → 200,
    `{"schemaVersion":2,"manifests":[],"mediaType":"application/vnd.oci.image.index.v1+json"}`;
    после `PUT` манифеста-артефакта с `subject` → 201 + ответный заголовок `OCI-Subject`,
    артефакт появляется в списке с `artifactType`, `digest`, `size`.
  - Docker-репозиторий (коннектор): тот же путь → **404 HTML** (Referrers API не поддержан),
    фолбэк-теги `sha256-<hex>` не создаются. Для провенанса китов (fact 8 из 11.2) нужен OCI-репозиторий
    или фолбэк-схема на стороне клиента.

## CH-25 — киты

- `sbx kit validate <каталог v3 с kit.yaml>`: **зависает** (>6 мин, процесс убит; в выводе «building…» —
  валидатор запускает сборку через buildx). Для v3-каталогов не пригоден.
- `sbx kit push <каталог v3>`: отказ до сети — `error: invalid artifact: spec.yaml (or spec.yml)
  is required`. **`kit push` принимает только каталоги китов v1/v2 со `spec.yaml`; для v3 путь — buildx** (fact 7 подтверждён).
- `sbx kit push <минимальный кит v2>` (`spec.yaml`: `schemaVersion:"2"`, `kind: sandbox`, `name`,
  `sandbox.image`): каталог принимается, но пуш идёт **принудительно на https** — на HTTP-стенд:
  `Post "https://127.0.0.1:8083/v2/lab-minikit/blobs/uploads/": http: server gave HTTP response to
  HTTPS client`; через TLS-прокси с самоподписанным сертификатом:
  `tls: failed to verify certificate: x509: certificate signed by unknown authority`.
  `kit push` требует доверенного HTTPS; на локальный HTTP-стенд киты не публикуются.
- Официальный v3-маршрут: `docker buildx build <kit dir> -f kit.yaml -t … --output type=oci,dest=…`
  — сборка успешна (по кешу 12,5 с). Пуш самим buildx из docker-desktop VM не попадает на
  `127.0.0.1` хоста (connection refused; с хоста нужны HTTPS и `docker login` — не проверялось).
  Полученный OCI-тар (1 397 681 664 Б, манифест кита 15 959 Б) отправлен в стенд своим клиентом
  как `127.0.0.1:8083/dotnet10-kit:1.0.0` (манифест `sha256:70eb4d615129…`, 18 скип по общим слоям).
- **Образ кита годен как шаблон**: `sbx create --template 127.0.0.1:8083/dotnet10-kit:1.0.0 shell`
  — песочница создана за 15,5 с (блобы частично из кеша), внутри `dotnet --version` → `10.0.405`,
  стадия кита на месте (`/usr/share/sandbox/kit/kit`). Использование как кита (`--kit`,
  `kit pull/inspect`) требует записи в `kit.allowedSources` (см. CH-23).
- Провенанс: путь referrers на OCI-репозитории подтверждён вручную (CH-24); `sbx kit provenance`
  против стенда не выполнялся (заблокирован allowlist/HTTPS).

## Влияние на конструкцию `docs/11-registries.md` (главное)

1. **Вариант А (свой OCI-клиент) подтверждён**: 1,46 ГБ публикуется за ~40 с с докачкой и без Docker
   Desktop; `docker load` тара от `sbx template save` сломан в Docker 27.5.1 — вариант Б не запасной.
2. **Формат репозитория для шаблонов — docker с коннектором**, не OCI: OCI-репозитории Nexus 3.99.2
   не имеют коннектор-порта и недоступны стандартным клиентам (fact 12 из 11.2 требует уточнения);
   Referrers API есть только у OCI-репозиториев — для провенанса китов нужен второй (OCI) репозиторий.
3. **Тихий откат кеша в sbx**: при недоступности/401 реестра `sbx create` молча использует кеш
   без предупреждения — сценарию R-4 и экрану публикации нужен собственный контроль digest/доступности,
   выводу sbx доверять нельзя.
4. Паспорт в подписях конфига вмещается (202 метки ~18 КБ читаются обратно) — конструкция 11.5.2 рабочая.
5. Учётные данные: Basic работает без Bearer-танца; демон sbx кеширует сессию после `secret rm`
   до перезапуска демона; по HTTP на loopback креды отправляются, по HTTPS с недоверенным
   сертификатом — нет.
