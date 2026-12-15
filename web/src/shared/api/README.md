# Типизированный клиент API

Клиент `openapi-fetch` с типами из схемы OpenAPI ядра и клиент WebSocket
(10.6.5). Режим-заглушка — `mock/` (VITE_API_MODE=mock).

## Типы из схемы ядра

- `schema.d.ts` — сгенерировано `pnpm gen:api` (openapi-typescript) из
  `schemas/openapi.json` — схемы API, которую ядро собирает из корня композиции
  (`tools/gen_schemas.py`, все маршруты `/api/v1`). Файл в репозитории; после
  изменения контрактов ядра: перегенерировать схему
  (`uv run --project core python tools/gen_schemas.py`), выполнить `pnpm gen:api`
  и закоммитить оба файла. Шаг конвейера `pnpm gen:api:check` падает при
  расхождении.
- `contracts.ts` — алиасы над `schema.d.ts` (SystemStatus, Operation,
  Settings…) и типы, которых в схеме нет: поток событий (SbxEvent,
  WsServerMessage/WsClientMessage) и журнал (LogLine, LogPage), потому что
  WebSocket и `format=text` OpenAPI не описывает.
- `paths.ts` больше нет: адреса и типы запросов берутся из `schema.d.ts`.
