// Тесты списка образов (T-2.2.2, FR-IMG-01, FR-GEN-07): колонки, поиск,
// фильтры, пустое состояние, переход к редактору и «неизвестно» в колонках
// состояния при недоступном окружении.

import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from '@tanstack/react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import '@/app/i18n'
import '@/app/i18n-namespaces'
import { i18n } from '@/app/i18n'
import { api } from '@/shared/api'
import type {
  BuildReport,
  DocumentEnvelope,
  DocumentSummary,
  PublicationView,
  SystemStatus,
  TarView,
  TemplateView,
} from '@/shared/api/contracts'
import type {
  EnvironmentHealth,
  HealthCheck,
} from '@/shared/api/domains/diagnostics'

import { ImageList } from './ImageList'
import { imageListInfoKey } from './image-list-info'

function summary(id: string, title: string): DocumentSummary {
  return {
    id,
    title,
    hash: `hash-${id}`,
    modifiedAt: '2026-12-16T10:00:00.000Z',
  }
}

function envelope(
  id: string,
  title: string,
  version: string,
  tools: unknown[],
): DocumentEnvelope {
  return {
    document: {
      schema: 1,
      title,
      version,
      agent: { kind: 'shell', release: null },
      tools,
      network: { groups: [], allow: [], deny: [], hostServices: [] },
      env: {},
      certificates: [],
      provider: null,
      server: { autostart: true, port: 4096 },
      instructions: null,
    },
    hash: `hash-${id}`,
    modifiedAt: '2026-12-16T10:00:00.000Z',
  }
}

const TEMPLATE_DOTNET: TemplateView = {
  reference: 'docker.io/library/dotnet10:1.0.0',
  repository: 'docker.io/library/dotnet10',
  tag: '1.0.0',
  digest: 'sha256:dotnet',
  size: 1024,
  flavor: null,
  createdAt: '2026-12-16T09:00:00.000Z',
  images: ['dotnet10'],
  sandboxes: ['dotnet10', 'sandbox-2'],
}

const TAR_DOTNET: TarView = {
  name: 'dotnet10-1.0.0.tar',
  size: 2048,
  createdAt: '2026-12-16T09:30:00.000Z',
  sha256: 'a'.repeat(64),
  passport: null,
  template: TEMPLATE_DOTNET.reference,
  image: 'dotnet10',
}

function report(
  passed: number,
  failed: number,
  builtAt = '2026-12-16T08:15:00.000Z',
): BuildReport {
  return {
    image: 'dotnet10',
    version: '1.0.0',
    builtAt,
    operationId: 'op-build',
    durationSec: 6,
    kitTag: 'kit-demo',
    template: 'docker.io/library/dotnet10:1.0.0',
    checks: [],
    passed,
    failed,
    skipped: 0,
    sandbox: 'sbxstudio-build-dotnet10-000000',
    toolOverrides: {},
    templateSkipped: false,
    checkedAt: null,
    checkedBy: null,
    sourceInputs: null,
  }
}

function mockRows() {
  vi.spyOn(api, 'listImages').mockResolvedValue([
    summary('dotnet10', '.NET 10'),
    summary('opencode', 'OpenCode'),
    summary('legacy', 'Старый образ'),
  ])
  vi.spyOn(api, 'readImage').mockImplementation(async (id) => {
    if (id === 'dotnet10') {
      return envelope('dotnet10', '.NET 10 SDK', '1.0.0', [
        { dotnet: {} },
        'python',
        'node',
      ])
    }
    if (id === 'opencode') {
      return envelope('opencode', 'OpenCode', '0.1.0', [])
    }
    return envelope('legacy', 'Старый образ', '0.9.9', ['python'])
  })
  vi.spyOn(api, 'listTemplates').mockResolvedValue([TEMPLATE_DOTNET])
  vi.spyOn(api, 'listTars').mockResolvedValue([TAR_DOTNET])
  vi.spyOn(api, 'publications').mockResolvedValue([])
  vi.spyOn(api, 'imageReport').mockImplementation(async (id) => {
    if (id === 'dotnet10') return report(8, 1)
    if (id === 'opencode') return report(3, 0)
    return report(1, 2)
  })
}

function status(overrides: Partial<SystemStatus> = {}): SystemStatus {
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

function check(id: string, state: HealthCheck['status']): HealthCheck {
  return {
    id,
    status: state,
    detail: { code: 'health.check.unknown', params: {} },
    problem: null,
    action: null,
    diagnoseId: null,
  }
}

function healthWith(daemon: HealthCheck['status']): EnvironmentHealth {
  const checks = [check('daemon', daemon), check('auth', 'ok')]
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
      ok: checks.filter((item) => item.status === 'ok').length,
      warn: checks.filter((item) => item.status === 'warn').length,
      fail: checks.filter((item) => item.status === 'fail').length,
      unknown: 0,
      skipped: 0,
    },
  }
}

