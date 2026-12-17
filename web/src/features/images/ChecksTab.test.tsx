// Тесты повтора проверок без сборки (T-3.9.9): кнопка вызывает image.check,
// операция отслеживается, отчёт перечитывается; при pipeline.template_missing
// показывается карточка с действием «Собрать».

import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, describe, expect, it, vi } from 'vitest'

import '@/app/i18n'
import '@/app/i18n-namespaces'
import { ApiError, api } from '@/shared/api'
import type { Operation } from '@/shared/api/contracts'
import type { EnvironmentHealth } from '@/shared/api/domains/diagnostics'

import { ChecksTab } from './ChecksTab'

function health(): EnvironmentHealth {
  return {
    checkedAt: '2026-12-16T10:00:00.000Z',
    cached: false,
    sbx: {
      found: true,
      path: 'C:/tools/sbx.exe',
      clientVersion: 'v0.56.0',
      daemonState: 'running',
      daemonVersion: 'v0.56.0',
      verified: true,
      verifiedRange: '0.55.2-0.56.0',
    },
    checks: [],
    summary: { ok: 0, warn: 0, fail: 0, unknown: 0, skipped: 0 },
  }
}

function operation(type: string, titleCode: string, id: string): Operation {
  const at = '2026-12-16T10:00:00.000Z'
  return {
    id,
    type,
    status: 'succeeded',
    title: { code: titleCode, params: { name: 'dotnet10' } },
    object: 'dotnet10',
    queueClass: 'build',
    createdAt: at,
    startedAt: at,
    finishedAt: at,
    steps: [],
    progress: null,
    cancellable: false,
    logSize: 0,
    logLines: 0,
    error: null,
  }
}

function renderTab(onOpenBuild = vi.fn()) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  const invalidate = vi.spyOn(client, 'invalidateQueries')
  render(
    <QueryClientProvider client={client}>
      <ChecksTab
        imageId="dotnet10"
        onGoToLine={() => {}}
        onOpenBuild={onOpenBuild}
      />
    </QueryClientProvider>,
  )
  return { client, invalidate, onOpenBuild }
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('ChecksTab — повтор проверок без сборки (T-3.9.9)', () => {
  it('кнопка вызывает image.check и обновляет отчёт по завершении', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'getHealth').mockResolvedValue(health())
    const check = vi
      .spyOn(api, 'checkImage')
      .mockResolvedValue(
        operation('image.check', 'op.image.check', 'op-check-1'),
      )
    vi.spyOn(api, 'getOperation').mockResolvedValue(
      operation('image.check', 'op.image.check', 'op-check-1'),
    )
    const { invalidate } = renderTab()

    const button = await screen.findByRole('button', {
      name: 'Повторить проверки без сборки',
    })
    await user.click(button)

    await waitFor(() => expect(check).toHaveBeenCalledWith('dotnet10'))
    await waitFor(() =>
      expect(invalidate).toHaveBeenCalledWith({
        queryKey: ['build', 'report', 'dotnet10'],
        exact: true,
      }),
    )
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: ['library', 'images', 'states'],
    })
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: ['library', 'images', 'list'],
    })
  })

  it('pipeline.template_missing показывает карточку с действием «Собрать»', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'getHealth').mockResolvedValue(health())
    vi.spyOn(api, 'checkImage').mockRejectedValue(
      new ApiError(409, {
        code: 'pipeline.template_missing',
        params: {},
        technical: 'template missing',
        details: [],
        hints: ['pipeline.hint.build_first'],
        output: '',
      }),
    )
    const build = vi
      .spyOn(api, 'buildImage')
      .mockResolvedValue(
        operation('image.build', 'op.image.build', 'op-build-2'),
      )
    const { onOpenBuild } = renderTab()

    await user.click(
      await screen.findByRole('button', {
        name: 'Повторить проверки без сборки',
      }),
    )

    const message = await screen.findByText(
      'Шаблон образа не найден — сначала соберите образ',
    )
    expect(
      screen.getByText(
        'Соберите образ — шаблон появится после успешной сборки',
      ),
    ).toBeInTheDocument()
    const wrapper = message.closest('section')?.parentElement
    expect(wrapper).not.toBeNull()
    await user.click(
      within(wrapper as HTMLElement).getByRole('button', { name: 'Собрать' }),
    )

    await waitFor(() => expect(build).toHaveBeenCalledWith('dotnet10'))
    expect(onOpenBuild).toHaveBeenCalledWith('dotnet10', 'op-build-2')
  })
})
