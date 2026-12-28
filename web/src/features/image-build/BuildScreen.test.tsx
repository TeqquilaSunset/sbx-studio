// Тесты экрана сборки образа (SC-10, FR-IMG-09/10/11, FR-GEN-02/03):
// идущая операция — таймер, отмена, строка состояния и прогресс; успех —
// готовый шаблон и проверки; провал проверок и ошибка CLI; экран без `op` —
// отчёт последней сборки и пустое состояние.

import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { RouterProvider, createMemoryHistory } from '@tanstack/react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import '@/app/i18n'
import '@/app/i18n-namespaces'
import { i18n } from '@/app/i18n'
import { createAppRouter } from '@/app/router'
import { api } from '@/shared/api'
import type {
  BuildReport3,
  LogLine,
  Operation,
  OperationStep,
} from '@/shared/api/contracts'
import { resetMockLibrary } from '@/shared/api/mock/world'
import { resetMockSettings } from '@/shared/api/mock/mock-api'

const iso = (ms: number) => new Date(ms).toISOString()

function step(
  id: string,
  titleCode: string,
  status: OperationStep['status'],
  startedAt: string | null,
  finishedAt: string | null,
  detail: OperationStep['detail'] = {},
): OperationStep {
  return {
    id,
    title: { code: titleCode, params: {} },
    status,
    detail,
    startedAt,
    finishedAt,
  }
}

function succeededSteps(startMs: number, template: string): OperationStep[] {
  const at = (seconds: number) => iso(startMs + seconds * 1000)
  return [
    step('builder', 'step.builder', 'skipped', at(0), at(0), { demo: true }),
    step('load', 'step.render.load', 'succeeded', at(0), at(0.2)),
    step('resolve', 'step.render.resolve', 'succeeded', at(0.2), at(0.3)),
    step('render', 'step.render.render', 'succeeded', at(0.3), at(0.8)),
    step('assets', 'step.render.assets', 'succeeded', at(0.8), at(0.9)),
    step('write', 'step.render.write', 'succeeded', at(0.9), at(1)),
    step('verify', 'step.render.verify', 'succeeded', at(1), at(1.1)),
    step('build', 'step.build', 'succeeded', at(1.1), at(3)),
    step('checks', 'step.checks', 'succeeded', at(3), at(4)),
    step('template', 'step.template', 'succeeded', at(4), at(5), { template }),
  ]
}

function makeOperation(patch: Partial<Operation> = {}): Operation {
  return {
    id: 'op-build-1',
    type: 'image.build',
    status: 'running',
    title: { code: 'op.image.build', params: { name: 'dotnet10' } },
    object: 'dotnet10',
    queueClass: 'build',
    createdAt: iso(Date.now() - 65_000),
    startedAt: iso(Date.now() - 65_000),
    finishedAt: null,
    steps: [
      step(
        'load',
        'step.render.load',
        'succeeded',
        iso(Date.now() - 60_000),
        iso(Date.now() - 59_000),
      ),
      step(
        'render',
        'step.render.render',
        'running',
        iso(Date.now() - 5_000),
        null,
      ),
    ],
    progress: null,
    cancellable: true,
    logSize: 0,
    logLines: 0,
    error: null,
    ...patch,
  }
}

const logLines: LogLine[] = [
  {
    line: 1,
    ts: '2026-12-16T10:00:00.000Z',
    stream: 'stdout',
    level: 'info',
    text: 'building image dotnet10 in sandbox sbxstudio-build-dotnet10-demo00',
  },
]

