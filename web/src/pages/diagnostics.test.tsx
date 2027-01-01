// Тесты экрана «Доктор» (SC-18, T-2.1.10, FR-DIA-01..02): строки проверок
// со статусами, пояснениями и действиями, «Проверить снова», сводка отчёта
// sbx diagnose из записи diagnose.json, состояние без sbx — отчёт всё равно
// открывается. Блок «Демон sbx» (T-3.6.1, FR-DIA-07): состояние и действия;
// действие строки демона запускает операцию на месте.

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import {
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
import { api, ApiError } from '@/shared/api'
import type {
  DiagnoseReport,
  EnvironmentHealth,
  HealthCheck,
  Operation,
} from '@/shared/api/domains/diagnostics'
import { resetMockSettings } from '@/shared/api/mock/mock-api'

const FIXTURES = resolve(process.cwd(), '..', 'fixtures', 'sbx')

function diagnoseFromFixture(): DiagnoseReport {
  const record = JSON.parse(
    readFileSync(resolve(FIXTURES, 'diagnose.json'), 'utf8'),
  ) as { stdout: string }
  const report = JSON.parse(record.stdout) as Omit<DiagnoseReport, 'checkedAt'>
  return { ...report, checkedAt: '2026-12-14T16:01:32.000Z' }
}

function renderDiagnostics() {
  const history = createMemoryHistory({ initialEntries: ['/diagnostics'] })
  const router = createAppRouter(history)
  render(<RouterProvider router={router} />)
  return router
}

function row(checkId: string): HTMLElement {
  const element = document.querySelector<HTMLElement>(
    `[data-check-id="${checkId}"]`,
  )
  if (!element) throw new Error(`no check row ${checkId}`)
  return element
}

afterEach(async () => {
  await i18n.changeLanguage('ru')
  resetMockSettings()
  vi.restoreAllMocks()
  delete document.documentElement.dataset.theme
  delete document.documentElement.dataset.accent
})

describe('DiagnosticsPage (SC-18, T-2.1.10)', () => {
  it('показывает проверки по важности: проблемы открыты, «не проверялось» и «в норме» свёрнуты', async () => {
    const base = await api.getHealth()
    renderDiagnostics()

    expect(
      await screen.findByRole('heading', { name: 'Доктор' }),
    ).toBeInTheDocument()
    const list = await screen.findByTestId('health-checks')
    // В открытом списке только предупреждения и неизвестные; предупреждение — первым
    const openRows = within(list).getAllByRole('listitem')
    expect(openRows.map((item) => item.getAttribute('data-check-id'))).toEqual([
      'approvals',
      'builder',
      'registry',
      'proxy',
    ])
    expect(within(list).queryByText('sbx в PATH')).toBeNull()

    // Уровень журнала демона — в «Настройках sbx» (T-3.11.11): карточки
    // «Журнал демона» на «Докторе» больше нет
    expect(screen.queryByTestId('log-level-card')).toBeNull()
    // Кнопка полной проверки — одна, в шапке
    expect(
      screen.getAllByRole('button', { name: 'Проверить снова' }),
    ).toHaveLength(1)

    const summary = screen.getByTestId('health-summary')
    expect(summary).toHaveTextContent(`в норме${base.summary.ok}`)
    expect(summary).toHaveTextContent(`предупреждения${base.summary.warn}`)
    expect(summary).toHaveTextContent(`сбои${base.summary.fail}`)
    expect(summary).toHaveTextContent(`неизвестно${base.summary.unknown}`)
    expect(summary).toHaveTextContent(`пропущено${base.summary.skipped}`)

    // Предупреждение: что не в норме и кнопка действия
    const approvals = row('approvals')
    expect(
      within(approvals).getByRole('img', { name: 'предупреждение' }),
    ).toBeInTheDocument()
    expect(within(approvals).getByTestId('check-problem')).toHaveTextContent(
      'Ожидают решения: 1',
    )
    // Строка состояния не повторяется в пояснении: только проблема
    expect(within(approvals).queryByText('ожидают: 1')).toBeNull()
    expect(
      within(approvals).getByRole('button', { name: 'Открыть' }),
    ).toBeInTheDocument()

    // Неизвестная строка с действием «Проверить»
    expect(
      within(row('registry')).getByRole('img', { name: 'неизвестно' }),
    ).toBeInTheDocument()
    expect(
      within(row('registry')).getByRole('button', { name: 'Проверить' }),
    ).toBeInTheDocument()

    // «Не проверялось» — свёрнутый блок со счётчиком; раскрытие показывает строки
    const skipped = screen.getByTestId('health-skipped')
    expect(skipped).not.toHaveAttribute('open')
    expect(
      within(skipped).getByText(`Не проверялось: ${base.summary.skipped}`),
    ).toBeInTheDocument()
    fireEvent.click(skipped.querySelector('summary') as HTMLElement)
    expect(skipped).toHaveAttribute('open')
    expect(
      within(row('stores')).getByRole('img', { name: 'пропущено' }),
    ).toBeInTheDocument()
    expect(
      within(skipped).getByText('Проверка хранилищ недоступна'),
    ).toBeInTheDocument()
    expect(screen.queryByText(/появится/)).toBeNull()

    // «В норме» — свёрнутый блок со счётчиком; раскрытие показывает строки
    const ok = screen.getByTestId('health-ok')
    expect(ok).not.toHaveAttribute('open')
    expect(
      within(ok).getByText(`В норме: ${base.summary.ok}`),
    ).toBeInTheDocument()
    fireEvent.click(ok.querySelector('summary') as HTMLElement)
    expect(ok).toHaveAttribute('open')
    const pathRow = row('sbx-path')
    expect(within(pathRow).getByText('sbx в PATH')).toBeInTheDocument()
    expect(
      within(pathRow).getByRole('img', { name: 'в норме' }),
    ).toBeInTheDocument()
    expect(
      within(pathRow).getByText(/Найден: C:\/sbx-demo\/bin\/sbx\.exe/),
    ).toBeInTheDocument()

    // Три проверки «Доктора» (T-3.14.19) в заглушке — в норме, с пояснением
    for (const [id, text] of [
      ['profile-ports', 'профилей запуска с портами нет'],
      ['server-password', 'работающих песочниц с сервером агента нет'],
      [
        'sandbox-certificates',
        'у образов работающих песочниц сертификатов нет',
      ],
    ] as const) {
      expect(within(row(id)).getByText(text)).toBeInTheDocument()
      expect(
        within(row(id)).getByRole('img', { name: 'в норме' }),
      ).toBeInTheDocument()
    }
  })

  it('кнопка действия ведёт по маршруту, «Проверить снова» обновляет отчёт', async () => {
    const user = userEvent.setup()
    const base = await api.getHealth()
    const refresh = vi.spyOn(api, 'refreshHealth').mockResolvedValue({
      ...base,
      checkedAt: '2026-12-16T10:00:00.000Z',
    })
    const router = renderDiagnostics()
    await screen.findByTestId('health-checks')

    // Кнопка в шапке и действие строки registry («Проверить») запускают refresh
    const headerRefresh = screen.getByRole('button', {
      name: 'Проверить снова',
    })
    await user.click(headerRefresh)
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1))
    await user.click(
      within(row('registry')).getByRole('button', { name: 'Проверить' }),
    )
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(2))

    // Действие строки approvals открывает сетевые группы
    await user.click(
      within(row('approvals')).getByRole('button', { name: 'Открыть' }),
    )
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/network')
    })
  })

  it('«Проверить снова» при ошибке показывает причину и «Повторить»', async () => {
    const user = userEvent.setup()
    const base = await api.getHealth()
    const refresh = vi
      .spyOn(api, 'refreshHealth')
      .mockRejectedValueOnce(
        new ApiError(503, {
          code: 'daemon.not_running',
          params: {},
          technical: 'test: daemon down',
          details: [],
          hints: [],
          output: '',
        }),
      )
      .mockResolvedValue({
        ...base,
        checkedAt: '2026-12-16T10:00:00.000Z',
      })
    renderDiagnostics()
    await screen.findByTestId('health-checks')

    await user.click(screen.getByRole('button', { name: 'Проверить снова' }))
    const error = await screen.findByTestId('refresh-error')
    expect(within(error).getByText('Проверка не выполнена')).toBeInTheDocument()
    expect(
      within(error).getByText(
        'Демон sbx не работает — запустите его и повторите.',
      ),
    ).toBeInTheDocument()

    await user.click(within(error).getByRole('button', { name: 'Повторить' }))
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(2))
    await waitFor(() =>
      expect(screen.queryByTestId('refresh-error')).toBeNull(),
    )
  })

  it('у проверки уровня журнала без чтения — «Открыть настройки sbx» ведёт в «Настройки sbx»', async () => {
    const user = userEvent.setup()
    const base = await api.getHealth()
    const logLevel: HealthCheck = {
      id: 'log_level',
      status: 'unknown',
      detail: { code: 'health.detail.log_level_skipped', params: {} },
      problem: null,
      action: { code: 'health.action.open_sbx_settings', params: {} },
      diagnoseId: null,
    }
    vi.spyOn(api, 'getHealth').mockResolvedValue({
      ...base,
      checks: [...base.checks, logLevel],
      summary: { ...base.summary, unknown: base.summary.unknown + 1 },
    })
    const router = renderDiagnostics()
    await screen.findByTestId('health-checks')

    const logRow = row('log_level')
    expect(
      within(logRow).getByText('уровень журнала демона'),
    ).toBeInTheDocument()
    expect(
      within(logRow).getByText(
        'Уровень журнала демона не прочитан. Уровень задаётся в «Настройках sbx», раздел «Уровень журнала демона».',
      ),
    ).toBeInTheDocument()
    await user.click(
      within(logRow).getByRole('button', { name: 'Открыть настройки sbx' }),
    )
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/settings/sbx')
    })
    expect(router.state.location.hash).toBe('log-level')
  })

  it('под проверкой пути к реестру — проба пути: кнопка выполняется, кнопки настроек нет', async () => {
    const user = userEvent.setup()
    const base = await api.getHealth()
    const status = await api.systemStatus()
    vi.spyOn(api, 'systemStatus').mockResolvedValue({ ...status, demo: false })
    const checks = base.checks.map((check) =>
      check.id === 'registry'
        ? {
            ...check,
            status: 'fail' as const,
            detail: { code: 'health.detail.registry_bad', params: {} },
            problem: { code: 'health.problem.registry_network', params: {} },
            action: { code: 'health.action.open_sbx_settings', params: {} },
          }
        : check,
    )
    vi.spyOn(api, 'getHealth').mockResolvedValue({
      ...base,
      checks,
      summary: {
        ...base.summary,
        unknown: base.summary.unknown - 1,
        fail: base.summary.fail + 1,
      },
    })
    const probe = vi.spyOn(api, 'checkRegistryPath').mockResolvedValue({
      checkedAt: '2026-12-19T10:00:01.000Z',
      status: 'healthy',
      httpStatus: 401,
      elapsedMs: 87,
      url: 'https://registry.example.com/v2/',
    })
    renderDiagnostics()
    await screen.findByTestId('health-checks')

    const registryRow = row('registry')
    // Переход в «Настройки sbx» не нужен: проба — здесь же
    expect(
      within(registryRow).queryByRole('button', {
        name: 'Открыть настройки sbx',
      }),
    ).toBeNull()
    await user.click(
      within(registryRow).getByRole('button', {
        name: 'Проверить путь к реестру',
      }),
    )
    await waitFor(() => expect(probe).toHaveBeenCalledTimes(1))
    expect(
      await screen.findByText('Путь здоров: реестр ответил 401'),
    ).toBeInTheDocument()
  })

  it('отчёт sbx diagnose показывает числа из записи diagnose.json', async () => {
    const report = diagnoseFromFixture()
    vi.spyOn(api, 'getDiagnoseReport').mockResolvedValue(report)
    renderDiagnostics()
    await screen.findByTestId('health-checks')

    const details = screen.getByTestId('diagnose-report')
    const expected =
      `пройдено ${report.summary.pass} · предупреждений ${report.summary.warn}` +
      ` · сбоев ${report.summary.fail} · пропущено ${report.summary.skip}`
    expect(await within(details).findByText(expected)).toBeInTheDocument()

    // FR-DIA-02: сумма сводки совпадает с числом проверок записи
    const summaryTotal =
      report.summary.pass +
      report.summary.warn +
      report.summary.fail +
      report.summary.skip
    expect(summaryTotal).toBe(report.checks.length)

    fireEvent.click(details.querySelector('summary') as HTMLElement)
    const table = within(details).getByTestId('diagnose-table')
    expect(within(table).getAllByRole('row')).toHaveLength(
      report.checks.length + 1,
    )
    // Заголовки таблицы — с областью действия столбца
    const headers = within(table).getAllByRole('columnheader')
    expect(headers).toHaveLength(5)
    for (const header of headers) {
      expect(header).toHaveAttribute('scope', 'col')
    }
    // Статус в таблице — переведённый по коду, а не сырой pass/skip
    const firstRow = within(table).getByText('CLI binary').closest('tr')
    expect(firstRow).toHaveTextContent('found')
    expect(firstRow).toHaveTextContent('пройдено')
    expect(within(table).getAllByText('пропущено').length).toBeGreaterThan(0)
    expect(within(table).queryByText('pass')).toBeNull()
  })

  it('в шапке — время проверки и признак кеша', async () => {
    const base = await api.getHealth()
    const checked = new Date(2026, 11, 19, 15, 30, 0)
    vi.spyOn(api, 'getHealth').mockResolvedValue({
      ...base,
      checkedAt: checked.toISOString(),
      cached: true,
    })
    renderDiagnostics()
    await screen.findByTestId('health-checks')

    const meta = screen.getByTestId('health-meta')
    expect(meta).toHaveTextContent(/Проверено: 19\.12\.2026\s15:30/)
    expect(meta).toHaveTextContent('из кэша')
  })

  it('версия sbx новее проверенной — предупреждение без действия', async () => {
    const base = await api.getHealth()
    const checks = base.checks.map((check) =>
      check.id === 'sbx-version'
        ? {
            ...check,
            status: 'warn' as const,
            problem: {
              code: 'health.problem.sbx_version_newer',
              params: {
                version: 'v0.60.0',
                range: '0.55.2–0.57.0',
                kind: 'newer',
              },
            },
            action: null,
          }
        : check,
    )
    vi.spyOn(api, 'getHealth').mockResolvedValue({
      ...base,
      checks,
    })
    renderDiagnostics()
    await screen.findByTestId('health-checks')

    const versionRow = row('sbx-version')
    expect(within(versionRow).getByTestId('check-problem')).toHaveTextContent(
      'Версия sbx v0.60.0 новее проверенной (0.55.2–0.57.0). Возможны расхождения — следите за обновлениями приложения.',
    )
    expect(within(versionRow).queryByRole('button')).toBeNull()
  })

  it('действие «Обновить sbx» ведёт к блоку «Обслуживание sbx»', async () => {
    const user = userEvent.setup()
    const base = await api.getHealth()
    const checks = base.checks.map((check) =>
      check.id === 'sbx-version'
        ? {
            ...check,
            status: 'warn' as const,
            problem: {
              code: 'health.problem.sbx_version',
              params: { version: 'v0.50.0', range: '0.55.2–0.57.0' },
            },
            action: { code: 'health.action.update_sbx', params: {} },
          }
        : check,
    )
    vi.spyOn(api, 'getHealth').mockResolvedValue({ ...base, checks })
    const scrollIntoView = vi
      .spyOn(Element.prototype, 'scrollIntoView')
      .mockImplementation(() => {})
    const router = renderDiagnostics()
    await screen.findByTestId('health-checks')

    await user.click(
      within(row('sbx-version')).getByRole('button', { name: 'Обновить sbx' }),
    )
    await waitFor(() => {
      expect(router.state.location.hash).toBe('maintenance')
    })
    await waitFor(() => {
      expect(scrollIntoView).toHaveBeenCalledWith({ block: 'start' })
    })
    expect(scrollIntoView.mock.contexts.at(-1)).toBe(
      document.getElementById('maintenance'),
    )
  })

  it('без sbx страница открывается, отчёт diagnose показывает ошибку ядра', async () => {
    const base = await api.getHealth()
    const checks: HealthCheck[] = base.checks.map((check) =>
      check.id === 'sbx-path'
        ? {
            ...check,
            status: 'fail',
            detail: { code: 'health.detail.sbx_path_missing', params: {} },
            problem: { code: 'health.problem.sbx_path_missing', params: {} },
            action: { code: 'health.action.open_onboarding', params: {} },
          }
        : check,
    )
    const summary = {
      ...base.summary,
      ok: base.summary.ok - 1,
      fail: base.summary.fail + 1,
    }
    vi.spyOn(api, 'getHealth').mockResolvedValue({
      ...base,
      sbx: null,
      checks,
      summary,
    })
    vi.spyOn(api, 'getDiagnoseReport').mockRejectedValue(
      new ApiError(503, {
        code: 'diagnose.unavailable',
        params: {},
        technical: 'diagnose requires the sbx client',
        details: [],
        hints: [],
        output: '',
      }),
    )

    renderDiagnostics()
    expect(
      await screen.findByRole('heading', { name: 'Доктор' }),
    ).toBeInTheDocument()
    await screen.findByTestId('health-checks')
    const pathRow = row('sbx-path')
    // Строка состояния «Не найден» не повторяется рядом с пояснением
    expect(within(pathRow).queryByText('Не найден')).toBeNull()
    expect(
      within(pathRow).getByText(
        'Исполняемый файл sbx не найден: установите sbx и проверьте PATH',
      ),
    ).toBeInTheDocument()
    expect(
      within(pathRow).getByRole('button', { name: 'Установить sbx' }),
    ).toBeInTheDocument()

    const details = screen.getByTestId('diagnose-report')
    // Запрос отчёта повторяется с паузой перед ошибкой (retry: 1 у провайдеров):
    // под нагрузкой больше секунды — как в сценарии недоступного ответа политики.
    expect(
      await within(details).findByText(
        'Код ошибки: diagnose.unavailable',
        {},
        { timeout: 4000 },
      ),
    ).toBeInTheDocument()
  })

  it('блок «Демон sbx»: остановлен — кнопка запуска подаёт действие и показывает ход', async () => {
    const user = userEvent.setup()
    const base = await api.getHealth()
    const down = withDaemonDown(base)
    vi.spyOn(api, 'getHealth').mockResolvedValue(down)
    const daemonAction = vi.spyOn(api, 'daemonAction').mockResolvedValue(
      daemonOperation('system.daemon.start', [
        { id: 'command', title: 'step.daemon.command' },
        { id: 'wait', title: 'step.daemon.wait' },
        { id: 'verify', title: 'step.daemon.verify' },
      ]),
    )
    vi.spyOn(api, 'getOperation').mockResolvedValue(
      daemonOperation('system.daemon.start', [
        { id: 'command', title: 'step.daemon.command' },
        { id: 'wait', title: 'step.daemon.wait' },
        { id: 'verify', title: 'step.daemon.verify' },
      ]),
    )
    renderDiagnostics()

    const card = await screen.findByTestId('daemon-card', {}, { timeout: 4000 })
    expect(within(card).getByText('остановлен')).toBeInTheDocument()

    await user.click(within(card).getByRole('button', { name: 'Запустить' }))
    await waitFor(() => {
      expect(daemonAction).toHaveBeenCalledWith('start')
    })
    expect(await screen.findByText('Демон sbx запущен')).toBeInTheDocument()
  })

  it('блок «Демон sbx»: запущен — перезапуск требует подтверждения', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'listSandboxes').mockResolvedValue([])
    const daemonAction = vi
      .spyOn(api, 'daemonAction')
      .mockResolvedValue(daemonOperation('system.daemon.restart', []))
    renderDiagnostics()

    const card = await screen.findByTestId('daemon-card', {}, { timeout: 4000 })
    expect(within(card).getByText('запущен')).toBeInTheDocument()

    await user.click(
      within(card).getByRole('button', { name: 'Перезапустить' }),
    )
    // Диалог ищем по имени: на странице есть и панель операций с role=dialog
    const dialog = await screen.findByRole('dialog', {
      name: 'Перезапустить демона sbx?',
    })
    expect(
      within(dialog).getByText('Работающих песочниц: 0.'),
    ).toBeInTheDocument()

    // Отмена — действие не подаётся
    await user.click(within(dialog).getByRole('button', { name: 'Отменить' }))
    await waitFor(() => {
      expect(
        screen.queryByRole('dialog', { name: 'Перезапустить демона sbx?' }),
      ).not.toBeInTheDocument()
    })
    expect(daemonAction).not.toHaveBeenCalled()
  })

  it('действие строки демона запускает операцию на месте и перечитывает здоровье', async () => {
    const user = userEvent.setup()
    const base = await api.getHealth()
    const down = withDaemonDown(base)
    vi.spyOn(api, 'getHealth').mockResolvedValue(down)
    const daemonAction = vi.spyOn(api, 'daemonAction').mockResolvedValue(
      daemonOperation('system.daemon.start', [
        { id: 'command', title: 'step.daemon.command' },
        { id: 'wait', title: 'step.daemon.wait' },
        { id: 'verify', title: 'step.daemon.verify' },
      ]),
    )
    renderDiagnostics()

    const daemonRow = await waitFor(() => {
      const element = document.querySelector<HTMLElement>(
        '[data-check-id="daemon"]',
      )
      if (!element) throw new Error('no daemon row yet')
      return element
    })
    await user.click(
      within(daemonRow).getByRole('button', { name: 'Запустить демон' }),
    )
    await waitFor(() => {
      expect(daemonAction).toHaveBeenCalledWith('start')
    })
    // Ход операции — под списком проверок; операция попадает в кеш событий
    // и потому виден итог без повторного запроса (staleTime приложения — 5 с)
    expect(await screen.findByText('Демон sbx запущен')).toBeInTheDocument()
  })

  it('«Применить заново» профиля компании подаёт company.apply и перечитывает здоровье', async () => {
    const user = userEvent.setup()
    const base = await api.getHealth()
    const companyCheck: HealthCheck = {
      id: 'company-profile',
      status: 'warn',
      detail: {
        code: 'health.detail.company_profile_diverged',
        params: { title: 'Профиль компании «Демо»', version: '2027.01' },
      },
      problem: {
        code: 'health.problem.company_profile',
        params: {
          fields: 'sbx.proxy, app.proxyBypass',
          title: 'Профиль компании «Демо»',
          version: '2027.01',
        },
      },
      action: {
        code: 'health.action.apply_company_profile',
        params: { storeId: 'corp-nexus' },
      },
      diagnoseId: null,
    }
    const getHealth = vi.spyOn(api, 'getHealth').mockResolvedValue({
      ...base,
      checks: [...base.checks, companyCheck],
      summary: { ...base.summary, warn: base.summary.warn + 1 },
    })
    const apply = vi
      .spyOn(api, 'applyCompanyProfile')
      .mockResolvedValue(companyApplyOperation())
    renderDiagnostics()

    const companyRow = await waitFor(() => {
      const element = document.querySelector<HTMLElement>(
        '[data-check-id="company-profile"]',
      )
      if (!element) throw new Error('no company-profile row yet')
      return element
    })
    expect(within(companyRow).getByText('профиль компании')).toBeInTheDocument()
    const callsBefore = getHealth.mock.calls.length
    await user.click(
      within(companyRow).getByRole('button', { name: 'Применить заново' }),
    )
    await waitFor(() => expect(apply).toHaveBeenCalledWith('corp-nexus'))
    expect(
      await screen.findByText('Профиль компании применён'),
    ).toBeInTheDocument()
    expect(
      screen.getByText('Применение профиля компании «Корпоративный Nexus»'),
    ).toBeInTheDocument()
    expect(screen.getByTestId('company-restart-warning')).toHaveTextContent(
      /подействует после перезапуска демона sbx/,
    )
    await waitFor(() => {
      expect(getHealth.mock.calls.length).toBeGreaterThan(callsBefore)
    })
  })

  it('«Применить заново» без storeId в параметрах не показывается', async () => {
    const base = await api.getHealth()
    const companyCheck: HealthCheck = {
      id: 'company-profile',
      status: 'warn',
      detail: {
        code: 'health.detail.company_profile_diverged',
        params: { title: 'Профиль компании «Демо»', version: '2027.01' },
      },
      problem: {
        code: 'health.problem.company_profile',
        params: { fields: 'sbx.proxy' },
      },
      action: { code: 'health.action.apply_company_profile', params: {} },
      diagnoseId: null,
    }
    vi.spyOn(api, 'getHealth').mockResolvedValue({
      ...base,
      checks: [...base.checks, companyCheck],
      summary: { ...base.summary, warn: base.summary.warn + 1 },
    })
    renderDiagnostics()
    await screen.findByTestId('health-checks')
    const companyRow = document.querySelector<HTMLElement>(
      '[data-check-id="company-profile"]',
    )
    expect(companyRow).not.toBeNull()
    expect(within(companyRow as HTMLElement).queryByRole('button')).toBeNull()
  })
})

