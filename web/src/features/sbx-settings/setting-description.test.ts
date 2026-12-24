// Описания настроек sbx на русском и английском (FR-SET-01, T-3.12.31):
// ключ словаря по ключу настройки, полнота словаря для записи settings ls
// и ключей заглушки, запасное описание из API для неизвестного ключа.

import { afterEach, describe, expect, it } from 'vitest'

import { i18n } from '@/app/i18n'
import '@/app/i18n-namespaces'
import settingsRecord from '../../../../fixtures/sbx/settings-ls.json'

import {
  settingDescription,
  settingDescriptionKey,
} from './setting-description'

interface SettingsEntry {
  key: string
  description: string
}

const entries = JSON.parse(settingsRecord.stdout) as SettingsEntry[]

/** Ключи заглушки web/src/shared/api/mock/sbx-settings.ts */
const MOCK_KEYS = [
  'proxy',
  'proxy.exclusions',
  'telemetry.disabled',
  'daemon.metrics',
  'builder.parallel_jobs',
  'agent.retry_backoff',
  'sandbox.image',
  'kit.sources',
  'diagnostics.upload',
  'agent.env',
]

afterEach(async () => {
  await i18n.changeLanguage('ru')
})

describe('settingDescriptionKey', () => {
  it('точки и прочие знаки вне букв, цифр, _ и - заменяются на _', () => {
    expect(settingDescriptionKey('proxy.daemon')).toBe(
      'sbxSettings.descriptions.proxy_daemon',
    )
    expect(settingDescriptionKey('kit.shortcuts.docker-agent')).toBe(
      'sbxSettings.descriptions.kit_shortcuts_docker-agent',
    )
  })
})

describe('словарь описаний', () => {
  it('у каждого ключа записи и заглушки есть непустое описание в ru и en', async () => {
    const keys = [...entries.map((entry) => entry.key), ...MOCK_KEYS]
    for (const language of ['ru', 'en'] as const) {
      await i18n.changeLanguage(language)
      for (const key of keys) {
        const dictionaryKey = settingDescriptionKey(key)
        expect(
          i18n.exists(dictionaryKey, { ns: 'settings' }),
          `${language}: ${key}`,
        ).toBe(true)
        expect(
          i18n.t(dictionaryKey, { ns: 'settings' }).trim().length,
          `${language}: ${key}`,
        ).toBeGreaterThan(0)
      }
    }
  })

  it('английское описание совпадает с записью sbx без изменений', async () => {
    await i18n.changeLanguage('en')
    for (const entry of entries) {
      expect(
        i18n.t(settingDescriptionKey(entry.key), { ns: 'settings' }),
        entry.key,
      ).toBe(entry.description)
    }
  })
})

describe('settingDescription', () => {
  it('известный ключ переводится, неизвестный показывает описание из API', () => {
    const t = i18n.getFixedT('ru', 'settings')
    expect(settingDescription(t, 'proxy.daemon', 'fallback')).toBe(
      'Вышестоящий прокси для демона и поддерживаемого исходящего трафика CLI хоста (переопределяет proxy).',
    )
    expect(settingDescription(t, 'future.key', 'English fallback')).toBe(
      'English fallback',
    )
  })
})
