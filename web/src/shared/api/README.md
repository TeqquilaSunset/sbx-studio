# Типизированный клиент API

Клиент `openapi-fetch` с типами из схемы OpenAPI ядра и клиент WebSocket
(10.6.5). Режим-заглушка — `mock/` (VITE_API_MODE=mock). Все адреса и разбор
ошибок — только здесь; экраны вызывают методы `SbxApi` (10.10.3).

## Устройство

- `schema.d.ts` — сгенерировано `pnpm gen:api` (openapi-typescript) из
  `schemas/openapi.json` — схемы API, которую ядро собирает из корня композиции
  (`tools/gen_schemas.py`, все маршруты `/api/v1`). Файл в репозитории; после
  изменения контрактов ядра: перегенерировать схему
  (`uv run --project core python tools/gen_schemas.py`), выполнить `pnpm gen:api`
  и закоммитить оба файла. Шаг конвейера `pnpm gen:api:check` падает при
  расхождении.
- `contracts.ts` — алиасы над `schema.d.ts` (SystemStatus, Operation,
  DocumentSummary, LibraryOut…) и типы, которых в схеме нет: поток событий
  (SbxEvent, WsServerMessage/WsClientMessage), журнал (LogLine, LogPage) и
  структура render.json (RenderManifest — схема отдаёт её как объект).
- `client.ts` — интерфейс `SbxApi` (вся поверхность: настройки, операции,
  библиотеки, сеть, образы, рендер, браузер каталогов), реализация HTTP
  (`createHttpApi`, один `createClient<paths>`) и соединение событий.
- `mock/` — режим-заглушка без ядра: `mock-api.ts` — полная реализация
  `SbxApi` над настройками и операциями в памяти; `world.ts` — мир документов
  (группы, образы, рендер). Мир тянет зависимость `yaml`, поэтому подключается
  ленивым `import()` внутри проверки `VITE_API_MODE === 'mock'` — в
  производственной сборке ветка вырезается и `yaml` в чанки не попадает.
- `queries.ts` — хуки TanStack Query над `api.*`; `events.ts` — мост событий в
  кеш запросов; `session.ts` — вход по билету из фрагмента адреса (10.4.1).
- `core-codes.test.ts` (в `src/locales/`) — сверка «коды ядра ⊆ словари»:
  сканирует исходники ядра и падает, если новый код без перевода.