/** Здоровье с остановленным демоном: строка не в норме и действием запуска */
function withDaemonDown(base: EnvironmentHealth): EnvironmentHealth {
  const checks = base.checks.map((check) =>
    check.id === 'daemon'
      ? {
          ...check,
          status: 'fail' as const,
          detail: { code: 'health.detail.daemon_down', params: {} },
          problem: {
            code: 'health.problem.daemon_down',
            params: { state: 'stopped' },
          },
          action: { code: 'health.action.start_daemon', params: {} },
        }
      : check,
  )
  return {
    ...base,
    checks,
    sbx: base.sbx
      ? { ...base.sbx, daemonState: 'stopped', daemonVersion: null }
      : null,
    summary: {
      ...base.summary,
      ok: base.summary.ok - 1,
      fail: base.summary.fail + 1,
    },
  }
}

function daemonOperation(
  type: string,
  steps: Array<{ id: string; title: string }>,
): Operation {
  const now = '2026-12-19T10:00:00.000Z'
  return {
    id: 'op-daemon-page',
    type,
    status: 'succeeded',
    title: { code: `op.${type}`, params: {} },
    object: null,
    queueClass: null,
    createdAt: now,
    startedAt: now,
    finishedAt: now,
    steps: steps.map((step) => ({
      id: step.id,
      title: { code: step.title, params: {} },
      status: 'succeeded',
      detail: {},
      startedAt: now,
      finishedAt: now,
    })),
    progress: null,
    cancellable: false,
    logSize: 0,
    logLines: 0,
    error: null,
  }
}

