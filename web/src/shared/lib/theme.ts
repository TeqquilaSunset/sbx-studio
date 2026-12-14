/*
   Тема и акцент (T-1.7.1, FR-APP-01). Состояние хранится в атрибутах
   html[data-theme] и html[data-accent]; переменные темы живут только в CSS.
   Начальные значения берутся из index.html, чтобы не было вспышки другой
   темы; смена — без перезагрузки.
*/

export const THEMES = ['system', 'light', 'dark'] as const
export type ThemeSetting = (typeof THEMES)[number]
export type ResolvedTheme = 'light' | 'dark'

export const ACCENTS = ['blue', 'teal', 'plum', 'graphite'] as const
export type Accent = (typeof ACCENTS)[number]

export interface ThemeAndAccent {
  theme: ThemeSetting
  accent: Accent
}

const DARK_QUERY = '(prefers-color-scheme: dark)'

export function isThemeSetting(
  value: string | undefined,
): value is ThemeSetting {
  return value === 'system' || value === 'light' || value === 'dark'
}

export function isAccent(value: string | undefined): value is Accent {
  return (ACCENTS as readonly string[]).includes(value ?? '')
}

export function prefersDark(): boolean {
  return typeof window.matchMedia === 'function'
    ? window.matchMedia(DARK_QUERY).matches
    : false
}

/** Системная настройка сворачивается в конкретную тему; остальные — как есть */
export function resolveTheme(theme: ThemeSetting): ResolvedTheme {
  if (theme === 'system') {
    return prefersDark() ? 'dark' : 'light'
  }
  return theme
}

/** Начальные значения — из атрибутов index.html */
export function readInitialSettings(): ThemeAndAccent {
  const { theme, accent } = document.documentElement.dataset
  return {
    theme: isThemeSetting(theme) ? theme : 'system',
    accent: isAccent(accent) ? accent : 'blue',
  }
}

let stopSystemWatch: (() => void) | null = null

/**
   Ставит атрибуты на html. При theme='system' следит за prefers-color-scheme
   и продолжает обновлять атрибут до явной смены темы; возвращает отмену
   наблюдения.
*/
export function applyTheme({ theme, accent }: ThemeAndAccent): () => void {
  const root = document.documentElement
  root.dataset.accent = accent
  stopSystemWatch?.()
  stopSystemWatch = null
  if (theme === 'system') {
    const media = window.matchMedia(DARK_QUERY)
    const sync = () => {
      root.dataset.theme = media.matches ? 'dark' : 'light'
    }
    sync()
    media.addEventListener('change', sync)
    stopSystemWatch = () => media.removeEventListener('change', sync)
  } else {
    root.dataset.theme = theme
  }
  return () => {
    stopSystemWatch?.()
    stopSystemWatch = null
  }
}
