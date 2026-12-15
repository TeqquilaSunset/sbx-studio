import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import i18next from 'i18next'
import { describe, expect, it } from 'vitest'

import '@/app/i18n'
import { router } from '@/app/router'
import enUi from '@/locales/en/ui.json'
import ruCommon from '@/locales/ru/common.json'
import ruUi from '@/locales/ru/ui.json'
import { GalleryPage } from '@/pages/gallery'
import { ThemeProvider } from '@/shared/lib/theme-context'

describe('GalleryPage', () => {
  it('маршрут /gallery зарегистрирован в роутере', () => {
    expect(router.matchRoute('/gallery', { pending: false })).toBeTruthy()
  })

  it('витрина показывает все разделы', () => {
    render(
      <ThemeProvider>
        <GalleryPage />
      </ThemeProvider>,
    )
    expect(
      screen.getByRole('heading', { name: ruUi.gallery.title }),
    ).toBeInTheDocument()
    for (const key of [
      'sectionButtons',
      'sectionFields',
      'sectionStatus',
      'sectionData',
      'sectionTable',
      'sectionErrors',
      'sectionSteps',
      'sectionProgress',
      'sectionNotifications',
      'sectionTabs',
    ] as const) {
      expect(
        screen.getByRole('heading', { name: ruUi.gallery[key] }),
      ).toBeInTheDocument()
    }
  })

  it('тема, акцент и язык переключаются без перезагрузки', async () => {
    const user = userEvent.setup()
    render(
      <ThemeProvider>
        <GalleryPage />
      </ThemeProvider>,
    )

    await user.click(screen.getByRole('button', { name: ruCommon.theme.dark }))
    expect(document.documentElement.dataset.theme).toBe('dark')

    await user.click(screen.getByRole('button', { name: ruCommon.accent.plum }))
    expect(document.documentElement.dataset.accent).toBe('plum')

    await user.click(screen.getByRole('button', { name: ruCommon.language.en }))
    expect(document.documentElement.lang).toBe('en')
    expect(
      screen.getByRole('heading', { name: enUi.gallery.title }),
    ).toBeInTheDocument()
    // и обратно, без перезагрузки
    await user.click(screen.getByRole('button', { name: ruCommon.language.ru }))
    expect(document.documentElement.lang).toBe('ru')
    expect(
      screen.getByRole('heading', { name: ruUi.gallery.title }),
    ).toBeInTheDocument()
  })

  it('диалог разрушающего действия открывается со вводом имени', async () => {
    const user = userEvent.setup()
    render(
      <ThemeProvider>
        <GalleryPage />
      </ThemeProvider>,
    )
    await user.click(
      screen.getByRole('button', { name: ruUi.gallery.openDestructive }),
    )
    const dialog = screen.getByRole('dialog')
    expect(dialog).toBeInTheDocument()
    expect(
      within(dialog).getByText(ruUi.dialog.consequencesTitle),
    ).toBeInTheDocument()
    expect(
      within(dialog).getByRole('button', { name: ruUi.dialog.delete }),
    ).toBeDisabled()
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('i18n инициализирован с русским языком по умолчанию', () => {
    expect(i18next.resolvedLanguage).toBe('ru')
    expect(i18next.hasLoadedNamespace('ui')).toBe(true)
    expect(i18next.hasLoadedNamespace('common')).toBe(true)
  })
})
