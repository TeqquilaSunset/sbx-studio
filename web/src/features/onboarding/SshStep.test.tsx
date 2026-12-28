// Тесты шага «SSH-доступ к песочницам» (FR-ONB-10, SC-23): три состояния,
// кнопки, операции настройки и отмены с подтверждением, порядок шагов и
// доступность «Далее».

import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { RouterProvider, createMemoryHistory } from '@tanstack/react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import '@/app/i18n'
import '@/app/i18n-namespaces'
import { i18n } from '@/app/i18n'
import { createAppRouter } from '@/app/router'
import { api } from '@/shared/api'
import type { OnboardingView, Operation } from '@/shared/api/contracts'
import { resetMockSettings } from '@/shared/api/mock/mock-api'

function renderAt(path = '/onboarding') {
  const history = createMemoryHistory({ initialEntries: [path] })
  const router = createAppRouter(history)
  render(<RouterProvider router={router} />)
  return router
}

function stepButton(id: string): HTMLElement {
  const element = document.querySelector<HTMLElement>(`[data-step-id="${id}"]`)
  if (!element) throw new Error(`no step button ${id}`)
  return element
}

async function currentView(): Promise<OnboardingView> {
  return structuredClone(await api.getOnboarding())
}

function withStepData(
  view: OnboardingView,
  stepId: string,
  data: OnboardingView['steps'][number]['data'],
): OnboardingView {
  return {
    ...view,
    steps: view.steps.map((step) =>
      step.id === stepId ? { ...step, data } : step,
    ),
  }
}

type StepStatus = OnboardingView['steps'][number]['status']

/** Все шаги мастера отмечены выполненными (кроме перечисленных): автопереход
 *  по живым данным (T-3.12.42) не переписывает статусы подменённого ответа */
function allStepsDone(
  view: OnboardingView,
  overrides: Record<string, StepStatus> = {},
): OnboardingView {
  const statusOf = (id: string): StepStatus => overrides[id] ?? 'done'
  return {
    ...view,
    state: {
      ...view.state,
      steps: Object.fromEntries(
        view.steps.map((step) => [
          step.id,
          { status: statusOf(step.id), at: null },
        ]),
      ),
    },
    steps: view.steps.map((step) => ({ ...step, status: statusOf(step.id) })),
  }
}

function sshOperation(
  type: 'system.ssh_setup' | 'system.ssh_remove',
  status: Operation['status'] = 'succeeded',
  error: Operation['error'] = null,
): Operation {
  const at = new Date().toISOString()
  const remove = type === 'system.ssh_remove'
  return {
    id: `op-ssh-${remove ? 'remove' : 'setup'}`,
    type,
    status,
    title: {
      code: remove ? 'op.system.ssh_remove' : 'op.system.ssh_setup',
      params: {},
    },
    object: null,
    queueClass: 'settings',
    createdAt: at,
    startedAt: at,
    finishedAt: at,
    steps: [
      {
        id: remove ? 'remove' : 'setup',
        title: {
          code: remove ? 'step.system.remove' : 'step.system.setup',
          params: {},
        },
        status: 'succeeded',
        detail: {},
        startedAt: at,
        finishedAt: at,
      },
      {
        id: 'verify',
        title: { code: 'step.system.verify', params: {} },
        status: status === 'failed' ? 'failed' : 'succeeded',
        detail: {
          status: status === 'failed' ? 'warn' : remove ? 'warn' : 'ok',
        },
        startedAt: at,
        finishedAt: at,
      },
    ],
    progress: null,
    cancellable: false,
    logSize: 0,
    logLines: 1,
    error,
  }
}

afterEach(async () => {
  await i18n.changeLanguage('ru')
  resetMockSettings()
  vi.restoreAllMocks()
})

