// Тесты мастера первого запуска (SC-23, T-2.1.2…T-2.1.9, FR-ONB-02,
// FR-ONB-06, FR-ONB-08): порядок статусов, пропуск, «Далее», завершение,
// перенаправление первого запуска и основные состояния каждого шага.

import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { RouterProvider, createMemoryHistory } from '@tanstack/react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import '@/app/i18n'
import '@/app/i18n-namespaces'
import { i18n } from '@/app/i18n'
import { createAppRouter } from '@/app/router'
import { ApiError, api } from '@/shared/api'
import type {
  OnboardingStepView,
  OnboardingView,
  Operation,
  StoreSummary,
  SystemStatus,
} from '@/shared/api/contracts'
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

const EMPLOYEE_STEP_IDS = ['sbx', 'install', 'login', 'store', 'key'] as const

/** Ответ мастера в режиме сотрудника: пять шагов по составу из ядра (FR-ONB-12) */
function employeeView(
  base: OnboardingView,
  overrides: Record<string, StepStatus> = {},
  data: Record<string, unknown> = {},
): OnboardingView {
  const byId = new Map(base.steps.map((step) => [step.id, step]))
  const statusOf = (id: string): StepStatus => overrides[id] ?? 'pending'
  const steps: OnboardingStepView[] = EMPLOYEE_STEP_IDS.map((id) => ({
    id,
    status: statusOf(id),
    data:
      id in data
        ? (data[id] as OnboardingStepView['data'])
        : id === 'store'
          ? { count: 0 }
          : (byId.get(id)?.data ?? null),
  }))
  const stepsState = { ...base.state.steps }
  for (const step of steps) {
    stepsState[step.id] = { status: step.status, at: null }
  }
  return {
    ...base,
    state: { ...base.state, steps: stepsState },
    nextStep: steps.find((step) => step.status === 'pending')?.id ?? null,
    steps,
  }
}

function succeededOperation(
  id: string,
  type: Operation['type'],
  object: string | null = null,
): Operation {
  const at = '2027-01-01T10:00:00.000Z'
  return {
    id,
    type,
    status: 'succeeded',
    title: { code: `op.${type}`, params: {} },
    object,
    queueClass: 'store',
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

/** Все шаги мастера уже отмечены выполненными (кроме перечисленных) — как
 *  после пройденного мастера: автопереход по живым данным не переписывает
 *  статусы и открывает только шаг с нарушенным условием */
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

async function nonDemoStatus(): Promise<SystemStatus> {
  const status = await api.systemStatus()
  return { ...status, demo: false }
}

async function unstartedView(): Promise<OnboardingView> {
  const view = await currentView()
  const steps: NonNullable<OnboardingView['state']['steps']> = {}
  for (const step of view.steps) {
    steps[step.id] = { status: 'pending', at: null }
  }
  return {
    ...view,
    state: { started: false, completed: false, completedAt: null, steps },
    nextStep: 'sbx',
    steps: view.steps.map((step) => ({ ...step, status: 'pending' })),
  }
}

afterEach(async () => {
  await i18n.changeLanguage('ru')
  resetMockSettings()
  vi.restoreAllMocks()
  delete document.documentElement.dataset.theme
  delete document.documentElement.dataset.accent
})

describe('OnboardingWizard: ход мастера', () => {
  it('открывается на первом невыполненном шаге, «Пропустить» двигает вперёд, «Завершить» ведёт на обзор', async () => {
    const user = userEvent.setup()
    const router = renderAt()

    expect(
      await screen.findByRole('heading', { name: 'Мастер первого запуска' }),
    ).toBeInTheDocument()
    const nav = await screen.findByRole('navigation', { name: 'Шаги мастера' })
    expect(within(nav).getAllByRole('button')).toHaveLength(10)
    // Автопереход по живым данным: обязательные условия демо выполнены,
    // поэтому открыт первый невыполненный шаг — «Первый образ»
    await waitFor(() =>
      expect(stepButton('image')).toHaveAttribute('aria-current', 'step'),
    )
    expect(stepButton('sbx')).toHaveTextContent('выполнен')
    // Шаг впереди с невыполненным условием — «впереди»
    expect(stepButton('key')).toHaveTextContent('впереди')

    // Возврат к проверке sbx и пропуск шага
    await user.click(stepButton('sbx'))
    await user.click(screen.getByRole('button', { name: 'Пропустить шаг' }))
    // Пропущенный шаг с выполненным условием показан по результату: sbx
    // найден — «выполнен», зелёный; сохранённый статус остаётся «пропущен»
    await waitFor(() =>
      expect(stepButton('sbx')).toHaveAttribute('data-status', 'done'),
    )
    expect(stepButton('sbx')).toHaveTextContent('выполнен')
    expect(stepButton('install')).toHaveAttribute('aria-current', 'step')

    await user.click(screen.getByRole('button', { name: 'Завершить' }))
    await waitFor(() => expect(router.state.location.pathname).toBe('/'))
    await waitFor(async () => {
      const state = (await api.getSettings()).onboarding as
        OnboardingView['state'] | undefined
      expect(state?.completed).toBe(true)
      expect(state?.steps?.sbx?.status).toBe('skipped')
    })
  })

  it('«Далее» отмечает выполненный шаг и ведёт к следующему', async () => {
    const user = userEvent.setup()
    const base = await currentView()
    const view = allStepsDone(base, { sbx: 'pending' })
    vi.spyOn(api, 'getOnboarding').mockResolvedValue(view)
    renderAt()
    await screen.findByRole('navigation', { name: 'Шаги мастера' })

    const next = screen.getByRole('button', { name: 'Далее' })
    expect(next).toBeEnabled()
    await user.click(next)
    await waitFor(() =>
      expect(stepButton('sbx')).toHaveAttribute('data-status', 'done'),
    )
    expect(stepButton('sbx')).toHaveTextContent('выполнен')
    expect(stepButton('install')).toHaveAttribute('aria-current', 'step')
  })

  it('первый запуск один раз перенаправляет на /onboarding', async () => {
    vi.spyOn(api, 'getOnboarding').mockResolvedValue(await unstartedView())
    const router = renderAt('/')

    await waitFor(() =>
      expect(router.state.location.pathname).toBe('/onboarding'),
    )
    expect(
      await screen.findByRole('heading', { name: 'Мастер первого запуска' }),
    ).toBeInTheDocument()

    await router.navigate({ to: '/settings' })
    await waitFor(() =>
      expect(router.state.location.pathname).toBe('/settings'),
    )
    expect(router.state.location.pathname).not.toBe('/onboarding')
  })

  it('режим сотрудника: пять шагов от ядра, счётчик «Шаг N из 5», «Далее» ведёт к хранилищу и ключу (FR-ONB-12)', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'getSettings').mockResolvedValue({
      ...(await api.getSettings()),
      simpleInterface: true,
    })
    const full = await unstartedView()
    const keyProviders = {
      providers: [
        { name: 'demo-cloud', title: 'Демо-облако', keyPresent: true },
      ],
      total: 1,
      withKey: 1,
    }
    let view = employeeView(
      full,
      {},
      { store: { count: 1 }, key: keyProviders },
    )
    vi.spyOn(api, 'getOnboarding').mockImplementation(async () => view)
    vi.spyOn(api, 'setOnboardingStep').mockImplementation(
      async (stepId, status) => {
        view = {
          ...view,
          steps: view.steps.map((step) =>
            step.id === stepId ? { ...step, status } : step,
          ),
        }
        return view
      },
    )
    renderAt()

    const nav = await screen.findByRole('navigation', { name: 'Шаги мастера' })
    expect(
      within(nav)
        .getAllByRole('button')
        .map((button) => button.getAttribute('data-step-id')),
    ).toEqual(['sbx', 'install', 'login', 'store', 'key'])
    expect(document.querySelector('[data-step-id="ssh"]')).toBeNull()
    expect(document.querySelector('[data-step-id="policy"]')).toBeNull()
    expect(document.querySelector('[data-step-id="image"]')).toBeNull()
    expect(stepButton('sbx')).toHaveAttribute('aria-current', 'step')
    expect(screen.getByTestId('onboarding-step-counter')).toHaveTextContent(
      'Шаг 1 из 5',
    )

    await user.click(screen.getByRole('button', { name: 'Далее' }))
    expect(stepButton('install')).toHaveAttribute('aria-current', 'step')
    await user.click(screen.getByRole('button', { name: 'Далее' }))
    expect(stepButton('login')).toHaveAttribute('aria-current', 'step')
    await user.click(screen.getByRole('button', { name: 'Далее' }))
    expect(stepButton('store')).toHaveAttribute('aria-current', 'step')
    expect(screen.getByTestId('onboarding-step-counter')).toHaveTextContent(
      'Шаг 4 из 5',
    )
    await user.click(screen.getByRole('button', { name: 'Далее' }))
    expect(stepButton('key')).toHaveAttribute('aria-current', 'step')
  })

  it('перечень показывает результат: обязательный шаг без условия — красный, необязательный — серый', async () => {
    const user = userEvent.setup()
    let view = withStepData(await currentView(), 'login', 'not_authenticated')
    view = withStepData(view, 'policy', 'allow-all')
    vi.spyOn(api, 'getOnboarding').mockImplementation(async () => view)
    vi.spyOn(api, 'setOnboardingStep').mockImplementation(
      async (stepId, status) => {
        view = {
          ...view,
          steps: view.steps.map((step) =>
            step.id === stepId ? { ...step, status } : step,
          ),
        }
        return view
      },
    )
    renderAt()
    await screen.findByRole('navigation', { name: 'Шаги мастера' })

    // «Вход в Docker» пропущен без авторизации: шаг обязателен — красный
    await user.click(stepButton('login'))
    await user.click(screen.getByRole('button', { name: 'Пропустить шаг' }))
    await waitFor(() =>
      expect(stepButton('login')).toHaveAttribute('data-status', 'failed'),
    )
    expect(stepButton('login')).toHaveTextContent('не выполнен')

    // Шаг впереди с невыполненным условием — «впереди», а не красный
    expect(stepButton('policy')).toHaveAttribute('data-status', 'pending')
    expect(stepButton('policy')).toHaveTextContent('впереди')

    // Необязательный «Ключ модели» пропущен — серый
    await user.click(stepButton('key'))
    await user.click(screen.getByRole('button', { name: 'Пропустить шаг' }))
    await waitFor(() =>
      expect(stepButton('key')).toHaveAttribute('data-status', 'skipped'),
    )
    expect(stepButton('key')).toHaveTextContent('пропущен')
  })

  it('сделанный раньше шаг, открытый снова, судится по факту: вход слетел — красный', async () => {
    const user = userEvent.setup()
    const view = allStepsDone(
      withStepData(await currentView(), 'login', 'not_authenticated'),
    )
    vi.spyOn(api, 'getOnboarding').mockResolvedValue(view)
    renderAt()
    await screen.findByRole('navigation', { name: 'Шаги мастера' })

    // Шаг был выполнен, но авторизация слетела: закрытый шаг красный…
    expect(stepButton('login')).toHaveAttribute('data-status', 'failed')
    // …и открытым он не зеленеет назло факту
    await user.click(stepButton('login'))
    expect(stepButton('login')).toHaveAttribute('data-status', 'failed')
    expect(stepButton('login')).toHaveTextContent('не выполнен')
  })

  it('кнопки шага — слева, в порядке «Далее», «Пропустить шаг», «Завершить»; «Далее» — основная', async () => {
    renderAt()
    await screen.findByRole('navigation', { name: 'Шаги мастера' })

    const next = screen.getByRole('button', { name: 'Далее' })
    const row = next.parentElement as HTMLElement
    expect(
      within(row)
        .getAllByRole('button')
        .map((button) => button.textContent),
    ).toEqual(['Далее', 'Пропустить шаг', 'Завершить'])
    // Все три кнопки — в одном ряду, без отжатой вправо группы
    expect(row.querySelector('.ml-auto')).toBeNull()
    expect(next.className).toContain('bg-fg')
    expect(
      within(row).getByRole('button', { name: 'Завершить' }).className,
    ).not.toContain('bg-fg')
  })
})

