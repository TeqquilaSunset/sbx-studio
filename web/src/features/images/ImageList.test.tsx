// Тесты списка образов (T-2.2.2, T-3.12.21/37/15/22, FR-IMG-01,
// FR-GEN-07): колонки и состояние строки, ссылки «Шаблон и тар» и «Собрать»,
// меню «Ещё», поиск, фильтры, пустое состояние, переход к редактору и
// «неизвестно» в колонках состояния при недоступном окружении.

import { render, screen, waitFor, within } from '@testing-library/react'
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
import { ApiError, api } from '@/shared/api'
import type {
  BuildReport,
  DocumentEnvelope,
  DocumentSummary,
  ImageState,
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

function imageState(id: string, patch: Partial<ImageState> = {}): ImageState {
  return {
    id,
    version: '1.0.0',
    built: true,
    outdated: false,
    changedInputs: [],
    lastBuiltAt: '2026-12-16T08:15:00.000Z',
    report: null,
    references: { profiles: [], sandboxes: [], tars: [], templates: [] },
    ...patch,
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
    if (id === 'dotnet10') return report(8, 0)
    if (id === 'opencode') {
      throw new ApiError(404, {
        code: 'render.not_found',
        params: {},
        technical: 'no report',
        details: [],
        hints: [],
        output: '',
      })
    }
    return report(1, 2)
  })
  vi.spyOn(api, 'listImageStates').mockResolvedValue([
    imageState('dotnet10'),
    imageState('opencode', { built: false, lastBuiltAt: null }),
    imageState('legacy'),
  ])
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
    initialPath?: string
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
  const imagesRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/images',
    validateSearch: (
      search: Record<string, unknown>,
    ): {
      image?: string
      build?: string
      tab?: string
      state?: string
      placement?: string
    } => {
      const result: {
        image?: string
        build?: string
        tab?: string
        state?: string
        placement?: string
      } = {}
      if (typeof search.image === 'string' && search.image !== '') {
        result.image = search.image
      }
      if (typeof search.build === 'string' && search.build !== '') {
        result.build = search.build
      } else if (typeof search.build === 'number') {
        result.build = String(search.build)
      }
      if (typeof search.tab === 'string' && search.tab !== '') {
        result.tab = search.tab
      }
      if (
        typeof search.state === 'string' &&
        ['notBuilt', 'outdated', 'ready'].includes(search.state)
      ) {
        result.state = search.state
      }
      if (
        typeof search.placement === 'string' &&
        ['local', 'stored'].includes(search.placement)
      ) {
        result.placement = search.placement
      }
      return result
    },
    component: () => null,
  })
  const router = createRouter({
    routeTree: rootRoute.addChildren([distributionRoute, imagesRoute]),
    history: createMemoryHistory({
      initialEntries: [props.initialPath ?? '/'],
    }),
  })
  render(<RouterProvider router={router} />)
  return { client, onOpen, onCreate, router }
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

