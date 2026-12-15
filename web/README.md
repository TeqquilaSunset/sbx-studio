# web — интерфейс sbx-studio

Vite + React 19 + TypeScript, Tailwind CSS 4, shadcn/ui, TanStack Router/Query, i18next (ru/en), Vitest, Playwright.

## Установка

```bash
pnpm install --frozen-lockfile
pnpm exec playwright install chromium   # один раз, для pnpm e2e
```

## Команды

`pnpm dev` — сервер разработки на http://127.0.0.1:5173 (порт — `SBX_WEB_DEV_PORT`, чтобы параллельные рабочие деревья не занимали один порт; прокси `/api` — в ядро, адрес ядра — `SBX_STUDIO_CORE_URL`, по умолчанию `http://127.0.0.1:52341`).
`pnpm build` — сборка в `dist/`; `pnpm preview` — просмотр сборки.
`pnpm lint` / `pnpm typecheck` / `pnpm format` / `pnpm format:check` — проверки кода.
`pnpm test` / `pnpm test:watch` — Vitest (идут на режиме-заглушке `VITE_API_MODE=mock`); `pnpm e2e` — Playwright против dev-сервера в режиме-заглушке (базовый адрес — `SBX_WEB_BASE_URL`, по умолчанию `http://127.0.0.1:${SBX_WEB_DEV_PORT:-5173}`; чужой сервер на порту — ошибка запуска).
`pnpm check:csp` — проверка `dist/index.html` на отсутствие инлайн-скриптов (требование 10.4.3).