describe('шаг sbx и установка', () => {
  it('sbx не найден: экран установки и «Перепроверить»', async () => {
    const user = userEvent.setup()
    const base = await currentView()
    const notFound = withStepData(base, 'sbx', {
      found: false,
      path: null,
      clientVersion: null,
      verified: false,
      verifiedRange: null,
    })
    vi.spyOn(api, 'getOnboarding')
      .mockResolvedValueOnce(notFound)
      .mockResolvedValue(base)
    const health = await api.getHealth()
    const refresh = vi.spyOn(api, 'refreshHealth').mockResolvedValue(health)
    renderAt()

    expect(
      await screen.findByText('sbx не найден на этой машине'),
    ).toBeInTheDocument()
    const button = screen.getByRole('button', { name: 'Перепроверить' })
    await user.click(button)
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1))
    expect(await screen.findByText('sbx найден')).toBeInTheDocument()
  })

  it('версия вне диапазона: предупреждение и команда обновления', async () => {
    const original = navigator.userAgent
    Object.defineProperty(navigator, 'userAgent', {
      value: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
      configurable: true,
    })
    try {
      const base = await currentView()
      vi.spyOn(api, 'getOnboarding').mockResolvedValue(
        allStepsDone(
          withStepData(base, 'sbx', {
            found: true,
            path: 'C:/tools/sbx.exe',
            clientVersion: 'v0.50.0',
            verified: false,
            verifiedRange: '0.55.2-0.56.0',
          }),
        ),
      )
      renderAt()
      expect(await screen.findByText('Обновите sbx')).toBeInTheDocument()
      expect(screen.getByText('winget upgrade Docker.sbx')).toBeInTheDocument()
    } finally {
      Object.defineProperty(navigator, 'userAgent', {
        value: original,
        configurable: true,
      })
    }
  })

  it('для Windows видна платформа гипервизора и инструкция включения', async () => {
    const user = userEvent.setup()
    const original = navigator.userAgent
    Object.defineProperty(navigator, 'userAgent', {
      value: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
      configurable: true,
    })
    try {
      const base = await currentView()
      vi.spyOn(api, 'getOnboarding').mockResolvedValue(
        allStepsDone(withStepData(base, 'install', false)),
      )
      renderAt()
      await screen.findByRole('navigation', { name: 'Шаги мастера' })
      await user.click(stepButton('install'))
      expect(
        await screen.findByText('Платформа гипервизора'),
      ).toBeInTheDocument()
      expect(screen.getByText('недоступна')).toBeInTheDocument()
      expect(
        screen.getByText(
          'Enable-WindowsOptionalFeature -Online -FeatureName HypervisorPlatform -All',
        ),
      ).toBeInTheDocument()
    } finally {
      Object.defineProperty(navigator, 'userAgent', {
        value: original,
        configurable: true,
      })
    }
  })
})

