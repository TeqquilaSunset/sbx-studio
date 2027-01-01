import { defineConfig, devices } from '@playwright/test'

// Дымовой проход режима сотрудника против настоящего ядра в демо-режиме
// с чистым каталогом данных (T-3.14.1, T-3.14.2, T-3.14.27). Ядро запускает
// web/scripts/e2e-real.mjs; окружение — то же, что у полного прохода
// (playwright.real.config.ts): SBX_E2E_BASE_URL, SBX_E2E_BOOTSTRAP,
// SBX_E2E_DATA_DIR, SBX_E2E_STORAGE_STATE, E2E_LANG, SBX_E2E_MODE=employee.

const baseURL = process.env.SBX_E2E_BASE_URL ?? 'http://127.0.0.1:5190'
const storageState = process.env.SBX_E2E_STORAGE_STATE || undefined
const english = process.env.E2E_LANG === 'en'

export default defineConfig({
  testDir: './e2e/employee',
  workers: 1,
  reporter: [['list']],
  timeout: 120_000,
  expect: { timeout: 15_000 },
  use: {
    baseURL,
    locale: english ? 'en-US' : 'ru-RU',
    trace: 'retain-on-failure',
  },
  projects: [
    {
      name: 'setup',
      testMatch: /.*\.setup\.ts/,
    },
    {
      name: 'employee-chromium',
      testIgnore: /.*\.setup\.ts/,
      use: { ...devices['Desktop Chrome'], storageState },
      dependencies: ['setup'],
    },
  ],
})
