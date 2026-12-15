# Типизированный клиент API

Клиент `openapi-fetch` с типами из схемы OpenAPI ядра и клиент WebSocket
(10.6.5). Режим-заглушка — `mock/` (VITE_API_MODE=mock).

## Типы из схемы ядра

- `schema.d.ts` — сгенерировано `pnpm gen:api` (openapi-typescript) из
  `core/sbx_studio/api/openapi.json`. Файл в репозитории; после изменения
  контрактов ядра обновлять: пересобрать схему из `core/` (по образцу
  `core/tests/unit/app/test_create_app.py`: маршруты auth, system, settings
  и операции с префиксом `/api/v1`), закоммитить `openapi.json` и выполнить
  `pnpm gen:api`.
- `contracts.ts` — алиасы над `schema.d.ts` (SystemStatus, Operation,
  Settings…) и типы, которых в схеме нет: поток событий (SbxEvent,
  WsServerMessage/WsClientMessage) и журнал (LogLine, LogPage), потому что
  WebSocket и `format=text` OpenAPI не описывает.
- `paths.ts` больше нет: адреса и типы запросов берутся из `schema.d.ts`.
