// Тесты экрана «Сеть» (SC-12/SC-13, T-2.6.7, T-3.12.29): вкладки «Группы»,
// «Доступ» и «Журнал» в адресе, состав разделов, показ режима глобальной
// политики из GET /api/v1/network/policy; правила песочницы — только в её
// карточке.

import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { RouterProvider, createMemoryHistory } from '@tanstack/react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import '@/app/i18n-namespaces'
import { i18n } from '@/app/i18n'
import { createAppRouter } from '@/app/router'
import { ApiError, api } from '@/shared/api'
import type { SystemStatus } from '@/shared/api/contracts'
import type {
  EnvironmentHealth,
  HealthCheck,
} from '@/shared/api/domains/diagnostics'
import { resetMockSettings } from '@/shared/api/mock/mock-api'
import {
  __resetDraftStorageForTests,
  hasDraft,
  writeDraft,
} from '@/shared/lib/draft-store'

function renderNetwork(path = '/network') {
  const history = createMemoryHistory({ initialEntries: [path] })
  const router = createAppRouter(history)
  render(<RouterProvider router={router} />)
  return router
}

function mockEmptyPage() {
  vi.spyOn(api, 'listNetworkGroups').mockResolvedValue([])
  vi.spyOn(api, 'listImages').mockResolvedValue([])
  vi.spyOn(api, 'listSandboxes').mockResolvedValue([])
  vi.spyOn(api, 'getNetworkLog').mockResolvedValue({
    allowed: [],
    blocked: [],
    hiddenCount: 0,
  })
}

function systemStatus(overrides: Partial<SystemStatus> = {}): SystemStatus {
  return {
    version: '0.1.0',
    demo: false,
    pid: 1,
    port: 52341,
    startedAt: '2026-12-16T10:00:00.000Z',
    sbx: {
      clientVersion: 'v0.56.0',
      serverVersion: 'v0.56.0',
      daemonState: 'running',
    },
    warning: null,
    devOrigin: null,
    ...overrides,
  }
}

function healthCheck(id: string, status: HealthCheck['status']): HealthCheck {
  return {
    id,
    status,
    detail: { code: 'health.check.unknown', params: {} },
    problem: null,
    action: null,
    diagnoseId: null,
  }
}

function health(
  daemon: HealthCheck['status'],
  auth: HealthCheck['status'],
): EnvironmentHealth {
  const checks = [healthCheck('daemon', daemon), healthCheck('auth', auth)]
  const count = (status: HealthCheck['status']) =>
    checks.filter((item) => item.status === status).length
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
    checks,
    summary: {
      ok: count('ok'),
      warn: count('warn'),
      fail: count('fail'),
      unknown: count('unknown'),
      skipped: count('skipped'),
    },
  }
}

beforeEach(() => {
  resetMockSettings()
})

afterEach(async () => {
  vi.restoreAllMocks()
  await i18n.changeLanguage('ru')
})

