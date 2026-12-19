// Диалог очистки места (T-3.6.2, FR-DIA-05): перечень остановленных
// песочниц из `sbx prune --dry-run` с родом каждой (сборщик китов,
// сборочная приложения, обычная), временем остановки и папками; выбор
// кандидатов, подтверждение второго класса с предупреждением про
// открытые SSH-подключения и подача операции `system.disk_cleanup`.
// Изменение перечня между просмотром и подачей (`cleanup.preview_changed`)
// уходит родителю — карточкой с кнопкой «Показать перечень заново».

import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Box, Hammer, Package, type LucideIcon } from 'lucide-react'

import type { ErrorBody, Operation } from '@/shared/api/contracts'
import type {
  DiskCleanupCandidate,
  DiskCleanupCandidateKind,
  DiskCleanupPreview,
} from '@/shared/api/domains/diagnostics'
import { ApiErrorCard } from '@/features/network/ApiErrorCard'
import { ErrorState, LoadingState } from '@/features/shell/states'
import { formatDateTime, formatNumber } from '@/shared/lib/format'
import { useLocale } from '@/shared/lib/language'
import { Button } from '@/shared/ui/button'
import { Checkbox } from '@/shared/ui/checkbox'
import { ConfirmDialog } from '@/shared/ui/confirm-dialog'
import { Dialog } from '@/shared/ui/dialog'

import { apiErrorBody, useSubmitDiskCleanup } from './disk-queries'

export interface DiskCleanupDialogProps {
  open: boolean
  onClose: () => void
  /** Перечень очистки — общий запрос родителя (кнопка «Очистить») */
  preview: DiskCleanupPreview | undefined
  previewPending: boolean
  previewError: unknown
  onRetryPreview: () => void
  /** Операция очистки подана — родитель ведёт её на месте */
  onSubmitted: (operation: Operation) => void
  /** Перечень изменился после просмотра — карточка у родителя */
  onPreviewChanged: (error: ErrorBody) => void
}

/** Значок и подписи рода кандидата (12.4: что это и чем грозит) */
function kindView(kind: DiskCleanupCandidateKind): {
  icon: LucideIcon
  labelKey: string
  hintKey: string
} {
  switch (kind) {
    case 'kit_builder':
      return {
        icon: Package,
        labelKey: 'disk.cleanup.kind.kit_builder',
        hintKey: 'disk.cleanup.kind.kit_builderHint',
      }
    case 'app_build':
      return {
        icon: Hammer,
        labelKey: 'disk.cleanup.kind.app_build',
        hintKey: 'disk.cleanup.kind.app_buildHint',
      }
    default:
      return {
        icon: Box,
        labelKey: 'disk.cleanup.kind.regular',
        hintKey: 'disk.cleanup.kind.regularHint',
      }
  }
}

/** Время остановки: «14.12.2026 14:05», неизвестно — прочерк */
function stoppedAtText(stoppedAt: string | null | undefined, lang: string) {
  if (stoppedAt === null || stoppedAt === undefined || stoppedAt === '') {
    return '—'
  }
  return formatDateTime(new Date(stoppedAt), { lang })
}

/** Папки кандидата: рабочие области и тома одной строкой */
function candidatePaths(candidate: DiskCleanupCandidate): string {
  const paths = [...(candidate.workspaces ?? []), ...(candidate.mounts ?? [])]
  return paths.length === 0 ? '—' : paths.join(', ')
}