describe('шаг входа', () => {
  it('уже выполнен вход — «Далее» доступна', async () => {
    const user = userEvent.setup()
    renderAt()
    await screen.findByRole('navigation', { name: 'Шаги мастера' })
    await user.click(stepButton('login'))
    expect(
      await screen.findByText('Уже выполнен вход — нажмите «Далее»'),
    ).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Далее' })).toBeEnabled()
  })

  it('нет авторизации — «Войти» показывает встроенный терминал', async () => {
    const user = userEvent.setup()
    const base = await currentView()
    vi.spyOn(api, 'getOnboarding').mockResolvedValue(
      allStepsDone(withStepData(base, 'login', 'not_authenticated')),
    )
    renderAt()
    await screen.findByRole('navigation', { name: 'Шаги мастера' })
    await user.click(stepButton('login'))
    expect(await screen.findByText('Нет авторизации')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Войти' }))
    expect(
      await screen.findByRole('region', { name: 'Терминал входа' }),
    ).toBeInTheDocument()
  })

  it('завершение входа не зацикливает обновления и отмечает шаг выполненным', async () => {
    const user = userEvent.setup()
    const base = await currentView()
    vi.spyOn(api, 'getOnboarding').mockResolvedValue(
      allStepsDone(withStepData(base, 'login', 'not_authenticated')),
    )
    vi.spyOn(api, 'getLoginSession').mockResolvedValue(null)
    const refreshHealth = vi.spyOn(api, 'refreshHealth')
    const setStep = vi.spyOn(api, 'setOnboardingStep')
    renderAt()
    await screen.findByRole('navigation', { name: 'Шаги мастера' })
    await user.click(stepButton('login'))
    await screen.findByText('Нет авторизации')
    await user.click(screen.getByRole('button', { name: 'Войти' }))
    await screen.findByRole('button', { name: 'Начать вход' })

    // Событие завершения входа из ядра (мимо заглушки `sbx login`)
    const connection = api.connectEvents() as unknown as {
      emit: (kind: string, op: string | undefined, data: unknown) => void
    }
    act(() => {
      connection.emit('login', undefined, {
        session: {
          id: 'login-test',
          status: 'authenticated',
          authUrl: null,
          startedAt: '2026-12-15T12:00:00.000Z',
          expiresAt: '2026-12-15T12:05:00.000Z',
          finishedAt: '2026-12-15T12:00:05.000Z',
          error: null,
          tail: [],
        },
      })
    })

    await waitFor(() => expect(setStep).toHaveBeenCalledWith('login', 'done'))
    await waitFor(() => expect(refreshHealth).toHaveBeenCalledTimes(1))
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(refreshHealth).toHaveBeenCalledTimes(1)
    expect(setStep).toHaveBeenCalledWith('login', 'done')
  })
})

describe('шаг политики', () => {
  it('в демо объясняет, что настройки не меняются', async () => {
    const user = userEvent.setup()
    const base = await currentView()
    vi.spyOn(api, 'getOnboarding').mockResolvedValue(
      allStepsDone(withStepData(base, 'policy', 'balanced')),
    )
    renderAt()
    await screen.findByRole('navigation', { name: 'Шаги мастера' })
    await user.click(stepButton('policy'))
    expect(
      await screen.findByText('Демо-режим: настройки sbx не меняются'),
    ).toBeInTheDocument()
    expect(
      screen.queryByRole('button', {
        name: 'Запретить всё, что не разрешено явно',
      }),
    ).not.toBeInTheDocument()
  })

  it('подтверждение с последствиями и применения deny-all', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'systemStatus').mockResolvedValue(await nonDemoStatus())
    const base = await currentView()
    vi.spyOn(api, 'getOnboarding').mockResolvedValue(
      allStepsDone(withStepData(base, 'policy', 'balanced')),
    )
    renderAt()
    await screen.findByRole('navigation', { name: 'Шаги мастера' })
    await user.click(stepButton('policy'))
    await user.click(
      await screen.findByRole('button', {
        name: 'Запретить всё, что не разрешено явно',
      }),
    )
    const dialog = await screen.findByRole('dialog', {
      name: 'Запретить всё, что не разрешено явно?',
    })
    expect(
      within(dialog).getByText(
        'Правила сети будут удалены, демон перезапустится, запущенные песочницы остановятся',
      ),
    ).toBeInTheDocument()
    await user.click(
      within(dialog).getByRole('button', { name: 'Запретить всё' }),
    )
    await waitFor(() =>
      expect(stepButton('policy')).toHaveAttribute('data-status', 'done'),
    )
    expect(
      await screen.findByText(
        'Политика уже запрещает всё, что не разрешено явно',
      ),
    ).toBeInTheDocument()
  })
})

describe('шаг телеметрии', () => {
  it('включена: объяснение, предупреждение о перезапуске и кнопка в «Настройки sbx»', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'systemStatus').mockResolvedValue(await nonDemoStatus())
    const base = await currentView()
    vi.spyOn(api, 'getOnboarding').mockResolvedValue(
      allStepsDone(withStepData(base, 'telemetry', { disabled: false })),
    )
    const router = renderAt()
    await screen.findByRole('navigation', { name: 'Шаги мастера' })
    await user.click(stepButton('telemetry'))
    expect(
      await screen.findByText(
        'Нужно перезапустить демона, чтобы применить настройку. Запущенные песочницы остановятся',
      ),
    ).toBeInTheDocument()
    // Шаг сам настройку не меняет (T-3.11.11): ведёт в «Настройки sbx»
    await user.click(
      screen.getByRole('button', { name: 'Открыть настройки sbx' }),
    )
    await waitFor(() =>
      expect(router.state.location.pathname).toBe('/settings/sbx'),
    )
  })

  it('в демо-режиме кнопки нет: настройки sbx только читаются', async () => {
    const user = userEvent.setup()
    const base = await currentView()
    vi.spyOn(api, 'getOnboarding').mockResolvedValue(
      allStepsDone(withStepData(base, 'telemetry', { disabled: false })),
    )
    renderAt()
    await screen.findByRole('navigation', { name: 'Шаги мастера' })
    await user.click(stepButton('telemetry'))
    expect(
      await screen.findByText('Демо-режим: настройки sbx не меняются'),
    ).toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Открыть настройки sbx' }),
    ).not.toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Отключить телеметрию' }),
    ).not.toBeInTheDocument()
  })

  it('отключена: шаг выполнен по живому факту, своей операции у шага нет', async () => {
    const user = userEvent.setup()
    const base = await currentView()
    vi.spyOn(api, 'getOnboarding').mockResolvedValue(
      allStepsDone(withStepData(base, 'telemetry', { disabled: true })),
    )
    renderAt()
    await screen.findByRole('navigation', { name: 'Шаги мастера' })
    // Зелёный без действий пользователя: факт из ответа ядра
    expect(stepButton('telemetry')).toHaveAttribute('data-status', 'done')
    await user.click(stepButton('telemetry'))
    expect(
      await screen.findByText('Телеметрия sbx отключена'),
    ).toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Отключить телеметрию' }),
    ).not.toBeInTheDocument()
  })
})