describe('NetworkPage — глобальная политика (T-2.6.7)', () => {
  it('показывает разделы и режим запрета по умолчанию', async () => {
    mockEmptyPage()
    vi.spyOn(api, 'getGlobalPolicy').mockResolvedValue({
      mode: 'deny-all',
      source: 'diagnose',
    })
    renderNetwork()

    expect(
      await screen.findByRole('heading', { name: 'Сеть', level: 1 }),
    ).toBeInTheDocument()
    expect(
      await screen.findByRole('heading', { name: 'Сетевые группы' }),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('heading', { name: 'Профили управления' }),
    ).toBeInTheDocument()
    expect(
      screen.queryByRole('heading', { name: 'Правила песочницы' }),
    ).not.toBeInTheDocument()
    expect(await screen.findByText('запрет по умолчанию')).toBeInTheDocument()
    expect(screen.getByText('Глобальная политика:')).toBeInTheDocument()
  })

  it.each([
    ['allow-all', 'разрешено всё'],
    ['balanced', 'сбалансированная'],
    ['not_initialized', 'не инициализирована'],
    ['custom-mode', 'не определён'],
  ])('режим %s отображается как «%s»', async (mode, label) => {
    mockEmptyPage()
    vi.spyOn(api, 'getGlobalPolicy').mockResolvedValue({
      mode,
      source: 'diagnose',
    })
    renderNetwork()
    expect(await screen.findByText(label)).toBeInTheDocument()
  })

  it('при недоступном ответе — карточка ошибки с кодом, повтором и журналом', async () => {
    const user = userEvent.setup()
    mockEmptyPage()
    const policy = vi.spyOn(api, 'getGlobalPolicy').mockRejectedValue(
      new ApiError(503, {
        code: 'diagnose.unavailable',
        params: {},
        technical: 'health service is not available',
        details: [],
        hints: [],
        output: '',
      }),
    )
    renderNetwork()
    const alert = await screen.findByRole(
      'alert',
      {},
      // Запрос повторяется с паузой (retry: 1 в провайдерах приложения)
      { timeout: 4_000 },
    )
    expect(
      within(alert).getByText('Режим глобальной политики не определён'),
    ).toBeInTheDocument()
    expect(
      within(alert).getByText('Код ошибки: diagnose.unavailable'),
    ).toBeInTheDocument()
    expect(
      within(alert).getByText('Отчёт diagnose недоступен: sbx не найден'),
    ).toBeInTheDocument()
    expect(
      within(alert).getByText('health service is not available'),
    ).toBeInTheDocument()
    expect(
      within(alert).getByRole('link', { name: 'Открыть журнал операций' }),
    ).toHaveAttribute('href', '/operations')

    policy.mockResolvedValue({ mode: 'deny-all', source: 'diagnose' })
    await user.click(within(alert).getByRole('button', { name: 'Повторить' }))
    expect(await screen.findByText('запрет по умолчанию')).toBeInTheDocument()
  })
})

