import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { ThemeProvider, useAccent, useTheme } from '@/shared/lib/theme-context'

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

function Probe() {
  const { theme, resolvedTheme, setTheme } = useTheme()
  const { accent, setAccent } = useAccent()
  return (
    <div>
      <span data-testid="state">
        {theme} {resolvedTheme} {accent}
      </span>
      <button onClick={() => setTheme('dark')}>тёмная</button>
      <button onClick={() => setTheme('system')}>системная</button>
      <button onClick={() => setAccent('graphite')}>графит</button>
    </div>
  )
}

describe('ThemeContext', () => {
  beforeEach(() => {
    document.documentElement.dataset.theme = 'light'
    document.documentElement.dataset.accent = 'blue'
    stubMatchMedia(false)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('начальное состояние — из атрибутов html', () => {
    document.documentElement.dataset.theme = 'dark'
    document.documentElement.dataset.accent = 'plum'
    render(
      <ThemeProvider>
        <Probe />
      </ThemeProvider>,
    )
    expect(screen.getByTestId('state')).toHaveTextContent('dark dark plum')
  })

  it('смена темы и акцента обновляет атрибуты без перезагрузки', async () => {
    const user = userEvent.setup()
    render(
      <ThemeProvider>
        <Probe />
      </ThemeProvider>,
    )
    await user.click(screen.getByRole('button', { name: 'тёмная' }))
    expect(document.documentElement.dataset.theme).toBe('dark')
    await user.click(screen.getByRole('button', { name: 'графит' }))
    expect(document.documentElement.dataset.accent).toBe('graphite')
    expect(screen.getByTestId('state')).toHaveTextContent('dark dark graphite')
  })

  it('system отражает prefers-color-scheme и реагирует на его смену', async () => {
    const user = userEvent.setup()
    render(
      <ThemeProvider>
        <Probe />
      </ThemeProvider>,
    )
    await user.click(screen.getByRole('button', { name: 'системная' }))
    expect(screen.getByTestId('state')).toHaveTextContent('system light')
    // Тот же медиа-объект, что слушают провайдер и applyTheme
    const media = window.matchMedia(
      '(prefers-color-scheme: dark)',
    ) as unknown as MockMedia
    act(() => {
      media.matches = true
      for (const listener of media.listeners) {
        listener()
      }
    })
    expect(screen.getByTestId('state')).toHaveTextContent('system dark')
    expect(document.documentElement.dataset.theme).toBe('dark')
  })
})
