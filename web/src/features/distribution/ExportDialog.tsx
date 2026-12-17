// Диалог экспорта образа в тар (T-2.3.7, T-3.5.3, FR-DST-01/06): выбор
// образа текущей библиотеки; образ без шаблона выключен с подсказкой
// «Сначала соберите образ». Экспорт — операция image.export; рядом —
// упаковка кита текущего рендера в zip (результат — путь и сумма, для
// неотрендеренного образа — карточка с переходом к сборке).

import { useState } from 'react'
import { Link } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'
import { useQuery } from '@tanstack/react-query'

import { api } from '@/shared/api'
import type {
  ErrorBody,
  KitZipView,
  Operation,
  TemplateView,
} from '@/shared/api/contracts'
import { LoadingState, ErrorState } from '@/features/shell/states'
import { ApiErrorCard } from '@/features/network/ApiErrorCard'
import { Button } from '@/shared/ui/button'
import { Dialog } from '@/shared/ui/dialog'
import { Notification } from '@/shared/ui/notification'
import { cn } from '@/shared/lib/cn'

import { distributionErrorBody } from './error-body'
import { useExportImage, useTemplates, useZipKit } from './use-distribution'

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
  const zipKit = useZipKit()
  const [selected, setSelected] = useState<string | null>(null)
  const [error, setError] = useState<ErrorBody | null>(null)
  const [zipResult, setZipResult] = useState<KitZipView | null>(null)
  const [zipError, setZipError] = useState<ErrorBody | null>(null)
  const [zipImageId, setZipImageId] = useState<string | null>(null)

  const reset = () => {
    setSelected(null)
    setError(null)
    setZipResult(null)
    setZipError(null)
    setZipImageId(null)
  }

  const handleClose = () => {
    reset()
    onClose()
  }

  const submit = () => {
    if (selected === null || exportImage.isPending) return
    setError(null)
    setZipResult(null)
    setZipError(null)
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

  const submitZip = () => {
    if (selected === null || zipKit.isPending) return
    setZipResult(null)
    setZipError(null)
    setZipImageId(null)
    const imageId = selected
    zipKit.mutate(imageId, {
      onSuccess: (view) => {
        setZipResult(view)
      },
      onError: (cause) => {
        setZipError(distributionErrorBody(cause))
        setZipImageId(imageId)
      },
    })
  }

  const busy = exportImage.isPending || zipKit.isPending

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
            variant="secondary"
            disabled={selected === null || busy}
            loading={zipKit.isPending}
            onClick={submitZip}
          >
            {t('tars.zipKit')}
          </Button>
          <Button
            variant="primary"
            disabled={selected === null || busy}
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
        {zipError ? (
          <div className="flex flex-col items-start gap-2">
            <ApiErrorCard
              title={t('tars.zipFailed')}
              error={zipError}
              namespaces={['distribution']}
            />
            {zipError.code === 'render.not_rendered' && zipImageId !== null ? (
              <Button variant="secondary" size="sm" asChild>
                <Link
                  to="/images/$imageId/build"
                  params={{ imageId: zipImageId }}
                >
                  {t('tars.zipGoToBuild')}
                </Link>
              </Button>
            ) : null}
          </div>
        ) : null}
        {zipResult ? (
          <Notification
            tone="success"
            title={t('tars.zipDoneTitle', { name: zipResult.name })}
            description={
              <span className="flex flex-col gap-0.5">
                <span>{t('tars.zipDonePath', { path: zipResult.path })}</span>
                <span className="sbx-mono break-all">
                  {t('tars.zipDoneChecksum', { sha256: zipResult.sha256 })}
                </span>
              </span>
            }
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
                          setZipResult(null)
                          setZipError(null)
                          setZipImageId(null)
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
