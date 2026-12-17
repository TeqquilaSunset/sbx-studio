// Вкладка «Проверки» (T-1.8.3, FR-IMG-05/08, FR-IMG-13): «Проверить» и
// «Предпросмотр рендера» — операции ядра: 202 и объект операции, слежение по
// событиям op.updated (запасной путь — опрос getOperation). Проверка:
// список проблем — из error.details завершённой операции. Рендер: по
// завершении GET /images/{id}/render — render.json (файлы, ассеты, входы).
// Точка рендера может отсутствовать в сборке — состояние «недоступно».

import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  useMutation,
  useQuery,
  useQueryClient,
  type UseQueryResult,
} from '@tanstack/react-query'
import { CircleAlert, CircleCheck, TriangleAlert } from 'lucide-react'

import {
  ApiError,
  api,
  applyOperation,
  queryKeys,
  shareOperation,
} from '@/shared/api'
import type {
  BuildRequest,
  ErrorBody,
  ErrorDetail,
  Operation,
} from '@/shared/api/contracts'
import { EmptyState, ErrorState } from '@/features/shell/states'
import { useVerifiedVersion } from '@/features/shell/version-features'
import { ApiErrorCard } from '@/features/network/ApiErrorCard'
import { PreflightDialog } from '@/features/image-build/PreflightDialog'
import {
  buildKeys,
  useActiveBuild,
  useSubmitBuild,
  useTrackedOperation,
} from '@/features/image-build/use-build'
import { issueText } from '@/features/network/issue-text'
import { Button } from '@/shared/ui/button'
import { StatusBadge } from '@/shared/ui/status-badge'
import { formatSize } from '@/shared/lib/format'

import {
  imageRenderResult,
  isRenderUnavailable,
  submitImageRender,
  submitImageValidate,
} from './api'
import type { ValidateSummary } from './model'

const WARNING_CODES = new Set(['host.duplicate', 'host.covered'])

const isTerminal = (status: Operation['status']): boolean =>
  status === 'succeeded' || status === 'failed' || status === 'interrupted'

/** Слежение за операцией: события op.updated кладут её в этот же кеш */
function useOperation(id: string | null): UseQueryResult<Operation> {
  return useQuery({
    queryKey: queryKeys.operation(id ?? ''),
    queryFn: () => api.getOperation(id as string),
    enabled: id !== null,
    // Опрос — запасной путь к событиям: пока операция не завершена
    refetchInterval: (query) => {
      const op = query.state.data as Operation | undefined
      return op !== undefined && !isTerminal(op.status) ? 1000 : false
    },
    // Ответ опроса не откатывает состояние, полученное событием
    structuralSharing: shareOperation,
  })
}

export interface ChecksTabProps {
  imageId: string
  /** Переход к строке исходника по проблеме */
  onGoToLine: (line: number) => void
  /** Открыть экран сборки с операцией (переход в родителе) */
  onOpenBuild?: (imageId: string, operationId: string) => void
}