describe('NetworkPage — вкладки (T-3.12.29)', () => {
  it('по умолчанию открыта вкладка «Группы»: сетевые группы и профили, адрес /network', async () => {
    mockEmptyPage()
    const router = renderNetwork()

    expect(
      await screen.findByRole('heading', { name: 'Сетевые группы' }),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('heading', { name: 'Профили управления' }),
    ).toBeInTheDocument()
    expect(
      screen.queryByRole('heading', { name: 'Входящие разрешения' }),
    ).not.toBeInTheDocument()
    expect(
      screen.queryByRole('heading', { name: 'Проверка доступа («что если»)' }),
    ).not.toBeInTheDocument()
    expect(
      screen.queryByRole('heading', { name: 'Журнал отсечённых' }),
    ).not.toBeInTheDocument()
    expect(router.state.location.pathname).toBe('/network')
    expect(router.state.location.search).toEqual({})
  })

  it('на вкладке «Доступ» — заголовки «Входящие разрешения» и «Проверка доступа («что если»)»', async () => {
    const user = userEvent.setup()
    mockEmptyPage()
    const router = renderNetwork()

    await user.click(await screen.findByRole('tab', { name: 'Доступ' }))

    expect(
      await screen.findByRole('heading', { name: 'Входящие разрешения' }),
    ).toBeInTheDocument()
    expect(
      screen.getAllByRole('heading', {
        name: 'Проверка доступа («что если»)',
      }),
    ).toHaveLength(1)
    expect(
      screen.queryByRole('heading', { name: 'Сетевые группы' }),
    ).not.toBeInTheDocument()
    expect(
      screen.queryByRole('heading', { name: 'Журнал отсечённых' }),
    ).not.toBeInTheDocument()
    await vi.waitFor(() => {
      expect(router.state.location.pathname).toBe('/network')
      expect(router.state.location.search).toEqual({ tab: 'access' })
    })
  })

  it('вкладка «Журнал» показывает журнал отсечённых и отражается в адресе', async () => {
    const user = userEvent.setup()
    mockEmptyPage()
    const router = renderNetwork()

    await user.click(await screen.findByRole('tab', { name: 'Журнал' }))

    expect(
      await screen.findByRole('heading', { name: 'Журнал отсечённых' }),
    ).toBeInTheDocument()
    expect(
      screen.queryByRole('heading', { name: 'Сетевые группы' }),
    ).not.toBeInTheDocument()
    await vi.waitFor(() => {
      expect(router.state.location.pathname).toBe('/network')
      expect(router.state.location.search).toEqual({ tab: 'log' })
    })
  })

  it('ошибка входящих разрешений не скрывает остальные разделы вкладки «Доступ»', async () => {
    mockEmptyPage()
    vi.spyOn(api, 'getGlobalPolicy').mockResolvedValue({
      mode: 'deny-all',
      source: 'diagnose',
    })
    vi.spyOn(api, 'listApprovals').mockRejectedValue(
      new ApiError(503, {
        code: 'network.approval_unavailable',
        params: { exitCode: 1 },
        technical: 'policy approval ls failed',
        details: [],
        hints: [],
        output: '',
      }),
    )
    renderNetwork('/network?tab=access')

    expect(
      await screen.findByRole('alert', {}, { timeout: 4_000 }),
    ).toHaveTextContent('Список запросов не получен')
    expect(
      screen.getByRole('heading', { name: 'Проверка доступа («что если»)' }),
    ).toBeInTheDocument()
    expect(screen.getByLabelText('Адрес')).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'Проверить' }),
    ).toBeInTheDocument()
  })

  it('подзаголовок экрана напечатан один раз', async () => {
    mockEmptyPage()
    renderNetwork()

    expect(
      await screen.findAllByText(
        'Группы хостов для образов и провайдеров: файлы groups/<имя>.yaml. Проверка записи — при вводе, полная — при сохранении.',
      ),
    ).toHaveLength(1)
  })

  it('блока «Правила песочницы» на «Сети» нет', async () => {
    const user = userEvent.setup()
    mockEmptyPage()
    renderNetwork()

    await screen.findByRole('heading', { name: 'Сетевые группы' })
    expect(
      screen.queryByRole('heading', { name: 'Правила песочницы' }),
    ).not.toBeInTheDocument()
    expect(
      screen.queryByRole('region', { name: 'Правила песочницы' }),
    ).not.toBeInTheDocument()

    await user.click(screen.getByRole('tab', { name: 'Доступ' }))
    await screen.findByRole('heading', { name: 'Входящие разрешения' })
    expect(
      screen.queryByRole('heading', { name: 'Правила песочницы' }),
    ).not.toBeInTheDocument()
    expect(
      screen.queryByRole('region', { name: 'Правила песочницы' }),
    ).not.toBeInTheDocument()

    await user.click(screen.getByRole('tab', { name: 'Журнал' }))
    await screen.findByRole('heading', { name: 'Журнал отсечённых' })
    expect(
      screen.queryByRole('heading', { name: 'Правила песочницы' }),
    ).not.toBeInTheDocument()
    expect(
      screen.queryByRole('region', { name: 'Правила песочницы' }),
    ).not.toBeInTheDocument()
  })

  it('прямой адрес /network?tab=log открывает «Журнал»', async () => {
    mockEmptyPage()
    const router = renderNetwork('/network?tab=log')

    expect(
      await screen.findByRole('heading', { name: 'Журнал отсечённых' }),
    ).toBeInTheDocument()
    expect(
      screen.queryByRole('heading', { name: 'Сетевые группы' }),
    ).not.toBeInTheDocument()
    expect(router.state.location.search).toEqual({ tab: 'log' })
  })

  it('недопустимое значение вкладки в адресе открывает «Группы»', async () => {
    mockEmptyPage()
    renderNetwork('/network?tab=unknown')

    expect(
      await screen.findByRole('heading', { name: 'Сетевые группы' }),
    ).toBeInTheDocument()
    expect(
      screen.queryByRole('heading', { name: 'Журнал отсечённых' }),
    ).not.toBeInTheDocument()
  })

  it('глобальная политика видна на каждой вкладке', async () => {
    const user = userEvent.setup()
    mockEmptyPage()
    vi.spyOn(api, 'getGlobalPolicy').mockResolvedValue({
      mode: 'deny-all',
      source: 'diagnose',
    })
    renderNetwork()

    expect(await screen.findByText('запрет по умолчанию')).toBeInTheDocument()
    await user.click(await screen.findByRole('tab', { name: 'Доступ' }))
    await screen.findByRole('heading', { name: 'Входящие разрешения' })
    expect(screen.getByText('Глобальная политика:')).toBeInTheDocument()
    expect(screen.getByText('запрет по умолчанию')).toBeInTheDocument()
    await user.click(screen.getByRole('tab', { name: 'Журнал' }))
    await screen.findByRole('heading', { name: 'Журнал отсечённых' })
    expect(screen.getByText('Глобальная политика:')).toBeInTheDocument()
    expect(screen.getByText('запрет по умолчанию')).toBeInTheDocument()
  })
})

