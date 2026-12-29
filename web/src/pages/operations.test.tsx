// Тесты списка операций (T-3.13.107): поиск по типу, объекту и
// идентификатору, фильтр статуса, состояние в адресе, постраничный вывод
// «Показать ещё» и строка медленной загрузки без заголовка раздела.

import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { RouterProvider, createMemoryHistory } from '@tanstack/react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import '@/app/i18n-namespaces'
import { i18n } from '@/app/i18n'
import { createAppRouter } from '@/app/router'
import { api } from '@/shared/api'
import type { Operation } from '@/shared/api/contracts'

function operation(id: string, patch: Partial<Operation> = {}): Operation {
  return {
    id,
    type: 'image.build',
    status: 'succeeded',
    title: { code: 'op.image.build', params: { name: id } },
    object: id,
    params: { name: id },
    queueClass: 'build',
    createdAt: '2026-12-14T09:00:00.000Z',
    startedAt: '2026-12-14T09:00:01.000Z',
    finishedAt: '2026-12-14T09:05:00.000Z',
    steps: [],
    progress: null,
    cancellable: false,
    logSize: 0,
    logLines: 0,
    error: null,
    ...patch,
  }
}

const operations: Operation[] = [
  operation('op-run', {
    type: 'image.build',
    status: 'running',
    finishedAt: null,
    cancellable: true,
    object: 'alpha',
  }),
  operation('op-fail', {
    type: 'image.render',
    status: 'failed',
    object: 'beta',
    error: {
      code: 'render.kit_invalid',
      params: { name: 'beta' },
      technical: 'kit issue',
      details: [],
      hints: [],
      output: '',
    },
  }),
  operation('op-stop', {
    type: 'image.render',
    status: 'interrupted',
    object: 'gamma',
  }),
  operation('op-ok', {
    type: 'library.check',
    status: 'succeeded',
    object: 'delta',
  }),
  operation('op-cancelling', {
    type: 'library.check',
    status: 'cancelling',
    finishedAt: null,
    cancellable: true,
    object: 'epsilon',
  }),
]

function renderAt(path: string) {
  const history = createMemoryHistory({ initialEntries: [path] })
  const router = createAppRouter(history)
  render(<RouterProvider router={router} />)
  return router
}

function rows(): string[] {
  const main = document.getElementById('sbx-main')
  if (!main) return []
  return Array.from(main.querySelectorAll('[data-operation-id]')).map(
    (node) => node.getAttribute('data-operation-id') ?? '',
  )
}

afterEach(async () => {
  await i18n.changeLanguage('ru')
  vi.restoreAllMocks()
})

describe('OperationsPage — поиск и фильтр (T-3.13.107)', () => {
  it('поиск по типу, объекту и идентификатору; запрос остаётся в адресе', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'listOperations').mockResolvedValue(operations)
    const router = renderAt('/operations')

    await screen.findByRole('heading', { name: 'Операции', level: 1 })
    expect(rows()).toHaveLength(5)

    const search = screen.getByLabelText('Поиск по операциям')
    await user.type(search, 'beta')
    await waitFor(() => expect(rows()).toEqual(['op-fail']))
    await waitFor(() => expect(router.state.location.href).toContain('q=beta'))

    await user.clear(search)
    await user.type(search, 'image.render')
    await waitFor(() => expect(rows().sort()).toEqual(['op-fail', 'op-stop']))

    await user.clear(search)
    await user.type(search, 'op-ok')
    await waitFor(() => expect(rows()).toEqual(['op-ok']))
    await waitFor(() => expect(router.state.location.href).toContain('q=op-ok'))
  })

  it('фильтр статуса берётся из адреса и меняет адрес', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'listOperations').mockResolvedValue(operations)
    const router = renderAt('/operations?status=failed')

    await screen.findByRole('heading', { name: 'Операции', level: 1 })
    await waitFor(() => expect(rows()).toEqual(['op-fail']))
    const select = screen.getByLabelText('Статус')
    expect(select).toHaveValue('failed')

    await user.selectOptions(select, 'active')
    await waitFor(() =>
      expect(rows().sort()).toEqual(['op-cancelling', 'op-run']),
    )
    await waitFor(() =>
      expect(router.state.location.href).toContain('status=active'),
    )

    await user.selectOptions(select, 'interrupted')
    await waitFor(() => expect(rows()).toEqual(['op-stop']))
    await user.selectOptions(select, 'succeeded')
    await waitFor(() => expect(rows()).toEqual(['op-ok']))
    await user.selectOptions(select, 'all')
    await waitFor(() => expect(rows()).toHaveLength(5))
    await waitFor(() =>
      expect(router.state.location.href).not.toContain('status='),
    )
  })

  it('пустой результат поиска предлагает сбросить фильтры', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'listOperations').mockResolvedValue(operations)
    const router = renderAt('/operations?q=no-such&status=active')

    await screen.findByText('Ничего не найдено')
    await user.click(screen.getByRole('button', { name: 'Сбросить фильтры' }))

    await waitFor(() => expect(rows()).toHaveLength(5))
    await waitFor(() => {
      expect(router.state.location.href).not.toContain('q=')
      expect(router.state.location.href).not.toContain('status=')
    })
  })
})

