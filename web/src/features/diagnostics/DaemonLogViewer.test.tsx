// Тесты экрана журнала демона (SC-19, T-2.1.12, FR-DIA-03): хвост и счётчики,
// фильтр по тексту с подсветкой, фильтр по песочнице из живого формата,
// пустое состояние после фильтра сбросом, пауза с буфером, ошибка с повтором,
// состояние без sbx и виртуализация 100 тысяч строк.

import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { RouterProvider, createMemoryHistory } from '@tanstack/react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import '@/app/i18n-namespaces'
import { i18n } from '@/app/i18n'
import { createAppRouter } from '@/app/router'
import { navLeaves, sectionTrail } from '@/features/shell/nav'
import { ApiError, DaemonLogEventBus, api } from '@/shared/api'
import type { EventBridge } from '@/shared/api'
import { BridgeContext } from '@/shared/api/bridge-context'
import type {
  DaemonLogLine,
  DaemonLogTail,
  SystemStatus,
} from '@/shared/api/contracts'
import type {
  EnvironmentHealth,
  HealthCheck,
} from '@/shared/api/domains/diagnostics'
import { resetMockSettings } from '@/shared/api/mock/mock-api'

import { DaemonLogViewer } from './DaemonLogViewer'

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

function tail(lines: DaemonLogLine[]): DaemonLogTail {
  return { lines, firstLine: lines[0]?.n ?? 1, truncated: false }
}

function renderViewer(height = 240) {
  const daemonLogBus = new DaemonLogEventBus()
  const bridge = { daemonLogBus } as unknown as EventBridge
  const view = render(
    <BridgeContext.Provider value={bridge}>
      <DaemonLogViewer height={height} />
    </BridgeContext.Provider>,
  )
  return { ...view, daemonLogBus }
}

// jsdom не делает раскладку: размеры области прокрутки нужны виртуализатору
function giveScrollAreaSize(clientHeight = 240) {
  const scrollArea = document.querySelector('.sbx-log-scroll')
  if (scrollArea) {
    Object.defineProperty(scrollArea, 'clientWidth', {
      value: 800,
      configurable: true,
    })
    Object.defineProperty(scrollArea, 'clientHeight', {
      value: clientHeight,
      configurable: true,
    })
  }
}

function setScrollHeight(scrollArea: Element, height: number) {
  Object.defineProperty(scrollArea, 'scrollHeight', {
    value: height,
    configurable: true,
  })
}

const LINES: DaemonLogLine[] = [
  { n: 1, text: '{"runtime":"alpha","msg":"started"}' },
  { n: 2, text: '{"runtime":"beta","msg":"started"}' },
  {
    n: 3,
    text: '{"uri":"/sandbox/alpha/start","msg":"Http Request"}',
  },
  { n: 4, text: '{"runtime":"beta","msg":"finished"}' },
  { n: 5, text: '{"runtime":"alpha-2","msg":"other"}' },
]

function renderRouter(path = '/diagnostics/logs') {
  const history = createMemoryHistory({ initialEntries: [path] })
  const router = createAppRouter(history)
  const view = render(<RouterProvider router={router} />)
  return { ...view, router }
}

afterEach(async () => {
  await i18n.changeLanguage('ru')
  resetMockSettings()
  vi.restoreAllMocks()
  delete document.documentElement.dataset.theme
  delete document.documentElement.dataset.accent
})