function companyApplyOperation(): Operation {
  const now = '2027-01-01T10:00:00.000Z'
  const step = (
    id: string,
    detail: Record<string, unknown>,
  ): NonNullable<Operation['steps']>[number] => ({
    id,
    title: { code: `step.company.${id}`, params: {} },
    status: 'succeeded',
    detail,
    startedAt: now,
    finishedAt: now,
  })
  return {
    id: 'op-company-page',
    type: 'company.apply',
    status: 'succeeded',
    title: {
      code: 'op.company.apply',
      params: { store: 'Корпоративный Nexus' },
    },
    object: 'corp-nexus',
    queueClass: 'store:corp-nexus',
    createdAt: now,
    startedAt: now,
    finishedAt: now,
    steps: [
      step('profile', {
        title: 'Профиль компании «Демо»',
        version: '2027.01',
        digest: 'sha256:demo',
      }),
      step('sbx', { requiresRestart: true }),
      step('app', {
        applied: ['app.proxyBypass'],
        already: ['app.defaultResources'],
      }),
      step('certificates', { created: [], existing: [], different: [] }),
      step('providers', { created: [], existing: [] }),
      step('applied', {
        title: 'Профиль компании «Демо»',
        version: '2027.01',
        digest: 'sha256:demo',
        requiresRestart: true,
      }),
    ],
    progress: null,
    cancellable: true,
    logSize: 0,
    logLines: 0,
    error: null,
  }
}