describe('шаг SSH: порядок и живой факт', () => {
  it('стоит после входа, «Далее» доступна, не настроен — кнопка «Настроить»', async () => {
    const user = userEvent.setup()
    const base = await currentView()
    vi.spyOn(api, 'getOnboarding').mockResolvedValueOnce(
      allStepsDone(withStepData(base, 'ssh', { configured: false }), {
        ssh: 'pending',
      }),
    )
    renderAt()

    const nav = await screen.findByRole('navigation', { name: 'Шаги мастера' })
    const ids = Array.from(nav.querySelectorAll('[data-step-id]')).map(
      (element) => element.getAttribute('data-step-id'),
    )
    expect(ids).toEqual([
      'sbx',
      'install',
      'login',
      'ssh',
      'policy',
      'telemetry',
      'library',
      'image',
      'key',
      'profile',
    ])

    await user.click(stepButton('ssh'))
    expect(await screen.findByText('Необязательный шаг')).toBeInTheDocument()
    expect(screen.getByText('Не настроен')).toBeInTheDocument()
    expect(screen.getByText(/~\/\.ssh\/config/)).toBeInTheDocument()
    expect(screen.getByText(/known_hosts/)).toBeInTheDocument()
    expect(screen.getByText(/экспериментальная/)).toBeInTheDocument()
    expect(
      screen.getByText('Подключение: ssh <имя песочницы>.sbx'),
    ).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Настроить' })).toBeEnabled()
    expect(
      screen.queryByRole('button', { name: 'Отменить настройку' }),
    ).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Далее' })).toBeEnabled()
  })

  it('настроен — кнопка «Отменить настройку»', async () => {
    const user = userEvent.setup()
    renderAt()
    await screen.findByRole('navigation', { name: 'Шаги мастера' })
    await user.click(stepButton('ssh'))

    expect(await screen.findByText('Настроен')).toBeInTheDocument()
    expect(
      screen.getByText(/SSH-доступ настроен — подключайтесь/),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'Отменить настройку' }),
    ).toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Настроить' }),
    ).not.toBeInTheDocument()
  })

  it('состояние неизвестно — показывает неизвестность и «Настроить»', async () => {
    const user = userEvent.setup()
    const base = await currentView()
    vi.spyOn(api, 'getOnboarding').mockResolvedValueOnce(
      allStepsDone(withStepData(base, 'ssh', null), { ssh: 'pending' }),
    )
    renderAt()
    await screen.findByRole('navigation', { name: 'Шаги мастера' })
    await user.click(stepButton('ssh'))

    expect(await screen.findByText('Состояние неизвестно')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Настроить' })).toBeEnabled()
  })
})