describe('NetworkPage — режим сотрудника (FR-APP-11)', () => {
  it('вкладки «Доступ» (по умолчанию) и «Журнал»; вкладки «Группы» нет', async () => {
    mockEmptyPage()
    vi.spyOn(api, 'getSettings').mockResolvedValue({
      ...(await api.getSettings()),
      simpleInterface: true,
    })
    const router = renderNetwork('/network')

    expect(
      await screen.findByRole('heading', { name: 'Входящие разрешения' }),
    ).toBeInTheDocument()
    expect(
      screen.getAllByRole('tab').map((tab) => tab.textContent?.trim()),
    ).toEqual(['Доступ', 'Журнал'])
    expect(screen.queryByRole('tab', { name: 'Группы' })).toBeNull()
    expect(
      screen.queryByRole('heading', { name: 'Сетевые группы' }),
    ).not.toBeInTheDocument()
    expect(router.state.location.search).toEqual({})
  })

  it('адрес ?tab=groups в режиме сотрудника открывает «Доступ»', async () => {
    mockEmptyPage()
    vi.spyOn(api, 'getSettings').mockResolvedValue({
      ...(await api.getSettings()),
      simpleInterface: true,
    })
    renderNetwork('/network?tab=groups')

    expect(
      await screen.findByRole('heading', { name: 'Входящие разрешения' }),
    ).toBeInTheDocument()
    expect(
      screen.queryByRole('heading', { name: 'Сетевые группы' }),
    ).not.toBeInTheDocument()
  })
})

describe('NetworkPage — ограниченный режим (T-2.1.15)', () => {
  it.each([
    [
      'no_sbx',
      'sbx не найден на этой машине',
      'Открыть мастер первого запуска',
      '/onboarding',
    ],
    ['daemon_down', 'Демон sbx не отвечает', 'Перепроверить', null],
    ['no_auth', 'Нет входа в Docker', 'Войти', '/login'],
  ] as const)(
    'состояние %s: вкладок нет, только «Сетевые группы», объяснение и действие',
    async (kind, title, action, target) => {
      const user = userEvent.setup()
      mockEmptyPage()
      if (kind === 'no_sbx') {
        vi.spyOn(api, 'systemStatus').mockResolvedValue(
          systemStatus({
            sbx: null,
            warning: { code: 'sbx.not_found', params: {} },
          }),
        )
        vi.spyOn(api, 'getHealth').mockResolvedValue(health('ok', 'ok'))
      } else {
        vi.spyOn(api, 'systemStatus').mockResolvedValue(systemStatus())
        vi.spyOn(api, 'getHealth').mockResolvedValue(
          health(
            kind === 'daemon_down' ? 'fail' : 'ok',
            kind === 'no_auth' ? 'fail' : 'ok',
          ),
        )
      }
      const router = renderNetwork()

      expect(
        await screen.findByRole('heading', { name: 'Сеть', level: 1 }),
      ).toBeInTheDocument()
      expect(
        await screen.findByText(title, {}, { timeout: 3000 }),
      ).toBeInTheDocument()

      // Вкладок нет: доступны только сетевые группы из библиотеки
      expect(screen.queryByRole('tablist')).not.toBeInTheDocument()
      expect(screen.queryByRole('tab')).not.toBeInTheDocument()
      expect(
        screen.getByRole('heading', { name: 'Сетевые группы' }),
      ).toBeInTheDocument()
      expect(
        screen.queryByRole('heading', { name: 'Профили управления' }),
      ).not.toBeInTheDocument()
      expect(
        screen.queryByRole('heading', { name: 'Входящие разрешения' }),
      ).not.toBeInTheDocument()
      expect(
        screen.queryByRole('heading', { name: 'Журнал отсечённых' }),
      ).not.toBeInTheDocument()
      expect(
        await screen.findByText('Сетевых групп ещё нет'),
      ).toBeInTheDocument()

      const button = screen.getByRole('button', { name: action })
      if (kind === 'daemon_down') {
        expect(
          screen.getByRole('link', { name: 'Открыть Доктора' }),
        ).toHaveAttribute('href', '/diagnostics')
      }
      expect(
        screen.queryByText('Режим глобальной политики не определён'),
      ).not.toBeInTheDocument()
      await user.click(button)
      if (target !== null) {
        await vi.waitFor(() => {
          expect(router.state.location.pathname).toBe(target)
        })
      }
    },
  )
})

