// Экран «Образы» (T-2.2.3): список образов, мастер создания и редактор образа.
// Маршрут /images; список, мастер и редактор — состояния одного экрана.
// Параметр адреса `image` открывает редактор указанного образа (переход
// «К образу» с экрана сборки).

import { useState } from 'react'
import { useNavigate, useSearch } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'

import { Button } from '@/shared/ui/button'
import { ImageEditor } from '@/features/images/ImageEditor'
import { ImageList } from '@/features/images/ImageList'
import { ImageWizard } from '@/features/images/ImageWizard'

export function ImagesPage() {
  const { t } = useTranslation('images')
  const navigate = useNavigate()
  const search = useSearch({ from: '/images' })
  const [selectedId, setSelectedId] = useState<string | null>(
    () => search.image ?? null,
  )
  const [creating, setCreating] = useState(false)

  const closeEditor = () => {
    setSelectedId(null)
    if (search.image !== undefined) {
      void navigate({ to: '/images', search: {}, replace: true })
    }
  }

  if (creating) {
    return (
      <section aria-label={t('title')}>
        <ImageWizard
          onClose={() => setCreating(false)}
          onCreated={(id) => {
            setCreating(false)
            setSelectedId(id)
          }}
        />
      </section>
    )
  }

  if (selectedId !== null) {
    return (
      <section aria-label={t('title')}>
        <ImageEditor
          id={selectedId}
          onBack={closeEditor}
          onOpenBuild={(imageId, operationId) => {
            void navigate({
              to: '/images/$imageId/build',
              params: { imageId },
              search: { op: operationId },
            })
          }}
        />
      </section>
    )
  }

  return (
    <section aria-label={t('title')}>
      <div className="mb-4 flex items-center gap-3">
        <h1 className="m-0 flex-1 text-xl font-medium tracking-[-0.01em]">
          {t('title')}
        </h1>
        <Button variant="secondary" onClick={() => setCreating(true)}>
          {t('list.create')}
        </Button>
      </div>
      <p className="sbx-muted mt-0 mb-4 max-w-[65ch] text-md">
        {t('subtitle')}
      </p>
      <ImageList
        onOpen={(id) => setSelectedId(id)}
        onCreate={() => setCreating(true)}
      />
    </section>
  )
}
