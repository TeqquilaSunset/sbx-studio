import {
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
} from '@tanstack/react-router'

import { HomePage } from '@/pages/home'

// Маршруты задаются кодом; генерация файлов маршрутов не используется
const rootRoute = createRootRoute({
  component: () => <Outlet />,
})

const homeRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/',
  component: HomePage,
})

export const router = createRouter({
  routeTree: rootRoute.addChildren([homeRoute]),
})

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router
  }
}