function makeReport(patch: Partial<BuildReport3> = {}): BuildReport3 {
  return {
    image: 'dotnet10',
    version: '1.0.0',
    builtAt: '2026-12-16T10:00:05.000Z',
    operationId: 'op-build-1',
    durationSec: 5,
    kitTag: 'kit-demo0000demo',
    template: 'docker.io/library/dotnet10:1.0.0',
    checks: [
      { id: 'opencode-version', status: 'pass', detail: 'opencode v2.5.1' },
      { id: 'group.github', status: 'skip', detail: 'no probe' },
    ],
    passed: 8,
    failed: 0,
    skipped: 3,
    sandbox: 'sbxstudio-build-dotnet10-demo00',
    toolOverrides: {},
    templateSkipped: false,
    checkedAt: null,
    checkedBy: null,
    sourceInputs: null,
    ...patch,
  }
}

function renderAt(path: string) {
  const history = createMemoryHistory({ initialEntries: [path] })
  const router = createAppRouter(history)
  render(<RouterProvider router={router} />)
  return router
}

beforeEach(() => {
  resetMockLibrary()
  resetMockSettings()
  vi.spyOn(api, 'logPage').mockResolvedValue({ lines: logLines, next: 0 })
})

afterEach(async () => {
  await i18n.changeLanguage('ru')
  vi.restoreAllMocks()
})

describe('BuildScreen — идущая операция', () => {
  it('показывает таймер, отмену, текущий шаг, строку журнала и прогресс', async () => {
    const user = userEvent.setup()
    const operation = makeOperation({
      progress: { done: 2048, total: 4096, unit: 'bytes', rate: 0 },
    })
    vi.spyOn(api, 'getOperation').mockResolvedValue(operation)
    vi.spyOn(api, 'cancelOperation').mockResolvedValue({
      ...operation,
      status: 'cancelling',
      cancellable: false,
    })
    renderAt('/images/dotnet10/build?op=op-build-1')

    expect(
      await screen.findByRole('heading', { name: /Сборка: .*1\.0\.0/ }),
    ).toBeInTheDocument()
    const timer = await screen.findByTestId('build-timer')
    expect(timer.textContent).toMatch(/^01:0\d$/)
    const initial = timer.textContent
    await waitFor(
      () =>
        expect(screen.getByTestId('build-timer').textContent).not.toBe(initial),
      { timeout: 2_500 },
    )

    expect(await screen.findByTestId('build-current-step')).toHaveTextContent(
      'Рендер файлов кита',
    )
    expect(await screen.findByTestId('build-last-log')).toHaveTextContent(
      'building image dotnet10',
    )
    expect(
      screen.getByText(/2\sКБ из 4\sКБ · стоит, ждём данные/),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('progressbar', { name: 'Прогресс сборки' }),
    ).toHaveAttribute('aria-valuenow', '50')

    const cancel = screen.getByRole('button', { name: 'Отменить' })
    await user.click(cancel)
    await waitFor(() =>
      expect(api.cancelOperation).toHaveBeenCalledWith('op-build-1'),
    )
  })

  it('сбой отмены показывает «Не удалось отменить операцию» и причину', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'getOperation').mockResolvedValue(makeOperation())
    vi.spyOn(api, 'cancelOperation').mockRejectedValue(
      new Error('network down'),
    )
    renderAt('/images/dotnet10/build?op=op-build-1')

    await user.click(await screen.findByRole('button', { name: 'Отменить' }))

    expect(
      await screen.findByText('Не удалось отменить операцию'),
    ).toBeInTheDocument()
    expect(
      screen.getByText('Неизвестная ошибка — подробности в журнале операций'),
    ).toBeInTheDocument()
  })

  it('прогресс по ассетам показывает номер ассета', async () => {
    vi.spyOn(api, 'getOperation').mockResolvedValue(
      makeOperation({
        progress: { done: 1, total: 3, unit: 'asset', rate: null },
      }),
    )
    renderAt('/images/dotnet10/build?op=op-build-1')

    expect(await screen.findByText('ассет 1 из 3')).toBeInTheDocument()
  })
})

