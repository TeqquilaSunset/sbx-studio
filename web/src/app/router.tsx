import {
  Navigate,
  createRootRoute,
  createRoute,
  createRouter,
  redirect,
  type RouterHistory,
} from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'

import { AppRoot } from '@/app/root'
import { CatalogRoute } from '@/pages/catalog'
import { catalogSearchSchema } from '@/features/catalog/model'
import { CertificatesPage } from '@/features/certificates/CertificatesPage'
import {
  ProviderEditPage,
  ProviderNewPage,
} from '@/features/providers/ProviderEditor'
import { ProvidersPage } from '@/features/providers/ProvidersPage'
import { SecretsPage } from '@/features/environment/SecretsPage'
import { VariablesPage } from '@/features/environment/VariablesPage'
import { DaemonLogPage } from '@/pages/daemon-log'
import { DiagnosticsPage } from '@/pages/diagnostics'
import { DistributionPage } from '@/pages/distribution'
import { DistributionBuildsPage } from '@/pages/distribution-builds'
import { GalleryPage } from '@/pages/gallery'
import { ImageBuildPage } from '@/pages/image-build'
import { ImageNewPage } from '@/pages/image-new'
import { ImagesPage } from '@/pages/images'
import { LibraryRoute } from '@/pages/library'
import { LaunchStatusPage } from '@/pages/launch-status'
import { LoginPage } from '@/pages/login'
import { McpPage } from '@/pages/mcp'
import { NetworkPage } from '@/pages/network'
import { OverviewPage } from '@/pages/overview'
import { OperationsPage } from '@/pages/operations'
import { OnboardingPage } from '@/pages/onboarding'
import { OperationDetailPage } from '@/pages/operation-detail'
import { RunEditPage } from '@/pages/run-edit'
import { RunNewPage } from '@/pages/run-new'
import { RunsPage } from '@/pages/runs'
import { SbxSettingsPage } from '@/pages/sbx-settings'
import { SandboxDetailPage } from '@/pages/sandbox-detail'
import { SandboxesPage } from '@/pages/sandboxes'
import { SettingsPage } from '@/pages/settings'
import { SkillsPage } from '@/pages/skills'
import { StoreCatalogRoute } from '@/pages/store-catalog'
import { StoresPage } from '@/pages/stores'
import { VolumesPage } from '@/pages/volumes'
import { useInterfaceMode } from '@/features/shell/interface-mode'
import { attachNavigationTracker } from '@/features/shell/navigation-tracker'
import {
  LoadingState,
  PageNotFoundState,
  RenderErrorState,
} from '@/features/shell/states'
import { ThemeProvider } from '@/shared/lib/theme-context'
import {
  parseOperationStatusFilter,
  type OperationStatusFilter,
} from '@/features/operations/list-query'

/** Обзор: в режиме сотрудника `/` перенаправляет в каталог (FR-APP-11,
 *  13.11.2); пока настройки читаются, обзор не мелькает. В полном — обзор */
function OverviewRoute() {
  const mode = useInterfaceMode()
  const { t } = useTranslation('shell')
  if (mode === 'simple') return <Navigate to="/catalog" replace />
  if (mode === 'unknown') return <LoadingState label={t('states.loading')} />
  return <OverviewPage />
}

