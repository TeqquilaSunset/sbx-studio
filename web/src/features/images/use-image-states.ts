// Состояния образов (T-3.9.5): собран ли образ, расходится ли состав после
// сборки, на что он ссылается. Ключ кеша один на список и карточки; после
// сборки, сохранения, правки исходника и действий с образом он инвалидируется.

import { useQuery, type UseQueryResult } from '@tanstack/react-query'

import type { ImageState } from '@/shared/api/contracts'

import { listImageStates } from './api'

export const imageStatesKey = ['library', 'images', 'states'] as const

/** Состояния всех образов библиотеки */
export function useImageStates(): UseQueryResult<ImageState[]> {
  return useQuery({
    queryKey: imageStatesKey,
    queryFn: listImageStates,
  })
}

/** Состояние образа из общего списка состояний; null — нет или не загружено */
export function useImageState(id: string | undefined): ImageState | null {
  const states = useImageStates()
  if (id === undefined) return null
  return states.data?.find((state) => state.id === id) ?? null
}
