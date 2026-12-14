/*
   React-контекст над атрибутами темы (T-1.7.1). Состояние интерфейсное:
   ни localStorage, ни сети. Провайдер монтируется в корне маршрутов.
*/
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react'

import {
  ACCENTS,
  THEMES,
  applyTheme,
  readInitialSettings,
  resolveTheme,
  prefersDark,
  type Accent,
  type ResolvedTheme,
  type ThemeSetting,
} from '@/shared/lib/theme'

interface ThemeContextValue {
  /** Выбранная тема: системная или явная */
  theme: ThemeSetting
  /** Тема с учётом prefers-color-scheme */
  resolvedTheme: ResolvedTheme
  setTheme: (theme: ThemeSetting) => void
  accent: Accent
  setAccent: (accent: Accent) => void
}

const ThemeContext = createContext<ThemeContextValue | null>(null)

interface ThemeAndAccentState {
  theme: ThemeSetting
  accent: Accent
}

function usePrefersDark(): boolean {
  const [dark, setDark] = useState(prefersDark)
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') {
      return
    }
    const media = window.matchMedia('(prefers-color-scheme: dark)')
    const sync = () => {
      setDark(media.matches)
    }
    media.addEventListener('change', sync)
    return () => {
      media.removeEventListener('change', sync)
    }
  }, [])
  return dark
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [settings, setSettings] =
    useState<ThemeAndAccentState>(readInitialSettings)
  const dark = usePrefersDark()

  useEffect(() => {
    return applyTheme(settings)
  }, [settings])

  const setTheme = useCallback((theme: ThemeSetting) => {
    setSettings((prev) => ({ ...prev, theme }))
  }, [])

  const setAccent = useCallback((accent: Accent) => {
    setSettings((prev) => ({ ...prev, accent }))
  }, [])

  const value = useMemo<ThemeContextValue>(
    () => ({
      theme: settings.theme,
      resolvedTheme:
        settings.theme === 'system'
          ? dark
            ? 'dark'
            : 'light'
          : settings.theme,
      setTheme,
      accent: settings.accent,
      setAccent,
    }),
    [settings, dark, setTheme, setAccent],
  )

  return <ThemeContext value={value}>{children}</ThemeContext>
}

function useThemeContext(hook: string): ThemeContextValue {
  const value = useContext(ThemeContext)
  if (!value) {
    throw new Error(`${hook} используется вне ThemeProvider`)
  }
  return value
}

/** Тема: текущая, разрешённая и смена без перезагрузки */
export function useTheme(): {
  theme: ThemeSetting
  resolvedTheme: ResolvedTheme
  setTheme: (theme: ThemeSetting) => void
} {
  const { theme, resolvedTheme, setTheme } = useThemeContext('useTheme')
  return { theme, resolvedTheme, setTheme }
}

/** Акцент: текущий и смена без перезагрузки */
export function useAccent(): {
  accent: Accent
  setAccent: (accent: Accent) => void
} {
  const { accent, setAccent } = useThemeContext('useAccent')
  return { accent, setAccent }
}

export { ACCENTS, THEMES }