describe('OperationsPage — постраничный вывод (T-3.13.107)', () => {
  it('по умолчанию 50 операций; «Показать ещё» догружает следующую порцию', async () => {
    const user = userEvent.setup()
    const all = Array.from({ length: 70 }, (_, index) =>
      operation(`op-${String(index).padStart(3, '0')}`),
    )
    const list = vi
      .spyOn(api, 'listOperations')
      .mockImplementation(async (limit = 50) => all.slice(0, limit))
    const meta = vi
      .spyOn(api, 'listOperationsWithMeta')
      .mockImplementation(async (limit = 50) => ({
        items: all.slice(0, limit),
        unreadable: 0,
      }))
    renderAt('/operations')

    await screen.findByRole('heading', { name: 'Операции', level: 1 })
    await waitFor(() => expect(rows()).toHaveLength(50))
    expect(list).toHaveBeenCalledWith(50)

    await user.click(screen.getByRole('button', { name: 'Показать ещё' }))

    await waitFor(() => expect(rows()).toHaveLength(70))
    expect(meta).toHaveBeenCalledWith(100)
    expect(
      screen.queryByRole('button', { name: 'Показать ещё' }),
    ).not.toBeInTheDocument()
  }, 15_000)

  it('медленная загрузка показывает текст о долгом разделе, а не заголовок', async () => {
    vi.spyOn(api, 'listOperations').mockReturnValue(new Promise(() => {}))
    renderAt('/operations')

    expect(
      await screen.findByRole('heading', { name: 'Операции', level: 1 }),
    ).toBeInTheDocument()
    expect(
      await screen.findByText(
        'Раздел загружается дольше обычного…',
        {},
        { timeout: 3_500 },
      ),
    ).toBeInTheDocument()
  }, 8_000)
})

describe('OperationsPage — нечитаемые записи истории (СИСТ-6)', () => {
  it('показывает предупреждение, когда часть истории не читается', async () => {
    vi.spyOn(api, 'listOperations').mockResolvedValue(operations)
    vi.spyOn(api, 'listOperationsWithMeta').mockResolvedValue({
      items: operations,
      unreadable: 5,
    })
    renderAt('/operations')

    expect(
      await screen.findByText(
        '5 записей истории операций не читаются — список неполный',
      ),
    ).toBeInTheDocument()
  })

  it('без нечитаемых записей истории предупреждения нет', async () => {
    vi.spyOn(api, 'listOperations').mockResolvedValue(operations)
    vi.spyOn(api, 'listOperationsWithMeta').mockResolvedValue({
      items: operations,
      unreadable: 0,
    })
    renderAt('/operations')

    await screen.findByRole('heading', { name: 'Операции', level: 1 })
    await waitFor(() => expect(rows()).toHaveLength(5))
    expect(
      screen.queryByText(/истории операций не чита/),
    ).not.toBeInTheDocument()
  })
})
