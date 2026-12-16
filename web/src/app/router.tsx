import {
  createRootRoute,
  createRoute,
  createRouter,
  type RouterHistory,
} from '@tanstack/react-router'

import { AppRoot } from '@/app/root'
import { CertificatesPage } from '@/features/certificates/CertificatesPage'
import { SecretsPage } from '@/features/environment/SecretsPage'
import { VariablesPage } from '@/features/environment/VariablesPage'
import { DaemonLogPage } from '@/pages/daemon-log'
import { DiagnosticsPage } from '@/pages/diagnostics'
import { DistributionPage } from '@/pages/distribution'
import { GalleryPage } from '@/pages/gallery'
import { ImageBuildPage } from '@/pages/image-build'
import { ImagesPage } from '@/pages/images'
import { LoginPage } from '@/pages/login'
import { NetworkPage } from '@/pages/network'
import { OverviewPage } from '@/pages/overview'
import { OperationsPage } from '@/pages/operations'
import { OnboardingPage } from '@/pages/onboarding'
import { OperationDetailPage } from '@/pages/operation-detail'
import { PlaceholderPage } from '@/pages/placeholder'
import { SandboxDetailPage } from '@/pages/sandbox-detail'
import { SandboxesPage } from '@/pages/sandboxes'
import { SettingsPage } from '@/pages/settings'
import { ThemeProvider } from '@/shared/lib/theme-context'
import { SandboxWizard } from '@/features/sandboxes/SandboxWizard'

// Пути разделов без готовых экранов — заглушка «Экран в разработке»
const placeholderPaths = [
  '/runs',
  '/environment/providers',
  '/distribution/stores',
  '/integrations/mcp',
  '/integrations/skills',
  '/integrations/volumes',
  '/settings/sbx',
] as const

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
    component: OverviewPage,
  })

  const settingsRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/settings',
    component: SettingsPage,
  })

  // Витрина компонентов дизайн-системы (T-1.7.2)
  const galleryRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/gallery',
    component: GalleryPage,
  })

  const operationsRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/operations',
    component: OperationsPage,
  })

  const operationDetailRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/operations/$id',
    component: OperationDetailPage,
  })

  // Сетевые группы (T-1.8.2) и образы (T-1.8.3)
  const networkRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/network',
    component: NetworkPage,
  })

  const imagesRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/images',
    validateSearch: (search: Record<string, unknown>): { image?: string } => {
      const image = search.image
      return typeof image === 'string' && image !== '' ? { image } : {}
    },
    component: ImagesPage,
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
    component: DistributionPage,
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
    component: SecretsPage,
  })

  const environmentCertificatesRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/environment/certificates',
    component: CertificatesPage,
  })

  // Песочницы (SC-05, SC-06, SC-07, пакет 2.5): список, карточка, мастер
  const sandboxesRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/sandboxes',
    component: SandboxesPage,
  })

  const sandboxNewRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/sandboxes/new',
    component: SandboxWizard,
  })

  const sandboxDetailRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/sandboxes/$name',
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

  const placeholderRoutes = placeholderPaths.map((path) =>
    createRoute({
      getParentRoute: () => rootRoute,
      path,
      component: PlaceholderPage,
    }),
  )

  return rootRoute.addChildren([
    overviewRoute,
    settingsRoute,
    galleryRoute,
    operationsRoute,
    operationDetailRoute,
    networkRoute,
    imagesRoute,
    distributionRoute,
    imageBuildRoute,
    environmentVariablesRoute,
    environmentKeysRoute,
    environmentCertificatesRoute,
    sandboxesRoute,
    sandboxNewRoute,
    sandboxDetailRoute,
    diagnosticsRoute,
    daemonLogRoute,
    loginRoute,
    onboardingRoute,
    ...placeholderRoutes,
  ])
}

/** Свой экземпляр маршрутизатора; тесты передают историю в памяти */
export function createAppRouter(history?: RouterHistory) {
  return createRouter({ routeTree: buildRouteTree(), history })
}

export const router = createAppRouter()

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router
  }
}
