// Статический каталог для режима-заглушки (VITE_API_MODE=mock): те же агенты
// и инструменты, что отдаёт ядро (FR-IMG-04, 5.2.8), с небольшим набором
// выпусков, чтобы сквозные сценарии могли выбирать версию и параметры.

import type { Catalog } from '../contracts'

export const MOCK_CATALOG: Catalog = {
  agents: [
    {
      id: 'opencode',
      title: 'OpenCode',
      summary:
        'Агент OpenCode с сервером на порту 4096: сервер запускается при старте оболочки.',
      versionKind: 'release-table',
      serverPort: 4096,
      releases: [
        { version: '2.5.1', releasedAt: '2026-12-09', default: true },
        { version: '2.5.0', releasedAt: '2026-12-09', default: false },
      ],
    },
    {
      id: 'shell',
      title: 'Shell',
      summary:
        'Образ без агента: только базовый шаблон и инструменты, сервер не устанавливается.',
      versionKind: 'none',
      serverPort: null,
      releases: [],
    },
  ],
  tools: [
    {
      id: 'dotnet',
      title: '.NET SDK',
      summary:
        'Официальный тарболл SDK Microsoft: ставится в /usr/share/dotnet, версия из метаданных выпусков.',
      versionKind: 'metadata',
      versionParam: 'sdk',
      paramsSchema: {
        type: 'object',
        properties: {
          sdk: {
            type: 'string',
            pattern: '^[0-9]+\\.[0-9]+\\.[0-9]{3}$',
            description:
              'Версия SDK, например 10.0.405; линия версии определяет канал метаданных.',
          },
        },
        required: ['sdk'],
        additionalProperties: false,
      },
      defaultParams: { sdk: '10.0.405' },
      releases: [
        { version: '10.0.405', releasedAt: '2026-12-08', default: true },
        { version: '10.0.404', releasedAt: '2026-12-05', default: false },
      ],
    },
    {
      id: 'python',
      title: 'Python',
      summary:
        'CPython из python-build-standalone: распаковывается в /usr/local, даёт python3 и pip3.',
      versionKind: 'fixed',
      versionParam: null,
      paramsSchema: {
        type: 'object',
        properties: {},
        additionalProperties: false,
      },
      defaultParams: {},
      releases: [],
    },
    {
      id: 'node',
      title: 'Node.js',
      summary:
        'Официальный дистрибутив Node.js: распаковывается в /usr/local, даёт node и npm.',
      versionKind: 'fixed',
      versionParam: null,
      paramsSchema: {
        type: 'object',
        properties: {},
        additionalProperties: false,
      },
      defaultParams: {},
      releases: [],
    },
  ],
}