describe('шаг библиотеки', () => {
  it('показывает две карточки и создаёт стартовую библиотеку', async () => {
    const user = userEvent.setup()
    const base = await currentView()
    vi.spyOn(api, 'getOnboarding').mockResolvedValue(
      allStepsDone(
        withStepData(base, 'library', {
          connected: false,
          id: null,
          name: null,
        }),
      ),
    )
    renderAt()
    await screen.findByRole('navigation', { name: 'Шаги мастера' })
    await user.click(stepButton('library'))
    expect(
      await screen.findByRole('heading', { name: 'Создать стартовую' }),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('heading', { name: 'Открыть существующую' }),
    ).toBeInTheDocument()

    const inputs = screen.getAllByLabelText('Папка')
    await user.type(inputs[0] as HTMLElement, 'C:/new/onboarding-lib')
    await user.click(screen.getByRole('button', { name: 'Создать' }))
    expect(
      await screen.findByText('Стартовая библиотека создана'),
    ).toBeInTheDocument()
    await waitFor(async () => {
      const settings = await api.getSettings()
      expect(
        settings.libraries?.some(
          (library) => library.path === 'C:/new/onboarding-lib',
        ),
      ).toBe(true)
    })
  })

  it('открывает существующую папку и показывает результат проверки', async () => {
    const user = userEvent.setup()
    const base = await currentView()
    vi.spyOn(api, 'getOnboarding').mockResolvedValue(
      allStepsDone(
        withStepData(base, 'library', {
          connected: false,
          id: null,
          name: null,
        }),
      ),
    )
    const attach = vi.spyOn(api, 'createOrAttachLibrary').mockResolvedValue({
      id: 'lib-1234abcd',
      name: 'Existing',
      path: 'C:/existing',
      isCurrent: true,
    })
    vi.spyOn(api, 'validateLibrary').mockResolvedValue({ ok: true, issues: [] })
    renderAt()
    await screen.findByRole('navigation', { name: 'Шаги мастера' })
    await user.click(stepButton('library'))
    const inputs = await screen.findAllByLabelText('Папка')
    await user.type(inputs[1] as HTMLElement, 'C:/existing')
    await user.click(
      screen.getByRole('button', { name: 'Открыть и проверить' }),
    )
    expect(
      await screen.findByText('Библиотека подключена и проверена'),
    ).toBeInTheDocument()
    expect(attach).toHaveBeenCalledWith({ path: 'C:/existing', create: false })
  })

  it('браузер каталогов выбирает папку', async () => {
    const user = userEvent.setup()
    const base = await currentView()
    vi.spyOn(api, 'getOnboarding').mockResolvedValue(
      allStepsDone(
        withStepData(base, 'library', {
          connected: false,
          id: null,
          name: null,
        }),
      ),
    )
    const browse = vi
      .spyOn(api, 'browseDirectories')
      .mockResolvedValueOnce({
        path: null,
        parent: null,
        entries: [
          { name: 'C:', path: 'C:/', kind: 'drive', hasManifest: false },
        ],
      })
      .mockResolvedValueOnce({
        path: 'C:/',
        parent: null,
        entries: [
          { name: 'empty', path: 'C:/empty', kind: 'dir', hasManifest: false },
        ],
      })
    renderAt()
    await screen.findByRole('navigation', { name: 'Шаги мастера' })
    await user.click(stepButton('library'))
    const chooseButtons = await screen.findAllByRole('button', {
      name: 'Выбрать папку',
    })
    await user.click(chooseButtons[0] as HTMLElement)
    const dialog = await screen.findByRole('dialog', { name: 'Выбор папки' })
    await user.click(await within(dialog).findByRole('button', { name: /C:/ }))
    await user.click(
      await within(dialog).findByRole('button', { name: 'empty' }),
    )
    await user.click(
      within(dialog).getByRole('button', { name: 'Выбрать эту папку' }),
    )
    const inputs = screen.getAllByLabelText('Папка')
    await waitFor(() => expect(inputs[0]).toHaveValue('C:/empty'))
    expect(browse).toHaveBeenCalled()
  })
})

describe('шаг первого образа', () => {
  it('образ выбирается из списка без подстановки по умолчанию, «Собрать образ» ведёт на сборку выбранного', async () => {
    const user = userEvent.setup()
    const router = renderAt()
    await screen.findByRole('navigation', { name: 'Шаги мастера' })
    await user.click(stepButton('image'))
    expect(
      await screen.findByText(
        'Сборка откроется отдельным экраном: четыре стадии, живой журнал и проверки.',
      ),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'Импортировать тар' }),
    ).toHaveAttribute(
      'aria-description',
      'Импорт тара откроется на экране «Образы → Шаблоны и тары»',
    )
    expect(
      screen.getByRole('button', { name: 'Импортировать тар' }),
    ).toBeEnabled()
    expect(
      screen.queryByRole('button', { name: 'Отложить' }),
    ).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Пропустить шаг' })).toBeEnabled()

    const select = await screen.findByLabelText('Образ')
    await waitFor(() => expect(select).toBeEnabled())
    expect(select).toHaveValue('')
    expect(screen.getByRole('button', { name: 'Далее' })).toHaveAttribute(
      'aria-description',
      'Выберите образ из списка готовых',
    )
    expect(screen.getByRole('button', { name: 'Далее' })).toBeDisabled()
    const build = screen.getByRole('button', { name: 'Собрать образ' })
    expect(build).toHaveAttribute(
      'aria-description',
      'Выберите образ из списка готовых',
    )
    expect(build).toBeDisabled()
    await user.selectOptions(select, 'dotnet10')
    expect(screen.getByRole('button', { name: 'Далее' })).toBeDisabled()
    await user.click(build)
    await waitFor(() =>
      expect(router.state.location.pathname).toBe('/images/dotnet10/build'),
    )
  })

  it('готовый образ (шаблон и тар) отмечает шаг выполненным, «Далее» ждёт выбора', async () => {
    const user = userEvent.setup()
    const base = await currentView()
    let view: OnboardingView = {
      ...allStepsDone(
        withStepData(withStepData(base, 'image', { count: 5 }), 'profile', {
          profiles: 0,
          images: 5,
        }),
        { image: 'pending', profile: 'pending' },
      ),
      nextStep: 'image',
    }
    vi.spyOn(api, 'getOnboarding').mockImplementation(async () => view)
    vi.spyOn(api, 'setOnboardingStep').mockImplementation(
      async (stepId, status) => {
        view = {
          ...view,
          steps: view.steps.map((step) =>
            step.id === stepId ? { ...step, status } : step,
          ),
        }
        return view
      },
    )
    vi.spyOn(api, 'listTars').mockResolvedValue([
      {
        name: 'dotnet10.tar',
        size: 1024,
        createdAt: '2026-12-20T10:00:00.000Z',
        sha256: null,
        passport: null,
        template: 'docker.io/library/dotnet10:1.0.0',
        image: 'dotnet10',
      },
    ])
    renderAt()
    await screen.findByRole('navigation', { name: 'Шаги мастера' })
    // Готовый образ в библиотеке — шаг выполнен и открыт следующий
    await waitFor(() =>
      expect(stepButton('profile')).toHaveAttribute('aria-current', 'step'),
    )
    expect(stepButton('image')).toHaveAttribute('data-status', 'done')

    await user.click(stepButton('image'))
    const select = await screen.findByLabelText('Образ')
    await waitFor(() => expect(select).toBeEnabled())
    expect(select).toHaveValue('')
    const next = screen.getByRole('button', { name: 'Далее' })
    expect(next).toBeDisabled()
    await user.selectOptions(select, 'dotnet10')
    expect(next).toBeEnabled()
    await user.click(next)
    await waitFor(() =>
      expect(stepButton('key')).toHaveAttribute('aria-current', 'step'),
    )
  })

  it('«Импортировать тар» ведёт на экран раздачи к импорту', async () => {
    const user = userEvent.setup()
    const router = renderAt()
    await screen.findByRole('navigation', { name: 'Шаги мастера' })
    await user.click(stepButton('image'))
    const importTar = await screen.findByRole('button', {
      name: 'Импортировать тар',
    })
    expect(importTar).toBeEnabled()
    await user.click(importTar)
    await waitFor(() =>
      expect(router.state.location.pathname).toBe('/distribution/tars'),
    )
    // Экран раздачи после переработки (T-3.11.10) называется по импорту
    expect(
      await screen.findByRole('heading', { name: 'Шаблоны и тары' }),
    ).toBeInTheDocument()
  })

  it('без образов сборка выключена с пояснением, «Пропустить шаг» пропускает шаг', async () => {
    const user = userEvent.setup()
    const base = await currentView()
    vi.spyOn(api, 'getOnboarding').mockResolvedValue(
      allStepsDone(withStepData(base, 'image', { count: 0 })),
    )
    renderAt()
    await screen.findByRole('navigation', { name: 'Шаги мастера' })
    await user.click(stepButton('image'))
    expect(
      await screen.findByText(
        'В библиотеке нет образов — создайте образ в разделе «Образы»',
      ),
    ).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Собрать образ' })).toBeDisabled()
    expect(
      screen.queryByRole('button', { name: 'Отложить' }),
    ).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Пропустить шаг' }))
    await waitFor(() =>
      expect(stepButton('image')).toHaveAttribute('data-status', 'skipped'),
    )
  })
})

