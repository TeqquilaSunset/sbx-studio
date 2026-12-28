// Тесты выбора языка записей каталога (T-3.13.91): английские тексты при en,
// запас на русские при отсутствии перевода, русский каталог без изменений.

import { describe, expect, it } from 'vitest'

import type { Catalog } from '../contracts'

import { localizeCatalog } from './catalog'

function catalog(): Catalog {
  return {
    agents: [
      {
        id: 'opencode',
        title: 'OpenCode (ru)',
        summary: 'Русское описание агента',
        titleEn: 'OpenCode Agent',
        summaryEn: 'English agent summary',
        versionKind: 'release-table',
        serverPort: 4096,
        releases: [],
      },
      {
        id: 'shell',
        title: 'Shell (ru)',
        summary: 'Русское описание оболочки',
        titleEn: null,
        summaryEn: null,
        versionKind: 'none',
        serverPort: null,
        releases: [],
      },
    ],
    tools: [
      {
        id: 'dotnet',
        title: '.NET (ru)',
        summary: 'Русское описание инструмента',
        titleEn: '.NET SDK',
        summaryEn: 'English tool summary',
        versionKind: 'metadata',
        versionParam: 'sdk',
        paramsSchema: {
          type: 'object',
          properties: {
            sdk: {
              type: 'string',
              title: 'Версия SDK',
              titleEn: 'SDK version',
              description: 'Русское пояснение',
              descriptionEn: 'English description',
            },
            channel: {
              type: 'string',
              description: 'Русское пояснение без перевода',
            },
          },
        },
        defaultParams: { sdk: '10.0.405' },
        releases: [],
      },
    ],
  }
}

describe('localizeCatalog', () => {
  it('для en берёт английские тексты, при отсутствии — русские', () => {
    const localized = localizeCatalog(catalog(), 'en')
    expect(localized.agents[0]?.title).toBe('OpenCode Agent')
    expect(localized.agents[0]?.summary).toBe('English agent summary')
    expect(localized.agents[1]?.title).toBe('Shell (ru)')
    expect(localized.agents[1]?.summary).toBe('Русское описание оболочки')
    expect(localized.tools[0]?.title).toBe('.NET SDK')
    expect(localized.tools[0]?.summary).toBe('English tool summary')
    const properties = localized.tools[0]?.paramsSchema['properties'] as Record<
      string,
      Record<string, unknown>
    >
    expect(properties.sdk?.description).toBe('English description')
    expect(properties.sdk?.title).toBe('SDK version')
    expect(properties.channel?.description).toBe(
      'Русское пояснение без перевода',
    )
  })

  it('для ru отдаёт исходный каталог', () => {
    const source = catalog()
    const localized = localizeCatalog(source, 'ru')
    expect(localized).toBe(source)
    expect(localized.agents[0]?.title).toBe('OpenCode (ru)')
  })
})