function renderList(
  props: {
    onOpen?: (id: string) => void
    onCreate?: () => void
    client?: QueryClient
  } = {},
) {
  const client =
    props.client ??
    new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    })
  const onOpen = props.onOpen ?? vi.fn()
  const onCreate = props.onCreate ?? vi.fn()
  const rootRoute = createRootRoute({
    component: () => (
      <QueryClientProvider client={client}>
        <ImageList onOpen={onOpen} onCreate={onCreate} />
      </QueryClientProvider>
    ),
  })
  const distributionRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/distribution/tars',
    component: () => null,
  })
  const router = createRouter({
    routeTree: rootRoute.addChildren([distributionRoute]),
    history: createMemoryHistory({ initialEntries: ['/'] }),
  })
  render(<RouterProvider router={router} />)
  return { client, onOpen, onCreate }
}

function row(id: string): HTMLElement {
  const element = document.querySelector<HTMLElement>(`[data-image-id="${id}"]`)
  if (!element) throw new Error(`no row ${id}`)
  return element
}

afterEach(async () => {
  vi.restoreAllMocks()
  await i18n.changeLanguage('ru')
})

describe('ImageList — колонки и данные строк (T-2.2.2)', () => {
  it('показывает шаблон, тар, последние проверки, валидность и песочницы', async () => {
    mockRows()
    renderList()

    expect(await screen.findByText('.NET 10 SDK')).toBeInTheDocument()
    for (const column of [
      'Образ',
      'Версия',
      'Агент',
      'Инструменты',
      'Шаблон',
      'Тар',
      'Последние проверки',
      'Валидность',
      'Песочницы',
    ]) {
      expect(
        screen.getByRole('columnheader', { name: column }),
      ).toBeInTheDocument()
    }

    const dotnet = row('dotnet10')
    expect(
      within(dotnet).getByText('docker.io/library/dotnet10:1.0.0'),
    ).toBeInTheDocument()
    expect(within(dotnet).getByText('dotnet10-1.0.0.tar')).toBeInTheDocument()
    expect(
      within(dotnet).getByText('пройдено 8, провалено 1'),
    ).toBeInTheDocument()
    expect(within(dotnet).getByText('не проверялся')).toBeInTheDocument()
    expect(within(dotnet).getByText('2')).toBeInTheDocument()
    expect(within(dotnet).getByText(/dotnet, python, node/)).toBeInTheDocument()
    expect(
      within(dotnet).getByRole('link', { name: 'Раздача' }),
    ).toHaveAttribute('href', '/distribution/tars')

    const opencode = row('opencode')
    expect(within(opencode).getAllByText('нет')).toHaveLength(2)
    expect(
      within(opencode).getByText('пройдено 3, провалено 0'),
    ).toBeInTheDocument()
    expect(within(opencode).getByText('0')).toBeInTheDocument()
  })

  it('не путает свой список с DocumentSummary[] под ключом [library, images, list]', async () => {
    // До правки: ImageList клал ImageListInfo под общий ключ, а экраны
    // профиля и переменных — DocumentSummary[]; переход давал row.tools.length
    mockRows()
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    })
    const cached = [summary('dotnet10', '.NET 10')]
    client.setQueryData(['library', 'images', 'list'], cached)
    renderList({ client })

    expect(await screen.findByText('.NET 10 SDK')).toBeInTheDocument()
    expect(
      within(row('dotnet10')).getByText(/dotnet, python, node/),
    ).toBeInTheDocument()
    expect(client.getQueryData(['library', 'images', 'list'])).toBe(cached)
    expect(client.getQueryData(imageListInfoKey)).toHaveLength(3)
  })

  it('валидность: без результата проверки этого сеанса — «не проверялся»', async () => {
    mockRows()
    renderList()
    await screen.findByText('.NET 10 SDK')
    expect(
      within(row('dotnet10')).getByText('не проверялся'),
    ).toBeInTheDocument()
    expect(within(row('legacy')).getByText('не проверялся')).toBeInTheDocument()
  })

  it('валидность берётся из кеша проверки этого сеанса', async () => {
    mockRows()
    const okClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    })
    okClient.setQueryData(['library', 'images', 'dotnet10', 'validate'], {
      ok: true,
      issues: [],
    })
    renderList({ client: okClient })
    expect(await screen.findByText('.NET 10 SDK')).toBeInTheDocument()
    expect(within(row('dotnet10')).getByText('проверен')).toBeInTheDocument()

    cleanup()
    const failedClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    })
    failedClient.setQueryData(['library', 'images', 'legacy', 'validate'], {
      ok: false,
      issues: [],
    })
    renderList({ client: failedClient })
    expect(await screen.findByText('.NET 10 SDK')).toBeInTheDocument()
    expect(within(row('legacy')).getByText('есть ошибки')).toBeInTheDocument()
  })

  it('строка открывает редактор', async () => {
    const user = userEvent.setup()
    mockRows()
    const onOpen = vi.fn()
    renderList({ onOpen })
    await screen.findByText('.NET 10 SDK')

    await user.click(within(row('dotnet10')).getByText('.NET 10 SDK'))
    expect(onOpen).toHaveBeenCalledWith('dotnet10')

    onOpen.mockClear()
    await user.click(
      within(row('legacy')).getByRole('button', { name: 'Открыть' }),
    )
    expect(onOpen).toHaveBeenCalledWith('legacy')
  })
})

