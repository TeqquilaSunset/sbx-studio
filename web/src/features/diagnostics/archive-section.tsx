// Блок «Диагностический архив» на «Докторе» (T-3.6.7, FR-DIA-09,
// NFR-OBS-04): кнопка открывает диалог состава; операция
// `system.diagnostics_export` ведётся на месте, итог читается из detail
// шага `write` — путь, размер, число файлов, кнопка копирования пути.

import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import type { Operation } from '@/shared/api/contracts'
import { OperationSummary } from '@/features/operations/OperationSummary'
import { Button } from '@/shared/ui/button'
import { CopyableRow } from '@/shared/ui/copyable-row'
import { formatNumber, formatSize } from '@/shared/lib/format'
import { useLocale } from '@/shared/lib/language'

import { useArchivePlan, useDiskOperation } from './disk-queries'
import { ArchiveDialog } from './archive-dialog'

/** Итог сборки архива из detail шага `write` (контракт Г) */
function archiveResult(operation: Operation): {
  path: string
  sizeBytes: number | null
  files: number | null
} | null {
  if (operation.status !== 'succeeded') return null
  const step = (operation.steps ?? []).find((item) => item.id === 'write')
  const detail = step?.detail as Record<string, unknown> | undefined
  if (detail && typeof detail['path'] === 'string') {
    return {
      path: detail['path'],
      sizeBytes:
        typeof detail['sizeBytes'] === 'number' ? detail['sizeBytes'] : null,
      files: typeof detail['files'] === 'number' ? detail['files'] : null,
    }
  }
  return null
}

export function ArchiveSection() {
  const { t } = useTranslation('diagnostics')
  const locale = useLocale()
  const [open, setOpen] = useState(false)
  const plan = useArchivePlan(open)
  const [operation, setOperation] = useState<Operation | null>(null)
  // Опрос хода: пока идёт — каждые полсекунды; завершённая операция
  // приходит и событием op.updated
  const tracked = useDiskOperation(operation?.id ?? null)
  const current = operation !== null ? (tracked.data ?? operation) : null
  const result = current !== null ? archiveResult(current) : null

  return (
    <section
      aria-label={t('archive.title')}
      className="sbx-surface rounded-lg p-4"
      data-testid="archive-card"
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <h2 className="m-0 text-lg font-medium">{t('archive.title')}</h2>
        <Button
          variant="secondary"
          size="sm"
          className="ml-auto"
          onClick={() => setOpen(true)}
        >
          {t('archive.open')}
        </Button>
      </div>
      <p className="sbx-muted m-0 mt-1 text-sm">{t('archive.hint')}</p>
      <p className="sbx-muted m-0 text-sm">{t('archive.redactNote')}</p>

      {current !== null ? (
        <div className="mt-3 flex flex-col gap-2" data-testid="archive-result">
          <OperationSummary operation={current} />
          {result !== null ? (
            <div className="flex flex-col items-start gap-1">
              <CopyableRow value={result.path} label={t('archive.copyPath')} />
              <span className="sbx-muted text-sm">
                {t('archive.successDetails', {
                  size:
                    result.sizeBytes === null
                      ? t('disk.unknown')
                      : formatSize(result.sizeBytes, { lang: locale }),
                  files:
                    result.files === null
                      ? t('disk.unknown')
                      : formatNumber(result.files, { lang: locale }),
                })}
              </span>
            </div>
          ) : null}
        </div>
      ) : null}

      <ArchiveDialog
        open={open}
        onClose={() => setOpen(false)}
        plan={plan.data}
        planPending={plan.isPending}
        planError={plan.isError ? plan.error : null}
        onRetryPlan={() => void plan.refetch()}
        onSubmitted={(op) => setOperation(op)}
      />
    </section>
  )
}
