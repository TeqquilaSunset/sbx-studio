import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, describe, expect, it, vi } from 'vitest'

import '@/app/i18n'
import '@/app/i18n-namespaces'
import { i18n } from '@/app/i18n'
import { api } from '@/shared/api'

import { EffectiveHosts } from './EffectiveHosts'

function renderHosts(imageId?: string) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  return render(
    <QueryClientProvider client={client}>
      <EffectiveHosts imageId={imageId} />
    </QueryClientProvider>,
  )
}

afterEach(async () => {
  vi.restoreAllMocks()
  await i18n.changeLanguage('ru')
})

describe('EffectiveHosts — список разрешённых хостов образа', () => {
  it('раскрывается, показывает источники и ищет по хосту', async () => {
    const user = userEvent.setup()
    const list = vi.spyOn(api, 'listImageHosts').mockResolvedValue([
      { host: 'api.nuget.org:443', source: 'group', ref: 'nuget' },
      {
        host: 'localhost:1234',
        source: 'hostService',
        ref: 'provider:lmstudio',
      },
      { host: 'corp.example.local:443', source: 'allow', ref: 'network.allow' },
    ])
    renderHosts('dotnet10')

    const toggle = screen.getByRole('button', {
      name: /Эффективный список разрешённых хостов/,
    })
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    await user.click(toggle)
    expect(toggle).toHaveAttribute('aria-expanded', 'true')

    await waitFor(() => expect(list).toHaveBeenCalledWith('dotnet10'))
    expect(screen.getByText('api.nuget.org:443')).toBeInTheDocument()
    expect(screen.getByText('группа')).toBeInTheDocument()
    expect(screen.getByText('nuget')).toBeInTheDocument()
    expect(screen.getByText('служба хоста')).toBeInTheDocument()
    expect(screen.getByText('отдельная запись')).toBeInTheDocument()

    // Число в заголовке совпадает с числом строк таблицы (без строки шапки)
    expect(screen.getByText('(3)')).toBeInTheDocument()
    const table = screen.getByRole('table', {
      name: 'Эффективный список разрешённых хостов',
    })
    expect(within(table).getAllByRole('row')).toHaveLength(4)

    const search = screen.getByLabelText('Поиск по хостам')
    await user.type(search, 'localhost')
    expect(screen.getByText('localhost:1234')).toBeInTheDocument()
    expect(screen.queryByText('api.nuget.org:443')).not.toBeInTheDocument()

    // Поиск и по переведённому названию источника
    await user.clear(search)
    await user.type(search, 'служба')
    expect(screen.getByText('localhost:1234')).toBeInTheDocument()
    expect(screen.queryByText('api.nuget.org:443')).not.toBeInTheDocument()

    await user.clear(search)
    await user.type(search, 'no-such-host')
    expect(screen.getByText('Ничего не найдено')).toBeInTheDocument()
  })

  it('у нового образа объясняет, когда появится список', async () => {
    const user = userEvent.setup()
    renderHosts(undefined)
    await user.click(
      screen.getByRole('button', {
        name: /Эффективный список разрешённых хостов/,
      }),
    )
    expect(
      screen.getByText('Список появится после первого сохранения образа.'),
    ).toBeInTheDocument()
  })
})