describe('BuildScreen — итог операции', () => {
  it('успех: «Готово: шаблон …», проверки и кнопки; «К образу» ведёт в редактор', async () => {
    const user = userEvent.setup()
    const started = Date.now() - 5_000
    const template = 'docker.io/library/dotnet10:1.0.0'
    const operation = makeOperation({
      id: 'op-ok',
      status: 'succeeded',
      startedAt: iso(started),
      finishedAt: iso(started + 5_000),
      createdAt: iso(started),
      cancellable: false,
      steps: succeededSteps(started, template),
    })
    vi.spyOn(api, 'getOperation').mockResolvedValue(operation)
    vi.spyOn(api, 'imageReport').mockResolvedValue(
      makeReport({ operationId: 'op-ok' }),
    )
    const router = renderAt('/images/dotnet10/build?op=op-ok')

    expect(
      await screen.findByRole('heading', { name: /Сборка: .*1\.0\.0/ }),
    ).toBeInTheDocument()
    const done = await screen.findByText(`Готово: шаблон ${template}`)
    expect(done).toBeInTheDocument()
    expect(await screen.findByText('opencode v2.5.1')).toBeInTheDocument()
    expect(screen.getByText('Пройдено: 8')).toBeInTheDocument()
    expect(screen.getByText('Провалено: 0')).toBeInTheDocument()
    expect(screen.getByText('Пропущено: 3')).toBeInTheDocument()

    await waitFor(() => {
      for (const id of ['render', 'build', 'checks', 'template']) {
        expect(
          document.querySelector(`[data-stage-id="${id}"]`),
        ).toHaveAttribute('data-status', 'done')
      }
    })

    const resultRegion = screen.getByRole('region', {
      name: `Готово: шаблон ${template}`,
    })
    expect(
      within(resultRegion).getByRole('button', { name: 'Скачать журнал' }),
    ).toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Отменить' }),
    ).not.toBeInTheDocument()

    await user.click(
      within(resultRegion).getByRole('button', {
        name: 'Создать профиль запуска',
      }),
    )
    await waitFor(() =>
      expect(router.state.location.pathname).toBe('/runs/new'),
    )
    expect(router.state.location.href).toContain('image=dotnet10')

    await router.navigate({
      to: '/images/$imageId/build',
      params: { imageId: 'dotnet10' },
      search: { op: 'op-ok' },
    })
    const again = await screen.findByRole('region', {
      name: `Готово: шаблон ${template}`,
    })
    await user.click(within(again).getByRole('button', { name: 'К образу' }))
    await waitFor(() => expect(router.state.location.pathname).toBe('/images'))
    expect(router.state.location.href).toContain('image=dotnet10')
  })

  it('провал проверок: красная строка с числом провалов и вывод провалившихся', async () => {
    const started = Date.now() - 5_000
    const operation = makeOperation({
      id: 'op-checks-failed',
      status: 'failed',
      startedAt: iso(started),
      finishedAt: iso(started + 5_000),
      cancellable: false,
      error: {
        code: 'pipeline.checks_failed',
        params: { failed: 2, total: 11 },
        technical: '2 of 11 image checks failed',
        details: [],
        hints: [],
        output: '',
      },
      steps: succeededSteps(started, 'docker.io/library/dotnet10:1.0.0').map(
        (item) =>
          item.id === 'checks'
            ? { ...item, status: 'failed' as const }
            : item.id === 'template'
              ? {
                  ...item,
                  status: 'pending' as const,
                  startedAt: null,
                  finishedAt: null,
                  detail: {},
                }
              : item,
      ),
    })
    vi.spyOn(api, 'getOperation').mockResolvedValue(operation)
    vi.spyOn(api, 'imageReport').mockResolvedValue(
      makeReport({
        operationId: 'op-checks-failed',
        template: null,
        failed: 2,
        passed: 8,
        skipped: 1,
        checks: [
          { id: 'opencode-version', status: 'pass', detail: 'opencode v2.5.1' },
          {
            id: 'group.nuget',
            status: 'fail',
            detail: 'probe failed: timeout',
          },
          { id: 'node-version', status: 'fail', detail: 'node not found' },
        ],
      }),
    )
    renderAt('/images/dotnet10/build?op=op-checks-failed')

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Проверки образа не пройдены: 2 из 11',
    )
    expect(await screen.findByText('probe failed: timeout')).toBeInTheDocument()
    expect(screen.getByText('node not found')).toBeInTheDocument()
    expect(screen.getByText('Провалено: 2')).toBeInTheDocument()
    expect(screen.getByText('opencode v2.5.1')).toBeInTheDocument()
    await waitFor(() =>
      expect(
        document.querySelector('[data-stage-id="checks"]'),
      ).toHaveAttribute('data-status', 'failed'),
    )
  })

  it('ошибка CLI: карточка с кодом выхода, выводом, причиной и действием', async () => {
    const started = Date.now() - 5_000
    const operation = makeOperation({
      id: 'op-cli-error',
      status: 'failed',
      startedAt: iso(started),
      finishedAt: iso(started + 1_000),
      cancellable: false,
      error: {
        code: 'sbx.command_failed',
        params: {
          args: ['create', '--name', 'sbxstudio-build-dotnet10-demo00'],
          exitCode: 7,
        },
        technical: 'create: sbx exited with code 7',
        details: [
          { code: 'cli.sandbox_not_found.cause', params: { name: 'demo' } },
        ],
        hints: ['cli.sandbox_not_found.action'],
        output: 'error: unexpected failure\n',
      },
      steps: [
        step(
          'load',
          'step.render.load',
          'succeeded',
          iso(started),
          iso(started + 500),
        ),
        step(
          'build',
          'step.build',
          'failed',
          iso(started + 500),
          iso(started + 1_000),
        ),
      ],
    })
    vi.spyOn(api, 'getOperation').mockResolvedValue(operation)
    renderAt('/images/dotnet10/build?op=op-cli-error')

    expect(await screen.findByText('Код выхода: 7')).toBeInTheDocument()
    expect(screen.getByText('Вывод команды')).toBeInTheDocument()
    expect(screen.getByText(/error: unexpected failure/)).toBeInTheDocument()
    expect(screen.getByText(/Песочница «demo» не найдена/)).toBeInTheDocument()
    expect(screen.getByText(/Откройте раздел «Песочницы»/)).toBeInTheDocument()
  })
})

