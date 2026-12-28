// Блок «Занятое место» на «Докторе» (T-3.6.2, FR-DIA-05): сводки по типам
// ресурсов (занято, освобождаемо, активно/всего; null — «неизвестно»),
// место на томе, развороты с подробностями. Кнопка «Очистить» открывает
// диалог перечня очистки; операция `system.disk_cleanup` ведётся на месте,
// после успеха место, «Доктор» и песочницы перечитываются (events.ts и
// страховка в disk-operation). В демо-режиме очистка скрыта с пояснением.
// С T-3.12.32 карточками идут только сводки со списками подробностей
// (образы, контейнеры, тома), остальные — строкой под карточками.

import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useRouter } from '@tanstack/react-router'

import type { ErrorBody, Operation } from '@/shared/api/contracts'
import type { DiskUsage } from '@/shared/api/domains/diagnostics'
import { formatNumber, formatSize } from '@/shared/lib/format'
import { useLocale } from '@/shared/lib/language'
import { LoadingState, ErrorState } from '@/features/shell/states'
import { ApiErrorCard } from '@/features/network/ApiErrorCard'
import { Button } from '@/shared/ui/button'

import {
  apiErrorBody,
  useCleanupPreview,
  useDiskOperation,
  useDiskUsage,
} from './disk-queries'
import { DaemonNotRunningBlock, DiskOperationView } from './disk-operation'
import { DiskCleanupDialog } from './disk-cleanup-dialog'
import { useSystemStatus } from '@/shared/api/queries'

/** Типы сводок, для которых ниже есть разворот с подробностями */
const DETAIL_TYPES = new Set(['Images', 'Containers', 'Local Volumes'])

/** Сводка одного типа: занято, освобождаемо, активно/всего */
function SummaryCard({
  type,
  size,
  reclaimable,
  active,
  totalCount,
}: {
  type: string
  size: number | null | undefined
  reclaimable: number | null | undefined
  active: number | null | undefined
  totalCount: number | null | undefined
}) {
  const { t } = useTranslation('diagnostics')
  const locale = useLocale()
  const unknown = t('disk.unknown')
  // Подпись типа: известные — словарём, незнакомые — как есть
  const label = t(`disk.type.${type}`, { defaultValue: type })
  return (
    <div
      className="flex min-w-[12rem] flex-1 flex-col gap-0.5 rounded-xs border border-border p-2"
      data-testid="disk-summary"
      data-disk-type={type}
    >
      <span className="text-md font-medium">{label}</span>
      <span className="text-md">
        {size === null || size === undefined
          ? unknown
          : formatSize(size, { lang: locale })}
      </span>
      <span className="sbx-muted text-sm">
        {t('disk.reclaimable')}:{' '}
        {reclaimable === null || reclaimable === undefined
          ? unknown
          : formatSize(reclaimable, { lang: locale })}
      </span>
      <span className="sbx-muted text-sm">
        {active === null ||
        active === undefined ||
        totalCount === null ||
        totalCount === undefined
          ? unknown
          : t('disk.activeOf', {
              active: formatNumber(active, { lang: locale, grouping: true }),
              total: formatNumber(totalCount, { lang: locale, grouping: true }),
            })}
      </span>
    </div>
  )
}

/** Строка о месте на томе каталога состояния */
function VolumeRow({ volume }: { volume: DiskUsage['volume'] }) {
  const { t } = useTranslation('diagnostics')
  const locale = useLocale()
  const free = volume?.freeBytes
  const total = volume?.totalBytes
  return (
    <p className="m-0 text-md" data-testid="disk-volume">
      {free === null ||
      free === undefined ||
      total === null ||
      total === undefined
        ? t('disk.volumeUnknown')
        : t('disk.volumeFree', {
            free: formatSize(free, { lang: locale }),
            total: formatSize(total, { lang: locale }),
          })}
    </p>
  )
}

/** Строка подробностей: имя и размер, прочерк вместо неизвестного */
function DetailRow({
  name,
  note,
  size,
}: {
  name: string
  note: string
  size: number | null | undefined
}) {
  const { t } = useTranslation('diagnostics')
  const locale = useLocale()
  return (
    <li className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 border-b border-line py-1 text-sm last:border-b-0">
      <span className="sbx-mono break-all">{name}</span>
      <span className="sbx-muted">{note}</span>
      <span className="ml-auto tabular-nums">
        {size === null || size === undefined
          ? t('disk.unknown')
          : formatSize(size, { lang: locale })}
      </span>
    </li>
  )
}

