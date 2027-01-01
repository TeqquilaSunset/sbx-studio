// Экран «Образы» (T-2.2.3): список образов и редактор образа. Маршрут
// /images; мастер создания открывается своим маршрутом /images/new
// (T-3.12.18). Параметр адреса `image` открывает редактор указанного образа
// (переход «К образу» с экрана сборки): адрес — источник истины.

import { useNavigate, useSearch } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'

import {
  useDiscardDraft,
  useDraftExists,
} from '@/features/shell/use-draft-form'
import { Banner, BannerAction } from '@/shared/ui/banner'
import { Button } from '@/shared/ui/button'
import { ImageEditor } from '@/features/images/ImageEditor'
import { ImageList } from '@/features/images/ImageList'
import { LibraryBrokenWarning } from '@/features/library/LibraryBrokenWarning'

function imageIdFromSearch(search: Record<string, unknown>): string | null {
  const image = search.image
  return typeof image === 'string' && image !== '' ? image : null
}

export function ImagesPage() {
  const { t } = useTranslation('images')
  const navigate = useNavigate()
  const search = useSearch({ strict: false })
  const searchImage = imageIdFromSearch(search)
  const draftExists = useDraftExists('image-new')
  const discardDraft = useDiscardDraft()

  // Редактор — диалог по query-параметру (FR-NAV-04): открытие и закрытие
  // не пишут историю, адрес остаётся видимым
  const closeEditor = () => {
    void navigate({ to: '/images', search: {}, replace: true })
  }

  const openImage = (id: string) => {
    void navigate({ to: '/images', search: { image: id }, replace: true })
  }

  if (searchImage !== null) {
    return (
      <section
        aria-label={t('title')}
        className="flex min-h-full flex-col gap-4"
      >
        <ImageEditor
          id={searchImage}
          onBack={closeEditor}
          onOpenBuild={(imageId, operationId) => {
            void navigate({
              to: '/images/$imageId/build',
              params: { imageId },
              search: { op: operationId },
            })
          }}
          onRenamed={(newId) => {
            void navigate({
              to: '/images',
              search: { image: newId },
              replace: true,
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
        <Button
          variant="secondary"
          onClick={() => void navigate({ to: '/images/new' })}
        >
          {t('list.create')}
        </Button>
      </div>
      <p className="sbx-muted mt-0 mb-4 max-w-[65ch] text-md">
        {t('subtitle')}
      </p>
      <LibraryBrokenWarning className="mb-4" />
      {draftExists ? (
        <Banner
          className="mb-4"
          title={t('list.draftTitle')}
          description={t('list.draftText')}
          action={
            <div className="flex flex-wrap items-center gap-2">
              <Button
                variant="primary"
                size="sm"
                onClick={() => void navigate({ to: '/images/new' })}
              >
                {t('list.draftContinue')}
              </Button>
              <BannerAction onClick={() => discardDraft('image-new')}>
                {t('list.draftDiscard')}
              </BannerAction>
            </div>
          }
        />
      ) : null}
      <ImageList
        onOpen={openImage}
        onCreate={() => void navigate({ to: '/images/new' })}
      />
    </section>
  )
}