describe('шаг ключа модели', () => {
  it('показывает провайдеров с ключом и без, «Добавить ключ» ведёт в раздел ключей', async () => {
    const user = userEvent.setup()
    const base = await currentView()
    vi.spyOn(api, 'getOnboarding').mockResolvedValue(
      allStepsDone(
        withStepData(base, 'key', {
          providers: [
            { name: 'demo-cloud', title: 'Демо-облако', keyPresent: true },
            { name: 'demo-local', title: 'Демо-локальный', keyPresent: false },
          ],
          total: 2,
          withKey: 1,
        }),
      ),
    )
    const router = renderAt()
    await screen.findByRole('navigation', { name: 'Шаги мастера' })
    await user.click(stepButton('key'))

    const section = screen.getByRole('region', {
      name: 'Провайдеры библиотеки',
    })
    const cloud = within(section).getByText('Демо-облако (demo-cloud)')
      .parentElement as HTMLElement
    expect(cloud).toHaveTextContent('ключ задан')
    const local = within(section).getByText('Демо-локальный (demo-local)')
      .parentElement as HTMLElement
    expect(local).toHaveTextContent('ключ не задан')
    expect(screen.getByText('Ключ задан у 1 из 2')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Добавить ключ' }))
    await waitFor(() =>
      expect(router.state.location.pathname).toBe('/environment/keys'),
    )
  })

  it('без данных sbx состояние ключа неизвестно, «Пропустить» отмечает шаг', async () => {
    const user = userEvent.setup()
    const base = await currentView()
    vi.spyOn(api, 'getOnboarding').mockResolvedValue(
      allStepsDone(
        withStepData(base, 'key', {
          providers: [
            { name: 'demo-cloud', title: 'Демо-облако', keyPresent: null },
          ],
          total: 1,
          withKey: 0,
        }),
      ),
    )
    renderAt()
    await screen.findByRole('navigation', { name: 'Шаги мастера' })
    await user.click(stepButton('key'))

    expect(
      await screen.findByText('Демо-облако (demo-cloud)'),
    ).toBeInTheDocument()
    expect(screen.getByText('состояние неизвестно')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Пропустить шаг' }))
    await waitFor(() =>
      expect(stepButton('key')).toHaveAttribute('data-status', 'skipped'),
    )
    expect(stepButton('profile')).toHaveAttribute('aria-current', 'step')
  })

  it('нет провайдеров — шаг объясняет и доступен всегда', async () => {
    const user = userEvent.setup()
    const base = await currentView()
    vi.spyOn(api, 'getOnboarding').mockResolvedValue(
      allStepsDone(
        withStepData(base, 'key', { providers: [], total: 0, withKey: 0 }),
      ),
    )
    renderAt()
    await screen.findByRole('navigation', { name: 'Шаги мастера' })
    await user.click(stepButton('key'))

    expect(
      await screen.findByText(
        'В библиотеке нет провайдеров — ключ можно добавить позже в разделе «Ключи».',
      ),
    ).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Далее' })).toBeEnabled()
  })
})

describe('шаг первого профиля запуска', () => {
  it('выбирает образ и ведёт к форме профиля с предвыбранным образом', async () => {
    const user = userEvent.setup()
    const base = await currentView()
    vi.spyOn(api, 'getOnboarding').mockResolvedValue(
      allStepsDone(withStepData(base, 'profile', { profiles: 0, images: 3 })),
    )
    const router = renderAt()
    await screen.findByRole('navigation', { name: 'Шаги мастера' })
    await user.click(stepButton('profile'))

    expect(await screen.findByText('Профилей запуска: 0')).toBeInTheDocument()
    const select = await screen.findByLabelText('Образ')
    await waitFor(() => expect(select).toBeEnabled())
    await user.selectOptions(select, 'dotnet10')
    await user.click(screen.getByRole('button', { name: 'Создать профиль' }))

    await waitFor(() =>
      expect(router.state.location.pathname).toBe('/runs/new'),
    )
    expect(router.state.location.href).toContain('image=dotnet10')
  })

  it('профиль уже есть — шаг показан выполненным по живому факту', async () => {
    const user = userEvent.setup()
    const base = await currentView()
    vi.spyOn(api, 'getOnboarding').mockResolvedValue(
      allStepsDone(withStepData(base, 'profile', { profiles: 1, images: 3 })),
    )
    renderAt()
    await screen.findByRole('navigation', { name: 'Шаги мастера' })

    expect(stepButton('profile')).toHaveAttribute('data-status', 'done')
    expect(stepButton('profile')).toHaveTextContent('выполнен')
    await user.click(stepButton('profile'))
    expect(
      await screen.findByText('Профиль запуска уже создан — шаг выполнен'),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'Создать профиль' }),
    ).toBeInTheDocument()
  })

  it('без профилей шаг пропускается кнопкой «Пропустить шаг»', async () => {
    const user = userEvent.setup()
    const base = await currentView()
    const view = withStepData(base, 'profile', { profiles: 0, images: 3 })
    vi.spyOn(api, 'getOnboarding').mockResolvedValue(view)
    vi.spyOn(api, 'setOnboardingStep').mockImplementation(
      async (stepId, status) => ({
        ...view,
        steps: view.steps.map((step) =>
          step.id === stepId ? { ...step, status } : step,
        ),
      }),
    )
    renderAt()
    await screen.findByRole('navigation', { name: 'Шаги мастера' })
    await user.click(stepButton('profile'))

    expect(
      await screen.findByRole('button', { name: 'Создать профиль' }),
    ).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Далее' })).toBeDisabled()
    await user.click(screen.getByRole('button', { name: 'Пропустить шаг' }))
    await waitFor(() =>
      expect(stepButton('profile')).toHaveAttribute('data-status', 'skipped'),
    )
    expect(stepButton('profile')).toHaveTextContent('пропущен')
  })

  it('без образов — «Открыть хранилища» ведёт в хранилища, подсказка называет оба пути', async () => {
    const user = userEvent.setup()
    const base = await currentView()
    vi.spyOn(api, 'getOnboarding').mockResolvedValue(
      allStepsDone(withStepData(base, 'profile', { profiles: 0, images: 0 })),
    )
    const router = renderAt()
    await screen.findByRole('navigation', { name: 'Шаги мастера' })
    await user.click(stepButton('profile'))

    // Текст стоит и в подсказке, и в выключенном списке образов
    expect(
      (
        await screen.findAllByText(
          'В библиотеке нет образов — создайте образ в разделе «Образы» или импортируйте выпуск из хранилища',
        )
      ).length,
    ).toBeGreaterThan(0)
    const stores = screen.getByRole('button', { name: 'Открыть хранилища' })
    expect(
      screen.getByRole('button', { name: 'Создать профиль' }),
    ).toBeDisabled()
    await user.click(stores)
    await waitFor(() =>
      expect(router.state.location.pathname).toBe('/distribution/stores'),
    )
  })
})

