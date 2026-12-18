// Тесты вкладки «Состояние» (FR-SBX-06): подписи и значения всех сведений
// `sbx inspect`, пустые и null-поля не выводятся, состояние — с меткой.

import { render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import '@/app/i18n'
import '@/app/i18n-namespaces'
import { i18n } from '@/app/i18n'
import { api } from '@/shared/api'
import type { SandboxInfo } from '@/shared/api/contracts'

import { SandboxStateTab } from './SandboxStateTab'

function renderTab(value: SandboxInfo) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  return render(
    <QueryClientProvider client={client}>
      <SandboxStateTab info={value} />
    </QueryClientProvider>,
  )
}

beforeEach(() => {
  // Блок томов грузится отдельно: здесь он не нужен — запрос остаётся в ожидании.
  vi.spyOn(api, 'listVolumes').mockReturnValue(new Promise(() => {}))
})

function info(overrides: Partial<SandboxInfo> = {}): SandboxInfo {
  return {
    id: '883df483-cba0-42fd-8b11-867d7eb80521',
    createdAt: '2026-12-13T21:57:23+07:00',
    name: 'dotnet10',
    agent: 'opencode',
    kits: ['docker.io/sbx/shell@sha256:8a4da', 'docker.io/sbx/kit:1'],
    state: 'running',
    createdVersion: 'v0.56.0',
    uptime: '2h',
    image: 'sandbox-kit-assembled:f077195d569e4632',
    imageDigest: 'sha256:0b8efc4b0495e63e',
    cpus: 2,
    memory: '2g',
    workspace: 'C:/work/proj',
    additionalWorkspaces: [
      {
        dir: 'C:/work/libs',
        target: '/home/agent/libs',
        readOnly: true,
      },
    ],
    network: 'dotnet10',
    networkPolicy: { scope: 'sandbox' },
    proxy: { http_proxy: 'http://proxy:8080' },
    detached: true,
    mcpGateway: 'http://127.0.0.1:9000',
    mcpMode: 'dynamic',
    mcpServers: ['files', 'git'],
    runtimeMounts: ['/run/a', '/run/b'],
    sessions: 3,
    daemonVersion: 'v0.56.0',
    daemonUptime: '1h',
    hostMounts: [
      {
        containerTarget: '/c/Users/User/Documents/sbx-workspaces/dotnet10',
        hostPath: 'C:\\Users\\User\\Documents\\sbx-workspaces\\dotnet10',
        readOnly: false,
      },
    ],
    workingDir: '/workspace',
    effectiveWorkingDir: '/c/Users/User/Documents/sbx-workspaces/dotnet10',
    ...overrides,
  }
}

afterEach(async () => {
  vi.restoreAllMocks()
  await i18n.changeLanguage('ru')
})

