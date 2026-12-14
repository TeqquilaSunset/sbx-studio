import {
  createRootRoute,
  createRoute,
  createRouter,
} from '@tanstack/react-router'

import { AppRoot } from '@/app/root'
import { HomePage } from '@/pages/home'
import { OperationsPage } from '@/pages/operations'
import { OperationDetailPage } from '@/pages/operation-detail'
import { PlaceholderPage } from '@/pages/placeholder'

// Маршруты задаются кодом; генерация файлов маршрутов не используется.
// Готовые экраны — обзор (WP-1.8) и настройки; остальные разделы 6.2 — заглушки.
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

const placeholderRoutes = placeholderPaths.map((path) =>
  createRoute({
    getParentRoute: () => rootRoute,
    path,
    component: PlaceholderPage,
  }),
)

export const router = createRouter({
  routeTree: rootRoute.addChildren([
    homeRoute,
    operationsRoute,
    operationDetailRoute,
    ...placeholderRoutes,
  ]),
})

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router
  }
}
