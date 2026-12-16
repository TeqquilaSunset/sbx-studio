// Страница экрана сборки образа (SC-10): маршрут /images/$imageId/build с
// необязательным параметром `op` — операцией сборки.

import { useParams, useSearch } from '@tanstack/react-router'

import { BuildScreen } from '@/features/image-build/BuildScreen'

export function ImageBuildPage() {
  const { imageId } = useParams({ from: '/images/$imageId/build' })
  const { op } = useSearch({ from: '/images/$imageId/build' })
  return <BuildScreen imageId={imageId} operationId={op} />
}
