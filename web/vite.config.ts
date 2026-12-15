import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { fileURLToPath, URL } from 'node:url'
import { defineConfig } from 'vite'

// Порт dev-сервера — из окружения: параллельные рабочие деревья держат
// свои серверы на разных портах и не переиспользуют чужие
const devPort = Number(process.env.SBX_WEB_DEV_PORT ?? 5173)

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  server: {
    host: '127.0.0.1',
    port: devPort,
    strictPort: true,
    proxy: {
      '/api': {
        // Адрес ядра задаётся окружением; значение по умолчанию — для разработки
        target: process.env.SBX_STUDIO_CORE_URL ?? 'http://127.0.0.1:52341',
        ws: true,
      },
    },
  },
  build: {
    // Современные браузеры: Chromium (в том числе Electron 45), Firefox, Safari
    target: ['chrome130', 'firefox135', 'safari18'],
  },
})
