// Тесты редактора сетевой группы: проверка хоста при вводе, ошибки
// сохранения по строкам, отказ в удалении используемой группы (FR-LIB-03/04).

import { useState } from 'react'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import '@/app/i18n'
import '@/app/i18n-namespaces'

import { mockListGroups, resetMockLibrary } from '@/shared/api/mock/world'
import { GroupEditor } from './GroupEditor'
import { HostLines } from './HostLines'

function renderWithClient(ui: React.ReactElement) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>)
}

beforeEach(() => {
  resetMockLibrary()
})

describe('HostLines — ошибки сохранения по строкам', () => {
  it('показывает код ошибки из details[] рядом с нужной строкой', () => {
    const serverErrors = new Map<number, string>([[1, 'host.scheme']])
    render(
      <HostLines
        entries={['example.com', 'https://example.com']}
        onChange={() => {}}
        label="Хосты"
        serverErrors={serverErrors}
      />,
    )
    expect(screen.getByText(/Схема в записи не нужна/)).toBeInTheDocument()
    expect(
      screen.getByText(/Лишние пробелы|Не похоже на домен|Схема в записи/),
    ).toBeInTheDocument()
  })

  it('ошибка при вводе: схема, затем исправление снимает ошибку', async () => {
    const user = userEvent.setup()
    function Wrapper() {
      const [entries, setEntries] = useState<string[]>([''])
      return <HostLines entries={entries} onChange={setEntries} label="Хосты" />
    }
    render(<Wrapper />)
    const input = screen.getByLabelText('Хост, строка 1')
    await user.type(input, 'https://example.com')
    expect(screen.getByText(/Схема в записи не нужна/)).toBeInTheDocument()
    expect(input).toHaveAttribute('aria-invalid')

    await user.clear(input)
    await user.type(input, 'example.com')
    expect(
      screen.queryByText(/Схема в записи не нужна/),
    ).not.toBeInTheDocument()
  })
})

describe('GroupEditor — новая группа', () => {
  it('ошибочная запись блокирует сохранение, после исправления группа создаётся', async () => {
    const user = userEvent.setup()
    renderWithClient(<GroupEditor id="e2e-group" isNew onBack={() => {}} />)

    const title = screen.getByLabelText('Название')
    await user.type(title, 'Тестовая группа')

    const host = screen.getByLabelText('Хост, строка 1')
    await user.type(host, 'https://bad.example')
    expect(screen.getByText(/Схема в записи не нужна/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Сохранить' })).toBeDisabled()

    await user.clear(host)
    await user.type(host, 'bad.example')
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Сохранить' })).toBeEnabled(),
    )
    await user.click(screen.getByRole('button', { name: 'Сохранить' }))

    await waitFor(() => {
      const groups = mockListGroups().map((summary) => summary.id)
      expect(groups).toContain('e2e-group')
    })
    const saved = mockListGroups().find((summary) => summary.id === 'e2e-group')
    expect(saved?.title).toBe('Тестовая группа')
  })
})

describe('GroupEditor — существующая группа', () => {
  it('показывает документ из библиотеки', async () => {
    renderWithClient(<GroupEditor id="opencode" onBack={() => {}} />)
    expect(await screen.findByLabelText('Название')).toHaveValue('OpenCode')
    expect(screen.getByLabelText('Хост, строка 1')).toHaveValue('opencode.ai')
    expect(screen.getByText('groups/opencode.yaml')).toBeInTheDocument()
  })

  it('используемую группу удалить нельзя: показывается, кто ссылается', async () => {
    const user = userEvent.setup()
    const onBack = vi.fn()
    renderWithClient(<GroupEditor id="opencode" onBack={onBack} />)
    await screen.findByLabelText('Название')

    await user.click(screen.getByRole('button', { name: 'Удалить' }))
    const dialog = screen.getByRole('dialog', {
      name: 'Удаление группы opencode',
    })
    await user.type(
      within(dialog).getByLabelText(
        'Введите имя группы opencode для подтверждения',
      ),
      'opencode',
    )
    await user.click(within(dialog).getByRole('button', { name: 'Удалить' }))
    expect(
      await screen.findByText(/Группа opencode используется/),
    ).toBeInTheDocument()
    expect(
      screen.getByText(/Ссылка в images\/opencode\.yaml/),
    ).toBeInTheDocument()
    // Группа осталась в библиотеке, назад редактор не ушёл
    expect(mockListGroups().map((summary) => summary.id)).toContain('opencode')
    expect(onBack).not.toHaveBeenCalled()
  })

  it('неиспользуемая группа удаляется', async () => {
    const user = userEvent.setup()
    const onBack = vi.fn()
    renderWithClient(<GroupEditor id="local-tools" onBack={onBack} />)
    await screen.findByLabelText('Название')

    await user.click(screen.getByRole('button', { name: 'Удалить' }))
    const dialog = screen.getByRole('dialog', {
      name: 'Удаление группы local-tools',
    })
    await user.type(
      within(dialog).getByLabelText(
        'Введите имя группы local-tools для подтверждения',
      ),
      'local-tools',
    )
    await user.click(within(dialog).getByRole('button', { name: 'Удалить' }))
    await waitFor(() => expect(onBack).toHaveBeenCalled())
    expect(mockListGroups().map((summary) => summary.id)).not.toContain(
      'local-tools',
    )
  })
})
