import { defineConfig, devices } from '@playwright/test'

// Сквозные сценарии против настоящего ядра в демо-режиме (T-1.9.5).
// Ядро запускает `web/scripts/e2e-real.mjs`; окружение теста:
//   SBX_E2E_BASE_URL        — адрес ядра (http://127.0.0.1:<порт>);
//   SBX_E2E_BOOTSTRAP       — пропуск запуска (файл run/bootstrap.token);
//   SBX_E2E_DATA_DIR        — каталог данных ядра (демо-библиотека);
//   SBX_E2E_STORAGE_STATE   — файл сеанса (cookie) для проектов без setup;
//   E2E_LANG                — язык интерфейса прохода (ru | en).
// Проект `setup` входит по адресу с билетом один раз на проход и сохраняет
// cookie: обмен билета ограничен 10 попытками в минуту, остальные тесты
// идут с сохранённым сеансом без новых обменов. Сценарий входа — сам тест
// setup (00-auth.setup.ts), он же проверяет вход «без действий пользователя».

const baseURL = process.env.SBX_E2E_BASE_URL ?? 'http://127.0.0.1:5190'
const storageState = process.env.SBX_E2E_STORAGE_STATE || undefined
const english = process.env.E2E_LANG === 'en'

export default defineConfig({
  testDir: './e2e/real',
  // Один рабочий: сценарий использует общее состояние ядра (операции,
  // библиотека, настройки) — порядок важен и задан именами файлов.
  workers: 1,
  reporter: [['list']],
  timeout: 120_000,
  expect: { timeout: 15_000 },
  use: {
    baseURL,
    // Язык интерфейса по умолчанию — «авто», по языку браузера: браузер
    // получает язык прохода, первый экран ждём уже на нём
    locale: english ? 'en-US' : 'ru-RU',
    trace: 'retain-on-failure',
  },
  projects: [
    {
      name: 'setup',
      testMatch: /.*\.setup\.ts/,
    },
    {
      name: 'real-chromium',
      testIgnore: /.*\.setup\.ts/,
      use: { ...devices['Desktop Chrome'], storageState },
      dependencies: ['setup'],
    },
  ],
})