export function ChecksTab({
  imageId,
  onGoToLine,
  onOpenBuild,
}: ChecksTabProps) {
  const { t, i18n } = useTranslation('images')
  const queryClient = useQueryClient()
  const { hiddenFeatures } = useVerifiedVersion()
  const buildHidden = hiddenFeatures.some(
    (feature) => feature.id === 'kit-build-v3',
  )
  const activeBuild = useActiveBuild(imageId)
  const submitBuild = useSubmitBuild()
  const [preflightOpen, setPreflightOpen] = useState(false)
  const [buildError, setBuildError] = useState<ErrorBody | null>(null)

  // ——— Повтор проверок без сборки: операция image.check ——————————————————

  const [checkOpId, setCheckOpId] = useState<string | null>(null)
  const [checkError, setCheckError] = useState<ErrorBody | null>(null)
  const checkOp = useTrackedOperation(checkOpId)
  const checkSubmit = useMutation({
    mutationFn: () => api.checkImage(imageId),
    onSuccess: (operation) => {
      setCheckError(null)
      setCheckOpId(operation.id)
      applyOperation(queryClient, operation)
    },
    onError: (error) => {
      setCheckError(
        error instanceof ApiError
          ? error.body
          : {
              code: 'api.unknown',
              technical: String(error),
              details: [],
              hints: [],
              output: '',
            },
      )
    },
  })
  const checkRunning =
    checkSubmit.isPending ||
    (checkOpId !== null &&
      (checkOp.isPending ||
        (checkOp.data !== undefined && !isTerminal(checkOp.data.status))))
  const checkFailure = useMemo(() => {
    if (checkError !== null) return checkError
    const op = checkOp.data
    if (op === undefined || op.status !== 'failed') return null
    return (
      op.error ?? {
        code: 'api.unknown',
        technical: 'image check operation failed',
        details: [],
        hints: [],
        output: '',
      }
    )
  }, [checkError, checkOp.data])

  useEffect(() => {
    const op = checkOp.data
    if (op === undefined || !isTerminal(op.status)) return
    void queryClient.invalidateQueries({
      queryKey: buildKeys.report(imageId),
      exact: true,
    })
    void queryClient.invalidateQueries({
      queryKey: ['library', 'images', 'states'],
    })
    void queryClient.invalidateQueries({
      queryKey: ['library', 'images', 'list'],
    })
  }, [checkOp.data, imageId, queryClient])

  // ——— Проверка: операция image.validate ————————————————————————————————

  const [validateOpId, setValidateOpId] = useState<string | null>(null)
  const [validateError, setValidateError] = useState<ErrorBody | null>(null)
  const validateOp = useOperation(validateOpId)

  const validateSubmit = useMutation({
    mutationFn: () => submitImageValidate(imageId),
    onSuccess: (operation) => {
      setValidateError(null)
      setValidateOpId(operation.id)
      applyOperation(queryClient, operation)
    },
    onError: (error) => {
      setValidateError(
        error instanceof ApiError
          ? error.body
          : {
              code: 'api.unknown',
              technical: String(error),
              details: [],
              hints: [],
              output: '',
            },
      )
    },
  })

  /** Итог проверки: ошибки — в error.details завершённой операции */
  const validateResult = useMemo(() => {
    const op = validateOp.data
    if (op === undefined || !isTerminal(op.status)) return null
    const issues =
      op.status === 'failed' ? (op.error?.details ?? []) : ([] as ErrorDetail[])
    const errors = issues.filter((issue) => !WARNING_CODES.has(issue.code))
    return {
      issues,
      errors,
      warnings: issues.filter((issue) => WARNING_CODES.has(issue.code)),
      /** Ошибка без подробностей: показать карточкой целиком */
      bodyOnly: op.status === 'failed' && issues.length === 0 ? op.error : null,
    }
  }, [validateOp.data])

  // Итог проверки — в кеш сеанса: список образов показывает состояние строки
  useEffect(() => {
    const op = validateOp.data
    if (op === undefined || !isTerminal(op.status)) return
    const summary: ValidateSummary = {
      ok: op.status === 'succeeded',
      issues: op.status === 'failed' ? (op.error?.details ?? []) : [],
    }
    queryClient.setQueryData(
      ['library', 'images', imageId, 'validate'],
      summary,
    )
  }, [validateOp.data, imageId, queryClient])

  // ——— Предпросмотр рендера: операция image.render ——————————————————————

  const [renderOpId, setRenderOpId] = useState<string | null>(null)
  const [renderError, setRenderError] = useState<ErrorBody | null>(null)
  const [renderUnavailable, setRenderUnavailable] = useState(false)
  const renderOp = useOperation(renderOpId)

  const renderSubmit = useMutation({
    mutationFn: () => submitImageRender(imageId),
    onSuccess: (operation) => {
      setRenderError(null)
      setRenderUnavailable(false)
      setRenderOpId(operation.id)
      applyOperation(queryClient, operation)
    },
    onError: (error) => {
      if (isRenderUnavailable(error)) {
        setRenderUnavailable(true)
        return
      }
      setRenderUnavailable(false)
      setRenderError(
        error instanceof ApiError
          ? error.body
          : {
              code: 'api.unknown',
              technical: String(error),
              details: [],
              hints: [],
              output: '',
            },
      )
    },
  })

  const renderRunning =
    renderOpId !== null &&
    (renderOp.isPending ||
      (renderOp.data !== undefined && !isTerminal(renderOp.data.status)))

  /** render.json — после успешного завершения операции рендера */
  const manifest = useQuery({
    queryKey: ['library', 'images', imageId, 'render'],
    queryFn: () => imageRenderResult(imageId),
    enabled: renderOp.data?.status === 'succeeded',
  })

  const [openFile, setOpenFile] = useState<string | null>(null)

  const outputs = manifest.data ? Object.keys(manifest.data.outputs) : []
  const selectedFile =
    openFile !== null && openFile in (manifest.data?.outputs ?? {})
      ? openFile
      : (outputs.find((path) => path === 'kit.yaml') ?? outputs[0] ?? null)

  // Итог шага записи: что изменилось при этом рендере (detail шага)
  const writeDetail = renderOp.data?.steps?.find(
    (item) => item.id === 'write',
  )?.detail
  const verifyClean = renderOp.data?.steps?.find((item) => item.id === 'verify')
    ?.detail?.unchanged

  const result = validateResult

  const startBuild = (options?: BuildRequest) => {
    setBuildError(null)
    if (activeBuild) {
      onOpenBuild?.(imageId, activeBuild.id)
      return
    }
    submitBuild.mutate(
      { imageId, ...(options === undefined ? {} : { body: options }) },
      {
        onSuccess: (operation) => {
          onOpenBuild?.(imageId, operation.id)
        },
        onError: (error) => {
          setBuildError(
            error instanceof ApiError
              ? error.body
              : {
                  code: 'api.unknown',
                  technical: String(error),
                  details: [],
                  hints: [],
                  output: '',
                },
          )
        },
      },
    )
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-3">
        <Button
          variant="secondary"
          onClick={() => validateSubmit.mutate()}
          loading={
            validateSubmit.isPending || (validateOpId !== null && !result)
          }
        >
          {t('checks.validate')}
        </Button>
        {result ? (
          result.bodyOnly ? (
            // Операция упала без подробностей: ошибка — не пустой успех
            <StatusBadge tone="danger">{t('checks.notPassed')}</StatusBadge>
          ) : result.issues.length === 0 ? (
            <StatusBadge tone="success">{t('checks.ok')}</StatusBadge>
          ) : result.errors.length === 0 ? (
            <StatusBadge tone="warning">
              {t('checks.warningsOnly', { count: result.warnings.length })}
            </StatusBadge>
          ) : (
            <StatusBadge tone="danger" count={result.errors.length}>
              {t('checks.failed', { count: result.errors.length })}
            </StatusBadge>
          )
        ) : null}
        <Button
          variant="secondary"
          onClick={() => renderSubmit.mutate()}
          loading={renderSubmit.isPending || renderRunning}
        >
          {t('checks.render')}
        </Button>
        {!buildHidden ? (
          <>
            <Button variant="secondary" onClick={() => setPreflightOpen(true)}>
              {t('build:actions.preflight')}
            </Button>
            <Button
              variant="primary"
              loading={submitBuild.isPending}
              onClick={() => startBuild()}
            >
              {t('build:actions.build')}
            </Button>
            <Button
              variant="secondary"
              loading={checkRunning}
              onClick={() => {
                setCheckError(null)
                checkSubmit.mutate()
              }}
            >
              {t('checks.repeat')}
            </Button>
          </>
        ) : null}
      </div>

      {buildError ? (
        <ApiErrorCard
          title={t('build:actions.buildFailed')}
          error={buildError}
          namespaces={['images', 'network']}
        />
      ) : null}
      {checkRunning ? (
        <p role="status" className="m-0 text-md text-fg-muted">
          {t('checks.repeatRunning')}
        </p>
      ) : null}
      {checkFailure ? (
        <div className="flex flex-col items-start gap-2">
          <ApiErrorCard
            title={t('checks.repeatFailed')}
            error={checkFailure}
            namespaces={['images', 'network']}
          />
          {checkFailure.code === 'pipeline.template_missing' && !buildHidden ? (
            <Button variant="primary" size="sm" onClick={() => startBuild()}>
              {t('build:actions.build')}
            </Button>
          ) : null}
        </div>
      ) : null}

      {validateOpId !== null && !result ? (
        <p role="status" className="m-0 text-md text-fg-muted">
          {t('checks.running')}
        </p>
      ) : null}

      {validateError ? (
        <ApiErrorCard
          title={t('checks.validateFailed')}
          error={validateError}
          namespaces={['images', 'network']}
        />
      ) : null}
      {result?.bodyOnly ? (
        <ApiErrorCard
          title={t('checks.validateFailed')}
          error={result.bodyOnly}
          namespaces={['images', 'network']}
        />
      ) : null}

      {result && result.issues.length > 0 ? (
        <ul
          className="m-0 flex list-none flex-col gap-1 p-0"
          aria-label={t('checks.listLabel')}
        >
          {result.issues.map((issue, index) => (
            <li key={index} className="flex items-start gap-2 text-md">
              {WARNING_CODES.has(issue.code) ? (
                <TriangleAlert
                  aria-hidden
                  className="mt-0.5 size-4 flex-none text-warning"
                />
              ) : (
                <CircleAlert
                  aria-hidden
                  className="mt-0.5 size-4 flex-none text-danger"
                />
              )}
              <span>
                {issueText(i18n, { code: issue.code, params: issue.params }, [
                  'images',
                  'network',
                ])}
                {issue.file ? (
                  <span className="sbx-mono sbx-muted ml-2 text-base">
                    {issue.file}
                  </span>
                ) : null}
                {issue.key ? (
                  <span className="sbx-mono sbx-muted ml-2 text-base">
                    {issue.key}
                  </span>
                ) : null}
                {issue.line ? (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="ml-2"
                    onClick={() => onGoToLine(issue.line as number)}
                  >
                    {t('checks.goToLine', { line: issue.line })}
                  </Button>
                ) : null}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
      {result && !result.bodyOnly && result.issues.length === 0 ? (
        <p className="m-0 flex items-center gap-2 text-md">
          <CircleCheck aria-hidden className="size-4 text-success" />
          {t('checks.noIssues')}
        </p>
      ) : null}

      {/* ——— Предпросмотр рендера ———————————————————————————————————— */}

      {renderRunning ? (
        <p role="status" className="m-0 text-md text-fg-muted">
          {t('render.running')}
        </p>
      ) : null}
      {renderOp.data?.status === 'failed' ? (
        <ApiErrorCard
          title={t('render.failed')}
          error={
            renderOp.data.error ?? {
              code: 'api.unknown',
              technical: 'render operation failed',
              details: [],
              hints: [],
              output: '',
            }
          }
          namespaces={['images', 'network']}
        />
      ) : null}
      {renderError ? (
        <div role="alert" className="flex flex-col gap-1">
          <p className="m-0 text-md text-danger">{t('render.failed')}</p>
          <ErrorState error={renderError} retry={() => renderSubmit.mutate()} />
        </div>
      ) : null}
      {renderUnavailable ? (
        <EmptyState
          title={t('render.unavailable')}
          hint={t('render.unavailableHint')}
        />
      ) : null}

      {manifest.data ? (
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center gap-3">
            <p className="m-0 text-md font-medium">{t('render.filesTitle')}</p>
            {verifyClean === true ? (
              <StatusBadge tone="success">{t('render.unchanged')}</StatusBadge>
            ) : null}
            {typeof writeDetail?.written === 'number' &&
            typeof writeDetail?.unchanged === 'number' ? (
              <p className="sbx-mono sbx-muted m-0 text-base">
                {t('render.writeSummary', {
                  written: writeDetail.written,
                  unchanged: writeDetail.unchanged,
                })}
              </p>
            ) : null}
          </div>
          <div className="flex flex-wrap gap-1">
            {outputs.map((path) => (
              <Button
                key={path}
                variant={selectedFile === path ? 'primary' : 'secondary'}
                size="sm"
                onClick={() => setOpenFile(path)}
              >
                {path}
              </Button>
            ))}
          </div>
          {selectedFile !== null ? (
            <pre
              className="m-0 overflow-auto rounded-xs border border-border bg-surface-2 p-3 font-mono text-base whitespace-pre-wrap"
              aria-label={selectedFile}
            >
              {`sha256: ${manifest.data.outputs[selectedFile]}`}
            </pre>
          ) : null}

          {manifest.data.assets.length > 0 ? (
            <div className="flex flex-col gap-1">
              <p className="m-0 text-md font-medium">
                {t('render.assetsTitle')}
              </p>
              <ul className="m-0 flex list-none flex-col gap-1 p-0">
                {manifest.data.assets.map((asset) => (
                  <li key={asset.target} className="sbx-mono text-base">
                    {asset.target}
                    <span className="sbx-muted">
                      {' '}
                      · {asset.algorithm}:{asset.digest.slice(0, 12)}…
                      {asset.size !== null
                        ? ` · ${formatSize(asset.size, { lang: i18n.language })}`
                        : ''}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          <div className="flex flex-col gap-1">
            <p className="m-0 text-md font-medium">{t('render.inputsTitle')}</p>
            <div
              className="sbx-mono flex flex-col gap-0.5 rounded-xs border border-border bg-surface-2 p-3 text-base"
              aria-label={t('render.inputsTitle')}
            >
              <span>
                {t('render.inputsImage', {
                  value: manifest.data.inputs.image,
                })}
              </span>
              {Object.entries(manifest.data.inputs.groups).map(
                ([name, sha]) => (
                  <span key={`group-${name}`}>
                    {t('render.inputsGroup', { name, sha })}
                  </span>
                ),
              )}
              {manifest.data.inputs.provider ? (
                <span>
                  {t('render.inputsProvider', {
                    name: manifest.data.inputs.provider.name,
                    sha: manifest.data.inputs.provider.sha256,
                  })}
                </span>
              ) : null}
              {Object.entries(manifest.data.inputs.certificates).map(
                ([name, sha]) => (
                  <span key={`cert-${name}`}>
                    {t('render.inputsCertificate', { name, sha })}
                  </span>
                ),
              )}
              <span>
                {t('render.inputsCatalog', {
                  value: manifest.data.inputs.catalog,
                })}
              </span>
              <span>
                {t('render.inputsArch', { value: manifest.data.inputs.arch })}
              </span>
            </div>
          </div>
        </div>
      ) : null}
      {manifest.isError ? (
        <ErrorState
          error={manifest.error}
          retry={() => void manifest.refetch()}
        />
      ) : null}

      {!buildHidden && preflightOpen ? (
        <PreflightDialog
          open={preflightOpen}
          onClose={() => setPreflightOpen(false)}
          imageId={imageId}
          onBuild={startBuild}
          onRender={() => renderSubmit.mutate()}
          renderRunning={renderSubmit.isPending || renderRunning}
        />
      ) : null}
    </div>
  )
}