describe('SandboxStateTab (FR-SBX-06)', () => {
  it('выводит подписи и значения заполненной карточки', () => {
    renderTab(info())

    expect(screen.getByText('Состояние')).toBeInTheDocument()
    const badge = screen.getByText('работает')
    expect(badge.closest('[data-tone="success"]')).not.toBeNull()

    expect(screen.getByText('Идентификатор')).toBeInTheDocument()
    expect(
      screen.getByText('883df483-cba0-42fd-8b11-867d7eb80521'),
    ).toBeInTheDocument()
    expect(screen.getByText('Агент')).toBeInTheDocument()
    expect(screen.getByText('opencode')).toBeInTheDocument()
    expect(screen.getByText('Образ')).toBeInTheDocument()
    expect(
      screen.getByText('sandbox-kit-assembled:f077195d569e4632'),
    ).toBeInTheDocument()
    expect(screen.getByText('Digest')).toBeInTheDocument()
    expect(screen.getByText('sha256:0b8efc4b0495e63e')).toBeInTheDocument()
    expect(screen.getByText('Рабочая папка')).toBeInTheDocument()
    expect(screen.getByText('C:/work/proj')).toBeInTheDocument()
    expect(screen.getByText('Дополнительные папки')).toBeInTheDocument()
    expect(
      screen.getByText('C:/work/libs → /home/agent/libs (только чтение)'),
    ).toBeInTheDocument()
    expect(screen.getByText('Монтирования хоста')).toBeInTheDocument()
    expect(
      screen.getByText(
        'C:\\Users\\User\\Documents\\sbx-workspaces\\dotnet10 → /c/Users/User/Documents/sbx-workspaces/dotnet10',
      ),
    ).toBeInTheDocument()
    expect(screen.getByText('Отсоединена')).toBeInTheDocument()
    expect(screen.getByText('да')).toBeInTheDocument()
    expect(screen.getByText('Kits')).toBeInTheDocument()
    expect(
      screen.getByText('docker.io/sbx/shell@sha256:8a4da, docker.io/sbx/kit:1'),
    ).toBeInTheDocument()
    expect(screen.getByText('Процессоры')).toBeInTheDocument()
    expect(screen.getByText('2')).toBeInTheDocument()
    expect(screen.getByText('Память')).toBeInTheDocument()
    expect(screen.getByText('Сеансы')).toBeInTheDocument()
    expect(screen.getByText('3')).toBeInTheDocument()
    expect(screen.getByText('Политика сети')).toBeInTheDocument()
    expect(screen.getByText('{"scope":"sandbox"}')).toBeInTheDocument()
    expect(screen.getByText('Прокси')).toBeInTheDocument()
    expect(
      screen.getByText('{"http_proxy":"http://proxy:8080"}'),
    ).toBeInTheDocument()
    expect(screen.getByText('Шлюз MCP')).toBeInTheDocument()
    expect(screen.getByText('Режим MCP')).toBeInTheDocument()
    expect(screen.getByText('dynamic')).toBeInTheDocument()
    expect(screen.getByText('Серверы MCP')).toBeInTheDocument()
    expect(screen.getByText('files, git')).toBeInTheDocument()
    expect(
      screen.getByText('Монтирования времени выполнения'),
    ).toBeInTheDocument()
    expect(screen.getByText('/run/a, /run/b')).toBeInTheDocument()
    expect(screen.getByText('Создана')).toBeInTheDocument()
    expect(screen.getByText('Версия создания')).toBeInTheDocument()
    expect(screen.getByText('Версия демона')).toBeInTheDocument()
    expect(screen.getByText('Время работы демона')).toBeInTheDocument()
  })

  it('пропускает пустые строки, null и пустые списки', () => {
    renderTab(
      info({
        state: 'stopped',
        detached: false,
        uptime: null,
        createdAt: '',
        id: '',
        agent: '',
        image: '',
        imageDigest: '',
        kits: [],
        createdVersion: '',
        daemonVersion: '',
        daemonUptime: null,
        cpus: null,
        memory: null,
        sessions: null,
        workspace: '',
        workingDir: '',
        effectiveWorkingDir: '',
        additionalWorkspaces: [],
        hostMounts: [],
        runtimeMounts: [],
        network: '',
        mcpGateway: null,
        mcpMode: null,
        mcpServers: [],
      }),
    )

    expect(screen.getByText('остановлена')).toBeInTheDocument()
    expect(screen.getByText('нет')).toBeInTheDocument()
    for (const label of [
      'Время работы',
      'Создана',
      'Идентификатор',
      'Агент',
      'Образ',
      'Digest',
      'Kits',
      'Версия создания',
      'Версия демона',
      'Время работы демона',
      'Процессоры',
      'Память',
      'Сеансы',
      'Рабочая папка',
      'Рабочий каталог',
      'Фактический рабочий каталог',
      'Дополнительные папки',
      'Монтирования хоста',
      'Монтирования времени выполнения',
      'Сеть',
      'Шлюз MCP',
      'Режим MCP',
      'Серверы MCP',
    ]) {
      expect(screen.queryByText(label)).not.toBeInTheDocument()
    }
  })
})
