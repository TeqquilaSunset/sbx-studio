// Тесты вкладки «Файлы» карточки песочницы (FR-SBX-06): таблица папки,
// стартовый путь, переход в папку, «Вверх» и хлебные крошки, остановленная
// песочница, ошибка пути и пустая папка.

import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, describe, expect, it, vi } from 'vitest'

import '@/app/i18n'
import '@/app/i18n-namespaces'
import { i18n } from '@/app/i18n'
import { ApiError, api } from '@/shared/api'
import type {
  SandboxDirEntry,
  SandboxDirListing,
  SandboxInfo,
} from '@/shared/api/contracts'
import { formatDateTime, formatSize } from '@/shared/lib/format'

import { SandboxFilesTab } from './SandboxFilesTab'

const STAMP = Math.floor(Date.UTC(2026, 11, 17, 10, 0, 0) / 1000)

function info(overrides: Partial<SandboxInfo> = {}): SandboxInfo {
  return {
    id: '883df483',
    createdAt: '2026-12-13T21:57:23+07:00',
    name: 'dotnet10',
    agent: 'shell',
    kits: ['docker.io/sbx/shell@sha256:8a4da'],
    state: 'running',
    createdVersion: 'v0.56.0',
    uptime: '1h',
    image: 'sandbox-kit-assembled:f077195d569e4632',
    imageDigest: 'sha256:0b8efc4b0495e63e',
    cpus: 2,
    memory: '2g',
    workspace: 'C:/work/proj',
    additionalWorkspaces: [],
    network: 'dotnet10',
    networkPolicy: { scope: 'sandbox' },
    proxy: {},
    detached: true,
    mcpGateway: null,
    mcpMode: 'dynamic',
    mcpServers: [],
    runtimeMounts: [],
    sessions: 0,
    daemonVersion: 'v0.56.0',
    daemonUptime: '1h',
    hostMounts: [],
    workingDir: '',
    effectiveWorkingDir: '/home/agent/workspace',
    ...overrides,
  }
}

function listing(
  path: string,
  parent: string | null,
  entries: SandboxDirEntry[],
): SandboxDirListing {
  return { sandbox: 'dotnet10', path, parent, entries }
}

function normalized(text: string): string {
  return text.replace(/\u00A0/g, ' ')
}

function renderTab(overrides: Partial<SandboxInfo> = {}, name = 'dotnet10') {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  return render(
    <QueryClientProvider client={client}>
      <SandboxFilesTab name={name} info={info(overrides)} />
    </QueryClientProvider>,
  )
}

afterEach(async () => {
  vi.restoreAllMocks()
  await i18n.changeLanguage('ru')
})