/** Свежее дерево маршрутов: отдельный экземпляр на каждый маршрутизатор */
function buildRouteTree() {
  // Тема и акцент дизайн-системы — на всём дереве (T-1.7.1)
  const rootRoute = createRootRoute({
    component: () => (
      <ThemeProvider>
        <AppRoot />
      </ThemeProvider>
    ),
  })

  const overviewRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/',
    component: OverviewRoute,
  })

  // Каталог готовых образов (SC-34, T-3.14.5): поиск и сортировка в адресе
  const catalogRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/catalog',
    validateSearch: catalogSearchSchema,
    component: CatalogRoute,
  })

  const settingsRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/settings',
    component: SettingsPage,
  })

  // Настройки sbx (SC-22, T-3.6.9…T-3.6.11, FR-SET-01…05)
  const sbxSettingsRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/settings/sbx',
    component: SbxSettingsPage,
  })

  // Витрина компонентов дизайн-системы (T-1.7.2) — только в разработке
  const galleryRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/gallery',
    component: GalleryPage,
  })

  const operationsRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/operations',
    validateSearch: (
      search: Record<string, unknown>,
    ): { q?: string; status?: OperationStatusFilter } => {
      const result: { q?: string; status?: OperationStatusFilter } = {}
      if (typeof search['q'] === 'string' && search['q'] !== '') {
        result.q = search['q']
      }
      const status = parseOperationStatusFilter(search['status'])
      if (status !== 'all') result.status = status
      return result
    },
    component: OperationsPage,
  })

  const operationDetailRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/operations/$id',
    component: OperationDetailPage,
  })

  // Сетевые группы (T-1.8.2) и вкладки «Сети» (T-3.12.29): groups | access | log
  const networkRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/network',
    validateSearch: (search: Record<string, unknown>): { tab?: string } =>
      typeof search.tab === 'string' &&
      ['groups', 'access', 'log'].includes(search.tab)
        ? { tab: search.tab }
        : {},
    component: NetworkPage,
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
    component: ImagesPage,
  })

  // Мастер создания образа — свой маршрут (T-3.12.18): возврат браузером
  // попадает прямо в мастер, черновик хранится до конца сеанса вкладки
  const imageNewRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/images/new',
    component: ImageNewPage,
  })

  // Библиотека целиком одним видом, только чтение (SC-33, T-3.11.15)
  const libraryRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/library',
    component: LibraryRoute,
  })

  // Экран сборки образа (SC-10, T-2.3.11); необязательный `op` — операция
  const imageBuildRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/images/$imageId/build',
    validateSearch: (search: Record<string, unknown>): { op?: string } =>
      typeof search['op'] === 'string' ? { op: search['op'] } : {},
    component: ImageBuildPage,
  })

  // Раздача (SC-20, SC-11, T-2.3.6…10): тары и шаблоны sbx
  const distributionRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/distribution/tars',
    validateSearch: (search: Record<string, unknown>): { import?: string } =>
      typeof search.import === 'string' && search.import !== ''
        ? { import: search.import }
        : {},
    component: DistributionPage,
  })

  // История сборок (SC-30, T-3.5.5): записи, журналы и трассировки
  const distributionBuildsRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/distribution/builds',
    component: DistributionBuildsPage,
  })

  // Хранилища образов (SC-31, T-3.1.11, FR-REG-01…04/10)
  const distributionStoresRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/distribution/stores',
    component: StoresPage,
  })

  // Каталог хранилища (SC-32, T-3.1.12, FR-REG-05/07/12)
  const distributionStoreCatalogRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/distribution/stores/$storeId',
    component: StoreCatalogRoute,
  })

  // Окружение (SC-15, SC-16, SC-25, пакет 2.7): переменные, ключи, сертификаты
  const environmentVariablesRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/environment/variables',
    component: VariablesPage,
  })

  const environmentKeysRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/environment/keys',
    validateSearch: (
      search: Record<string, unknown>,
    ): { host?: string; env?: string } => {
      const result: { host?: string; env?: string } = {}
      if (typeof search.host === 'string' && search.host !== '') {
        result.host = search.host
      }
      if (typeof search.env === 'string' && search.env !== '') {
        result.env = search.env
      }
      return result
    },
    component: SecretsPage,
  })

  const environmentProvidersRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/environment/providers',
    component: ProvidersPage,
  })

  const environmentProviderNewRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/environment/providers/new',
    component: ProviderNewPage,
  })

  const environmentProviderEditRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/environment/providers/$name',
    component: ProviderEditPage,
  })

  const environmentCertificatesRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/environment/certificates',
    component: CertificatesPage,
  })

  // Навыки агентов (SC-28, T-3.7.2, FR-SKL-01…05)
  const environmentSkillsRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/environment/skills',
    component: SkillsPage,
  })

  // Тома (SC-29, пакет 3.7): постоянные тома песочниц; канонический адрес —
  // /integrations/volumes, старый адрес перенаправляет (T-3.13.106)
  const integrationsVolumesRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/integrations/volumes',
    component: VolumesPage,
  })
  const environmentVolumesRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/environment/volumes',
    beforeLoad: () => {
      throw redirect({ to: '/integrations/volumes', replace: true })
    },
    component: VolumesPage,
  })

  // MCP-серверы (SC-27, T-3.7.8, FR-MCP-01…06): список, регистрация, OAuth
  const integrationsMcpRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/integrations/mcp',
    component: McpPage,
  })

  // Песочницы (SC-05, SC-06, пакет 2.5): список и карточка; создание —
  // только через профиль запуска (мастер удалён, D-31, T-3.11.7)
  // Запуски (SC-02, SC-04, пакет 2.4): список профилей, создание и правка
  const runsRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/runs',
    component: RunsPage,
  })

  const runNewRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/runs/new',
    // После сборки образа приходят с ?image=<идентификатор> — образ предвыбран;
    // ?launch=1 делает основным действием «Сохранить и запустить». Флаг —
    // число: строку маршрутизатор записал бы в адрес как «"1"»
    validateSearch: (
      search: Record<string, unknown>,
    ): { image?: string; launch?: 1 } => {
      const result: { image?: string; launch?: 1 } = {}
      if (typeof search.image === 'string' && search.image !== '') {
        result.image = search.image
      }
      if (
        search.launch === '1' ||
        search.launch === 1 ||
        search.launch === true
      ) {
        result.launch = 1
      }
      return result
    },
    component: RunNewPage,
  })

  const runEditRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/runs/$id',
    component: RunEditPage,
  })

  const sandboxesRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/sandboxes',
    component: SandboxesPage,
  })

  const sandboxDetailRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/sandboxes/$name',
    validateSearch: (search: Record<string, unknown>): { tab?: string } =>
      typeof search['tab'] === 'string' ? { tab: search['tab'] } : {},
    component: SandboxDetailPage,
  })

  // «Доктор»: состояние окружения и отчёт sbx diagnose (T-2.1.10, SC-18)
  const diagnosticsRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/diagnostics',
    component: DiagnosticsPage,
  })

  // Журнал демона (T-2.1.12, SC-19, FR-DIA-03)
  const daemonLogRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/diagnostics/logs',
    component: DaemonLogPage,
  })

  // Вход в Docker (FR-ONB-04); в навигацию не добавляется — шаг онбординга
  const loginRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/login',
    component: LoginPage,
  })

  // Мастер первого запуска (SC-23); в навигацию не добавляется
  const onboardingRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/onboarding',
    component: OnboardingPage,
  })

  // Ход запуска профиля в окне прогресса оболочки (FR-PRF-09, T-3.13.79)
  const launchStatusRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/launch-status',
    validateSearch: (
      search: Record<string, unknown>,
    ): { profile: string; operation: string } => ({
      profile: typeof search['profile'] === 'string' ? search['profile'] : '',
      operation:
        typeof search['operation'] === 'string' ? search['operation'] : '',
    }),
    component: LaunchStatusPage,
  })

  const children = [
    overviewRoute,
    catalogRoute,
    settingsRoute,
    sbxSettingsRoute,
    ...(import.meta.env.DEV ? [galleryRoute] : []),
    operationsRoute,
    operationDetailRoute,
    networkRoute,
    libraryRoute,
    imagesRoute,
    imageNewRoute,
    distributionRoute,
    distributionBuildsRoute,
    distributionStoresRoute,
    distributionStoreCatalogRoute,
    imageBuildRoute,
    runsRoute,
    runNewRoute,
    runEditRoute,
    environmentVariablesRoute,
    environmentKeysRoute,
    environmentProvidersRoute,
    environmentProviderNewRoute,
    environmentProviderEditRoute,
    environmentCertificatesRoute,
    environmentSkillsRoute,
    integrationsVolumesRoute,
    environmentVolumesRoute,
    integrationsMcpRoute,
    sandboxesRoute,
    sandboxDetailRoute,
    diagnosticsRoute,
    daemonLogRoute,
    loginRoute,
    onboardingRoute,
    launchStatusRoute,
  ]
  return rootRoute.addChildren(children)
}

/** Свой экземпляр маршрутизатора; тесты передают историю в памяти.
 *  Прокручивается область содержания каркаса, а не окно (6.3), поэтому
 *  при переходе маршрутизатор сбрасывает прокрутку и её — как раньше окно */
export function createAppRouter(history?: RouterHistory) {
  const router = createRouter({
    routeTree: buildRouteTree(),
    history,
    // Граница ошибок отрисовки: любая страница при исключении показывает
    // карточку с повтором и ссылкой на журнал операций (P2-31)
    defaultErrorComponent: RenderErrorState,
    // Неизвестный адрес — локализованный экран «Страница не найдена» (P2-32)
    defaultNotFoundComponent: PageNotFoundState,
    scrollToTopSelectors: [() => document.getElementById('sbx-main')],
  })
  // История посещений, прокрутка и действия «Назад»/«Вперёд» (10.83)
  attachNavigationTracker(router)
  return router
}

export const router = createAppRouter()

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router
  }
}
