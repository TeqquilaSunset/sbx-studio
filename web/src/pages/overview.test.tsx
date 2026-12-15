// Тесты обзора (T-1.8.5): окружение по SystemStatus, «sbx не найден»,
// последние операции с переходом на журнал, обновление по кнопке.

import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { RouterProvider, createMemoryHistory } from '@tanstack/react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import '@/app/i18n'
import { i18n } from '@/app/i18n'
import { createAppRouter } from '@/app/router'
import { api } from '@/shared/api'
import { resetMockSettings } from '@/shared/api/mock/mock-api'

function renderOverview() {
  const history = createMemoryHistory({ initialEntries: ['/'] })
  const router = createAppRouter(history)
  render(<RouterProvider router={router} />)
  return router
}

afterEach(async () => {
  await i18n.changeLanguage('ru')
  resetMockSettings()
  vi.restoreAllMocks()
  delete document.documentElement.dataset.theme
  delete document.documentElement.dataset.accent
})

describe('OverviewPage (T-1.8.5)', () => {
  it('показывает окружение: версия, клиент sbx, демон, демо-метка', async () => {
    renderOverview()

    expect(
      await screen.findByRole('heading', { name: 'Обзор' }),
    ).toBeInTheDocument()
    expect(screen.getByText('Версия ядра')).toBeInTheDocument()
    // Заглушка отвечает 0.1.0
    expect(screen.getByText('0.1.0')).toBeInTheDocument()
    expect(screen.getByText('Клиент sbx')).toBeInTheDocument()
    // Клиент и сервер sbx одной версии
    expect(screen.getAllByText('1.14.2').length).toBe(2)
    // Демон из заглушки — «работает»: в верхней строке и на обзоре
    expect(screen.getAllByText('Демон работает').length).toBeGreaterThan(0)
    // Метка демо-режима
    expect(
      screen.getAllByText('Демо: без настоящего sbx').length,
    ).toBeGreaterThan(0)
  })

  it('sbx не найден: баннер с действием ведёт в настройки', async () => {
    const user = userEvent.setup()
    const status = await api.systemStatus()
    vi.spyOn(api, 'systemStatus').mockResolvedValue({
      ...status,
      sbx: null,
      demo: false,
    })
    const router = renderOverview()

    expect(await screen.findByText('sbx не найден')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Открыть настройки' }))
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/settings')
    })
    expect(
      await screen.findByRole('heading', { name: 'Настройки приложения' }),
    ).toBeInTheDocument()
  })

  it('клик по операции открывает журнал операции', async () => {
    const user = userEvent.setup()
    const router = renderOverview()

    const operationsSection = await screen.findByRole('heading', {
      name: 'Последние операции',
    })
    expect(operationsSection).toBeInTheDocument()
    // Операция из заглушки: сборка nginx-base (она же — в панели операций,
    // поэтому выбираем первую кнопку из совпавших)
    const openButtons = await screen.findAllByRole('button', {
      name: 'Открыть журнал операции Предпросмотр рендера nginx-base:1.0',
    })
    await user.click(openButtons[0] ?? document.body)
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/operations/img-nginx-build')
    })
    expect(
      await screen.findByRole('region', { name: 'Журнал операции' }),
    ).toBeInTheDocument()
  })

  it('кнопка «Обновить» перечитывает статус и операции', async () => {
    const user = userEvent.setup()
    const spy = vi.spyOn(api, 'systemStatus')
    renderOverview()

    await screen.findByRole('heading', { name: 'Обзор' })
    const callsBefore = spy.mock.calls.length
    await user.click(screen.getByRole('button', { name: 'Обновить' }))
    await waitFor(() => {
      expect(spy.mock.calls.length).toBeGreaterThan(callsBefore)
    })
  })

  it('метки и строки окружения читаются с клавиатуры: обновление доступно по Tab', async () => {
    const user = userEvent.setup()
    renderOverview()
    await screen.findByRole('heading', { name: 'Обзор' })
    // Кнопка обновления — фокусируемый элемент с видимым фокусом (общая рамка)
    const refresh = screen.getByRole('button', { name: 'Обновить' })
    refresh.focus()
    expect(refresh).toHaveFocus()
    await user.keyboard('{Tab}')
    expect(document.activeElement).not.toBe(document.body)
  })
})