describe('автопереход по живым данным (T-3.12.42)', () => {
  it('открывает первый невыполненный шаг вместо сохранённого nextStep и отмечает пройденные выполненными', async () => {
    const base = await currentView()
    let view: OnboardingView = {
      ...allStepsDone(base, {
        login: 'pending',
        ssh: 'skipped',
        policy: 'pending',
        telemetry: 'pending',
        image: 'pending',
        key: 'pending',
        profile: 'skipped',
      }),
      nextStep: 'login',
      state: { ...base.state, started: true, completed: false },
    }
    const setStep = vi
      .spyOn(api, 'setOnboardingStep')
      .mockImplementation(async (stepId, status) => {
        view = {
          ...view,
          steps: view.steps.map((step) =>
            step.id === stepId ? { ...step, status } : step,
          ),
        }
        return view
      })
    vi.spyOn(api, 'getOnboarding').mockImplementation(async () => view)
    renderAt()

    const nav = await screen.findByRole('navigation', { name: 'Шаги мастера' })
    // Сохранённый nextStep — «Вход в Docker», но его условие уже выполнено:
    // мастер открывает первый невыполненный шаг — «Первый образ»
    await waitFor(() =>
      expect(stepButton('image')).toHaveAttribute('aria-current', 'step'),
    )
    expect(stepButton('login')).not.toHaveAttribute('aria-current', 'step')
    expect(stepButton('login')).toHaveTextContent('выполнен')
    expect(within(nav).getAllByRole('button')).toHaveLength(10)

    await waitFor(() => expect(setStep).toHaveBeenCalledTimes(3))
    expect(setStep.mock.calls).toEqual([
      ['login', 'done'],
      ['policy', 'done'],
      ['telemetry', 'done'],
    ])
    // Шаги со статусом skipped и done не трогаем
    expect(setStep).not.toHaveBeenCalledWith('ssh', 'done')
    expect(setStep).not.toHaveBeenCalledWith('profile', 'done')
  })

  it('обязательный шаг отмечен выполненным, но авторизации нет — мастер открывается на нём', async () => {
    const base = await currentView()
    vi.spyOn(api, 'getOnboarding').mockResolvedValue(
      allStepsDone(withStepData(base, 'login', 'not_authenticated')),
    )
    const setStep = vi.spyOn(api, 'setOnboardingStep')
    renderAt()
    await screen.findByRole('navigation', { name: 'Шаги мастера' })
    await waitFor(() =>
      expect(stepButton('login')).toHaveAttribute('aria-current', 'step'),
    )
    expect(stepButton('login')).toHaveAttribute('data-status', 'failed')
    expect(stepButton('login')).toHaveTextContent('не выполнен')
    expect(setStep).not.toHaveBeenCalled()
  })

  it('пользователь сам выбрал шаг до чтения данных — автоперехода нет', async () => {
    const user = userEvent.setup()
    const status = await api.systemStatus()
    let resolveStatus: ((value: SystemStatus) => void) | undefined
    vi.spyOn(api, 'systemStatus').mockImplementation(
      () =>
        new Promise<SystemStatus>((resolve) => {
          resolveStatus = resolve
        }),
    )
    const setStep = vi.spyOn(api, 'setOnboardingStep')
    renderAt()
    await screen.findByRole('navigation', { name: 'Шаги мастера' })

    await user.click(stepButton('policy'))
    expect(stepButton('policy')).toHaveAttribute('aria-current', 'step')
    expect(resolveStatus).toBeDefined()
    await act(async () => {
      resolveStatus?.(status)
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    expect(stepButton('policy')).toHaveAttribute('aria-current', 'step')
    expect(setStep).not.toHaveBeenCalled()
  })

  it('всё выполнено — текущий шаг не меняется и статусы не переписываются', async () => {
    const base = await currentView()
    const view: OnboardingView = {
      ...allStepsDone(
        withStepData(base, 'key', {
          providers: [
            { name: 'demo-cloud', title: 'Демо-облако', keyPresent: true },
          ],
          total: 1,
          withKey: 1,
        }),
      ),
      nextStep: 'policy',
    }
    vi.spyOn(api, 'getOnboarding').mockResolvedValue(view)
    vi.spyOn(api, 'listTars').mockResolvedValue([
      {
        name: 'dotnet10.tar',
        size: 1024,
        createdAt: '2026-12-20T10:00:00.000Z',
        sha256: null,
        passport: null,
        template: 'docker.io/library/dotnet10:1.0.0',
        image: 'dotnet10',
      },
    ])
    const statusSpy = vi.spyOn(api, 'systemStatus')
    const setStep = vi.spyOn(api, 'setOnboardingStep')
    renderAt()
    await screen.findByRole('navigation', { name: 'Шаги мастера' })
    await waitFor(() => expect(statusSpy).toHaveBeenCalled())
    await waitFor(() =>
      expect(stepButton('image')).toHaveAttribute('data-status', 'done'),
    )
    // Мастер открыт на сохранённом шаге — все условия выполнены
    expect(stepButton('policy')).toHaveAttribute('aria-current', 'step')
    expect(setStep).not.toHaveBeenCalled()
  })
})

describe('ошибки действий и запросов шагов (T-3.13.56)', () => {
  it('сбой действия мастера показывает карточку с кодом, подробностями и «Повторить»', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'getOnboarding').mockResolvedValue(
      allStepsDone(await currentView()),
    )
    vi.spyOn(api, 'setOnboardingStep').mockRejectedValueOnce(
      new TypeError('Network down'),
    )
    renderAt()
    await screen.findByRole('navigation', { name: 'Шаги мастера' })
    await user.click(stepButton('sbx'))
    await user.click(screen.getByRole('button', { name: 'Пропустить шаг' }))

    const alert = await screen.findByRole('alert')
    expect(
      within(alert).getByText('Не удалось выполнить действие мастера'),
    ).toBeInTheDocument()
    expect(
      within(alert).getByText(
        'Неизвестная ошибка — подробности в журнале операций',
      ),
    ).toBeInTheDocument()
    expect(
      within(alert).getByText('Код ошибки: api.unknown'),
    ).toBeInTheDocument()
    expect(
      within(alert).getByText('Технические подробности'),
    ).toBeInTheDocument()
    expect(within(alert).getByText('Network down')).toBeInTheDocument()

    await user.click(within(alert).getByRole('button', { name: 'Повторить' }))
    await waitFor(() =>
      expect(stepButton('install')).toHaveAttribute('aria-current', 'step'),
    )
    expect(
      screen.queryByText('Не удалось выполнить действие мастера'),
    ).not.toBeInTheDocument()
  })

  it('сбой создания библиотеки показывает карточку шага с переводом кода', async () => {
    const user = userEvent.setup()
    const base = await currentView()
    vi.spyOn(api, 'getOnboarding').mockResolvedValue(
      allStepsDone(
        withStepData(base, 'library', {
          connected: false,
          id: null,
          name: null,
        }),
      ),
    )
    vi.spyOn(api, 'createOnboardingLibrary').mockRejectedValueOnce(
      new ApiError(409, {
        code: 'library.already_exists',
        params: { path: 'C:/new/lib' },
        technical: 'C:/new/lib/library.yaml exists',
        details: [],
        hints: [],
        output: '',
      }),
    )
    renderAt()
    await screen.findByRole('navigation', { name: 'Шаги мастера' })
    await user.click(stepButton('library'))
    const inputs = await screen.findAllByLabelText('Папка')
    await user.type(inputs[0] as HTMLElement, 'C:/new/lib')
    await user.click(screen.getByRole('button', { name: 'Создать' }))

    const alert = await screen.findByRole('alert')
    expect(within(alert).getByText('Библиотека не создана')).toBeInTheDocument()
    expect(
      within(alert).getByText(
        'В папке C:/new/lib уже есть библиотека — подключите её вместо создания',
      ),
    ).toBeInTheDocument()
    expect(
      within(alert).getByText('Код ошибки: library.already_exists'),
    ).toBeInTheDocument()
    expect(
      within(alert).getByText('C:/new/lib/library.yaml exists'),
    ).toBeInTheDocument()
    expect(
      within(alert).getByRole('button', { name: 'Повторить' }),
    ).toBeEnabled()
  })

  it('сбой подачи политики показывает карточку с «Повторить»', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'systemStatus').mockResolvedValue(await nonDemoStatus())
    const base = await currentView()
    vi.spyOn(api, 'getOnboarding').mockResolvedValue(
      allStepsDone(withStepData(base, 'policy', 'balanced')),
    )
    vi.spyOn(api, 'applyOnboardingPolicy').mockRejectedValueOnce(
      new TypeError('Network down'),
    )
    renderAt()
    await screen.findByRole('navigation', { name: 'Шаги мастера' })
    await user.click(stepButton('policy'))
    await user.click(
      await screen.findByRole('button', {
        name: 'Запретить всё, что не разрешено явно',
      }),
    )
    const dialog = await screen.findByRole('dialog', {
      name: 'Запретить всё, что не разрешено явно?',
    })
    await user.click(
      within(dialog).getByRole('button', { name: 'Запретить всё' }),
    )

    const alert = await screen.findByRole('alert')
    expect(within(alert).getByText('Политика не применена')).toBeInTheDocument()
    expect(within(alert).getByText('Network down')).toBeInTheDocument()
    expect(
      within(alert).getByRole('button', { name: 'Повторить' }),
    ).toBeEnabled()
  })
})