export function DiskCleanupDialog({
  open,
  onClose,
  preview,
  previewPending,
  previewError,
  onRetryPreview,
  onSubmitted,
  onPreviewChanged,
}: DiskCleanupDialogProps) {
  const { t } = useTranslation('diagnostics')
  const locale = useLocale()
  const [selected, setSelected] = useState<string[]>([])
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [submitError, setSubmitError] = useState<ErrorBody | null>(null)

  const submit = useSubmitDiskCleanup()

  const candidates = preview?.candidates ?? []

  const close = () => {
    if (submit.isPending) return
    setSubmitError(null)
    onClose()
  }

  const toggle = (name: string, checked: boolean) => {
    setSelected((current) =>
      checked
        ? current.includes(name)
          ? current
          : [...current, name]
        : current.filter((item) => item !== name),
    )
  }

  const handleSubmit = async () => {
    if (submit.isPending || selected.length === 0) return
    setSubmitError(null)
    try {
      const operation = await submit.mutateAsync(selected)
      setConfirmOpen(false)
      setSelected([])
      onClose()
      onSubmitted(operation)
    } catch (error) {
      setConfirmOpen(false)
      const body = apiErrorBody(error)
      if (body !== null && body.code === 'cleanup.preview_changed') {
        // Перечень изменился: родитель показывает карточку с кнопкой
        // «Показать перечень заново», выбор сбрасывается
        setSelected([])
        onClose()
        onPreviewChanged(body)
        return
      }
      setSubmitError(
        body ?? {
          code: 'api.unknown',
          params: {},
          technical: error instanceof Error ? error.message : String(error),
          details: [],
          hints: [],
          output: '',
        },
      )
    }
  }

  return (
    <>
      <Dialog
        open={open && !confirmOpen}
        onClose={close}
        title={t('disk.cleanup.title')}
        size="md"
        footer={
          <>
            <Button variant="secondary" onClick={close}>
              {t('actions.cancel', { ns: 'common' })}
            </Button>
            <Button
              variant="destructive"
              disabled={selected.length === 0}
              onClick={() => setConfirmOpen(true)}
            >
              {t('disk.cleanup.nextButton')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-3">
          <p className="sbx-muted m-0 text-md">
            {t('disk.cleanup.description')}
          </p>
          {submitError ? (
            <ApiErrorCard
              title={t('disk.cleanup.failedTitle')}
              error={submitError}
              namespaces={['diagnostics', 'common']}
            />
          ) : null}
          {previewPending ? (
            <LoadingState label={t('disk.cleanup.loading')} />
          ) : null}
          {previewError ? (
            <ErrorState error={previewError} retry={onRetryPreview} />
          ) : null}
          {preview !== undefined && candidates.length === 0 ? (
            <p className="sbx-muted m-0 text-md">{t('disk.cleanup.empty')}</p>
          ) : null}
          {candidates.length > 0 ? (
            <>
              <Checkbox
                label={t('disk.cleanup.selectAll')}
                inputProps={{
                  checked:
                    selected.length > 0 &&
                    selected.length === candidates.length,
                  onChange: (event) =>
                    setSelected(
                      event.target.checked ? candidates.map((c) => c.name) : [],
                    ),
                }}
              />
              <ul className="m-0 flex list-none flex-col gap-2 p-0">
                {candidates.map((candidate) => {
                  const view = kindView(candidate.kind)
                  const Icon = view.icon
                  return (
                    <li key={candidate.name} data-cleanup-name={candidate.name}>
                      <label className="flex cursor-pointer flex-col gap-0.5 rounded-xs border border-border p-2">
                        <span className="flex flex-wrap items-center gap-2">
                          <input
                            type="checkbox"
                            checked={selected.includes(candidate.name)}
                            onChange={(event) =>
                              toggle(candidate.name, event.target.checked)
                            }
                            className="size-4 flex-none accent-accent-solid"
                          />
                          <Icon aria-hidden size={16} className="flex-none" />
                          <span className="sbx-mono break-all">
                            {candidate.name}
                          </span>
                          <span className="sbx-muted text-sm">
                            {t(view.labelKey)}
                          </span>
                        </span>
                        <span className="sbx-muted pl-6 text-sm">
                          {t(view.hintKey)}
                        </span>
                        <span className="sbx-muted pl-6 text-sm">
                          {t('disk.cleanup.stoppedAt', {
                            time: stoppedAtText(candidate.stoppedAt, locale),
                          })}
                        </span>
                        <span className="sbx-muted break-all pl-6 text-sm">
                          {t('disk.cleanup.paths', {
                            paths: candidatePaths(candidate),
                          })}
                        </span>
                      </label>
                    </li>
                  )
                })}
              </ul>
              {(preview?.skippedUnknownStop ?? 0) > 0 ? (
                <p role="status" className="sbx-muted m-0 text-sm">
                  {t('disk.cleanup.skippedUnknownStop', {
                    count: formatNumber(preview?.skippedUnknownStop ?? 0, {
                      lang: locale,
                    }),
                  })}
                </p>
              ) : null}
              <p role="status" className="m-0 text-md font-medium">
                {t('disk.cleanup.selected', {
                  count: formatNumber(selected.length, { lang: locale }),
                })}
              </p>
            </>
          ) : null}
        </div>
      </Dialog>

      <ConfirmDialog
        open={open && confirmOpen}
        onClose={() => setConfirmOpen(false)}
        onConfirm={() => void handleSubmit()}
        destructive
        title={t('disk.cleanup.confirmTitle', {
          count: formatNumber(selected.length, { lang: locale }),
        })}
        description={t('disk.cleanup.confirmDescription')}
        consequences={[t('disk.cleanup.confirmSsh')]}
        confirmLabel={t('disk.cleanup.confirmAction')}
      />
    </>
  )
}
