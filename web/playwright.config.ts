import { defineConfig, devices } from '@playwright/test'

// Порт dev-сервера — из того же источника, что и в vite.config.ts: параллельные
// рабочие деревья не переиспользуют чужие серверы. Базовый адрес можно
// переопределить окружением (например, для запуска против preview-сборки).
const devPort = Number(process.env.SBX_WEB_DEV_PORT ?? 5173)
const baseURL = process.env.SBX_WEB_BASE_URL ?? `http://127.0.0.1:${devPort}`

export default defineConfig({
  testDir: './e2e',
  reporter: [['list']],
  use: {
    baseURL,
    trace: 'on-first-retry',
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],
  webServer: {
    command: 'pnpm dev',
    url: baseURL,
    // Чужой сервер на порту — ошибка запуска, а не основа для тестов
    reuseExistingServer: false,
    env: {
      // Сквозные тесты идут на режиме-заглушке, без настоящего ядра
      VITE_API_MODE: 'mock',
      SBX_WEB_DEV_PORT: String(devPort),
    },
  },
})
