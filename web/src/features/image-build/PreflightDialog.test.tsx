// Тесты диалога «Проверка перед сборкой» (FR-IMG-08): ассеты и кэш,
// строка загрузки, замечания, состояние рендера и кнопка «Собрать» только
// при ready.

import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, describe, expect, it, vi } from 'vitest'

import '@/app/i18n'
import '@/app/i18n-namespaces'
import { api } from '@/shared/api'
import type { PreflightReport } from '@/shared/api/contracts'

import { PreflightDialog } from './PreflightDialog'

const baseReport = (patch: Partial<PreflightReport> = {}): PreflightReport => ({
  image: 'dotnet10',
  version: '1.0.0',
  rendered: true,
  checksScript: true,
  assets: [],
  downloadCount: 0,
  downloadBytes: 0,
  problems: [],
  ready: true,
  ...patch,
})

function renderDialog(props: {
  onClose?: () => void
  onBuild?: () => void
  onRender?: () => void
}) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  const onClose = props.onClose ?? vi.fn()
  const onBuild = props.onBuild ?? vi.fn()
  render(
    <QueryClientProvider client={client}>
      <PreflightDialog
        open
        onClose={onClose}
        imageId="dotnet10"
        onBuild={onBuild}
        {...(props.onRender ? { onRender: props.onRender } : {})}
      />
    </QueryClientProvider>,
  )
  return { onClose, onBuild }
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('PreflightDialog', () => {
  it('показывает ассеты, кэш и итог загрузки; кнопка «Собрать» запускает сборку при ready', async () => {
    const user = userEvent.setup()
    const report = baseReport({
      assets: [
        {
          target: 'assets/dotnet-sdk-10.0.405-linux-x64.tar.gz',
          digest: 'a'.repeat(64),
          algorithm: 'sha256',
          size: 10 * 1024 * 1024,
          cached: true,
        },
        {
          target: 'assets/node-v26.tar.gz',
          digest: 'b'.repeat(64),
          algorithm: 'sha256',
          size: 3 * 1024 * 1024,
          cached: false,
        },
      ],
      downloadCount: 1,
      downloadBytes: 3 * 1024 * 1024,
    })
    vi.spyOn(api, 'preflightImage').mockResolvedValue(report)
    const { onClose, onBuild } = renderDialog({})

    const cachedRow = (
      await screen.findByText(report.assets[0]!.target)
    ).closest('tr')
    expect(cachedRow).not.toBeNull()
    expect(
      within(cachedRow as HTMLElement).getByText('в кэше'),
    ).toBeInTheDocument()
    expect(
      within(cachedRow as HTMLElement).getByText(/10\sМБ/),
    ).toBeInTheDocument()

    const downloadRow = screen.getByText(report.assets[1]!.target).closest('tr')
    expect(downloadRow).not.toBeNull()
    expect(
      within(downloadRow as HTMLElement).getByText('будет скачан'),
    ).toBeInTheDocument()
    expect(
      within(downloadRow as HTMLElement).getByText(/3\sМБ/),
    ).toBeInTheDocument()

    expect(
      screen.getByText(/Будет скачано: 1 ассет, 3\sМБ/),
    ).toBeInTheDocument()
    expect(screen.getByText('Сценарий проверок:')).toBeInTheDocument()
    expect(screen.getByText('есть')).toBeInTheDocument()

    const buildButton = screen.getByRole('button', { name: 'Собрать' })
    expect(buildButton).toBeEnabled()
    await user.click(buildButton)
    expect(onClose).toHaveBeenCalledOnce()
    expect(onBuild).toHaveBeenCalledOnce()
  })

  it('без рендера объясняет и предлагает рендер; сборка выключена', async () => {
    const user = userEvent.setup()
    const onRender = vi.fn()
    vi.spyOn(api, 'preflightImage').mockResolvedValue(
      baseReport({
        rendered: false,
        checksScript: false,
        problems: [
          { code: 'render.not_rendered', params: { name: 'dotnet10' } },
        ],
        ready: false,
      }),
    )
    const { onBuild } = renderDialog({ onRender })

    expect(await screen.findByText('Сначала нужен рендер')).toBeInTheDocument()
    expect(
      screen.getByText('Для dotnet10 рендера ещё не было'),
    ).toBeInTheDocument()
    const buildButton = screen.getByRole('button', { name: 'Собрать' })
    expect(buildButton).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Рендер' })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Рендер' }))
    expect(onRender).toHaveBeenCalledOnce()
    expect(
      await screen.findByText(
        'Рендер запущен — когда он завершится, проверьте снова',
      ),
    ).toBeInTheDocument()
    expect(onBuild).not.toHaveBeenCalled()
  })

  it('показывает замечания и отсутствие сценария проверок; сборка выключена', async () => {
    vi.spyOn(api, 'preflightImage').mockResolvedValue(
      baseReport({
        checksScript: false,
        problems: [
          {
            code: 'render.kit.missing_file',
            params: { path: 'missing.txt' },
            file: 'missing.txt',
          },
        ],
        ready: false,
      }),
    )
    renderDialog({})

    expect(
      await screen.findByText('В ките нет обязательного файла missing.txt'),
    ).toBeInTheDocument()
    expect(screen.getByText('не найден')).toBeInTheDocument()
    const buildButton = screen.getByRole('button', { name: 'Собрать' })
    expect(buildButton).toBeDisabled()
    expect(buildButton).toHaveAttribute(
      'title',
      'Нет сценария проверок — выполните рендер заново',
    )
    expect(buildButton).toHaveAttribute(
      'aria-description',
      'Нет сценария проверок — выполните рендер заново',
    )
    expect(
      screen.getByText('Нет сценария проверок — выполните рендер заново'),
    ).toBeInTheDocument()
  })

  it('информационные замечания — значок Info нейтральный, ошибки — красный CircleAlert', async () => {
    vi.spyOn(api, 'preflightImage').mockResolvedValue(
      baseReport({
        problems: [
          {
            code: 'env.warning.proxy',
            params: { name: 'HTTP_PROXY' },
          },
          {
            code: 'render.kit.missing_file',
            params: { path: 'missing.txt' },
            file: 'missing.txt',
          },
        ],
        ready: false,
      }),
    )
    renderDialog({})

    await screen.findByText('В ките нет обязательного файла missing.txt')
    const info = document.querySelector('li .lucide-info')
    expect(info).not.toBeNull()
    expect(info).toHaveClass('text-fg-muted')
    const error = document.querySelector('li .lucide-circle-alert')
    expect(error).not.toBeNull()
    expect(error).toHaveClass('text-danger')
  })

  it('параметры сборки: флажок шаблона и подмена версии уходят в onBuild (T-3.9.7/8)', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'preflightImage').mockResolvedValue(baseReport())
    vi.spyOn(api, 'readImage').mockResolvedValue({
      document: {
        schema: 1,
        title: 'Демо',
        version: '1.0.0',
        agent: { kind: 'opencode' },
        tools: ['dotnet'],
        network: { groups: [], allow: [], deny: [], hostServices: [] },
        env: {},
        certificates: [],
        server: { autostart: true, port: 4096 },
      },
      hash: 'h1',
      modifiedAt: '2026-12-16T10:00:00.000Z',
    })
    vi.spyOn(api, 'getCatalog').mockResolvedValue({
      agents: [],
      tools: [
        {
          id: 'dotnet',
          title: '.NET SDK',
          summary: '',
          versionKind: 'metadata',
          versionParam: 'sdk',
          paramsSchema: {},
          defaultParams: {},
          releases: [
            { version: '10.0.405', default: true },
            { version: '10.0.404', default: false },
          ],
        },
        {
          id: 'python',
          title: 'Python',
          summary: '',
          versionKind: 'fixed',
          versionParam: null,
          paramsSchema: {},
          defaultParams: {},
          releases: [],
        },
      ],
    })
    const { onBuild } = renderDialog({})

    const checkbox = await screen.findByRole('checkbox', {
      name: 'Создать шаблон',
    })
    expect(checkbox).toBeChecked()
    const select = await screen.findByLabelText('Версия инструмента .NET SDK')
    expect(select).toHaveValue('')
    // У инструментов без выпусков выбора версии нет
    expect(
      screen.queryByLabelText('Версия инструмента Python'),
    ).not.toBeInTheDocument()

    await user.click(checkbox)
    await user.selectOptions(select, '10.0.404')
    await user.click(screen.getByRole('button', { name: 'Собрать' }))

    expect(onBuild).toHaveBeenCalledWith({
      template: false,
      toolOverrides: { dotnet: '10.0.404' },
    })
  })

  it('неизвестный размер загрузки показывает «размер неизвестен»', async () => {
    vi.spyOn(api, 'preflightImage').mockResolvedValue(
      baseReport({
        assets: [
          {
            target: 'assets/unknown.bin',
            digest: 'c'.repeat(64),
            algorithm: 'sha256',
            size: null,
            cached: false,
          },
        ],
        downloadCount: 1,
        downloadBytes: null,
      }),
    )
    renderDialog({})

    expect(
      await screen.findByText(/Будет скачано: 1 ассет, размер неизвестен/),
    ).toBeInTheDocument()
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Собрать' })).toBeEnabled(),
    )
  })
})
