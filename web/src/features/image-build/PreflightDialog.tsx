// Диалог «Проверка перед сборкой» (FR-IMG-08, T-2.3.11): состояние рендера,
// ассеты кита с размером и наличием в кэше, итог загрузки, сценарий проверок,
// замечания проверки образа и кнопка «Собрать» только при ready.

import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useQuery } from '@tanstack/react-query'
import { CircleAlert, Info } from 'lucide-react'

import { api } from '@/shared/api'
import type {
  BuildAsset,
  BuildRequest,
  ErrorBody,
  Operation,
  PreflightReport,
} from '@/shared/api/contracts'
import { ApiErrorCard } from '@/features/network/ApiErrorCard'
import { formatSize } from '@/shared/lib/format'
import { useLocale } from '@/shared/lib/language'
import { LoadingState, ErrorState } from '@/features/shell/states'
import { messageText } from '@/features/shell/message-text'
import {
  normalizeImageDocument,
  uniqueToolNames,
} from '@/features/images/model'
import { useCatalog } from '@/features/images/useCatalog'
import { Button } from '@/shared/ui/button'
import { Checkbox } from '@/shared/ui/checkbox'
import { Dialog } from '@/shared/ui/dialog'
import { Field } from '@/shared/ui/field'
import { Select } from '@/shared/ui/select'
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
  onBuild: (options: BuildRequest) => void
  /** Рендер из редактора (та же операция, что «Предпросмотр рендера») */
  onRender?: () => void
  renderRunning?: boolean
  /** Статус операции рендера, запущенной из диалога */
  renderStatus?: Operation['status'] | null
  /** Ошибка рендера, запущенной из диалога */
  renderError?: ErrorBody | null
}

const INFO_CODES = new Set([
  'host.duplicate',
  'host.covered',
  'env.empty_value',
  'volume.inside_workspace',
])

function isInfoProblem(code: string): boolean {
  return INFO_CODES.has(code) || code.startsWith('env.warning.')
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
  renderStatus = null,
  renderError = null,
}: PreflightDialogProps) {
  const { t, i18n } = useTranslation('build')
  const locale = useLocale()
  const preflight = usePreflight(imageId)
  const catalog = useCatalog()
  const imageQuery = useQuery({
    queryKey: ['library', 'images', 'image', imageId],
    queryFn: () => api.readImage(imageId),
    enabled: open,
  })
  const [renderRequested, setRenderRequested] = useState(false)
  const [createTemplate, setCreateTemplate] = useState(true)
  const [overrides, setOverrides] = useState<Record<string, string>>({})
  const runPreflight = preflight.mutate

  useEffect(() => {
    if (!open) return
    runPreflight()
  }, [open, imageId, runPreflight])

  // Рендер, запущенный из диалога, завершился успехом — перепроверяем образ
  useEffect(() => {
    if (!open || !renderRequested || renderStatus !== 'succeeded') return
    runPreflight()
  }, [open, renderRequested, renderStatus, runPreflight])

  // Инструменты образа с выпусками в каталоге: для них доступна подмена версии
  const overrideTools = (() => {
    if (!imageQuery.data) return []
    const document = normalizeImageDocument(imageQuery.data.document)
    const tools = catalog.data?.tools ?? []
    return uniqueToolNames(document)
      .map((name) => ({
        name,
        tool: tools.find((entry) => entry.id === name) ?? null,
      }))
      .filter(
        (
          entry,
        ): entry is { name: string; tool: NonNullable<typeof entry.tool> } =>
          entry.tool !== null && entry.tool.releases.length > 0,
      )
  })()

  const report = preflight.data ?? null
  const ready = report?.ready === true
  const readyBlock = report ? notReadyReason(report, t) : null
  const buildHint = !ready && readyBlock ? readyBlock : undefined
  const downloadSize =
    report?.downloadBytes === null || report?.downloadBytes === undefined
      ? t('preflight.sizeUnknown')
      : formatSize(report.downloadBytes, { lang: locale })

  const handleClose = () => {
    setRenderRequested(false)
    setCreateTemplate(true)
    setOverrides({})
    onClose()
  }

  const handleBuild = () => {
    if (!ready) return
    setRenderRequested(false)
    onClose()
    const selected = Object.fromEntries(
      Object.entries(overrides).filter(([, version]) => version !== ''),
    )
    onBuild({
      template: createTemplate,
      ...(Object.keys(selected).length > 0 ? { toolOverrides: selected } : {}),
    })
    setCreateTemplate(true)
    setOverrides({})
  }

  const renderFinished =
    renderStatus === 'succeeded' ||
    renderStatus === 'failed' ||
    renderStatus === 'interrupted'

  return (
    <Dialog
      open={open}
      onClose={handleClose}
      title={t('preflight.title')}
      size="md"
      onPrimary={handleBuild}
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
            title={buildHint}
            aria-description={buildHint}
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
              ) : (
                <>
                  {renderError ? (
                    <ApiErrorCard
                      title={t('preflight.renderFailed')}
                      error={renderError}
                      namespaces={['images', 'network']}
                    />
                  ) : null}
                  {renderRequested &&
                  renderError === null &&
                  !renderFinished ? (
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
                </>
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
            aria-label={t('preflight.optionsTitle')}
            className="flex flex-col gap-3 rounded-sm border border-border bg-surface-2 p-3"
          >
            <h3 className="m-0 text-sm font-medium">
              {t('preflight.optionsTitle')}
            </h3>
            <div className="flex flex-col gap-1">
              <Checkbox
                label={t('preflight.createTemplate')}
                inputProps={{
                  checked: createTemplate,
                  onChange: (event) => setCreateTemplate(event.target.checked),
                }}
              />
              <p className="sbx-muted m-0 text-sm">
                {t('preflight.createTemplateHint')}
              </p>
            </div>
            {overrideTools.length > 0 ? (
              <div className="flex flex-col gap-2">
                <p className="m-0 text-sm font-medium">
                  {t('preflight.overridesTitle')}
                </p>
                <p className="sbx-muted m-0 text-sm">
                  {t('preflight.overridesHint')}
                </p>
                {overrideTools.map(({ name, tool }) => (
                  <Field
                    key={name}
                    label={t('preflight.overrideLabel', { tool: tool.title })}
                    hint={t('preflight.overrideHint', { name })}
                    className="max-w-[320px]"
                  >
                    <Select
                      value={overrides[name] ?? ''}
                      onChange={(event) =>
                        setOverrides((current) => ({
                          ...current,
                          [name]: event.target.value,
                        }))
                      }
                    >
                      <option value="">{t('preflight.overrideDefault')}</option>
                      {tool.releases.map((release) => (
                        <option key={release.version} value={release.version}>
                          {release.version}
                        </option>
                      ))}
                    </Select>
                  </Field>
                ))}
              </div>
            ) : null}
          </section>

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
                    {isInfoProblem(problem.code) ? (
                      <Info
                        aria-hidden
                        className="mt-0.5 size-4 flex-none text-fg-muted"
                      />
                    ) : (
                      <CircleAlert
                        aria-hidden
                        className="mt-0.5 size-4 flex-none text-danger"
                      />
                    )}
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
