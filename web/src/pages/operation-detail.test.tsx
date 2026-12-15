// Страница операции: нераспознанная ошибка CLI показывает код выхода, вывод
// команды и действие «Открыть журнал операции», ведущее к блоку журнала.

import { render, screen } from '@testing-library/react'
import { RouterProvider, createMemoryHistory } from '@tanstack/react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import '@/app/i18n-namespaces'
import { i18n } from '@/app/i18n'
import { createAppRouter } from '@/app/router'
import { api } from '@/shared/api'
import type { Operation } from '@/shared/api/contracts'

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
    const link = screen.getByRole('link', {
      name: 'Открыть журнал операции',
    })
    expect(link).toHaveAttribute('href', '#operation-log')
    expect(document.getElementById('operation-log')).toBeInTheDocument()
  })
})
