// Тесты языка интерфейса (NFR-L10N-01): язык ОС — из navigator.language;
// при старте интерфейса атрибут lang документа ставится по языку ОС, а не
// по константе из index.html.

import { afterEach, describe, expect, it, vi } from 'vitest'

import '@/app/i18n'
import { i18n, osLanguage } from './i18n'

/** Подменяет navigator.language на время проверки (jsdom — только чтение) */
function withNavigatorLanguage(language: string, run: () => void): void {
  const original = navigator.language
  Object.defineProperty(navigator, 'language', {
    value: language,
    configurable: true,
  })
  try {
    run()
  } finally {
    Object.defineProperty(navigator, 'language', {
      value: original,
      configurable: true,
    })
  }
}

afterEach(async () => {
  // Состояние документа и словаря не перетекает между проверками
  await i18n.changeLanguage('ru')
  document.documentElement.lang = 'ru'
})

describe('osLanguage (NFR-L10N-01)', () => {
  it('русская ОС — русский интерфейс', () => {
    withNavigatorLanguage('ru-RU', () => {
      expect(osLanguage()).toBe('ru')
    })
  })

  it('английская ОС — английский интерфейс', () => {
    withNavigatorLanguage('en-US', () => {
      expect(osLanguage()).toBe('en')
    })
  })

  it('прочие языки ОС — английский интерфейс', () => {
    withNavigatorLanguage('de-DE', () => {
      expect(osLanguage()).toBe('en')
    })
    withNavigatorLanguage('fr', () => {
      expect(osLanguage()).toBe('en')
    })
  })

  it('регистр и регион не мешают: RU, ru-BY → ru', () => {
    withNavigatorLanguage('RU', () => {
      expect(osLanguage()).toBe('ru')
    })
    withNavigatorLanguage('ru-BY', () => {
      expect(osLanguage()).toBe('ru')
    })
  })

  it('первое приближение до настроек — язык ОС, не константа index.html', async () => {
    // Повторная инициализация модуля: html lang выставлен как в index.html
    // («ru»), navigator.language подменён на «en-US». Свежий импорт должен
    // выбрать язык ОС и обновить атрибут документа.
    const original = navigator.language
    Object.defineProperty(navigator, 'language', {
      value: 'en-US',
      configurable: true,
    })
    try {
      vi.resetModules()
      document.documentElement.lang = 'ru'
      const { i18n: reloaded } = await import('./i18n')
      expect(reloaded.language).toBe('en')
      expect(document.documentElement.lang).toBe('en')
    } finally {
      Object.defineProperty(navigator, 'language', {
        value: original,
        configurable: true,
      })
    }
  })
})

