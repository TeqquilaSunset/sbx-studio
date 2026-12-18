// Тесты блока «Публикации» в редакторе образа (T-3.1.12, FR-REG-09):
// список публикаций с отметкой устаревшей, пусто — блок скрыт, ошибка с
// повтором.

import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, describe, expect, it, vi } from 'vitest'

import '@/app/i18n'
import '@/app/i18n-namespaces'
import { i18n } from '@/app/i18n'
import { ApiError, api } from '@/shared/api'
import type { PublicationView } from '@/shared/api/contracts'

import { PublicationsBlock } from './PublicationsBlock'

const CURRENT: PublicationView = {
  store: 'corp-nexus',
  storeTitle: 'Корпоративный Nexus',
  image: 'dotnet10',
  version: '1.0.0',
  title: '.NET 10 SDK + OpenCode',
  reference: 'nexus.corp.local:8443/sbx/dotnet10:1.0.0',
  digest: `sha256:${'9f2c4b1e7a6d'.padEnd(64, '0')}`,
  size: 1610612736,
  publishedAt: '2026-12-13T08:07:42.000Z',
  stale: false,
}

const STALE: PublicationView = {
  ...CURRENT,
  store: 'backup-tars',
  storeTitle: 'Резервные тары',
  version: '0.9.0',
  reference: 'https://nexus.corp.local/sbx-images/sbx/dotnet10/0.9.0.tar',
  digest: `sha256:${'41aa8f7c2d11'.padEnd(64, '0')}`,
  stale: true,
}

function renderBlock() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  render(
    <QueryClientProvider client={client}>
      <PublicationsBlock imageId="dotnet10" />
    </QueryClientProvider>,
  )
}

afterEach(async () => {
  vi.restoreAllMocks()
  await i18n.changeLanguage('ru')
})

describe('PublicationsBlock', () => {
  it('показывает актуальную и устаревшую публикации', async () => {
    vi.spyOn(api, 'publications').mockResolvedValue([CURRENT, STALE])
    renderBlock()

    expect(await screen.findByText('Публикации')).toBeInTheDocument()
    const block = screen.getByTestId('publications-block')
    expect(within(block).getByText('Корпоративный Nexus')).toBeInTheDocument()
    expect(within(block).getByText('Резервные тары')).toBeInTheDocument()
    expect(within(block).getByText('Опубликован')).toBeInTheDocument()
    expect(
      within(block).getByText('Опубликованная версия устарела'),
    ).toBeInTheDocument()
    expect(
      within(block).getByText('nexus.corp.local:8443/sbx/dotnet10:1.0.0'),
    ).toBeInTheDocument()
    expect(within(block).getByText('sha256:9f2c…')).toBeInTheDocument()
    expect(within(block).getAllByText(/1,5\s*ГБ/).length).toBeGreaterThan(0)
    expect(within(block).getAllByText(/13\.12\.2026/).length).toBeGreaterThan(0)
  })

  it('пустой список — блок скрыт', async () => {
    vi.spyOn(api, 'publications').mockResolvedValue([])
    renderBlock()

    await waitFor(() => {
      expect(screen.queryByText('Читаю публикации…')).not.toBeInTheDocument()
    })
    expect(screen.queryByTestId('publications-block')).not.toBeInTheDocument()
    expect(screen.queryByText('Публикации')).not.toBeInTheDocument()
  })

  it('ошибка чтения показывается карточкой с повтором', async () => {
    const user = userEvent.setup()
    const spy = vi
      .spyOn(api, 'publications')
      .mockRejectedValueOnce(
        new ApiError(502, {
          code: 'store.unreachable',
          params: {},
          technical: 'unreachable',
          details: [],
          hints: [],
          output: '',
        }),
      )
      .mockResolvedValueOnce([CURRENT])
    renderBlock()

    expect(
      await screen.findByText('Не удалось прочитать публикации'),
    ).toBeInTheDocument()
    expect(
      screen.getByText('Хранилище недоступно: проверьте адрес, сеть и прокси'),
    ).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Повторить' }))
    expect(await screen.findByText('Публикации')).toBeInTheDocument()
    expect(spy).toHaveBeenCalledTimes(2)
  })
})