describe('DaemonLogViewer (SC-19, T-2.1.12)', () => {
  it('показывает хвост, счётчик и выделяет найденную подстроку без учёта регистра', async () => {
    vi.spyOn(api, 'getDaemonLogTail').mockResolvedValue(tail(LINES))
    const { container } = renderViewer()

    expect(await screen.findByText('Показано 5 из 5')).toBeInTheDocument()
    giveScrollAreaSize()
    await waitFor(() => {
      expect(container.querySelectorAll('[data-log-row]').length).toBe(5)
    })

    const input = screen.getByRole('searchbox', {
      name: 'Фильтр строк журнала демона по тексту',
    })
    fireEvent.change(input, { target: { value: 'http request' } })

    expect(await screen.findByText('Показано 1 из 5')).toBeInTheDocument()
    await waitFor(() => {
      const rows = container.querySelectorAll('[data-log-row]')
      expect(rows.length).toBe(1)
      expect(rows[0]?.textContent).toContain('Http Request')
    })
    const marks = container.querySelectorAll('mark')
    expect(marks).toHaveLength(1)
    expect(marks[0]?.textContent).toBe('Http Request')
  })

  it('фильтр по песочнице берёт имена из строк и сужает список', async () => {
    vi.spyOn(api, 'getDaemonLogTail').mockResolvedValue(tail(LINES))
    const { container } = renderViewer()
    expect(await screen.findByText('Показано 5 из 5')).toBeInTheDocument()
    giveScrollAreaSize()
    await waitFor(() =>
      expect(container.querySelectorAll('[data-log-row]').length).toBe(5),
    )

    const select = screen.getByRole('combobox', {
      name: 'Фильтр журнала по песочнице',
    })
    const options = within(select)
      .getAllByRole('option')
      .map((option) => option.textContent)
    expect(options).toEqual(['Все', 'alpha', 'alpha-2', 'beta'])

    fireEvent.change(select, { target: { value: 'beta' } })
    expect(await screen.findByText('Показано 2 из 5')).toBeInTheDocument()
    await waitFor(() => {
      const rows = Array.from(container.querySelectorAll('[data-log-row]'))
      expect(rows).toHaveLength(2)
      expect(rows.every((row) => row.textContent?.includes('beta'))).toBe(true)
    })
  })

  it('пусто после фильтра: «Строк по фильтру нет» и кнопка сброса', async () => {
    vi.spyOn(api, 'getDaemonLogTail').mockResolvedValue(tail(LINES))
    const { container } = renderViewer()
    expect(await screen.findByText('Показано 5 из 5')).toBeInTheDocument()
    giveScrollAreaSize()
    await waitFor(() =>
      expect(container.querySelectorAll('[data-log-row]').length).toBe(5),
    )

    const input = screen.getByRole('searchbox', {
      name: 'Фильтр строк журнала демона по тексту',
    })
    fireEvent.change(input, { target: { value: 'no-such-line' } })
    expect(await screen.findByText('Строк по фильтру нет')).toBeInTheDocument()

    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'Сбросить фильтр' }))
    expect(input).toHaveValue('')
    expect(await screen.findByText('Показано 5 из 5')).toBeInTheDocument()
  })

  it('новые строки добавляют имя песочницы в фильтр без пересчёта старых', async () => {
    vi.spyOn(api, 'getDaemonLogTail').mockResolvedValue(tail(LINES))
    const { daemonLogBus } = renderViewer()
    expect(await screen.findByText('Показано 5 из 5')).toBeInTheDocument()
    const select = screen.getByRole('combobox', {
      name: 'Фильтр журнала по песочнице',
    })

    act(() => {
      daemonLogBus.publish({
        lines: [{ n: 6, text: '{"runtime":"gamma","msg":"started"}' }],
      })
    })
    expect(await screen.findByText('Показано 6 из 6')).toBeInTheDocument()
    expect(
      within(select).getByRole('option', { name: 'gamma' }),
    ).toBeInTheDocument()
    expect(
      within(select)
        .getAllByRole('option')
        .map((option) => option.textContent),
    ).toEqual(['Все', 'alpha', 'alpha-2', 'beta', 'gamma'])
  })

  it('пауза переключается, новые строки копятся в буфере со счётчиком', async () => {
    vi.spyOn(api, 'getDaemonLogTail').mockResolvedValue(tail(LINES.slice(0, 2)))
    const { daemonLogBus } = renderViewer()
    expect(await screen.findByText('Показано 2 из 2')).toBeInTheDocument()
    giveScrollAreaSize()

    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'Пауза' }))
    const resume = screen.getByRole('button', { name: 'Продолжить' })
    expect(resume).toHaveAttribute('aria-pressed', 'true')

    act(() => {
      daemonLogBus.publish({
        lines: [
          { n: 3, text: 'delayed one' },
          { n: 4, text: 'delayed two' },
        ],
      })
    })
    expect(await screen.findByText('Новых строк: 2')).toBeInTheDocument()
    expect(screen.getByText('Показано 2 из 2')).toBeInTheDocument()

    await user.click(resume)
    expect(await screen.findByText('Показано 4 из 4')).toBeInTheDocument()
    expect(screen.queryByText('Новых строк: 2')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Пауза' })).toBeInTheDocument()
  })

  it('автопрокрутка не перетягивает вверх: кнопка «К новым строкам» и возврат к низу', async () => {
    const many: DaemonLogLine[] = Array.from({ length: 100 }, (_, index) => ({
      n: index + 1,
      text: `line ${index + 1}`,
    }))
    const user = userEvent.setup()
    vi.spyOn(api, 'getDaemonLogTail').mockResolvedValue(tail(many))
    const { daemonLogBus } = renderViewer()
    expect(await screen.findByText('Показано 100 из 100')).toBeInTheDocument()
    const scrollArea = document.querySelector('.sbx-log-scroll') as HTMLElement
    giveScrollAreaSize(240)
    setScrollHeight(scrollArea, 2200)

    // У низа журнала: новые строки прижаты ко дну
    scrollArea.scrollTop = 2200
    fireEvent.scroll(scrollArea)
    setScrollHeight(scrollArea, 2300)
    act(() => {
      daemonLogBus.publish({ lines: [{ n: 101, text: 'line 101' }] })
    })
    expect(await screen.findByText('Показано 101 из 101')).toBeInTheDocument()
    await waitFor(() => expect(scrollArea.scrollTop).toBe(2300))
    expect(screen.queryByRole('button', { name: 'К новым строкам' })).toBeNull()

    // Прокрутка вверх выключает автопрокрутку и показывает кнопку
    scrollArea.scrollTop = 0
    fireEvent.scroll(scrollArea)
    expect(
      await screen.findByRole('button', { name: 'К новым строкам' }),
    ).toBeInTheDocument()
    setScrollHeight(scrollArea, 2400)
    act(() => {
      daemonLogBus.publish({ lines: [{ n: 102, text: 'line 102' }] })
    })
    expect(await screen.findByText('Показано 102 из 102')).toBeInTheDocument()
    expect(scrollArea.scrollTop).toBe(0)

    // Кнопка возвращает к низу и снова включает автопрокрутку
    await user.click(screen.getByRole('button', { name: 'К новым строкам' }))
    expect(scrollArea.scrollTop).toBe(2400)
    expect(screen.queryByRole('button', { name: 'К новым строкам' })).toBeNull()
    setScrollHeight(scrollArea, 2500)
    act(() => {
      daemonLogBus.publish({ lines: [{ n: 103, text: 'line 103' }] })
    })
    expect(await screen.findByText('Показано 103 из 103')).toBeInTheDocument()
    await waitFor(() => expect(scrollArea.scrollTop).toBe(2500))
  })

  it('ошибка запроса: карточка из трёх частей с повтором', async () => {
    const errorBody = {
      code: 'system.internal',
      params: {},
      technical: 'daemon logs failed',
      details: [],
      hints: [],
      output: '',
    }
    const getTail = vi
      .spyOn(api, 'getDaemonLogTail')
      .mockRejectedValueOnce(new ApiError(500, errorBody))
      .mockResolvedValue(tail([{ n: 1, text: 'after retry' }]))

    renderViewer()
    expect(
      await screen.findByText('Журнал демона не прочитан'),
    ).toBeInTheDocument()
    expect(screen.getByText('Что случилось')).toBeInTheDocument()
    expect(screen.getByText('Почему')).toBeInTheDocument()
    expect(screen.getByText('Что сделать')).toBeInTheDocument()
    expect(screen.getByText('system.internal')).toBeInTheDocument()

    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'Повторить' }))
    expect(await screen.findByText('Показано 1 из 1')).toBeInTheDocument()
    expect(getTail).toHaveBeenCalledTimes(2)
  })

  it('без sbx (503 daemon_logs.unavailable): объяснение и ссылка на «Доктора»', async () => {
    vi.spyOn(api, 'getDaemonLogTail').mockRejectedValue(
      new ApiError(503, {
        code: 'daemon_logs.unavailable',
        params: {},
        technical: 'daemon log tail requires the sbx client',
        details: [],
        hints: [],
        output: '',
      }),
    )
    const { router } = renderRouter('/diagnostics/logs')

    expect(
      await screen.findByRole('heading', { name: 'Журнал демона' }),
    ).toBeInTheDocument()
    expect(
      await screen.findByText('Журнал демона недоступен: sbx не найден'),
    ).toBeInTheDocument()
    expect(
      screen.getByText('Без sbx ядро не может прочитать журнал демона'),
    ).toBeInTheDocument()
    const link = screen.getByRole('link', { name: 'Открыть «Доктора»' })
    expect(link).toHaveAttribute('href', '/diagnostics')

    const user = userEvent.setup()
    await user.click(link)
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/diagnostics')
    })
  })

  it('маршрут, два пункта раздела «Диагностика» и путь к экрану в верхней строке', async () => {
    vi.spyOn(api, 'getDaemonLogTail').mockResolvedValue(tail(LINES))
    renderRouter('/diagnostics/logs')

    expect(
      await screen.findByRole('heading', { name: 'Журнал демона' }),
    ).toBeInTheDocument()
    const nav = await screen.findByRole('navigation', { name: 'sbx-studio' })
    expect(within(nav).getByRole('link', { name: 'Доктор' })).toHaveAttribute(
      'href',
      '/diagnostics',
    )
    expect(
      within(nav).getByRole('link', { name: 'Журнал демона' }),
    ).toHaveAttribute('href', '/diagnostics/logs')

    // Верхняя строка — путь к экрану: раздел и пункт
    const banner = screen.getByRole('banner')
    expect(
      within(banner).getByText('Диагностика › Журнал демона'),
    ).toBeInTheDocument()
    expect(sectionTrail('/diagnostics')).toEqual({
      ownerKey: 'nav.diagnostics',
      leafKey: 'nav.diagnosticsDoctor',
      tailKey: null,
      tail: null,
    })
    expect(sectionTrail('/diagnostics/logs')).toEqual({
      ownerKey: 'nav.diagnostics',
      leafKey: 'nav.diagnosticsLogs',
      tailKey: null,
      tail: null,
    })
    expect(
      navLeaves()
        .filter((leaf) => leaf.id.startsWith('diagnostics'))
        .map((leaf) => leaf.path),
    ).toEqual(['/diagnostics', '/operations', '/diagnostics/logs'])
  })

  it('100 тысяч строк: в DOM только видимое окно, фильтр меняет показанный счётчик', async () => {
    const total = 100_000
    const lines: DaemonLogLine[] = Array.from({ length: total }, (_, index) => {
      const n = index + 1
      if (n % 500 === 0) {
        const sandbox = Math.floor(n / 500) % 5
        return {
          n,
          text: `{"runtime":"sandbox-${sandbox}","msg":"log line ${n} payload"}`,
        }
      }
      return { n, text: `log line ${n} payload` }
    })
    vi.spyOn(api, 'getDaemonLogTail').mockResolvedValue(tail(lines))
    const { container } = renderViewer(240)

    expect(
      await screen.findByText('Показано 100000 из 100000', undefined, {
        timeout: 15_000,
      }),
    ).toBeInTheDocument()
    giveScrollAreaSize(240)
    await waitFor(() => {
      const rows = container.querySelectorAll('[data-log-row]').length
      expect(rows).toBeGreaterThan(0)
      expect(rows).toBeLessThanOrEqual(60)
    })
    const renderedRows = container.querySelectorAll('[data-log-row]').length

    // Фильтр по тексту: одна строка из ста тысяч
    const input = screen.getByRole('searchbox', {
      name: 'Фильтр строк журнала демона по тексту',
    })
    const startedAt = performance.now()
    fireEvent.change(input, { target: { value: 'log line 99999 payload' } })
    expect(
      await screen.findByText('Показано 1 из 100000', undefined, {
        timeout: 10_000,
      }),
    ).toBeInTheDocument()
    const textFilterMs = performance.now() - startedAt
    expect(textFilterMs).toBeLessThan(2_000)
    await waitFor(() => {
      const rows = container.querySelectorAll('[data-log-row]').length
      expect(rows).toBeGreaterThan(0)
      expect(rows).toBeLessThanOrEqual(60)
    })

    // Сброс и фильтр по песочнице: 40 строк каждой из пяти песочниц
    fireEvent.change(input, { target: { value: '' } })
    expect(
      await screen.findByText('Показано 100000 из 100000', undefined, {
        timeout: 10_000,
      }),
    ).toBeInTheDocument()
    const select = screen.getByRole('combobox', {
      name: 'Фильтр журнала по песочнице',
    })
    const options = within(select)
      .getAllByRole('option')
      .map((option) => option.textContent)
    expect(options).toEqual([
      'Все',
      'sandbox-0',
      'sandbox-1',
      'sandbox-2',
      'sandbox-3',
      'sandbox-4',
    ])
    const sandboxStartedAt = performance.now()
    fireEvent.change(select, { target: { value: 'sandbox-1' } })
    expect(
      await screen.findByText('Показано 40 из 100000', undefined, {
        timeout: 10_000,
      }),
    ).toBeInTheDocument()
    const sandboxFilterMs = performance.now() - sandboxStartedAt
    expect(sandboxFilterMs).toBeLessThan(2_000)
    expect(renderedRows).toBeGreaterThan(0)
    expect(renderedRows).toBeLessThanOrEqual(60)
  }, 60_000)
})

describe('DaemonLogPage — ограниченный режим (T-2.1.15)', () => {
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
    '%s: объяснение и действие вместо запроса журнала',
    async (kind, title, action, target) => {
      const user = userEvent.setup()
      const getTail = vi
        .spyOn(api, 'getDaemonLogTail')
        .mockResolvedValue(tail(LINES))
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
      const { router } = renderRouter('/diagnostics/logs')

      expect(
        await screen.findByRole('heading', { name: 'Журнал демона' }),
      ).toBeInTheDocument()
      expect(
        await screen.findByText(title, {}, { timeout: 3000 }),
      ).toBeInTheDocument()
      expect(getTail).not.toHaveBeenCalled()
      if (kind === 'daemon_down') {
        expect(
          screen.getByRole('link', { name: 'Открыть Доктора' }),
        ).toHaveAttribute('href', '/diagnostics')
      }
      await user.click(screen.getByRole('button', { name: action }))
      if (target !== null) {
        await waitFor(() => {
          expect(router.state.location.pathname).toBe(target)
        })
      }
    },
  )
})
