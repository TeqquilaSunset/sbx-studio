# Лабораторный стенд Nexus Repository 3 (sbx-studio)

Одноразовый стенд для проверок CH-20…CH-25 (`docs/09-implementation-plan.md`, раздел 9.4).
Всё живёт в этой папке; ничего в системе, кроме Docker-контейнера/volume и временных
объектов `sbx`, стенд не трогает.

## Состав

| Что | Значение |
|---|---|
| Образ | `sonatype/nexus3:latest` (при развёртывании 14.12.2026 — **3.99.2-01**, digest `sha256:a4200446…`) |
| Контейнер | `sbxstudio-lab-nexus` (compose-проект `nexus`) |
| Volume | `sbxstudio-lab-nexus-data` → `/nexus-data` (переживает остановку) |
| UI/API | `http://127.0.0.1:8081` — UI, REST API и path-based `/repository/<имя>/v2/…` |
| Коннектор docker | `127.0.0.1:8083` — репозиторий `sbx-docker` (порт-коннектор: один репозиторий = один порт) |
| Порт 8082 | Не используется: OCI-репозитории Nexus 3.99.2 не имеют HTTP-коннектора (проверено, факт CH-22) |

Репозитории стенда: `sbx-templates` (формат **oci**, hosted, ALLOW), `sbx-docker`
(формат **docker**, hosted, ALLOW, коннектор 8083), `sbx-tars` (**raw**, hosted, ALLOW).
Плюс предустановленные демо-репозитории Nexus (maven, nuget) — не используются.

Пользователи: `admin` и `labpush` (роль `sbx-lab-rw` на три репозитория выше).
Анонимный доступ выключен. Docker Bearer Token Realm и OCI Bearer Token Realm включены,
но коннектор принимает и прямой Basic.

Секреты — в `.lab.env` (в `.gitignore`). Пароли никогда не попадают в логи и
`RESULTS.md` (там `***`).

## Как пользоваться

```bash
cd tools/lab/nexus

# запустить (из остановленного состояния, volume сохранён)
docker compose up -d
# первый старт после reset: Nexus принимает EULA через
#   GET  /service/rest/v1/system/eula  -> disclaimer
#   POST /service/rest/v1/system/eula  {"accepted":true,"disclaimer":"..."}
# готовность: curl http://127.0.0.1:8081/service/rest/v1/status -> 200 (1–2 мин)

# остановить (volume остаётся, состояние репозиториев сохраняется)
docker compose stop

# сброс полностью
docker compose down -v
```

Восстановление стенда с нуля (после `down -v`): `docker compose up -d`, принять EULA
(см. выше), выполнить `setup-*.sh`-шаги из `RESULTS.md` (репозитории, роль, пользователь),
заново задать пароли в `.lab.env`.

## Файлы

| Файл | Назначение |
|---|---|
| `docker-compose.yml` | Стенд: образ, порты, volume |
| `.lab.env` | Учётные данные лабы (в `.gitignore`, не коммитится) |
| `push_oci.py` | Собственный OCI Distribution-клиент (CH-20): пуш OCI-layout тара без Docker |
| `make_synth.py` | Генератор синтетического OCI-тара (крошечный / с N метками для CH-24) |
| `tls_proxy.py` | Локальный TLS-терминатор (CH-21/CH-23, HTTPS поверх HTTP-коннектора) |
| `captures/` | Сырые ответы стенда и логи проверок (без секретов) |
| `scratch/` | Временные тары/черновики китов, можно удалять |
| `RESULTS.md` | Итоги проверок CH-20…CH-25 |
