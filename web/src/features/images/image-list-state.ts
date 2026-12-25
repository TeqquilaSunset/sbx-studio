// Состояние строки списка образов (T-3.12.21): по данным /images/states и
// итогу последней сборки — не собран, готов, изменён, ошибка smoke или
// неизвестно (состояние образа не прочитано).

import type { ImageState } from '@/shared/api/contracts'

import type { ImageListInfo } from './image-list-info'

export type ImageListState =
  'notBuilt' | 'ready' | 'outdated' | 'smokeFailed' | 'unknown'

export function imageListState(
  info: ImageListInfo,
  state: ImageState | null | undefined,
): ImageListState {
  if (state === null || state === undefined) return 'unknown'
  if (state.built === false) return 'notBuilt'
  if (state.outdated === true) return 'outdated'
  if (info.checks !== null && info.checks.failed > 0) return 'smokeFailed'
  return 'ready'
}