describe('шаг хранилища в режиме сотрудника (FR-ONB-12)', () => {
  it('открывает форму подключения поверх мастера, после сохранения и проверки отмечает шаг и остаётся на нём', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'getSettings').mockResolvedValue({
      ...(await api.getSettings()),
      simpleInterface: true,
    })
    vi.spyOn(api, 'systemStatus').mockResolvedValue(await nonDemoStatus())
    const full = await unstartedView()
    let view = employeeView(full, {
      sbx: 'done',
      install: 'done',
      login: 'done',
      store: 'pending',
      key: 'done',
    })
    vi.spyOn(api, 'getOnboarding').mockImplementation(async () => view)
    const setStep = vi
      .spyOn(api, 'setOnboardingStep')
      .mockImplementation(async (stepId, status) => {
        view = {
          ...view,
          steps: view.steps.map((step) =>
            step.id === stepId
              ? {
                  ...step,
                  status,
                  ...(stepId === 'store' ? { data: { count: 1 } } : {}),
                }
              : step,
          ),
        }
        return view
      })
    let stores: StoreSummary[] = []
    vi.spyOn(api, 'listStores').mockImplementation(async () =>
      stores.map((store) => ({ ...store })),
    )
    vi.spyOn(api, 'listCertificates').mockResolvedValue([])
    const saveStore = vi
      .spyOn(api, 'saveStore')
      .mockImplementation(async (id, document) => {
        const doc = document as Record<string, unknown>
        stores = [
          {
            id,
            title: String(doc.title ?? ''),
            kind: 'oci',
            endpoint: String(doc.endpoint ?? ''),
            namespace: String(doc.namespace ?? ''),
            auth: { method: 'credentials', username: 'sbx-deploy' },
            baseHash: 'h1',
            pathPrefix: null,
            ca: null,
            file: null,
            publicationCount: 0,
            credentialPresent: true,
          },
        ]
        return {
          document: { schema: 1, ...doc },
          hash: 'h1',
          modifiedAt: '2027-01-01T10:00:00.000Z',
        }
      })
    vi.spyOn(api, 'checkStore').mockResolvedValue(
      succeededOperation('op-check', 'store.check', 'corp-nexus'),
    )
    renderAt()

    await screen.findByRole('navigation', { name: 'Шаги мастера' })
    await waitFor(() =>
      expect(stepButton('store')).toHaveAttribute('aria-current', 'step'),
    )
    expect(await screen.findByText('Хранилищ пока нет')).toBeInTheDocument()
    await user.click(
      await screen.findByRole('button', { name: 'Подключить хранилище' }),
    )
    const dialog = await screen.findByRole('dialog', {
      name: 'Новое хранилище',
    })
    await user.type(
      within(dialog).getByLabelText(/^Название/),
      'Корпоративный Nexus',
    )
    await user.type(
      within(dialog).getByLabelText(/^Адрес/),
      'nexus.corp.local:8443',
    )
    await user.type(within(dialog).getByLabelText(/^Логин/), 'sbx-deploy')
    await user.type(within(dialog).getByLabelText(/^Пароль/), 's3cr3t-MARKER')
    await user.click(within(dialog).getByRole('button', { name: 'Сохранить' }))

    await waitFor(() => expect(saveStore).toHaveBeenCalled())
    await waitFor(() =>
      expect(stepButton('store')).toHaveAttribute('data-status', 'done'),
    )
    expect(stepButton('store')).toHaveTextContent('выполнен')
    expect(stepButton('store')).toHaveAttribute('aria-current', 'step')
    expect(
      await screen.findByText('Хранилище «Корпоративный Nexus» подключено'),
    ).toBeInTheDocument()
    expect(screen.queryByRole('dialog')).toBeNull()
    await waitFor(() => expect(setStep).toHaveBeenCalledWith('store', 'done'))
    const next = screen.getByRole('button', { name: 'Далее' })
    expect(next).toBeEnabled()
    await user.click(next)
    expect(stepButton('key')).toHaveAttribute('aria-current', 'step')
  })

  it('после проверки соединения с профилем компании поверх мастера открывается предпросмотр', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'getSettings').mockResolvedValue({
      ...(await api.getSettings()),
      simpleInterface: true,
    })
    vi.spyOn(api, 'systemStatus').mockResolvedValue(await nonDemoStatus())
    const full = await unstartedView()
    let view = employeeView(full, {
      sbx: 'done',
      install: 'done',
      login: 'done',
      store: 'pending',
      key: 'done',
    })
    vi.spyOn(api, 'getOnboarding').mockImplementation(async () => view)
    vi.spyOn(api, 'setOnboardingStep').mockImplementation(
      async (stepId, status) => {
        view = {
          ...view,
          steps: view.steps.map((step) =>
            step.id === stepId
              ? {
                  ...step,
                  status,
                  ...(stepId === 'store' ? { data: { count: 1 } } : {}),
                }
              : step,
          ),
        }
        return view
      },
    )
    let stores: StoreSummary[] = []
    vi.spyOn(api, 'listStores').mockImplementation(async () =>
      stores.map((store) => ({ ...store })),
    )
    vi.spyOn(api, 'listCertificates').mockResolvedValue([])
    const saveStore = vi
      .spyOn(api, 'saveStore')
      .mockImplementation(async (id, document) => {
        const doc = document as Record<string, unknown>
        stores = [
          {
            id,
            title: String(doc.title ?? ''),
            kind: 'oci',
            endpoint: String(doc.endpoint ?? ''),
            namespace: String(doc.namespace ?? ''),
            auth: { method: 'credentials', username: 'sbx-deploy' },
            baseHash: 'h1',
            pathPrefix: null,
            ca: null,
            file: null,
            publicationCount: 0,
            credentialPresent: true,
          },
        ]
        return {
          document: { schema: 1, ...doc },
          hash: 'h1',
          modifiedAt: '2027-01-01T10:00:00.000Z',
        }
      })
    vi.spyOn(api, 'checkStore').mockResolvedValue(
      succeededOperation('op-check', 'store.check', 'corp-nexus'),
    )
    const profile = vi.spyOn(api, 'getCompanyProfile').mockResolvedValue({
      found: true,
      title: 'Профиль компании «Демо»',
      version: '2027.01',
      updatedAt: '2027-01-01T10:00:00Z',
      digest: 'sha256:demo',
    })
    vi.spyOn(api, 'getCompanyProfilePreview').mockResolvedValue({
      found: true,
      storeId: 'korporativnyy-nexus',
      title: 'Профиль компании «Демо»',
      version: '2027.01',
      updatedAt: '2027-01-01T10:00:00Z',
      digest: 'sha256:demo',
      changes: [
        {
          id: 'sbx.proxy',
          current: '',
          target: 'http://proxy.corp.example:8080',
          changed: true,
        },
      ],
      applied: false,
    })
    renderAt()

    await screen.findByRole('navigation', { name: 'Шаги мастера' })
    await waitFor(() =>
      expect(stepButton('store')).toHaveAttribute('aria-current', 'step'),
    )
    await user.click(
      await screen.findByRole('button', { name: 'Подключить хранилище' }),
    )
    const dialog = await screen.findByRole('dialog', {
      name: 'Новое хранилище',
    })
    await user.type(
      within(dialog).getByLabelText(/^Название/),
      'Корпоративный Nexus',
    )
    await user.type(
      within(dialog).getByLabelText(/^Адрес/),
      'nexus.corp.local:8443',
    )
    await user.type(within(dialog).getByLabelText(/^Логин/), 'sbx-deploy')
    await user.type(within(dialog).getByLabelText(/^Пароль/), 's3cr3t-MARKER')
    await user.click(within(dialog).getByRole('button', { name: 'Сохранить' }))

    // Предпросмотр открывается поверх мастера; шаг уже отмечен выполненным
    expect(
      await screen.findByRole('dialog', { name: 'Профиль компании' }),
    ).toBeInTheDocument()
    const savedId = saveStore.mock.calls[0]?.[0] ?? ''
    expect(savedId).not.toBe('')
    expect(profile).toHaveBeenCalledWith(savedId)
    await waitFor(() =>
      expect(stepButton('store')).toHaveAttribute('data-status', 'done'),
    )
    expect(await screen.findByText('Что изменится')).toBeInTheDocument()
    await user.click(
      within(
        screen.getByRole('dialog', { name: 'Профиль компании' }),
      ).getByRole('button', { name: 'Отмена' }),
    )
    expect(
      screen.queryByRole('dialog', { name: 'Профиль компании' }),
    ).not.toBeInTheDocument()
    expect(stepButton('store')).toHaveAttribute('aria-current', 'step')
  })

  it('уже подключённое хранилище показывает название, адрес и состояние, шаг можно пройти сразу', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'getSettings').mockResolvedValue({
      ...(await api.getSettings()),
      simpleInterface: true,
    })
    vi.spyOn(api, 'systemStatus').mockResolvedValue(await nonDemoStatus())
    const full = await unstartedView()
    const view = employeeView(
      full,
      {
        sbx: 'done',
        install: 'done',
        login: 'done',
        store: 'done',
        key: 'done',
      },
      {
        store: { count: 1 },
        key: { providers: [], total: 0, withKey: 0 },
      },
    )
    vi.spyOn(api, 'getOnboarding').mockResolvedValue(view)
    vi.spyOn(api, 'listStores').mockResolvedValue([
      {
        id: 'corp-nexus',
        title: 'Корпоративный Nexus',
        kind: 'oci',
        endpoint: 'nexus.corp.local:8443',
        namespace: 'sbx',
        auth: { method: 'credentials', username: 'sbx-deploy' },
        baseHash: 'h1',
        pathPrefix: null,
        ca: null,
        file: null,
        publicationCount: 1,
        credentialPresent: true,
      },
    ])
    renderAt()
    await screen.findByRole('navigation', { name: 'Шаги мастера' })
    await user.click(stepButton('store'))
    const list = await screen.findByTestId('store-step-stores')
    expect(within(list).getByText('Корпоративный Nexus')).toBeInTheDocument()
    expect(within(list).getByText('nexus.corp.local:8443')).toBeInTheDocument()
    expect(within(list).getByText('Учётные данные заданы')).toBeInTheDocument()
    expect(
      await screen.findByText(
        'Хранилище подключено — можно перейти к следующему шагу',
      ),
    ).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Далее' })).toBeEnabled()
  })
})

