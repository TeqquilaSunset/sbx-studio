import { defineConfig, mergeConfig } from 'vitest/config'

import viteConfig from './vite.config.ts'

export default mergeConfig(
  viteConfig,
  defineConfig({
    test: {
      environment: 'jsdom',
      setupFiles: ['./src/test/setup.ts'],
      include: ['src/**/*.test.{ts,tsx}'],
      // Модульные тесты идут на режиме-заглушке: без сети и настоящего ядра
      env: { VITE_API_MODE: 'mock' },
    },
  }),
)
