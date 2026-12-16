// Диалог «Проверка перед сборкой» (FR-IMG-08, T-2.3.11): состояние рендера,
// ассеты кита с размером и наличием в кэше, итог загрузки, сценарий проверок,
// замечания проверки образа и кнопка «Собрать» только при ready.

import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { CircleAlert } from 'lucide-react'

import type { BuildAsset, PreflightReport } from '@/shared/api/contracts'
import { formatSize } from '@/shared/lib/format'
import { useLocale } from '@/shared/lib/language'
import { LoadingState, ErrorState } from '@/features/shell/states'
import { messageText } from '@/features/shell/message-text'
import { Button } from '@/shared/ui/button'
import { Dialog } from '@/shared/ui/dialog'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/shared/ui/table'

import { usePreflight } from './use-build'

export interface PreflightDialogProps {
  open: boolean
  onClose: () => void
  imageId: string
  /** Закрыть диалог и запустить сборку (кнопка «Собрать» при ready) */
  onBuild: () => void
  /** Рендер из редактора (та же операция, что «Предпросмотр рендера») */
  onRender?: () => void
  renderRunning?: boolean
}

function notReadyReason(
  report: PreflightReport,
  t: (key: string) => string,
): string | null {
  if (!report.rendered) return t('preflight.renderRequired')
  if (!report.checksScript) return t('preflight.checksMissing')
  if (report.problems.length > 0) return t('preflight.problemsBlock')
  if (!report.ready) return t('preflight.notReady')
  return null
}

function AssetState({ asset }: { asset: BuildAsset }) {
  const { t } = useTranslation('build')
  return (
    <span
      className={asset.cached ? 'text-success' : 'text-warning'}
      data-asset-state={asset.cached ? 'cached' : 'download'}
    >
      {asset.cached ? t('preflight.cached') : t('preflight.toDownload')}
    </span>
  )
}

export function PreflightDialog({
  open,
  onClose,
  imageId,
  onBuild,
  onRender,
  renderRunning = false,
}: PreflightDialogProps) {
  const { t, i18n } = useTranslation('build')
  const locale = useLocale()
  const preflight = usePreflight(imageId)
  const [renderRequested, setRenderRequested] = useState(false)
  const runPreflight = preflight.mutate

  useEffect(() => {
    if (!open) return
    runPreflight()
  }, [open, imageId, runPreflight])

  const report = preflight.data ?? null
  const ready = report?.ready === true
  const readyBlock = report ? notReadyReason(report, t) : null
  const downloadSize =
    report?.downloadBytes === null || report?.downloadBytes === undefined
      ? t('preflight.sizeUnknown')
      : formatSize(report.downloadBytes, { lang: locale })

  const handleClose = () => {
    setRenderRequested(false)
    onClose()
  }

  const handleBuild = () => {
    if (!ready) return
    setRenderRequested(false)
    onClose()
    onBuild()
  }

  return (
    <Dialog
      open={open}
      onClose={handleClose}
      title={t('preflight.title')}
      size="md"
      footer={
        <>
          <Button
            variant="ghost"
            onClick={() => runPreflight()}
            disabled={preflight.isPending}
          >
            {t('preflight.retry')}
          </Button>
          <Button variant="secondary" onClick={handleClose}>
            {t('preflight.close')}
          </Button>
          <Button
            variant="primary"
            disabled={!ready}
            title={!ready && readyBlock ? readyBlock : undefined}
            onClick={handleBuild}
          >
            {t('preflight.build')}
          </Button>
        </>
      }
    >
      {preflight.isPending ? (
        <LoadingState label={t('preflight.loading')} />
      ) : null}
      {preflight.isError && !preflight.isPending ? (
        <ErrorState error={preflight.error} retry={() => runPreflight()} />
      ) : null}
      {!preflight.isPending && !preflight.isError && report ? (
        <div className="flex flex-col gap-4">
          {!report.rendered ? (
            <div
              role="status"
              className="flex flex-col items-start gap-2 rounded-sm border border-border bg-surface-2 p-3 text-sm"
            >
              <p className="m-0 font-medium">{t('preflight.renderRequired')}</p>
              {renderRunning ? (
                <p className="sbx-muted m-0">{t('preflight.renderRunning')}</p>
              ) : renderRequested ? (
                <p className="sbx-muted m-0">{t('preflight.renderDone')}</p>
              ) : onRender ? (
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => {
                    setRenderRequested(true)
                    onRender()
                  }}
                >
                  {t('preflight.renderAction')}
                </Button>
              ) : (
                <p className="sbx-muted m-0">{t('preflight.renderHint')}</p>
              )}
            </div>
          ) : null}

          <p className="m-0 flex items-center gap-2 text-sm">
            <span className="sbx-muted">{t('preflight.checksScript')}:</span>
            <span
              className={report.checksScript ? 'text-success' : 'text-danger'}
            >
              {report.checksScript
                ? t('preflight.checksScriptPresent')
                : t('preflight.checksScriptMissing')}
            </span>
          </p>

          <section
            aria-label={t('preflight.assetsTitle')}
            className="flex flex-col gap-2"
          >
            <h3 className="m-0 text-sm font-medium">
              {t('preflight.assetsTitle')}
            </h3>
            {report.assets.length === 0 ? (
              <p className="sbx-muted m-0 text-sm">
                {t('preflight.assetsEmpty')}
              </p>
            ) : (
              <div className="overflow-x-auto">
                <Table dense aria-label={t('preflight.assetsTitle')}>
                  <TableHeader>
                    <TableRow>
                      <TableHead scope="col">
                        {t('preflight.assetColumn')}
                      </TableHead>
                      <TableHead scope="col">
                        {t('preflight.sizeColumn')}
                      </TableHead>
                      <TableHead scope="col">
                        {t('preflight.stateColumn')}
                      </TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {report.assets.map((asset) => (
                      <TableRow key={asset.target}>
                        <TableCell className="sbx-mono break-all">
                          {asset.target}
                        </TableCell>
                        <TableCell className="sbx-mono whitespace-nowrap">
                          {asset.size === null || asset.size === undefined
                            ? '—'
                            : formatSize(asset.size, { lang: locale })}
                        </TableCell>
                        <TableCell className="whitespace-nowrap">
                          <AssetState asset={asset} />
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            )}
            <p className="m-0 text-sm font-medium">
              {t('preflight.downloadSummary', {
                count: report.downloadCount,
                size: downloadSize,
              })}
            </p>
          </section>

          {report.problems.length > 0 ? (
            <section
              aria-label={t('preflight.problemsTitle')}
              className="flex flex-col gap-1"
            >
              <h3 className="m-0 text-sm font-medium">
                {t('preflight.problemsTitle')}
              </h3>
              <ul className="m-0 flex list-none flex-col gap-1 p-0">
                {report.problems.map((problem, index) => (
                  <li key={index} className="flex items-start gap-2 text-sm">
                    <CircleAlert
                      aria-hidden
                      className="mt-0.5 size-4 flex-none text-danger"
                    />
                    <span>
                      {messageText(i18n, {
                        code: problem.code,
                        params: problem.params ?? {},
                      })}
                      {problem.file ? (
                        <span className="sbx-mono sbx-muted ml-2 text-xs">
                          {problem.file}
                        </span>
                      ) : null}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}

          {!ready && readyBlock && report.rendered ? (
            <p role="status" className="m-0 text-sm text-warning">
              {readyBlock}
            </p>
          ) : null}
        </div>
      ) : null}
    </Dialog>
  )
}
