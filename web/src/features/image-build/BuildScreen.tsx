// Экран сборки образа (SC-10, T-2.3.2/3/5/11): шапка с таймером и отменой,
// четыре стадии, строка состояния (FR-GEN-02), живой журнал и проверки
// справа, итог и ошибки (FR-GEN-03). Без параметра `op` — отчёт последней
// сборки и кнопка «Собрать».

import { useState } from 'react'
import { Link, useNavigate } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'
import { useQuery } from '@tanstack/react-query'

import { ApiError, api } from '@/shared/api'
import type {
  BuildReport3,
  ErrorBody,
  Operation,
  OperationProgress,
} from '@/shared/api/contracts'
import {
  formatClock,
  formatDateTime,
  formatDuration,
  formatNumber,
  formatSize,
} from '@/shared/lib/format'
import { useLocale } from '@/shared/lib/language'
import {
  EmptyState,
  ErrorCard,
  ErrorState,
  LoadingState,
} from '@/features/shell/states'
import { messageText } from '@/features/shell/message-text'
import { StatusChip } from '@/features/operations/status'
import { LogViewer } from '@/features/operations/LogViewer'
import {
  useCancelOperation,
  useNowLive,
} from '@/features/operations/use-operations'
import { useOperationLog } from '@/features/operations/use-operation-log'
import { LogDownloadError } from '@/features/operations/LogDownloadError'
import {
  downloadOperationLog,
  type LogDownloadFailure,
} from '@/features/operations/log-download'
import { Button } from '@/shared/ui/button'
import { Progress } from '@/shared/ui/progress'

import { BuildChecks } from './BuildChecks'
import { BuildSteps } from './BuildSteps'
import {
  buildKeys,
  isTerminalOperation,
  useActiveBuild,
  useImageReport,
  useSubmitBuild,
  useTrackedOperation,
} from './use-build'

const isLiveStatus = (status: Operation['status'] | undefined): boolean =>
  status === 'queued' || status === 'running' || status === 'cancelling'

function unknownErrorBody(error: unknown): ErrorBody {
  if (error instanceof ApiError) return error.body
  return {
    code: 'api.unknown',
    technical: String(error),
    details: [],
    hints: [],
    output: '',
  }
}

function submitErrorBody(error: unknown): ErrorBody | null {
  if (error === null || error === undefined) return null
  return unknownErrorBody(error)
}

function isMissingOperation(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    (error.status === 404 || error.body.code === 'operation.not_found')
  )
}

function ImageNotFound() {
  const { t } = useTranslation('build')
  return (
    <EmptyState
      title={t('notFound.title')}
      hint={t('notFound.hint')}
      action={
        <Button asChild variant="secondary">
          <Link to="/images">{t('notFound.toList')}</Link>
        </Button>
      }
    />
  )
}

function useImageHeading(imageId: string, fallbackVersion: string) {
  const image = useQuery({
    queryKey: buildKeys.image(imageId),
    queryFn: () => api.readImage(imageId),
    staleTime: 30_000,
  })
  const document = image.data?.document
  const title =
    typeof document?.['title'] === 'string' && document['title'] !== ''
      ? document['title']
      : imageId
  const version =
    typeof document?.['version'] === 'string' && document['version'] !== ''
      ? document['version']
      : fallbackVersion
  const notFound =
    image.error instanceof ApiError &&
    (image.error.status === 404 ||
      image.error.body.code === 'render.image_not_found')
  return { title, version, notFound }
}

function templateFromOperation(operation: Operation): string | null {
  const step = (operation.steps ?? []).find((item) => item.id === 'template')
  const value = step?.detail?.['template']
  return typeof value === 'string' && value !== '' ? value : null
}

function useProgressView(
  progress: OperationProgress | null | undefined,
  locale: string,
): {
  label: string | null
  value: number | undefined
  max: number
} {
  const { t } = useTranslation('build')
  if (!progress) {
    return { label: null, value: undefined, max: 100 }
  }
  const done = progress.done ?? 0
  const total = progress.total ?? null
  const hasTotal = total !== null && total > 0
  let label: string | null = null
  if (progress.unit === 'bytes') {
    const doneText = formatSize(done, { lang: locale })
    const totalText = hasTotal ? formatSize(total, { lang: locale }) : '—'
    if (progress.rate === 0) {
      label = t('status.bytesStalled', { done: doneText, total: totalText })
    } else if (progress.rate !== null && progress.rate !== undefined) {
      label = t('status.bytes', {
        done: doneText,
        total: totalText,
        rate: formatSize(progress.rate, { lang: locale }),
      })
    } else {
      label = t('status.bytesNoRate', { done: doneText, total: totalText })
    }
  } else if (progress.unit === 'asset') {
    label = t('status.asset', {
      done: formatNumber(done, { lang: locale }),
      total: formatNumber(total ?? 0, { lang: locale }),
    })
  } else if (progress.unit) {
    label = t('status.units', {
      done: formatNumber(done, { lang: locale }),
      total: formatNumber(total ?? 0, { lang: locale }),
      unit: progress.unit,
    })
  }
  return {
    label,
    value: hasTotal ? Math.min(done, total) : undefined,
    max: hasTotal ? total : 100,
  }
}

