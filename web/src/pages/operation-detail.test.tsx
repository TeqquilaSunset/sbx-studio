// Страница операции: нераспознанная ошибка CLI показывает код выхода, вывод
// команды и действие «Открыть журнал операции», ведущее к блоку журнала.

import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { RouterProvider, createMemoryHistory } from '@tanstack/react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import '@/app/i18n-namespaces'
import { i18n } from '@/app/i18n'
import { createAppRouter } from '@/app/router'
import { api, ApiError } from '@/shared/api'
import type { Operation } from '@/shared/api/contracts'

function operation(overrides: Partial<Operation>): Operation {
  return {
    id: 'op-src',
    type: 'image.render',
    status: 'succeeded',
    title: { code: 'op.image.render', params: { name: 'demo' } },
    object: 'demo',
    params: { name: 'demo' },
    queueClass: 'render',
    createdAt: '2026-12-17T10:00:00.000Z',
    startedAt: '2026-12-17T10:00:01.000Z',
    finishedAt: '2026-12-17T10:00:02.000Z',
    steps: [],
    progress: null,
    cancellable: false,
    logSize: 0,
    logLines: 0,
    error: null,
    ...overrides,
  }
}

afterEach(async () => {
  await i18n.changeLanguage('ru')
  vi.restoreAllMocks()
})

describe('OperationDetailPage (T-2.1.13)', () => {
  it('нераспознанная ошибка CLI: код выхода, вывод и ссылка к журналу', async () => {
    const failed: Operation = {
      id: 'op-cli-error',
      type: 'image.render',
      status: 'failed',
      title: { code: 'op.image.render', params: { name: 'demo' } },
      object: 'demo',
      queueClass: 'render',
      createdAt: '2026-12-16T10:00:00.000Z',
      startedAt: '2026-12-16T10:00:01.000Z',
      finishedAt: '2026-12-16T10:00:02.000Z',
      steps: [],
      progress: null,
      cancellable: false,
      logSize: 0,
      logLines: 0,
      error: {
        code: 'sbx.command_failed',
        params: { args: ['inspect', 'demo'], exitCode: 7 },
        technical: 'inspect: sbx exited with code 7',
        details: [],
        hints: [],
        output: 'error: unexpected failure\n',
      },
    }
    vi.spyOn(api, 'getOperation').mockResolvedValue(failed)
    vi.spyOn(api, 'logPage').mockResolvedValue({ lines: [], next: 0 })

    const history = createMemoryHistory({
      initialEntries: ['/operations/op-cli-error'],
    })
    const router = createAppRouter(history)
    render(<RouterProvider router={router} />)

    expect(await screen.findByText('Код выхода: 7')).toBeInTheDocument()
    expect(screen.getByText('Вывод команды')).toBeInTheDocument()
    const main = screen.getByRole('main')
    const link = within(main).getByRole('link', {
      name: 'Открыть журнал операции',
    })
    expect(link).toHaveAttribute('href', '#operation-log')
    expect(document.getElementById('operation-log')).toBeInTheDocument()
    // Без сохранённых параметров повтор не предлагается.
    expect(
      within(main).queryByRole('button', { name: 'Повторить' }),
    ).not.toBeInTheDocument()
  })
})

describe('OperationDetailPage: повтор операции (FR-OPS-05)', () => {
  async function openPage(
    source: Operation,
    repeated?: Operation,
    repeatImplementation?: () => Promise<Operation>,
  ) {
    const history = createMemoryHistory({
      initialEntries: [`/operations/${source.id}`],
    })
    const router = createAppRouter(history)
    vi.spyOn(api, 'getOperation').mockImplementation(async (id) =>
      id === repeated?.id && repeated ? repeated : source,
    )
    vi.spyOn(api, 'logPage').mockResolvedValue({ lines: [], next: 0 })
    const repeatSpy = vi
      .spyOn(api, 'repeatOperation')
      .mockImplementation(
        repeatImplementation ??
          (async () => repeated ?? operation({ id: 'op-new' })),
      )
    render(<RouterProvider router={router} />)
    const main = await screen.findByRole('main')
    return { history, router, repeatSpy, main }
  }

  it('кнопка «Повторить» вызывает повтор и переходит на новую операцию', async () => {
    const user = userEvent.setup()
    const source = operation({ id: 'op-src' })
    const repeated = operation({
      id: 'op-new',
      title: { code: 'op.image.render', params: { name: 'new-name' } },
      object: 'new-name',
      params: { name: 'new-name' },
    })
    const { router, repeatSpy, main } = await openPage(source, repeated)

    await user.click(
      await within(main).findByRole('button', { name: 'Повторить' }),
    )

    expect(repeatSpy).toHaveBeenCalledWith('op-src', undefined)
    expect(
      await within(main).findByRole('heading', {
        name: 'Предпросмотр рендера new-name',
      }),
    ).toBeInTheDocument()
    await waitFor(() =>
      expect(router.state.location.pathname).toBe('/operations/op-new'),
    )
  })

  it('удаление песочницы требует ввода имени в диалоге подтверждения', async () => {
    const user = userEvent.setup()
    const source = operation({
      id: 'op-remove',
      type: 'sandbox.remove',
      title: { code: 'op.sandbox.remove', params: { name: 'demo-sbx' } },
      object: 'demo-sbx',
      params: { name: 'demo-sbx', force: false },
    })
    const repeated = operation({
      ...source,
      id: 'op-new-remove',
    })
    const { router, repeatSpy, main } = await openPage(source, repeated)

    await user.click(
      await within(main).findByRole('button', { name: 'Повторить' }),
    )
    const dialog = screen.getByRole('dialog', {
      name: 'Повторить удаление песочницы «demo-sbx»?',
    })
    expect(
      within(dialog).getByText(
        'Песочница «demo-sbx»: установленные пакеты, настройки и история сессий',
      ),
    ).toBeInTheDocument()
    const confirm = screen.getByRole('button', { name: 'Повторить удаление' })
    expect(confirm).toBeDisabled()
    const input = screen.getByLabelText(
      'Введите имя песочницы для подтверждения',
    )
    await user.type(input, 'other')
    expect(confirm).toBeDisabled()
    await user.clear(input)
    await user.type(input, 'demo-sbx')
    expect(confirm).toBeEnabled()
    await user.click(confirm)

    expect(repeatSpy).toHaveBeenCalledWith('op-remove', 'demo-sbx')
    await waitFor(() =>
      expect(router.state.location.pathname).toBe('/operations/op-new-remove'),
    )
    expect(
      screen.queryByRole('dialog', {
        name: 'Повторить удаление песочницы «demo-sbx»?',
      }),
    ).not.toBeInTheDocument()
    expect(dialog).not.toBeInTheDocument()
  })

  it('operation.not_repeatable показывается карточкой с пояснением', async () => {
    const user = userEvent.setup()
    const source = operation({ id: 'op-src' })
    const { main } = await openPage(source, undefined, () =>
      Promise.reject(
        new ApiError(409, {
          code: 'operation.not_repeatable',
          params: { type: 'image.render' },
          technical: 'operation is not repeatable',
          details: [],
          hints: ['operation.hint.not_repeatable'],
          output: '',
        }),
      ),
    )

    await user.click(
      await within(main).findByRole('button', { name: 'Повторить' }),
    )

    expect(
      await within(main).findByText(
        'Операцию типа image.render повторить нельзя: параметры не сохранены или тип не поддерживает повтор',
      ),
    ).toBeInTheDocument()
    expect(
      within(main).getByText(
        'Повтор доступен только для операций с сохранёнными параметрами из поддерживающего перечня',
      ),
    ).toBeInTheDocument()
  })
})