describe('NetworkPage — баннер незаконченной правки группы (T-3.12.18)', () => {
  // Текущая библиотека заглушки (см. seedSettings в mock-api)
  const SCOPE = 'lib-1a2b3c4d'
  const DRAFT_TITLE = 'Есть незаконченная правка сетевой группы'

  beforeEach(() => {
    __resetDraftStorageForTests()
    window.sessionStorage.clear()
  })

  afterEach(() => {
    __resetDraftStorageForTests()
    window.sessionStorage.clear()
  })

  it('без черновика баннера нет', async () => {
    mockEmptyPage()
    renderNetwork()

    expect(
      await screen.findByRole('heading', { name: 'Сетевые группы' }),
    ).toBeInTheDocument()
    expect(await screen.findByText('Сетевых групп ещё нет')).toBeInTheDocument()
    expect(screen.queryByText(DRAFT_TITLE)).not.toBeInTheDocument()
  })

  it('с черновиком показывает баннер, «Продолжить» открывает редактор с правкой', async () => {
    const user = userEvent.setup()
    mockEmptyPage()
    writeDraft(SCOPE, 'network-group:opencode', { title: 'Черновая группа' })
    renderNetwork()

    expect(await screen.findByText(DRAFT_TITLE)).toBeInTheDocument()
    expect(
      screen.getByText('Введённое сохранено до конца сеанса вкладки.'),
    ).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Продолжить' }))

    expect(await screen.findByText('groups/opencode.yaml')).toBeInTheDocument()
    expect(await screen.findByLabelText(/Название/)).toHaveValue(
      'Черновая группа',
    )
  })

  it('«Продолжить» для черновика новой группы открывает создание группы', async () => {
    const user = userEvent.setup()
    mockEmptyPage()
    writeDraft(SCOPE, 'network-group:new', { title: 'Новая черновая' })
    renderNetwork()

    expect(await screen.findByText(DRAFT_TITLE)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Продолжить' }))
    expect(
      await screen.findByRole('dialog', { name: 'Новая сетевая группа' }),
    ).toBeInTheDocument()
  })

  it('«Отбросить» удаляет все черновики группы, чужие черновики остаются', async () => {
    const user = userEvent.setup()
    mockEmptyPage()
    writeDraft(SCOPE, 'network-group:opencode', { title: 'Черновик 1' })
    writeDraft(SCOPE, 'network-group:nuget', { title: 'Черновик 2' })
    writeDraft(SCOPE, 'image-new:new', { title: 'Правка образа' })
    renderNetwork()

    expect(await screen.findByText(DRAFT_TITLE)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Отбросить' }))
    await waitFor(() =>
      expect(screen.queryByText(DRAFT_TITLE)).not.toBeInTheDocument(),
    )
    expect(hasDraft(SCOPE, 'network-group:opencode')).toBe(false)
    expect(hasDraft(SCOPE, 'network-group:nuget')).toBe(false)
    expect(hasDraft(SCOPE, 'image-new:new')).toBe(true)
  })

  it('показывает предупреждение о нечитаемых файлах библиотеки со ссылкой на «Библиотеку»', async () => {
    mockEmptyPage()
    const base = await api.currentLibrary()
    vi.spyOn(api, 'currentLibrary').mockResolvedValue({
      ...base,
      brokenCount: 1,
    })
    renderNetwork()

    expect(
      await screen.findByText('1 файл библиотеки не читается'),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('link', { name: 'Открыть «Библиотеку»' }),
    ).toHaveAttribute('href', '/library')
  })
})
