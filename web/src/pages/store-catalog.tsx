// Экран SC-32 «Каталог хранилища» (T-3.1.12): маршрут
// /distribution/stores/$storeId — выпуски хранилища, поиск и импорт.

import { useParams } from '@tanstack/react-router'

import { StoreCatalogPage } from '@/features/stores/StoreCatalogPage'

export function StoreCatalogRoute() {
  const { storeId } = useParams({ from: '/distribution/stores/$storeId' })
  return <StoreCatalogPage storeId={storeId} />
}
