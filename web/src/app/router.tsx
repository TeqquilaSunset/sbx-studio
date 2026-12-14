import {
  createRootRoute,
  createRoute,
  createRouter,
  type RouterHistory,
} from '@tanstack/react-router'

import { AppRoot } from '@/app/root'
import { HomePage } from '@/pages/home'
import { OperationsPage } from '@/pages/operations'
import { OperationDetailPage } from '@/pages/operation-detail'
import { PlaceholderPage } from '@/pages/placeholder'

// Маршруты задаются кодом; генерация файлов маршрутов не используется.
// Готовые экраны — обзор (WP-1.8) и настройки; остальные разделы 6.2 — заглушки.

// Пути разделов без готовых экранов — заглушка «Экран в разработке»
const placeholderPaths = [
  '/runs',
  '/sandboxes',
  '/images',
  '/network',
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
  const rootRoute = createRootRoute({
    component: AppRoot,
  })

  const homeRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/',
    component: HomePage,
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

  const placeholderRoutes = placeholderPaths.map((path) =>
    createRoute({
      getParentRoute: () => rootRoute,
      path,
      component: PlaceholderPage,
    }),
  )

  return rootRoute.addChildren([
    homeRoute,
    operationsRoute,
    operationDetailRoute,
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