describe('OperationDetailPage: отмена операции (T-3.13.53)', () => {
  async function openOperation(overrides: Partial<Operation>) {
    const source = operation({
      id: 'op-run',
      status: 'running',
      finishedAt: null,
      cancellable: true,
      params: null,
      ...overrides,
    })
    const history = createMemoryHistory({
      initialEntries: [`/operations/${source.id}`],
    })
    const router = createAppRouter(history)
    vi.spyOn(api, 'getOperation').mockResolvedValue(source)
    vi.spyOn(api, 'logPage').mockResolvedValue({ lines: [], next: 0 })
    render(<RouterProvider router={router} />)
    return source
  }

  it('идущая отменяемая операция: «Отменить» подаёт запрос и показывает «Прерывается…»', async () => {
    const user = userEvent.setup()
    const source = await openOperation({})
    const cancel = vi.spyOn(api, 'cancelOperation').mockResolvedValue({
      ...source,
      status: 'cancelling',
      cancellable: false,
    })

    await user.click(await screen.findByRole('button', { name: 'Отменить' }))

    expect(cancel).toHaveBeenCalledWith('op-run')
    const cancelling = await screen.findByText('Прерывается…')
    expect(cancelling).toHaveAttribute('role', 'status')
    expect(
      screen.queryByRole('button', { name: 'Отменить' }),
    ).not.toBeInTheDocument()
  })

  it('очередная отменяемая операция тоже предлагает «Отменить»', async () => {
    await openOperation({ status: 'queued', startedAt: null })

    expect(
      await screen.findByRole('button', { name: 'Отменить' }),
    ).toBeInTheDocument()
  })

  it('прерывающаяся операция: надпись «Прерывается…» и без кнопки отмены', async () => {
    await openOperation({ status: 'cancelling' })

    expect(
      await screen.findByRole('heading', { name: 'Предпросмотр рендера demo' }),
    ).toBeInTheDocument()
    const status = screen.getByText('Прерывается…')
    expect(status).toHaveAttribute('role', 'status')
    expect(
      screen.queryByRole('button', { name: 'Отменить' }),
    ).not.toBeInTheDocument()
  })

  it('неуменяемая идущая операция не показывает «Отменить»', async () => {
    await openOperation({ cancellable: false })

    expect(
      await screen.findByRole('heading', { name: 'Предпросмотр рендера demo' }),
    ).toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Отменить' }),
    ).not.toBeInTheDocument()
  })

  it('ошибка отмены показывается карточкой', async () => {
    const user = userEvent.setup()
    await openOperation({})
    vi.spyOn(api, 'cancelOperation').mockRejectedValue(
      new ApiError(409, {
        code: 'operation.not_cancellable',
        params: { id: 'op-run' },
        technical: 'operation is not cancellable',
        details: [],
        hints: [],
        output: '',
      }),
    )

    await user.click(await screen.findByRole('button', { name: 'Отменить' }))

    expect(
      await screen.findByText(
        'Операцию op-run отменить нельзя: она уже завершена',
      ),
    ).toBeInTheDocument()
  })

  it('не-API ошибка отмены показывает «Не удалось отменить операцию» и причину', async () => {
    const user = userEvent.setup()
    await openOperation({})
    vi.spyOn(api, 'cancelOperation').mockRejectedValue(
      new Error('network down'),
    )

    await user.click(await screen.findByRole('button', { name: 'Отменить' }))

    expect(
      await screen.findByText('Не удалось отменить операцию'),
    ).toBeInTheDocument()
    expect(
      screen.getByText('Неизвестная ошибка — подробности в журнале операций'),
    ).toBeInTheDocument()
  })
})