describe('BuildScreen — без операции', () => {
  it('показывает отчёт последней сборки и кнопку «Собрать»', async () => {
    vi.spyOn(api, 'imageReport').mockResolvedValue(makeReport())
    renderAt('/images/dotnet10/build')

    expect(
      await screen.findByRole('heading', { name: /Сборка: .*1\.0\.0/ }),
    ).toBeInTheDocument()
    expect(
      await screen.findByText(
        'Готово: шаблон docker.io/library/dotnet10:1.0.0',
      ),
    ).toBeInTheDocument()
    expect(await screen.findByText('opencode v2.5.1')).toBeInTheDocument()
    expect(screen.getByText('Пройдено: 8')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Собрать' })).toBeEnabled()
  })

  it('отчёт без шаблона: пометка, подмены версий и время последних проверок (T-3.9.7…9)', async () => {
    vi.spyOn(api, 'imageReport').mockResolvedValue(
      makeReport({
        template: null,
        templateSkipped: true,
        toolOverrides: { dotnet: '10.0.404' },
        checkedAt: '2026-12-16T10:05:00.000Z',
      }),
    )
    renderAt('/images/dotnet10/build')

    expect(await screen.findByText('Шаблон не создавался')).toBeInTheDocument()
    expect(screen.getByText('Временные подмены версий')).toBeInTheDocument()
    expect(screen.getByText('dotnet → 10.0.404')).toBeInTheDocument()
    expect(screen.getByText(/Последние проверки:/)).toBeInTheDocument()
    expect(screen.queryByText(/Готово: шаблон/)).not.toBeInTheDocument()
  })

  it('итог успешной сборки без шаблона: «Готово: шаблон не создавался»', async () => {
    const started = Date.now() - 5_000
    const steps = succeededSteps(started, '').map((item) =>
      item.id === 'template'
        ? { ...item, status: 'skipped' as const, detail: { skipped: true } }
        : item,
    )
    const operation = makeOperation({
      id: 'op-no-template',
      status: 'succeeded',
      startedAt: iso(started),
      finishedAt: iso(started + 5_000),
      createdAt: iso(started),
      cancellable: false,
      steps,
    })
    vi.spyOn(api, 'getOperation').mockResolvedValue(operation)
    vi.spyOn(api, 'imageReport').mockResolvedValue(
      makeReport({
        operationId: 'op-no-template',
        template: null,
        templateSkipped: true,
      }),
    )
    renderAt('/images/dotnet10/build?op=op-no-template')

    expect(
      await screen.findByRole('region', {
        name: 'Готово: шаблон не создавался',
      }),
    ).toBeInTheDocument()
    expect(await screen.findByText('Шаблон не создавался')).toBeInTheDocument()
  })

  it('«Скачать журнал» при сбое показывает карточку ошибки (T-3.13.55)', async () => {
    const user = userEvent.setup()
    const started = Date.now() - 5_000
    const template = 'docker.io/library/dotnet10:1.0.0'
    const operation = makeOperation({
      id: 'op-ok',
      status: 'succeeded',
      startedAt: iso(started),
      finishedAt: iso(started + 5_000),
      createdAt: iso(started),
      cancellable: false,
      steps: succeededSteps(started, template),
    })
    vi.spyOn(api, 'getOperation').mockResolvedValue(operation)
    vi.spyOn(api, 'imageReport').mockResolvedValue(
      makeReport({ operationId: 'op-ok' }),
    )
    vi.spyOn(api, 'logText').mockResolvedValue('')
    renderAt('/images/dotnet10/build?op=op-ok')

    const region = await screen.findByRole('region', {
      name: `Готово: шаблон ${template}`,
    })
    await user.click(
      within(region).getByRole('button', { name: 'Скачать журнал' }),
    )

    expect(
      await screen.findByText('Журнал операции пуст — скачивать нечего'),
    ).toBeInTheDocument()
  })

  it('пустое состояние: «Образ ещё не собирали»; «Собрать» открывает предпроверку и запускает сборку', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'imageReport').mockResolvedValue(null)
    vi.spyOn(api, 'preflightImage').mockResolvedValue({
      image: 'dotnet10',
      version: '1.0.0',
      rendered: true,
      checksScript: true,
      assets: [],
      downloadCount: 0,
      downloadBytes: 0,
      problems: [],
      ready: true,
    })
    const created = makeOperation({
      id: 'op-created',
      status: 'succeeded',
      startedAt: iso(Date.now() - 5_000),
      finishedAt: iso(Date.now()),
      cancellable: false,
      steps: succeededSteps(
        Date.now() - 5_000,
        'docker.io/library/dotnet10:1.0.0',
      ),
    })
    const buildImage = vi.spyOn(api, 'buildImage').mockResolvedValue(created)
    vi.spyOn(api, 'getOperation').mockResolvedValue(created)
    const router = renderAt('/images/dotnet10/build')

    expect(await screen.findByText('Образ ещё не собирали')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Собрать' }))
    const dialog = await screen.findByRole('dialog', {
      name: 'Проверка перед сборкой',
    })
    const confirm = within(dialog).getByRole('button', { name: 'Собрать' })
    await waitFor(() => expect(confirm).toBeEnabled())
    await user.click(confirm)

    await waitFor(() =>
      expect(buildImage).toHaveBeenCalledWith('dotnet10', { template: true }),
    )
    await waitFor(() =>
      expect(router.state.location.pathname).toBe('/images/dotnet10/build'),
    )
    expect(router.state.location.href).toContain('op=op-created')
  })
})
