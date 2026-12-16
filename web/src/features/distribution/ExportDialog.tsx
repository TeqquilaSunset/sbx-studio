// Диалог экспорта образа в тар (T-2.3.7, FR-DST-01): выбор образа текущей
// библиотеки; образ без шаблона выключен с подсказкой «Сначала соберите
// образ». Экспорт — операция image.export, ход виден в панели операций.

import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useQuery } from '@tanstack/react-query'

import { api } from '@/shared/api'
import type { ErrorBody, Operation, TemplateView } from '@/shared/api/contracts'
import { LoadingState, ErrorState } from '@/features/shell/states'
import { ApiErrorCard } from '@/features/network/ApiErrorCard'
import { Button } from '@/shared/ui/button'
import { Dialog } from '@/shared/ui/dialog'
import { cn } from '@/shared/lib/cn'

import { distributionErrorBody } from './error-body'
import { useExportImage, useTemplates } from './use-distribution'

export interface ExportDialogProps {
  open: boolean
  onClose: () => void
  /** Операция подана: показать строку «Экспортирую …» со статусом */
  onStarted: (operation: Operation, imageId: string) => void
}

function templateFor(
  templates: readonly TemplateView[] | undefined,
  imageId: string,
): TemplateView | null {
  return templates?.find((item) => item.images.includes(imageId)) ?? null
}

export function ExportDialog({ open, onClose, onStarted }: ExportDialogProps) {
  const { t } = useTranslation(['distribution', 'common'])
  const images = useQuery({
    queryKey: ['distribution', 'export-images'],
    queryFn: () => api.listImages(),
    enabled: open,
  })
  const templates = useTemplates(open)
  const exportImage = useExportImage()
  const [selected, setSelected] = useState<string | null>(null)
  const [error, setError] = useState<ErrorBody | null>(null)

  const handleClose = () => {
    setSelected(null)
    setError(null)
    onClose()
  }

  const submit = () => {
    if (selected === null || exportImage.isPending) return
    setError(null)
    const imageId = selected
    exportImage.mutate(imageId, {
      onSuccess: (operation) => {
        onStarted(operation, imageId)
        setSelected(null)
        onClose()
      },
      onError: (cause) => {
        setError(distributionErrorBody(cause))
      },
    })
  }

  const loading = images.isPending || templates.isPending
  const loadError = images.isError
    ? images.error
    : templates.isError
      ? templates.error
      : null
  const list = images.data ?? []

  return (
    <Dialog
      open={open}
      onClose={handleClose}
      title={t('tars.exportDialogTitle')}
      size="md"
      footer={
        <>
          <Button variant="secondary" onClick={handleClose}>
            {t('common:actions.cancel')}
          </Button>
          <Button
            variant="primary"
            disabled={selected === null}
            loading={exportImage.isPending}
            onClick={submit}
          >
            {t('tars.exportConfirm')}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <p className="sbx-muted m-0 text-md">{t('tars.exportDialogHint')}</p>
        {error ? (
          <ApiErrorCard
            title={t('tars.exportFailed')}
            error={error}
            namespaces={['distribution']}
          />
        ) : null}
        {loading ? (
          <LoadingState label={t('tars.exportLoading')} />
        ) : loadError ? (
          <ErrorState
            error={loadError}
            retry={() => {
              void images.refetch()
              void templates.refetch()
            }}
          />
        ) : list.length === 0 ? (
          <p className="sbx-muted m-0 text-md">{t('tars.exportEmpty')}</p>
        ) : (
          <ul className="m-0 flex list-none flex-col gap-2 p-0">
            {list.map((image) => {
              const template = templateFor(templates.data, image.id)
              const enabled = template !== null
              return (
                <li key={image.id}>
                  <label
                    className={cn(
                      'flex flex-col gap-0.5 rounded-xs border border-border p-2',
                      enabled ? 'cursor-pointer' : 'cursor-default',
                    )}
                    data-image-id={image.id}
                  >
                    <span className="flex flex-wrap items-center gap-2">
                      <input
                        type="radio"
                        name="export-image"
                        value={image.id}
                        disabled={!enabled}
                        checked={selected === image.id}
                        onChange={() => {
                          setSelected(image.id)
                          setError(null)
                        }}
                        className="size-4 flex-none accent-accent-solid disabled:opacity-50"
                      />
                      <span className="font-medium">{image.title}</span>
                      <span className="sbx-mono sbx-muted text-base">
                        {image.id}
                      </span>
                    </span>
                    <span className="sbx-muted pl-6 text-sm">
                      {template !== null
                        ? t('tars.exportHasTemplate', {
                            reference: template.reference,
                          })
                        : t('tars.exportNoTemplate')}
                    </span>
                  </label>
                </li>
              )
            })}
          </ul>
        )}
      </div>
    </Dialog>
  )
}
