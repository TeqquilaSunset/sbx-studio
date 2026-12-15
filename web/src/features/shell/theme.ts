// Выбор темы: минимальный переключатель светлой и тёмной. Полная система
// тем (светлая, тёмная, системная, акцент) — T-1.7.1; действие палитры
// переведут на неё без изменения интерфейса вызова.

export type ThemeChoice = 'light' | 'dark'

const STORAGE_KEY = 'sbx.theme'

export function currentTheme(): ThemeChoice {
  const stored = window.localStorage.getItem(STORAGE_KEY)
  if (stored === 'light' || stored === 'dark') return stored
  return window.matchMedia('(prefers-color-scheme: dark)').matches
    ? 'dark'
    : 'light'
}

export function applyTheme(choice: ThemeChoice): ThemeChoice {
  document.documentElement.classList.toggle('dark', choice === 'dark')
  window.localStorage.setItem(STORAGE_KEY, choice)
  return choice
}

export function toggleTheme(): ThemeChoice {
  return applyTheme(currentTheme() === 'dark' ? 'light' : 'dark')
}