function reportDateTime(iso: string, lang: string): string {
  const date = new Date(iso)
  return Number.isNaN(date.getTime()) ? iso : formatDateTime(date, { lang })
}

/** Пометки отчёта этапа 3: пропуск шаблона, подмены версий, время проверок */
function BuildReportMeta({ report }: { report: BuildReport3 }) {
  const { t } = useTranslation('build')
  const locale = useLocale()
  const overrides = Object.entries(report.toolOverrides ?? {})
  const templateSkipped = report.templateSkipped === true
  const checkedAt =
    typeof report.checkedAt === 'string' && report.checkedAt !== ''
      ? report.checkedAt
      : null
  if (!templateSkipped && overrides.length === 0 && checkedAt === null) {
    return null
  }
  return (
    <div
      className="flex flex-col gap-1 text-sm"
      data-testid="build-report-meta"
    >
      {templateSkipped ? (
        <p role="status" className="m-0 font-medium text-warning">
          {t('report.templateSkipped')}
        </p>
      ) : null}
      {overrides.length > 0 ? (
        <div className="flex flex-col gap-0.5">
          <p className="m-0 font-medium">{t('report.overridesTitle')}</p>
          <ul
            className="m-0 flex list-none flex-col gap-0.5 p-0"
            aria-label={t('report.overridesTitle')}
          >
            {overrides.map(([tool, version]) => (
              <li key={tool} className="sbx-mono">
                {t('report.overrideItem', { tool, version })}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {checkedAt !== null ? (
        <p className="sbx-muted m-0">
          {t('report.checkedAt', {
            date: reportDateTime(checkedAt, locale),
          })}
        </p>
      ) : null}
    </div>
  )
}

function OperationBuildView({
  imageId,
  operationId,
}: {
  imageId: string
  operationId: string
}) {
  const { t, i18n } = useTranslation('build')
  const locale = useLocale()
  const navigate = useNavigate()
  const operationQuery = useTrackedOperation(operationId)
  const operation = operationQuery.data
  const status = operation?.status
  const live = isLiveStatus(status)
  const now = useNowLive(1_000, live)
  const reportEnabled =
    status === 'succeeded' ||
    (status === 'failed' && operation?.error?.code === 'pipeline.checks_failed')
  const reportQuery = useImageReport(imageId, reportEnabled, operationId)
  const log = useOperationLog(operationId)
  const cancel = useCancelOperation()
  const [downloadBusy, setDownloadBusy] = useState(false)
  const [downloadError, setDownloadError] = useState<LogDownloadFailure | null>(
    null,
  )

  const report: BuildReport3 | null = reportQuery.data ?? null
  const {
    title: imageTitle,
    version: imageVersion,
    notFound: imageNotFound,
  } = useImageHeading(imageId, report?.version ?? '')
  const progressView = useProgressView(operation?.progress, locale)

  if (imageNotFound) {
    return <ImageNotFound />
  }
  if (operationQuery.isPending && !operation) {
    return <LoadingState label={t('states.loadingOperation')} />
  }
  if (operationQuery.isError && !operation) {
    if (isMissingOperation(operationQuery.error)) {
      return <ReportBuildView imageId={imageId} previousOperationMissing />
    }
    return (
      <ErrorState
        error={operationQuery.error}
        retry={() => void operationQuery.refetch()}
      />
    )
  }
  if (!operation) {
    return <LoadingState label={t('states.loadingOperation')} />
  }

  const startedMs =
    operation.startedAt != null ? new Date(operation.startedAt).getTime() : null
  const finishedMs =
    operation.finishedAt != null
      ? new Date(operation.finishedAt).getTime()
      : null
  const elapsedSeconds =
    startedMs !== null
      ? Math.max(0, ((live ? now : (finishedMs ?? now)) - startedMs) / 1000)
      : null

  const steps = operation.steps ?? []
  const currentStep =
    steps.find((step) => step.status === 'running') ??
    [...steps].reverse().find((step) => step.startedAt != null) ??
    steps.at(-1)
  const lastLine = log.lines.at(-1)?.text ?? ''

  const isChecksFailed =
    operation.status === 'failed' &&
    operation.error?.code === 'pipeline.checks_failed'
  const isCancelled =
    operation.status === 'interrupted' ||
    (operation.status === 'failed' && operation.error?.code === 'sbx.cancelled')
  const isOtherError =
    operation.status === 'failed' && !isChecksFailed && !isCancelled
  const template = report?.template ?? templateFromOperation(operation) ?? null
  const templateSkipped =
    report?.templateSkipped === true ||
    steps.some((step) => step.id === 'template' && step.status === 'skipped')
  const checksFailedText = isChecksFailed
    ? messageText(
        i18n,
        operation.error ?? {
          code: 'pipeline.checks_failed',
          params: {
            failed: report?.failed ?? 0,
            total: report?.checks.length ?? 0,
          },
        },
      )
    : null

  const downloadLog = async () => {
    setDownloadBusy(true)
    setDownloadError(null)
    const failure = await downloadOperationLog(operationId)
    setDownloadError(failure)
    setDownloadBusy(false)
  }

  const terminal = isTerminalOperation(operation.status)

  return (
    <article className="flex flex-col gap-4">
      <header className="flex flex-wrap items-center gap-3">
        <h1 className="m-0 min-w-0 flex-1 text-xl font-medium tracking-[-0.01em]">
          {imageVersion !== ''
            ? t('header.title', { name: imageTitle, version: imageVersion })
            : t('header.titleNoVersion', { name: imageTitle })}
        </h1>
        <StatusChip status={operation.status} />
        {elapsedSeconds !== null ? (
          <span
            className="sbx-mono text-lg"
            data-testid="build-timer"
            aria-label={t('header.timerAria')}
          >
            {formatClock(elapsedSeconds)}
          </span>
        ) : null}
        {operation.cancellable && !terminal ? (
          <Button
            variant="destructive"
            loading={cancel.isPending && cancel.variables === operation.id}
            onClick={() => cancel.mutate(operation.id)}
          >
            {cancel.isPending && cancel.variables === operation.id
              ? t('header.cancelBusy')
              : t('header.cancel')}
          </Button>
        ) : null}
      </header>

      <BuildSteps steps={steps} nowMs={live ? now : (finishedMs ?? now)} />

      <section
        aria-label={t('status.aria')}
        data-testid="build-status"
        className="flex flex-col gap-2 rounded-sm border border-border bg-surface-2 p-3"
      >
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-sm">
          {currentStep ? (
            <span className="font-medium" data-testid="build-current-step">
              {messageText(i18n, currentStep.title)}
            </span>
          ) : null}
          {lastLine !== '' ? (
            <span
              className="sbx-mono sbx-muted min-w-0 truncate"
              data-testid="build-last-log"
            >
              {lastLine}
            </span>
          ) : null}
        </div>
        {progressView.label !== null ? (
          <Progress
            value={progressView.value}
            max={progressView.max}
            label={progressView.label}
            ariaLabel={t('status.progressAria')}
          />
        ) : null}
      </section>

      {isOtherError ? (
        <ErrorCard
          error={operation.error ?? unknownErrorBody('build failed')}
          logLink={{ href: '#build-log' }}
        />
      ) : null}

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(320px,420px)]">
        <section
          id="build-log"
          aria-label={t('log.title')}
          className="flex min-w-0 scroll-mt-4 flex-col gap-2"
        >
          <h2 className="m-0 text-sm font-medium">{t('log.title')}</h2>
          <LogViewer operationId={operationId} height={460} />
        </section>

        <aside className="flex min-w-0 flex-col gap-4">
          {isChecksFailed && checksFailedText !== null ? (
            <p
              role="alert"
              className="m-0 rounded-sm border border-danger-border bg-danger-bg px-3 py-2 text-sm font-medium text-danger"
            >
              {checksFailedText}
            </p>
          ) : null}

          {report ? <BuildReportMeta report={report} /> : null}

          <section
            aria-label={t('checks.title')}
            className="flex flex-col gap-2"
          >
            <h2 className="m-0 text-sm font-medium">{t('checks.title')}</h2>
            <BuildChecks
              report={report}
              loading={reportEnabled && reportQuery.isPending}
              error={reportQuery.isError ? reportQuery.error : null}
              onRetry={() => void reportQuery.refetch()}
            />
          </section>

          {operation.status === 'succeeded' ? (
            <section
              aria-label={
                templateSkipped
                  ? t('result.doneNoTemplate')
                  : t('result.done', { template: template ?? '—' })
              }
              className="flex flex-col gap-3 rounded-sm border border-border bg-surface-2 p-3"
            >
              <p className="m-0 text-md font-medium text-success">
                {templateSkipped
                  ? t('result.doneNoTemplate')
                  : t('result.done', { template: template ?? '—' })}
              </p>
              <div className="flex flex-wrap gap-2">
                {/* Шаг 5 сценария F-03: после сборки — предложение создать профиль запуска */}
                <Button
                  variant="primary"
                  onClick={() => {
                    void navigate({
                      to: '/runs/new',
                      search: { image: imageId },
                    })
                  }}
                >
                  {t('result.createProfile')}
                </Button>
                <Button
                  variant="secondary"
                  onClick={() => {
                    void navigate({
                      to: '/images',
                      search: { image: imageId },
                    })
                  }}
                >
                  {t('result.toImage')}
                </Button>
                <Button
                  variant="secondary"
                  loading={downloadBusy}
                  onClick={() => void downloadLog()}
                >
                  {t('result.downloadLog')}
                </Button>
              </div>
            </section>
          ) : null}

          {downloadError !== null ? (
            <LogDownloadError failure={downloadError} />
          ) : null}

          {isCancelled ? (
            <p
              role="status"
              className="m-0 rounded-sm border border-border bg-surface-2 px-3 py-2 text-sm"
            >
              {t('result.cancelled')}
            </p>
          ) : null}
        </aside>
      </div>
    </article>
  )
}

function ReportBuildView({
  imageId,
  previousOperationMissing = false,
}: {
  imageId: string
  previousOperationMissing?: boolean
}) {
  const { t } = useTranslation('build')
  const locale = useLocale()
  const navigate = useNavigate()
  const reportQuery = useImageReport(imageId, true)
  const submit = useSubmitBuild()
  const active = useActiveBuild(imageId)
  const report = reportQuery.data ?? null
  const {
    title: imageTitle,
    version: imageVersion,
    notFound: imageNotFound,
  } = useImageHeading(imageId, report?.version ?? '')

  if (imageNotFound) {
    return <ImageNotFound />
  }

  const startBuild = () => {
    if (active) {
      void navigate({
        to: '/images/$imageId/build',
        params: { imageId },
        search: { op: active.id },
      })
      return
    }
    submit.mutate(
      { imageId },
      {
        onSuccess: (operation) => {
          void navigate({
            to: '/images/$imageId/build',
            params: { imageId },
            search: { op: operation.id },
          })
        },
      },
    )
  }

  const error = submitErrorBody(submit.error)
  const buildButton = (
    <Button variant="primary" loading={submit.isPending} onClick={startBuild}>
      {t('empty.build')}
    </Button>
  )

  return (
    <article className="flex flex-col gap-4">
      <header className="flex flex-wrap items-center gap-3">
        <h1 className="m-0 min-w-0 flex-1 text-xl font-medium tracking-[-0.01em]">
          {imageVersion !== ''
            ? t('header.title', { name: imageTitle, version: imageVersion })
            : t('header.titleNoVersion', { name: imageTitle })}
        </h1>
        {report !== null ? buildButton : null}
      </header>

      {previousOperationMissing ? (
        <p className="sbx-muted m-0 text-sm">{t('operationMissing')}</p>
      ) : null}

      {error ? <ErrorCard error={error} /> : null}

      {reportQuery.isPending ? (
        <LoadingState label={t('empty.loading')} />
      ) : reportQuery.isError ? (
        <ErrorState
          error={reportQuery.error}
          retry={() => void reportQuery.refetch()}
        />
      ) : report === null ? (
        <EmptyState
          title={t('empty.title')}
          hint={t('empty.hint')}
          action={buildButton}
        />
      ) : (
        <div className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(320px,420px)]">
          <section
            aria-label={t('report.title')}
            className="flex flex-col gap-3 rounded-sm border border-border bg-surface-2 p-3"
          >
            <p className="m-0 text-sm">
              {t('report.builtAt', {
                date: formatDateTime(new Date(report.builtAt), {
                  lang: locale,
                }),
              })}
            </p>
            <p className="m-0 text-sm">
              {t('report.duration', {
                duration: formatDuration(report.durationSec, {
                  lang: locale,
                }),
              })}
            </p>
            {report.template !== null && report.template !== '' ? (
              <p className="m-0 text-md font-medium text-success">
                {t('result.done', { template: report.template })}
              </p>
            ) : null}
            {report.failed > 0 ? (
              <p role="alert" className="m-0 text-md font-medium text-danger">
                {t('result.checksFailed', {
                  failed: report.failed,
                  total: report.checks.length,
                })}
              </p>
            ) : null}
            <BuildReportMeta report={report} />
          </section>

          <section
            aria-label={t('checks.title')}
            className="flex flex-col gap-2"
          >
            <h2 className="m-0 text-sm font-medium">{t('checks.title')}</h2>
            <BuildChecks report={report} />
          </section>
        </div>
      )}
    </article>
  )
}

export function BuildScreen({
  imageId,
  operationId,
}: {
  imageId: string
  operationId?: string
}) {
  if (operationId !== undefined && operationId !== '') {
    return <OperationBuildView imageId={imageId} operationId={operationId} />
  }
  return <ReportBuildView imageId={imageId} />
}
