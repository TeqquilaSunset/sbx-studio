// Страница создания профиля запуска (SC-04, FR-PRF-02): маршрут /runs/new.
// Параметр ?image=<идентификатор> (переход после сборки образа) предвыбирает образ.

import { useSearch } from '@tanstack/react-router'

import { ProfileForm } from '@/features/runs/ProfileForm'

export function RunNewPage() {
  const { image, launch } = useSearch({ strict: false }) as {
    image?: string
    launch?: string
  }
  return <ProfileForm initialImage={image} launchAfterSave={launch === '1'} />
}