describe('шаг ключа модели в режиме сотрудника (FR-ONB-12)', () => {
  it('«Добавить ключ» открывает ввод поверх мастера и возвращает к шагу', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'getSettings').mockResolvedValue({
      ...(await api.getSettings()),
      simpleInterface: true,
    })
    vi.spyOn(api, 'systemStatus').mockResolvedValue(await nonDemoStatus())
    const full = await unstartedView()
    let view = employeeView(
      full,
      {
        sbx: 'done',
        install: 'done',
        login: 'done',
        store: 'done',
        key: 'pending',
      },
      {
        store: { count: 1 },
        key: {
          providers: [
            { name: 'demo-cloud', title: 'Демо-облако', keyPresent: false },
          ],
          total: 1,
          withKey: 0,
        },
      },
    )
    vi.spyOn(api, 'getOnboarding').mockImplementation(async () => view)
    const setStep = vi
      .spyOn(api, 'setOnboardingStep')
      .mockImplementation(async (stepId, status) => {
        view = {
          ...view,
          steps: view.steps.map((step) =>
            step.id === stepId ? { ...step, status } : step,
          ),
        }
        return view
      })
    vi.spyOn(api, 'refreshHealth').mockResolvedValue(await api.getHealth())
    const operation = succeededOperation(
      'op-secret',
      'secret.set',
      'DEMO_CLOUD_API_KEY',
    )
    const setSecret = vi.spyOn(api, 'setSecret').mockResolvedValue(operation)
    vi.spyOn(api, 'getOperation').mockResolvedValue(operation)
    renderAt()
    await screen.findByRole('navigation', { name: 'Шаги мастера' })
    await user.click(stepButton('key'))
    await user.click(
      await screen.findByRole('button', { name: 'Добавить ключ' }),
    )
    const dialog = await screen.findByRole('dialog', { name: 'Ключ модели' })
    await waitFor(() =>
      expect(within(dialog).getByLabelText('Переменная ключа')).toHaveValue(
        'DEMO_CLOUD_API_KEY',
      ),
    )
    expect(within(dialog).getByLabelText('Провайдер')).toHaveDisplayValue(
      'Демо-облако (demo-cloud)',
    )
    expect(within(dialog).getByLabelText('Домен API')).toHaveValue(
      'api.demo-cloud.test',
    )
    await user.type(within(dialog).getByLabelText('Значение ключа'), 'sk-test')
    await user.click(
      within(dialog).getByRole('button', { name: 'Сохранить ключ' }),
    )

    await waitFor(() =>
      expect(setSecret).toHaveBeenCalledWith(
        {
          hosts: ['api.demo-cloud.test'],
          env: 'DEMO_CLOUD_API_KEY',
          source: 'value',
        },
        'sk-test',
      ),
    )
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await waitFor(() => expect(setStep).toHaveBeenCalledWith('key', 'done'))
    expect(stepButton('key')).toHaveAttribute('aria-current', 'step')
  })
})
