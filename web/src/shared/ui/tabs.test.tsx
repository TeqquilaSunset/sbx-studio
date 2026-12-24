// Тесты вкладок (T-3.12.20): точка у вкладки с несохранёнными изменениями
// и слово для диктора; без признака dirty точки нет.

import { render, screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

import '@/app/i18n'
import '@/app/i18n-namespaces'
import { i18n } from '@/app/i18n'

import { Tabs, type TabItem } from './tabs'

function renderTabs(items: TabItem[], onChange = vi.fn()) {
  render(
    <Tabs
      items={items}
      value={items[0]?.id ?? ''}
      onChange={onChange}
      ariaLabel="Разделы"
    >
      <p>Содержимое</p>
    </Tabs>,
  )
  return onChange
}

describe('Tabs — точка несохранённых изменений', () => {
  it('у вкладки с dirty точка и слово для экранного диктора', async () => {
    renderTabs([
      { id: 'general', label: 'Основное', dirty: true },
      { id: 'network', label: 'Сеть' },
    ])

    const dirtyTab = screen.getByRole('tab', { name: /Основное/ })
    expect(
      within(dirtyTab).getByText('есть несохранённые изменения'),
    ).toHaveClass('sr-only')
    const dot = dirtyTab.querySelector('.sbx-dot')
    expect(dot).not.toBeNull()
    expect(dot).toHaveAttribute('data-tone', 'accent')
    expect(dot).toHaveAttribute('aria-hidden', 'true')

    const cleanTab = screen.getByRole('tab', { name: 'Сеть' })
    expect(cleanTab.querySelector('.sbx-dot')).toBeNull()

    await i18n.changeLanguage('en')
    expect(
      within(dirtyTab).getByText('has unsaved changes'),
    ).toBeInTheDocument()
    await i18n.changeLanguage('ru')
  })

  it('без dirty точки нет', () => {
    renderTabs([{ id: 'general', label: 'Основное' }])
    expect(screen.getByRole('tab').querySelector('.sbx-dot')).toBeNull()
  })
})