export function DiskSection() {
  const { t } = useTranslation('diagnostics')
  const locale = useLocale()
  const demo = useSystemStatus().data?.demo === true
  const usage = useDiskUsage()
  // Перечень очистки нужен до открытия диалога: без кандидатов кнопка
  // выключена с пояснением
  const preview = useCleanupPreview(!demo && usage.isSuccess)
  const [cleanupOpen, setCleanupOpen] = useState(false)
  const [operation, setOperation] = useState<Operation | null>(null)
  // Отказ подачи (400) и отказ операции на сверке перечня приходят
  // разными путями: первый — из диалога, второй — из упавшей операции
  const [submitChanged, setSubmitChanged] = useState<ErrorBody | null>(null)
  const operationEntry = useDiskOperation(operation?.id ?? null)
  const operationData = operationEntry.data
  const operationChanged =
    operationData?.status === 'failed' &&
    operationData.error?.code === 'cleanup.preview_changed'
      ? operationData.error
      : null
  const changed = submitChanged ?? operationChanged

  // Якорь действия «Освободить место» (health.action.free_space): блок
  // в поле зрения, даже когда список проверок ещё доспевает. Повторное
  // действие на самом «Докторе» адреса не меняет — поэтому слушаем
  // завершение каждого перехода, а не только смену якоря
  const router = useRouter()
  useEffect(() => {
    const scroll = () =>
      document.getElementById('disk-place')?.scrollIntoView({ block: 'start' })
    let timer: number | undefined
    const scrollToDisk = () => {
      if (router.state.location.hash !== 'disk') return
      scroll()
      window.clearTimeout(timer)
      timer = window.setTimeout(scroll, 800)
    }
    scrollToDisk()
    const unsubscribe = router.subscribe('onResolved', scrollToDisk)
    return () => {
      unsubscribe()
      window.clearTimeout(timer)
    }
  }, [router])

  const candidates = preview.data?.candidates ?? []
  const cleanupDisabled = preview.isPending || candidates.length === 0

  const data = usage.data
  const summaries = data?.summaries ?? []
  const detailSummaries = summaries.filter((item) =>
    DETAIL_TYPES.has(item.type),
  )
  const otherSummaries = summaries.filter(
    (item) => !DETAIL_TYPES.has(item.type),
  )
  const images = data?.images ?? []
  const containers = data?.containers ?? []
  const volumes = data?.volumes ?? []
  const errorBody = apiErrorBody(usage.error)
  const daemonDown =
    errorBody?.code === 'daemon.not_running' ||
    apiErrorBody(preview.error)?.code === 'daemon.not_running'
  const cleanupHint = daemonDown
    ? t('disk.cleanupDaemonDownHint')
    : candidates.length === 0 && !preview.isPending
      ? t('disk.cleanupDisabledHint')
      : undefined
  // Сверка перечня не прошла — панель операции не нужна, карточка всё объясняет
  const showOperation = operation !== null && changed === null

  return (
    <section
      id="disk-place"
      aria-label={t('disk.title')}
      className="sbx-surface rounded-lg p-4"
      data-testid="disk-card"
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <h2 className="m-0 text-lg font-medium">{t('disk.title')}</h2>
        {demo ? (
          <span className="sbx-muted text-sm" role="status">
            {t('disk.cleanupDemo')}
          </span>
        ) : (
          <Button
            variant="secondary"
            size="sm"
            className="ml-auto"
            disabled={cleanupDisabled || daemonDown}
            title={cleanupHint}
            aria-description={cleanupHint}
            onClick={() => {
              setSubmitChanged(null)
              setOperation(null)
              setCleanupOpen(true)
            }}
          >
            {t('disk.cleanupButton')}
          </Button>
        )}
      </div>

      {usage.isPending ? <LoadingState label={t('disk.loading')} /> : null}
      {usage.isError ? (
        daemonDown ? (
          <DaemonNotRunningBlock
            title={t('disk.failedTitle')}
            error={usage.error}
          />
        ) : errorBody !== null ? (
          <ApiErrorCard
            title={t('disk.failedTitle')}
            error={errorBody}
            namespaces={['diagnostics', 'common']}
          />
        ) : (
          <ErrorState error={usage.error} retry={() => void usage.refetch()} />
        )
      ) : null}

      {data ? (
        <div className="mt-2 flex flex-col gap-3">
          <VolumeRow volume={data.volume} />
          {detailSummaries.length > 0 ? (
            <div className="flex flex-wrap gap-2" data-testid="disk-summaries">
              {detailSummaries.map((item, index) => (
                <SummaryCard
                  key={`${item.type}-${index}`}
                  type={item.type}
                  size={item.size}
                  reclaimable={item.reclaimable}
                  active={item.active}
                  totalCount={item.totalCount}
                />
              ))}
            </div>
          ) : null}
          {otherSummaries.map((item, index) => (
            <p
              key={`${item.type}-${index}`}
              className="m-0 text-sm"
              data-testid="disk-summary-line"
            >
              {t('disk.summaryLine', {
                name: t(`disk.type.${item.type}`, { defaultValue: item.type }),
                size:
                  item.size === null || item.size === undefined
                    ? t('disk.unknown')
                    : formatSize(item.size, { lang: locale }),
              })}
            </p>
          ))}
          {images.length > 0 ? (
            <details data-testid="disk-details-images">
              <summary className="cursor-pointer text-md">
                {t('disk.detailsImages', {
                  count: formatNumber(images.length, { lang: locale }),
                })}
              </summary>
              <ul className="m-0 list-none p-0">
                {images.map((image, index) => (
                  <DetailRow
                    key={`${image.id}-${index}`}
                    name={image.names?.[0] ?? image.id}
                    note={image.id}
                    size={image.size}
                  />
                ))}
              </ul>
            </details>
          ) : null}
          {containers.length > 0 ? (
            <details data-testid="disk-details-containers">
              <summary className="cursor-pointer text-md">
                {t('disk.detailsContainers', {
                  count: formatNumber(containers.length, { lang: locale }),
                })}
              </summary>
              <ul className="m-0 list-none p-0">
                {containers.map((container, index) => (
                  <DetailRow
                    key={`${container.id}-${index}`}
                    name={container.name}
                    note={container.state}
                    size={container.size}
                  />
                ))}
              </ul>
            </details>
          ) : null}
          {volumes.length > 0 ? (
            <details data-testid="disk-details-volumes">
              <summary className="cursor-pointer text-md">
                {t('disk.detailsVolumes', {
                  count: formatNumber(volumes.length, { lang: locale }),
                })}
              </summary>
              <ul className="m-0 list-none p-0">
                {volumes.map((volume, index) => (
                  <DetailRow
                    key={`${volume.name}-${index}`}
                    name={volume.name}
                    note={
                      volume.links === null || volume.links === undefined
                        ? ''
                        : t('disk.volumeLinks', {
                            count: formatNumber(volume.links, { lang: locale }),
                          })
                    }
                    size={volume.size}
                  />
                ))}
              </ul>
            </details>
          ) : null}
        </div>
      ) : null}

      {showOperation ? (
        <div className="mt-3">
          <DiskOperationView
            operationId={operation!.id}
            submitError={undefined}
            failedTitle={t('disk.cleanup.failedTitle')}
            runningText={t('disk.cleanup.running')}
            successText={t('disk.cleanupSuccess')}
          />
        </div>
      ) : null}

      {changed !== null ? (
        <div
          className="mt-3 flex flex-col items-start gap-2"
          data-testid="disk-cleanup-changed"
        >
          <ApiErrorCard
            title={t('disk.cleanupChangedTitle')}
            error={changed}
            namespaces={['diagnostics', 'common']}
          />
          <Button
            variant="secondary"
            size="sm"
            onClick={() => {
              setSubmitChanged(null)
              setOperation(null)
              void preview.refetch()
              setCleanupOpen(true)
            }}
          >
            {t('disk.cleanup.showAgain')}
          </Button>
        </div>
      ) : null}

      <DiskCleanupDialog
        open={cleanupOpen}
        onClose={() => setCleanupOpen(false)}
        preview={preview.data}
        previewPending={preview.isPending}
        previewError={preview.isError ? preview.error : null}
        onRetryPreview={() => void preview.refetch()}
        onSubmitted={(op) => setOperation(op)}
        onPreviewChanged={(body) => setSubmitChanged(body)}
      />
    </section>
  )
}
