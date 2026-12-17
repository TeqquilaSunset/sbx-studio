// Тесты правки исходника в редакторе образа (T-3.9.1, FR-LIB-07): сохранение
// YAML из панели исходника обновляет форму, ошибка разбора не закрывает
// правку и показывает карточку с переходом к строке.

import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, describe, expect, it } from 'vitest'

import '@/app/i18n'
import '@/app/i18n-namespaces'

import { resetMockLibrary } from '@/shared/api/mock/world'
import { ImageEditor } from './ImageEditor'

function renderEditor() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  render(
    <QueryClientProvider client={client}>
      <ImageEditor id="dotnet10" onBack={() => {}} />
    </QueryClientProvider>,
  )
}

function sourcePanel(): HTMLElement {
  return screen.getByRole('complementary', { name: 'Исходник' })
}

beforeEach(() => {
  resetMockLibrary()
})

describe('ImageEditor — правка исходника (T-3.9.1)', () => {
  it('сохранённый исходник обновляет форму: форма и текст показывают один документ', async () => {
    const user = userEvent.setup()
    renderEditor()
    await screen.findByLabelText('Название')

    const panel = sourcePanel()
    await within(panel).findByText(/DOTNET_CLI_TELEMETRY_OPTOUT/)
    await user.click(within(panel).getByRole('button', { name: 'Изменить' }))

    const textarea = within(panel).getByLabelText('Текст исходника')
    const initial = (textarea as HTMLTextAreaElement).value
    expect(initial).toContain('.NET 10 SDK + OpenCode')
    fireEvent.change(textarea, {
      target: {
        value: initial.replace(
          'title: .NET 10 SDK + OpenCode',
          'title: Образ из исходника',
        ),
      },
    })
    await user.click(within(panel).getByRole('button', { name: 'Сохранить' }))

    await waitFor(() =>
      expect(screen.getByLabelText('Название')).toHaveValue(
        'Образ из исходника',
      ),
    )
    expect(
      await within(sourcePanel()).findByText(/Образ из исходника/),
    ).toBeInTheDocument()
    expect(
      within(sourcePanel()).queryByLabelText('Текст исходника'),
    ).not.toBeInTheDocument()
  })

  it('синтаксическая ошибка YAML не сохраняется и показывает карточку', async () => {
    const user = userEvent.setup()
    renderEditor()
    await screen.findByLabelText('Название')

    const panel = sourcePanel()
    await within(panel).findByText(/DOTNET_CLI_TELEMETRY_OPTOUT/)
    await user.click(within(panel).getByRole('button', { name: 'Изменить' }))
    fireEvent.change(within(panel).getByLabelText('Текст исходника'), {
      target: { value: 'title: [unclosed\nversion: 1.0.0\n' },
    })
    await user.click(within(panel).getByRole('button', { name: 'Сохранить' }))

    expect(
      await within(panel).findByText('Сохранить исходник не удалось'),
    ).toBeInTheDocument()
    expect(
      within(panel).getByText(/Синтаксическая ошибка YAML/),
    ).toBeInTheDocument()
    // Правка остаётся открытой: текст не потерян
    expect(within(panel).getByLabelText('Текст исходника')).toHaveValue(
      'title: [unclosed\nversion: 1.0.0\n',
    )
  })
})
