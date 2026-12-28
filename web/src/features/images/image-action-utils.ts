// Общие помощники действий образа: тело ошибки для карточки и инвалидация
// запросов после дублирования, переименования и удаления (T-3.9.2…4).

import type { QueryClient } from '@tanstack/react-query'

import { queryKeys } from '@/shared/api'

/** Тело ошибки для карточки: тело ApiError или нейтральная заглушка */
export { toErrorBody as imageActionErrorBody } from '@/shared/api'

/** После действия с образом перечитать список, состояния и профили */
export async function invalidateImageActionQueries(
  queryClient: QueryClient,
  oldImageId?: string,
): Promise<void> {
  await Promise.all([
    queryClient.invalidateQueries({
      queryKey: ['library', 'images', 'list'],
    }),
    queryClient.invalidateQueries({
      queryKey: ['library', 'images', 'states'],
    }),
    queryClient.invalidateQueries({ queryKey: queryKeys.profiles }),
    queryClient.invalidateQueries({ queryKey: queryKeys.profileDetails }),
  ])
  if (oldImageId !== undefined) {
    queryClient.removeQueries({
      queryKey: ['library', 'images', 'image', oldImageId],
    })
  }
}