describe('ImageList — поиск, фильтры, пустое состояние', () => {
  it('ищет по названию, идентификатору и инструментам', async () => {
    const user = userEvent.setup()
    mockRows()
    renderList()
    await screen.findByText('.NET 10 SDK')

    const search = screen.getByLabelText('Поиск по образам')
    await user.type(search, 'python')
    expect(row('dotnet10')).toBeInTheDocument()
    expect(row('legacy')).toBeInTheDocument()
    expect(screen.queryByText('OpenCode')).not.toBeInTheDocument()

    await user.clear(search)
    await user.type(search, 'OpenCode')
    expect(row('opencode')).toBeInTheDocument()
    expect(screen.queryByText('.NET 10 SDK')).not.toBeInTheDocument()

    await user.clear(search)
    await user.type(search, 'legacy')
    expect(row('legacy')).toBeInTheDocument()
    expect(screen.queryByText('.NET 10 SDK')).not.toBeInTheDocument()
  })

  it('фильтры «есть шаблон», «нет шаблона» и «провалены проверки»', async () => {
    const user = userEvent.setup()
    mockRows()
    renderList()
    await screen.findByText('.NET 10 SDK')

    await user.click(screen.getByRole('radio', { name: 'Есть шаблон' }))
    expect(row('dotnet10')).toBeInTheDocument()
    expect(screen.queryByText('OpenCode')).not.toBeInTheDocument()
    expect(screen.queryByText('Старый образ')).not.toBeInTheDocument()

    await user.click(screen.getByRole('radio', { name: 'Нет шаблона' }))
    expect(screen.queryByText('.NET 10 SDK')).not.toBeInTheDocument()
    expect(row('opencode')).toBeInTheDocument()
    expect(row('legacy')).toBeInTheDocument()

    await user.click(screen.getByRole('radio', { name: 'Все' }))
    await user.click(
      screen.getByRole('checkbox', { name: 'Провалены проверки' }),
    )
    expect(row('dotnet10')).toBeInTheDocument()
    expect(screen.queryByText('OpenCode')).not.toBeInTheDocument()
    expect(row('legacy')).toBeInTheDocument()
  })

  it('пустое состояние после поиска: подсказка и сброс фильтров', async () => {
    const user = userEvent.setup()
    mockRows()
    renderList()
    await screen.findByText('.NET 10 SDK')

    await user.type(screen.getByLabelText('Поиск по образам'), 'no-such')
    expect(screen.getByText('Ничего не найдено')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Сбросить фильтры' }))
    expect(await screen.findByText('.NET 10 SDK')).toBeInTheDocument()
  })

  it('пустой список: объяснение и кнопка «Создать образ»', async () => {
    const user = userEvent.setup()
    mockRows()
    vi.spyOn(api, 'listImages').mockResolvedValue([])
    const onCreate = vi.fn()
    renderList({ onCreate })

    expect(await screen.findByText('Образов ещё нет')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Создать образ' }))
    expect(onCreate).toHaveBeenCalledTimes(1)
  })
})

describe('ImageList — недоступное окружение', () => {
  it('без sbx колонки шаблона и песочниц показывают «неизвестно» с подсказкой', async () => {
    mockRows()
    vi.spyOn(api, 'systemStatus').mockResolvedValue(
      status({
        sbx: null,
        warning: { code: 'sbx.not_found', params: {} },
      }),
    )
    vi.spyOn(api, 'getHealth').mockResolvedValue(healthWith('ok'))
    renderList()

    await screen.findByText('.NET 10 SDK')
    expect(
      await within(row('dotnet10')).findByTitle(/Шаблоны недоступны/),
    ).toHaveTextContent('неизвестно')
    expect(
      within(row('dotnet10')).getByTitle(/Песочницы неизвестны/),
    ).toHaveTextContent('неизвестно')
    // Тар и проверки читаются из библиотеки и остаются на экране
    expect(
      within(row('dotnet10')).getByText('dotnet10-1.0.0.tar'),
    ).toBeInTheDocument()
    expect(
      within(row('dotnet10')).getByText('пройдено 8, провалено 1'),
    ).toBeInTheDocument()
  })

  it('при остановленном демоне колонки шаблона и песочниц тоже «неизвестно»', async () => {
    mockRows()
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status())
    vi.spyOn(api, 'getHealth').mockResolvedValue(healthWith('fail'))
    renderList()

    await screen.findByText('.NET 10 SDK')
    expect(
      await within(row('dotnet10')).findByTitle(/Шаблоны недоступны/),
    ).toBeInTheDocument()
    expect(
      within(row('dotnet10')).getByTitle(/Песочницы неизвестны/),
    ).toBeInTheDocument()
  })
})

describe('ImageList — состояние образа и действия (T-3.9.5, T-3.9.2…4)', () => {
  it('показывает значок «Изменён после сборки» с подсказкой changedInputs', async () => {
    mockRows()
    vi.spyOn(api, 'listImageStates').mockResolvedValue([
      {
        id: 'dotnet10',
        version: '1.0.0',
        built: true,
        outdated: true,
        changedInputs: ['image', 'group:nuget'],
        lastBuiltAt: '2026-12-16T08:15:00.000Z',
        report: null,
        references: { profiles: [], sandboxes: [], tars: [], templates: [] },
      },
    ])
    renderList()

    await screen.findByText('.NET 10 SDK')
    const badge = within(row('dotnet10')).getByText('Изменён после сборки')
    expect(badge).toBeInTheDocument()
    expect(badge.closest('[title]')).toHaveAttribute(
      'title',
      'Состав отличается от собранного: image, group:nuget',
    )
    expect(
      within(row('opencode')).queryByText('Изменён после сборки'),
    ).not.toBeInTheDocument()
  })

  it('кнопки строки открывают диалоги дублирования и удаления', async () => {
    const user = userEvent.setup()
    mockRows()
    vi.spyOn(api, 'listImageStates').mockResolvedValue([])
    renderList()
    await screen.findByText('.NET 10 SDK')

    await user.click(
      within(row('dotnet10')).getByRole('button', { name: 'Дублировать' }),
    )
    expect(
      await screen.findByRole('dialog', {
        name: 'Дублировать образ dotnet10?',
      }),
    ).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Отменить' }))

    await user.click(
      within(row('dotnet10')).getByRole('button', { name: 'Удалить' }),
    )
    expect(
      await screen.findByRole('dialog', { name: 'Удалить образ dotnet10?' }),
    ).toBeInTheDocument()
  })

  it('показывает отметку публикации и устаревшей публикации', async () => {
    mockRows()
    const publications: PublicationView[] = [
      {
        store: 'corp-nexus',
        storeTitle: 'Корпоративный Nexus',
        image: 'dotnet10',
        version: '1.0.0',
        title: '.NET 10 SDK',
        reference: 'nexus.corp.local:8443/sbx/dotnet10:1.0.0',
        digest: null,
        size: null,
        publishedAt: '2026-12-13T08:07:42.000Z',
        stale: false,
      },
      {
        store: 'backup-tars',
        storeTitle: 'Резервные тары',
        image: 'opencode',
        version: '0.1.0',
        title: 'OpenCode',
        reference: 'https://nexus.corp.local/sbx-images/sbx/opencode/0.1.0.tar',
        digest: null,
        size: null,
        publishedAt: '2026-12-11T09:58:04.000Z',
        stale: true,
      },
    ]
    vi.spyOn(api, 'publications').mockResolvedValue(publications)
    renderList()

    await screen.findByText('.NET 10 SDK')
    const published = within(row('dotnet10')).getByText('Опубликован')
    expect(published).toBeInTheDocument()
    expect(published.closest('[title]')).toHaveAttribute(
      'title',
      'Опубликован в хранилищах: Корпоративный Nexus',
    )
    const stale = within(row('opencode')).getByText('Публикация устарела')
    expect(stale).toBeInTheDocument()
    expect(stale.closest('[title]')).toHaveAttribute(
      'title',
      'Опубликованная версия устарела после изменения образа (Резервные тары)',
    )
    expect(
      within(row('legacy')).queryByText('Опубликован'),
    ).not.toBeInTheDocument()
  })
})