describe('шаг SSH: операции', () => {
  it('«Настроить» запускает операцию, показывает шаги и отмечает шаг выполненным', async () => {
    const user = userEvent.setup()
    const base = await currentView()
    const operation = sshOperation('system.ssh_setup')
    vi.spyOn(api, 'getOnboarding')
      .mockResolvedValueOnce(
        allStepsDone(withStepData(base, 'ssh', { configured: false }), {
          ssh: 'pending',
        }),
      )
      .mockResolvedValue(
        allStepsDone(withStepData(base, 'ssh', { configured: true }), {
          ssh: 'pending',
        }),
      )
    const setupSpy = vi
      .spyOn(api, 'setupOnboardingSsh')
      .mockResolvedValue(operation)
    const refreshSpy = vi.spyOn(api, 'refreshHealth')
    renderAt()
    await screen.findByRole('navigation', { name: 'Шаги мастера' })
    await user.click(stepButton('ssh'))
    await user.click(screen.getByRole('button', { name: 'Настроить' }))

    await waitFor(() => expect(setupSpy).toHaveBeenCalledTimes(1))
    await waitFor(() =>
      expect(stepButton('ssh')).toHaveAttribute('data-status', 'done'),
    )
    expect(await screen.findByText('SSH-доступ настроен')).toBeInTheDocument()
    await waitFor(() => expect(refreshSpy).toHaveBeenCalled())
    expect(screen.getByText('Настройка SSH-клиента')).toBeInTheDocument()
    expect(screen.getByText('Проверка SSH-конфигурации')).toBeInTheDocument()
    expect(
      screen.getByRole('link', { name: 'Открыть журнал операции' }),
    ).toBeInTheDocument()
    expect(await screen.findByText('Настроен')).toBeInTheDocument()
  })

  it('«Отменить настройку» спрашивает подтверждение и запускает операцию отмены', async () => {
    const user = userEvent.setup()
    const base = await currentView()
    const operation = sshOperation('system.ssh_remove')
    vi.spyOn(api, 'getOnboarding')
      .mockResolvedValueOnce(
        allStepsDone(withStepData(base, 'ssh', { configured: true }), {
          ssh: 'pending',
        }),
      )
      .mockResolvedValue(
        allStepsDone(withStepData(base, 'ssh', { configured: false }), {
          ssh: 'pending',
        }),
      )
    const removeSpy = vi
      .spyOn(api, 'removeOnboardingSsh')
      .mockResolvedValue(operation)
    vi.spyOn(api, 'getOperation').mockResolvedValue(operation)
    renderAt()
    await screen.findByRole('navigation', { name: 'Шаги мастера' })
    await user.click(stepButton('ssh'))
    await user.click(
      await screen.findByRole('button', { name: 'Отменить настройку' }),
    )

    const dialog = await screen.findByRole('dialog', {
      name: 'Отменить настройку SSH?',
    })
    expect(within(dialog).getByText('Песочницы останутся')).toBeInTheDocument()
    expect(
      within(dialog).getByText(/включение в ~\/\.ssh\/config/),
    ).toBeInTheDocument()
    expect(removeSpy).not.toHaveBeenCalled()

    await user.click(
      within(dialog).getByRole('button', { name: 'Отменить настройку' }),
    )
    await waitFor(() => expect(removeSpy).toHaveBeenCalledTimes(1))
    expect(
      await screen.findByText('Настройка SSH отменена'),
    ).toBeInTheDocument()
    expect(await screen.findByText('Не настроен')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Настроить' })).toBeEnabled()
  })

  it('сбой перечитывания состояния после настройки показывает карточку с «Повторить»', async () => {
    const user = userEvent.setup()
    const base = await currentView()
    const operation = sshOperation('system.ssh_setup')
    vi.spyOn(api, 'getOnboarding').mockResolvedValue(
      allStepsDone(withStepData(base, 'ssh', { configured: false }), {
        ssh: 'pending',
      }),
    )
    vi.spyOn(api, 'setupOnboardingSsh').mockResolvedValue(operation)
    vi.spyOn(api, 'getOperation').mockResolvedValue(operation)
    vi.spyOn(api, 'refreshHealth').mockRejectedValueOnce(
      new TypeError('Network down'),
    )
    renderAt()
    await screen.findByRole('navigation', { name: 'Шаги мастера' })
    await user.click(stepButton('ssh'))
    await user.click(screen.getByRole('button', { name: 'Настроить' }))

    const alert = await screen.findByRole('alert')
    expect(
      within(alert).getByText(
        'Не удалось обновить состояние после настройки SSH',
      ),
    ).toBeInTheDocument()
    expect(within(alert).getByText('Network down')).toBeInTheDocument()
    expect(
      within(alert).getByRole('button', { name: 'Повторить' }),
    ).toBeEnabled()
  })

  it('неудачная проверка показывает код ошибки ядра', async () => {
    const user = userEvent.setup()
    const base = await currentView()
    const failed = sshOperation('system.ssh_setup', 'failed', {
      code: 'system.ssh_setup_failed',
      params: { status: 'warn' },
      technical: 'SSH client check status after setup is warn',
      details: [],
      hints: [],
      output: '',
    })
    vi.spyOn(api, 'getOnboarding').mockResolvedValueOnce(
      allStepsDone(withStepData(base, 'ssh', { configured: false }), {
        ssh: 'pending',
      }),
    )
    vi.spyOn(api, 'setupOnboardingSsh').mockResolvedValue(failed)
    vi.spyOn(api, 'getOperation').mockResolvedValue(failed)
    renderAt()
    await screen.findByRole('navigation', { name: 'Шаги мастера' })
    await user.click(stepButton('ssh'))
    await user.click(screen.getByRole('button', { name: 'Настроить' }))

    expect(
      await screen.findByText(
        'SSH-доступ не настроен: проверка «Доктора» вернула статус «warn»',
      ),
    ).toBeInTheDocument()
  })
})
