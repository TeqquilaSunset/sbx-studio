// Тесты редактора образа: форма и исходник показывают один документ,
// список проверок с переходом к строке, предпросмотр рендера (FR-IMG-03/05/06).

import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, describe, expect, it } from 'vitest'

import '@/app/i18n'
import '@/app/i18n-namespaces'

import { resetMockLibrary } from '@/features/network/mock-library'
import { ImageEditor } from './ImageEditor'

function renderWithClient(ui: React.ReactElement) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>)
}

beforeEach(() => {
  resetMockLibrary()
})

describe('ImageEditor — форма и исходник', () => {
  it('исходник показывает сохранённый документ и обновляется после записи', async () => {
    const user = userEvent.setup()
    renderWithClient(<ImageEditor id="dotnet10" onBack={() => {}} />)

    const title = await screen.findByLabelText('Название')
    expect(title).toHaveValue('.NET 10 SDK + OpenCode')

    const source = await screen.findByRole('document')
    expect(
      within(source).getByText(/DOTNET_CLI_TELEMETRY_OPTOUT/),
    ).toBeInTheDocument()

    // Форма и исходник — один документ: правка попадает в исходник после сохранения
    await user.clear(title)
    await user.type(title, 'Обновлённый образ')
    expect(
      within(source).getByText(/\.NET 10 SDK \+ OpenCode/),
    ).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Сохранить' }))
    await waitFor(() =>
      expect(within(source).getByText(/Обновлённый образ/)).toBeInTheDocument(),
    )
  })

  it('неверная версия показывает ошибку у поля и блокирует сохранение', async () => {
    const user = userEvent.setup()
    renderWithClient(<ImageEditor id="dotnet10" onBack={() => {}} />)
    await screen.findByLabelText('Название')

    const version = screen.getByLabelText('Версия')
    await user.clear(version)
    await user.type(version, 'beta')
    expect(screen.getByText(/Версия — три числа/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Сохранить' })).toBeDisabled()
    // Вкладка «Основное» помечена ошибкой
    expect(screen.getByRole('tab', { name: /Основное/ })).toHaveAttribute(
      'aria-selected',
      'true',
    )
  })
})

describe('ImageEditor — проверки', () => {
  it('список проблем с переходом к строке исходника', async () => {
    const user = userEvent.setup()
    renderWithClient(<ImageEditor id="legacy" onBack={() => {}} />)
    await screen.findByLabelText('Название')

    await user.click(screen.getByRole('tab', { name: /Проверки/ }))
    await user.click(screen.getByRole('button', { name: 'Проверить' }))

    expect(
      await screen.findByText(/Схема в записи не нужна/),
    ).toBeInTheDocument()
    expect(
      screen.getByText(/Инструмент «python» встречается дважды/),
    ).toBeInTheDocument()
    expect(
      screen.getByText(/Имя переменной «2BAD_NAME» не подходит/),
    ).toBeInTheDocument()

    const goToLine = screen.getAllByRole('button', { name: /строка \d+/ })[0]
    expect(goToLine).toBeDefined()
    await user.click(goToLine as HTMLElement)
    const highlighted = document.querySelector('.bg-accent-bg')
    expect(highlighted).not.toBeNull()
    expect(highlighted?.id).toMatch(/^src-line-\d+$/)
  })

  it('предпросмотр рендера: файлы кита из документа', async () => {
    const user = userEvent.setup()
    renderWithClient(<ImageEditor id="dotnet10" onBack={() => {}} />)
    await screen.findByLabelText('Название')

    await user.click(screen.getByRole('tab', { name: /Проверки/ }))
    await user.click(
      screen.getByRole('button', { name: 'Предпросмотр рендера' }),
    )

    expect(await screen.findByText('Файлы кита')).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: /kit\.yaml$/ }),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: /Dockerfile$/ }),
    ).toBeInTheDocument()
  })
})
