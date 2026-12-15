import {
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
} from '@tanstack/react-router'

import { GalleryPage } from '@/pages/gallery'
import { HomePage } from '@/pages/home'
import { ThemeProvider } from '@/shared/lib/theme-context'

// Маршруты задаются кодом; генерация файлов маршрутов не используется
const rootRoute = createRootRoute({
  component: () => (
    <ThemeProvider>
      <Outlet />
    </ThemeProvider>
  ),
})

const homeRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/',
  component: HomePage,
})

const galleryRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/gallery',
  component: GalleryPage,
})

export const router = createRouter({
  routeTree: rootRoute.addChildren([homeRoute, galleryRoute]),
})

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router
  }
}
