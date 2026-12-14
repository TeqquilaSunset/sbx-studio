import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  ACCENTS,
  applyTheme,
  readInitialSettings,
  resolveTheme,
  THEMES,
} from '@/shared/lib/theme'

interface MockMedia {
  matches: boolean
  listeners: Array<() => void>
  addEventListener: (kind: string, fn: () => void) => void
  removeEventListener: (kind: string, fn: () => void) => void
}

function stubMatchMedia(matches: boolean): MockMedia {
  const media: MockMedia = {
    matches,
    listeners: [],
    addEventListener(_kind, fn) {
      this.listeners.push(fn)
    },
    removeEventListener(_kind, fn) {
      this.listeners = this.listeners.filter((item) => item !== fn)
    },
  }
  vi.stubGlobal(
    'matchMedia',
    vi.fn().mockImplementation(() => media),
  )
  return media
}

describe('theme', () => {
  beforeEach(() => {
    document.documentElement.dataset.theme = 'light'
    document.documentElement.dataset.accent = 'blue'
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('начальные значения читаются из атрибутов index.html', () => {
    document.documentElement.dataset.theme = 'dark'
    document.documentElement.dataset.accent = 'plum'
    expect(readInitialSettings()).toEqual({ theme: 'dark', accent: 'plum' })
  })

  it('неизвестные атрибуты заменяются на безопасные значения по умолчанию', () => {
    document.documentElement.dataset.theme = 'night'
    document.documentElement.dataset.accent = 'crimson'
    expect(readInitialSettings()).toEqual({ theme: 'system', accent: 'blue' })
  })

  it('resolveTheme сверяет system с prefers-color-scheme', () => {
    stubMatchMedia(true)
    expect(resolveTheme('system')).toBe('dark')
    expect(resolveTheme('light')).toBe('light')
    stubMatchMedia(false)
    expect(resolveTheme('system')).toBe('light')
    expect(resolveTheme('dark')).toBe('dark')
  })

  it('applyTheme ставит оба атрибута без перезагрузки', () => {
    applyTheme({ theme: 'dark', accent: 'teal' })
    expect(document.documentElement.dataset.theme).toBe('dark')
    expect(document.documentElement.dataset.accent).toBe('teal')
  })

  it('при system тема следует за сменой prefers-color-scheme', () => {
    const media = stubMatchMedia(false)
    applyTheme({ theme: 'system', accent: 'blue' })
    expect(document.documentElement.dataset.theme).toBe('light')
    media.matches = true
    for (const listener of media.listeners) {
      listener()
    }
    expect(document.documentElement.dataset.theme).toBe('dark')
  })

  it('после явной темы наблюдение за system снимается', () => {
    const media = stubMatchMedia(false)
    const cancel = applyTheme({ theme: 'system', accent: 'blue' })
    expect(media.listeners).toHaveLength(1)
    applyTheme({ theme: 'light', accent: 'blue' })
    expect(media.listeners).toHaveLength(0)
    cancel()
    expect(media.listeners).toHaveLength(0)
  })

  it('перечни тем и акцентов согласованы', () => {
    expect(THEMES).toEqual(['system', 'light', 'dark'])
    expect(ACCENTS).toEqual(['blue', 'teal', 'plum', 'graphite'])
  })
})
