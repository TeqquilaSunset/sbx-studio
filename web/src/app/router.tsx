import {
  createRootRoute,
  createRoute,
  createRouter,
  type RouterHistory,
} from '@tanstack/react-router'

import { AppRoot } from '@/app/root'
import { GalleryPage } from '@/pages/gallery'
import { HomePage } from '@/pages/home'
import { ImagesPage } from '@/pages/images'
import { NetworkPage } from '@/pages/network'
import { OperationsPage } from '@/pages/operations'
import { OperationDetailPage } from '@/pages/operation-detail'
import { PlaceholderPage } from '@/pages/placeholder'
import { ThemeProvider } from '@/shared/lib/theme-context'

// Пути разделов без готовых экранов — заглушка «Экран в разработке»
const placeholderPaths = [
  '/runs',
  '/sandboxes',
  '/environment/variables',
  '/environment/keys',
  '/environment/providers',
  '/environment/certificates',
  '/distribution/tars',
  '/distribution/stores',
  '/diagnostics',
  '/integrations/mcp',
  '/integrations/skills',
  '/integrations/volumes',
  '/settings',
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

  const homeRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/',
    component: HomePage,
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
    component: ImagesPage,
  })

  const placeholderRoutes = placeholderPaths.map((path) =>
    createRoute({
      getParentRoute: () => rootRoute,
      path,
      component: PlaceholderPage,
    }),
  )

  return rootRoute.addChildren([
    homeRoute,
    galleryRoute,
    operationsRoute,
    operationDetailRoute,
    networkRoute,
    imagesRoute,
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