describe('SandboxFilesTab', () => {
  it('работающая песочница: таблица, записи и стартовый путь из effectiveWorkingDir', async () => {
    const listDir = vi.spyOn(api, 'listDir').mockResolvedValue(
      listing('/home/agent/workspace', '/home/agent', [
        { name: 'src', kind: 'dir', modifiedAt: STAMP },
        { name: 'README.md', kind: 'file', size: 1204, modifiedAt: STAMP - 60 },
        { name: 'bin', kind: 'link', target: 'usr/bin' },
        { name: 'sock', kind: 'other' },
      ]),
    )
    renderTab()

    expect(
      await screen.findByRole('table', { name: 'Файлы' }),
    ).toBeInTheDocument()
    expect(listDir).toHaveBeenCalledWith('dotnet10', '/home/agent/workspace')
    expect(screen.getByText('/home/agent/workspace')).toBeInTheDocument()
    expect(
      screen.getByRole('columnheader', { name: 'Имя' }),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('columnheader', { name: 'Размер' }),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('columnheader', { name: 'Изменён' }),
    ).toBeInTheDocument()

    expect(screen.getByRole('button', { name: 'src' })).toBeInTheDocument()

    const readme = screen.getByText('README.md')
    expect(readme).toHaveAttribute('title', 'файл')
    expect(readme).toHaveAttribute('aria-label', 'файл')
    const readmeRow = readme.closest('tr')
    expect(readmeRow).not.toBeNull()
    expect(
      within(readmeRow as HTMLElement).getByText(
        normalized(formatSize(1204, { lang: 'ru' })),
      ),
    ).toBeInTheDocument()
    expect(
      within(readmeRow as HTMLElement).getByText(
        normalized(
          formatDateTime(new Date((STAMP - 60) * 1000), { lang: 'ru' }),
        ),
      ),
    ).toBeInTheDocument()

    const link = screen.getByText('bin')
    expect(link).toHaveAttribute('title', 'ссылка')
    expect(screen.getByText('usr/bin')).toBeInTheDocument()
    expect(screen.getByText('sock')).toHaveAttribute('title', 'другое')
    expect(
      screen.getByText(
        /Только просмотр: выгрузка и загрузка файлов не входят в эту версию/,
      ),
    ).toBeInTheDocument()
  })

  it('клик по папке запрашивает её путь', async () => {
    const user = userEvent.setup()
    const listDir = vi
      .spyOn(api, 'listDir')
      .mockImplementation(async (_name, path) => {
        if (path === '/home/agent/workspace') {
          return listing('/home/agent/workspace', '/home/agent', [
            { name: 'src', kind: 'dir', modifiedAt: STAMP },
          ])
        }
        if (path === '/home/agent/workspace/src') {
          return listing('/home/agent/workspace/src', '/home/agent/workspace', [
            { name: 'main.ts', kind: 'file', size: 100, modifiedAt: STAMP },
          ])
        }
        throw new Error(`unexpected path ${path}`)
      })
    renderTab()

    await user.click(await screen.findByRole('button', { name: 'src' }))
    await waitFor(() =>
      expect(listDir).toHaveBeenCalledWith(
        'dotnet10',
        '/home/agent/workspace/src',
      ),
    )
    expect(await screen.findByText('main.ts')).toBeInTheDocument()
    expect(screen.getByText('/home/agent/workspace/src')).toBeInTheDocument()
  })

  it('«Вверх» возвращает к родителю и выключен в корне', async () => {
    const user = userEvent.setup()
    const listings: Record<string, SandboxDirListing> = {
      '/home/agent/workspace': listing(
        '/home/agent/workspace',
        '/home/agent',
        [],
      ),
      '/home/agent': listing('/home/agent', '/', []),
      '/': listing('/', null, []),
    }
    const listDir = vi
      .spyOn(api, 'listDir')
      .mockImplementation(async (_name, path) => {
        const item = listings[path]
        if (item === undefined) throw new Error(`unexpected path ${path}`)
        return item
      })
    renderTab()

    const up = await screen.findByRole('button', { name: 'Вверх' })
    expect(up).toBeEnabled()
    await user.click(up)
    await waitFor(() =>
      expect(listDir).toHaveBeenCalledWith('dotnet10', '/home/agent'),
    )

    await user.click(screen.getByRole('button', { name: '/' }))
    await waitFor(() => expect(listDir).toHaveBeenCalledWith('dotnet10', '/'))
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Вверх' })).toBeDisabled(),
    )
  })

  it('остановленная песочница: пояснение, примечание и ни одного запроса', async () => {
    const listDir = vi.spyOn(api, 'listDir')
    renderTab({ state: 'stopped' })

    expect(
      await screen.findByText(
        'Песочница остановлена — файлы внутри неё недоступны.',
      ),
    ).toBeInTheDocument()
    expect(
      screen.getByText(/Запустите песочницу, чтобы просматривать её файлы/),
    ).toBeInTheDocument()
    expect(
      screen.getByText(
        /Только просмотр: выгрузка и загрузка файлов не входят в эту версию/,
      ),
    ).toBeInTheDocument()
    expect(screen.queryByRole('table')).not.toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Вверх' }),
    ).not.toBeInTheDocument()
    await waitFor(() => expect(listDir).not.toHaveBeenCalled())
  })

  it('sandbox.files.not_found: сообщение, технический текст и рабочая кнопка «Вверх»', async () => {
    const user = userEvent.setup()
    const listDir = vi
      .spyOn(api, 'listDir')
      .mockImplementation(async (_name, path) => {
        if (path === '/home/agent/missing') {
          throw new ApiError(409, {
            code: 'sandbox.files.not_found',
            params: { path },
            technical: 'ENOENT: /home/agent/missing',
            details: [],
            hints: [],
            output: '',
          })
        }
        if (path === '/home/agent') {
          return listing('/home/agent', '/', [
            { name: 'workspace', kind: 'dir', modifiedAt: STAMP },
          ])
        }
        throw new Error(`unexpected path ${path}`)
      })
    renderTab({ effectiveWorkingDir: '/home/agent/missing' })

    expect(await screen.findByText('Папка не найдена')).toBeInTheDocument()
    expect(screen.getByText('ENOENT: /home/agent/missing')).toBeInTheDocument()
    const up = screen.getByRole('button', { name: 'Вверх' })
    expect(up).toBeEnabled()

    await user.click(up)
    await waitFor(() =>
      expect(listDir).toHaveBeenCalledWith('dotnet10', '/home/agent'),
    )
    expect(
      await screen.findByRole('button', { name: 'workspace' }),
    ).toBeInTheDocument()
  })

  it('пустая папка показывает card.files.empty', async () => {
    vi.spyOn(api, 'listDir').mockResolvedValue(
      listing('/home/agent/workspace', '/home/agent', []),
    )
    renderTab()

    expect(await screen.findByText('Папка пуста')).toBeInTheDocument()
    expect(screen.queryByRole('table')).not.toBeInTheDocument()
  })

  it('без effectiveWorkingDir открывает /home/agent', async () => {
    const listDir = vi
      .spyOn(api, 'listDir')
      .mockResolvedValue(listing('/home/agent', '/', []))
    renderTab({ effectiveWorkingDir: '' })

    await waitFor(() =>
      expect(listDir).toHaveBeenCalledWith('dotnet10', '/home/agent'),
    )
    expect(await screen.findByText('/home/agent')).toBeInTheDocument()
  })
})