describe('ImageList — колонки и данные строк (T-2.2.2, T-3.12.21/37/15)', () => {
  it('показывает образ, шаблон, тар, хранилища и состояние с итогами проверок', async () => {
    mockRows()
    renderList()

    expect(await screen.findByText('.NET 10 SDK')).toBeInTheDocument()
    for (const column of [
      'Образ',
      'Шаблон sbx',
      'Тар',
      'В хранилищах',
      'Состояние',
      'Действия',
    ]) {
      expect(
        screen.getByRole('columnheader', { name: column }),
      ).toBeInTheDocument()
    }
    for (const removed of [
      'Версия',
      'Агент',
      'Инструменты',
      'Последние проверки',
      'Валидность',
      'Песочницы',
    ]) {
      expect(
        screen.queryByRole('columnheader', { name: removed }),
      ).not.toBeInTheDocument()
    }

    const dotnet = row('dotnet10')
    expect(within(dotnet).getByText('.NET 10 SDK')).toHaveAttribute(
      'title',
      '.NET 10 SDK',
    )
    expect(within(dotnet).getByText('dotnet10:1.0.0')).toBeInTheDocument()
    expect(within(dotnet).getByText('shell')).toBeInTheDocument()
    expect(within(dotnet).getByText('Инструментов: 3')).toBeInTheDocument()
    expect(within(dotnet).getAllByText('есть')).toHaveLength(2)
    const links = within(dotnet).getAllByRole('link', {
      name: 'Шаблон и тар',
    })
    expect(links).toHaveLength(2)
    for (const link of links) {
      expect(link).toHaveAttribute(
        'href',
        '/images?image=dotnet10&tab=templateTar',
      )
    }
    expect(within(dotnet).getByText('—')).toBeInTheDocument()
    expect(within(dotnet).getByText('Готов')).toBeInTheDocument()
    expect(within(dotnet).getByText('Проверки: 8 из 8')).toBeInTheDocument()
    expect(within(dotnet).getByText('Песочницы: 2')).toBeInTheDocument()

    const opencode = row('opencode')
    expect(within(opencode).getAllByText('нет')).toHaveLength(2)
    expect(within(opencode).getByText('Не собран')).toBeInTheDocument()
    expect(within(opencode).getByText('не проверялись')).toBeInTheDocument()
    expect(within(opencode).getByText('Песочниц: 0')).toBeInTheDocument()

    const legacy = row('legacy')
    expect(within(legacy).getByText('Ошибка smoke')).toBeInTheDocument()
    expect(within(legacy).getByText('Проверки: 1 из 3')).toBeInTheDocument()
    expect(within(legacy).getByText('Старый образ')).toBeInTheDocument()
    expect(within(legacy).getByText('Инструментов: 1')).toBeInTheDocument()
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
      within(row('dotnet10')).getByText('Инструментов: 3'),
    ).toBeInTheDocument()
    expect(client.getQueryData(['library', 'images', 'list'])).toBe(cached)
    expect(client.getQueryData(imageListInfoKey)).toHaveLength(3)
  })

  it('без данных о состоянии образы показывают «Неизвестно»', async () => {
    mockRows()
    vi.spyOn(api, 'listImageStates').mockRejectedValue(new Error('нет связи'))
    renderList()
    await screen.findByText('.NET 10 SDK')
    expect(within(row('dotnet10')).getByText('Неизвестно')).toBeInTheDocument()
    expect(within(row('legacy')).getByText('Неизвестно')).toBeInTheDocument()
  })

  it('состояние строки берётся из списка состояний образа', async () => {
    mockRows()
    vi.spyOn(api, 'listImageStates').mockResolvedValue([
      imageState('dotnet10', { built: true, outdated: false }),
      imageState('legacy', { built: false, outdated: false }),
    ])
    renderList()
    await screen.findByText('.NET 10 SDK')
    expect(within(row('dotnet10')).getByText('Готов')).toBeInTheDocument()
    expect(within(row('legacy')).getByText('Не собран')).toBeInTheDocument()
    expect(within(row('opencode')).getByText('Неизвестно')).toBeInTheDocument()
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

  it('две независимые группы фильтров — состояние и положение — комбинируются', async () => {
    const user = userEvent.setup()
    mockRows()
    vi.spyOn(api, 'listImageStates').mockResolvedValue([
      imageState('dotnet10'),
      imageState('opencode', { built: false, lastBuiltAt: null }),
      imageState('legacy', { outdated: true, changedInputs: ['image'] }),
    ])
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
    const { router } = renderList()
    await screen.findByText('.NET 10 SDK')

    const stateGroup = () => screen.getByRole('group', { name: 'Состояние' })
    const placementGroup = () =>
      screen.getByRole('group', { name: 'Положение' })
    const stateButton = (name: string) =>
      within(stateGroup()).getByRole('button', { name })
    const placementButton = (name: string) =>
      within(placementGroup()).getByRole('button', { name })

    await user.click(stateButton('Не собраны'))
    expect(stateButton('Не собраны')).toHaveAttribute('aria-pressed', 'true')
    expect(router.state.location.search).toEqual({ state: 'notBuilt' })
    expect(row('opencode')).toBeInTheDocument()
    expect(screen.queryByText('.NET 10 SDK')).not.toBeInTheDocument()
    expect(screen.queryByText('Старый образ')).not.toBeInTheDocument()

    // Комбинация: «Не собраны» и «В хранилище» вместе
    await user.click(placementButton('В хранилище'))
    expect(placementButton('В хранилище')).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    expect(router.state.location.search).toEqual({
      state: 'notBuilt',
      placement: 'stored',
    })
    expect(row('opencode')).toBeInTheDocument()
    expect(screen.queryByText('.NET 10 SDK')).not.toBeInTheDocument()

    // Комбинация: «Готовы» и «В хранилище» — тоже возможна
    await user.click(stateButton('Готовы'))
    expect(router.state.location.search).toEqual({
      state: 'ready',
      placement: 'stored',
    })
    expect(row('dotnet10')).toBeInTheDocument()
    expect(screen.queryByText('OpenCode')).not.toBeInTheDocument()
    expect(screen.queryByText('Старый образ')).not.toBeInTheDocument()

    // Положение «Локальные» с состоянием «Готовы»
    await user.click(placementButton('Локальные'))
    expect(router.state.location.search).toEqual({
      state: 'ready',
      placement: 'local',
    })
    expect(row('dotnet10')).toBeInTheDocument()
    expect(screen.queryByText('OpenCode')).not.toBeInTheDocument()

    await user.click(placementButton('Все'))
    expect(router.state.location.search).toEqual({ state: 'ready' })
    expect(row('dotnet10')).toBeInTheDocument()
    expect(screen.queryByText('OpenCode')).not.toBeInTheDocument()

    await user.click(stateButton('Изменены'))
    expect(router.state.location.search).toEqual({ state: 'outdated' })
    expect(row('legacy')).toBeInTheDocument()
    expect(screen.queryByText('.NET 10 SDK')).not.toBeInTheDocument()

    await user.click(stateButton('Все'))
    expect(router.state.location.search).toEqual({})
    expect(row('dotnet10')).toBeInTheDocument()
    expect(row('opencode')).toBeInTheDocument()
    expect(row('legacy')).toBeInTheDocument()
  })

  it('состояние фильтра читается из адреса', async () => {
    mockRows()
    vi.spyOn(api, 'listImageStates').mockResolvedValue([
      imageState('dotnet10'),
      imageState('opencode', { built: false, lastBuiltAt: null }),
      imageState('legacy', { outdated: true, changedInputs: ['image'] }),
    ])
    renderList({ initialPath: '/images?state=ready' })
    await screen.findByText('.NET 10 SDK')

    expect(row('dotnet10')).toBeInTheDocument()
    expect(screen.queryByText('OpenCode')).not.toBeInTheDocument()
    expect(screen.queryByText('Старый образ')).not.toBeInTheDocument()
    expect(
      within(screen.getByRole('group', { name: 'Состояние' })).getByRole(
        'button',
        { name: 'Готовы' },
      ),
    ).toHaveAttribute('aria-pressed', 'true')
  })

  it('при ошибке списка состояний фильтры состояния недоступны', async () => {
    mockRows()
    vi.spyOn(api, 'listImageStates').mockRejectedValue(new Error('нет связи'))
    renderList()
    await screen.findByText('.NET 10 SDK')

    const stateGroup = screen.getByRole('group', { name: 'Состояние' })
    const placementGroup = screen.getByRole('group', { name: 'Положение' })
    for (const name of ['Не собраны', 'Изменены', 'Готовы']) {
      const button = within(stateGroup).getByRole('button', { name })
      expect(button).toBeDisabled()
      expect(button).toHaveAttribute(
        'title',
        'Состояние образов недоступно: список состояний не прочитан',
      )
      // Причина недоступности — и для программ чтения (P3-«Доступность»-6)
      expect(button).toHaveAttribute(
        'aria-description',
        'Состояние образов недоступно: список состояний не прочитан',
      )
    }
    expect(
      within(stateGroup).getByRole('button', { name: 'Все' }),
    ).toBeEnabled()
    for (const name of ['Все', 'Локальные', 'В хранилище']) {
      expect(within(placementGroup).getByRole('button', { name })).toBeEnabled()
    }
  })

  it('пустое состояние после поиска: подсказка и сброс фильтров', async () => {
    const user = userEvent.setup()
    mockRows()
    renderList()
    await screen.findByText('.NET 10 SDK')

    await user.click(
      within(screen.getByRole('group', { name: 'Состояние' })).getByRole(
        'button',
        { name: 'Не собраны' },
      ),
    )
    await user.type(screen.getByLabelText('Поиск по образам'), 'dotnet')
    expect(screen.getByText('Ничего не найдено')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Сбросить фильтры' }))
    expect(await screen.findByText('.NET 10 SDK')).toBeInTheDocument()
    expect(
      within(screen.getByRole('group', { name: 'Состояние' })).getByRole(
        'button',
        { name: 'Все' },
      ),
    ).toHaveAttribute('aria-pressed', 'true')
    expect(
      within(screen.getByRole('group', { name: 'Положение' })).getByRole(
        'button',
        { name: 'Все' },
      ),
    ).toHaveAttribute('aria-pressed', 'true')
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
    expect(within(row('dotnet10')).getByText('есть')).toBeInTheDocument()
    expect(
      within(row('dotnet10')).getByText('Проверки: 8 из 8'),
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

describe('ImageList — состояние образа, ссылки и действия (T-3.12.21/37/22, T-3.9.5, T-3.9.2…4)', () => {
  it('показывает значок «Изменён» с подсказкой changedInputs', async () => {
    mockRows()
    vi.spyOn(api, 'listImageStates').mockResolvedValue([
      imageState('dotnet10', {
        outdated: true,
        changedInputs: ['image', 'group:nuget'],
      }),
      imageState('opencode', { built: false }),
      imageState('legacy'),
    ])
    renderList()

    await screen.findByText('.NET 10 SDK')
    const badge = within(row('dotnet10')).getByText('Изменён')
    expect(badge).toBeInTheDocument()
    expect(badge.closest('[title]')).toHaveAttribute(
      'title',
      'Состав отличается от собранного: image, group:nuget',
    )
    expect(
      within(row('opencode')).queryByText('Изменён'),
    ).not.toBeInTheDocument()
  })

  it('«Собрать» есть у несобранного и изменённого образа и ведёт на предпроверку', async () => {
    const user = userEvent.setup()
    mockRows()
    vi.spyOn(api, 'listImageStates').mockResolvedValue([
      imageState('dotnet10'),
      imageState('opencode', { built: false }),
      imageState('legacy', { outdated: true, changedInputs: ['image'] }),
    ])
    const { router } = renderList()

    await screen.findByText('.NET 10 SDK')
    expect(
      within(row('dotnet10')).queryByRole('link', { name: 'Собрать' }),
    ).not.toBeInTheDocument()
    const opencodeBuild = within(row('opencode')).getByRole('link', {
      name: 'Собрать',
    })
    expect(opencodeBuild.getAttribute('href')).toMatch(
      /^\/images\?image=opencode&build=/,
    )
    // В каждой строке кнопка вторичная: основная кнопка на экране одна
    expect(opencodeBuild).toHaveClass('bg-surface')
    expect(opencodeBuild).not.toHaveClass('bg-fg')
    const legacyBuild = within(row('legacy')).getByRole('link', {
      name: 'Собрать',
    })
    expect(legacyBuild.getAttribute('href')).toMatch(
      /^\/images\?image=legacy&build=/,
    )

    await user.click(opencodeBuild)
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/images')
      expect(router.state.location.search).toMatchObject({
        image: 'opencode',
        build: '1',
      })
    })
  })

  it('меню «Ещё» открывает диалоги дублирования, переименования и удаления', async () => {
    const user = userEvent.setup()
    mockRows()
    renderList()
    await screen.findByText('.NET 10 SDK')

    const more = within(row('dotnet10')).getByRole('button', {
      name: 'Ещё: Действия с образом «.NET 10 SDK»',
    })
    await user.click(more)
    expect(
      await screen.findByRole('menu', {
        name: 'Действия с образом «.NET 10 SDK»',
      }),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('menuitem', { name: 'Дублировать…' }),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('menuitem', { name: 'Переименовать…' }),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('menuitem', { name: 'Удалить…' }),
    ).toBeInTheDocument()

    await user.click(screen.getByRole('menuitem', { name: 'Дублировать…' }))
    expect(
      await screen.findByRole('dialog', {
        name: 'Дублировать образ dotnet10?',
      }),
    ).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Отменить' }))

    await user.click(more)
    await user.click(
      await screen.findByRole('menuitem', { name: 'Переименовать…' }),
    )
    const renameDialog = await screen.findByRole('dialog', {
      name: 'Переименовать образ dotnet10?',
    })
    expect(
      within(renameDialog).getByLabelText('Новое имя файла'),
    ).toBeInTheDocument()
    await user.click(
      within(renameDialog).getByRole('button', { name: 'Отменить' }),
    )

    await user.click(more)
    await user.click(await screen.findByRole('menuitem', { name: 'Удалить…' }))
    expect(
      await screen.findByRole('dialog', { name: 'Удалить образ dotnet10?' }),
    ).toBeInTheDocument()
  })

  it('показывает хранилища публикаций и пометку устаревшей публикации', async () => {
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
    const published = within(row('dotnet10')).getByText('Корпоративный Nexus')
    expect(published).toBeInTheDocument()
    expect(published.closest('[title]')).toHaveAttribute(
      'title',
      'Опубликован в хранилищах: Корпоративный Nexus',
    )
    expect(
      within(row('dotnet10')).queryByText('Публикация устарела'),
    ).not.toBeInTheDocument()

    expect(
      within(row('opencode')).getByText('Резервные тары'),
    ).toBeInTheDocument()
    const stale = within(row('opencode')).getByText('Публикация устарела')
    expect(stale).toBeInTheDocument()
    expect(stale.closest('[title]')).toHaveAttribute(
      'title',
      'Опубликованная версия устарела после изменения образа (Резервные тары)',
    )
    expect(within(row('legacy')).getByText('—')).toBeInTheDocument()
  })

  it('колонка действий закреплена справа', async () => {
    mockRows()
    renderList()
    await screen.findByText('.NET 10 SDK')

    expect(row('dotnet10')).toHaveClass('group')
    const more = within(row('dotnet10')).getByRole('button', { name: /^Ещё/ })
    const cell = more.closest('td')
    expect(cell).toHaveClass(
      'sticky',
      'right-0',
      'z-10',
      'bg-surface',
      'group-hover:bg-surface-2',
    )
    expect(screen.getByRole('columnheader', { name: 'Действия' })).toHaveClass(
      'sticky',
      'right-0',
      'z-10',
      'bg-surface',
    )
  })

  it('вторая строка состояния показывает «Ошибка проверки» после проваленной проверки', async () => {
    mockRows()
    const client = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    })
    client.setQueryData(['library', 'images', 'legacy', 'validate'], {
      ok: false,
      issues: [{ code: 'schema.field_invalid', params: {} }],
    })
    renderList({ client })
    await screen.findByText('.NET 10 SDK')

    const failure = within(row('legacy')).getByText('Ошибка проверки')
    expect(failure).toHaveClass('text-danger')
    expect(
      within(row('dotnet10')).queryByText('Ошибка проверки'),
    ).not.toBeInTheDocument()
  })
})
