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
import {
  ChevronDown,
  ChevronRight,
  CircleAlert,
  CircleCheck,
  TriangleAlert,
} from 'lucide-react'

import {
  ApiError,
  api,
  applyOperation,
  queryKeys,
  shareOperation,
} from '@/shared/api'
import type {
  ErrorBody,
  ErrorDetail,
  Operation,
  RenderManifest,
} from '@/shared/api/contracts'
import { EmptyState, ErrorState } from '@/features/shell/states'
import { ApiErrorCard } from '@/features/network/ApiErrorCard'
import {
  buildKeys,
  useTrackedOperation,
} from '@/features/image-build/use-build'
import { issueText } from '@/features/network/issue-text'
import { Button } from '@/shared/ui/button'
import { DiffDialog } from '@/shared/ui/diff-dialog'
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
const PREVIEW_LINES = 10

const isTerminal = (status: Operation['status']): boolean =>
  status === 'succeeded' || status === 'failed' || status === 'interrupted'

interface RenderFileChanges {
  added: string[]
  changed: string[]
  removed: string[]
}

function previousManifestKey(imageId: string): string {
  return `sbx.render.previous.${imageId}`
}

/** Прошлый манифест рендера в сеансе вкладки — для различий с новым */
function readPreviousManifest(imageId: string): RenderManifest | null {
  try {
    const raw = window.sessionStorage.getItem(previousManifestKey(imageId))
    if (raw === null) return null
    const parsed: unknown = JSON.parse(raw)
    if (
      parsed === null ||
      typeof parsed !== 'object' ||
      typeof (parsed as { outputs?: unknown }).outputs !== 'object'
    ) {
      return null
    }
    return parsed as RenderManifest
  } catch {
    return null
  }
}

function writePreviousManifest(
  imageId: string,
  manifest: RenderManifest | null,
): void {
  try {
    const key = previousManifestKey(imageId)
    if (manifest === null) window.sessionStorage.removeItem(key)
    else window.sessionStorage.setItem(key, JSON.stringify(manifest))
  } catch {
    // Хранилище недоступно — сравнение остаётся только в памяти
  }
}

function renderFileChanges(
  previous: RenderManifest,
  current: RenderManifest,
): RenderFileChanges {
  const added: string[] = []
  const changed: string[] = []
  const removed: string[] = []
  for (const path of Object.keys(current.outputs)) {
    if (!(path in previous.outputs)) {
      added.push(path)
    } else if (previous.outputs[path] !== current.outputs[path]) {
      changed.push(path)
    }
  }
  for (const path of Object.keys(previous.outputs)) {
    if (!(path in current.outputs)) removed.push(path)
  }
  return { added, changed, removed }
}

function previewText(content: string): { text: string; truncated: boolean } {
  const lines = content.split('\n')
  if (lines.length <= PREVIEW_LINES) {
    return { text: content, truncated: false }
  }
  return {
    text: lines.slice(0, PREVIEW_LINES).join('\n'),
    truncated: true,
  }
}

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
  /** «Собрать» при отсутствии шаблона: открыть предпроверку в редакторе */
  onBuild?: () => void
}

export function ChecksTab({ imageId, onGoToLine, onBuild }: ChecksTabProps) {
  const { t, i18n } = useTranslation('images')
  const queryClient = useQueryClient()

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
    if (op.status === 'interrupted') {
      return {
        interrupted: true,
        issues: [] as ErrorDetail[],
        errors: [] as ErrorDetail[],
        warnings: [] as ErrorDetail[],
        bodyOnly: null,
      }
    }
    const issues =
      op.status === 'failed' ? (op.error?.details ?? []) : ([] as ErrorDetail[])
    const errors = issues.filter((issue) => !WARNING_CODES.has(issue.code))
    return {
      interrupted: false,
      issues,
      errors,
      warnings: issues.filter((issue) => WARNING_CODES.has(issue.code)),
      /** Ошибка без подробностей: показать карточкой целиком */
      bodyOnly: op.status === 'failed' && issues.length === 0 ? op.error : null,
    }
  }, [validateOp.data])

  // Итог проверки — в кеш сеанса: список образов показывает состояние строки.
  // Прерванная проверка — не результат: пройденной она не записывается.
  useEffect(() => {
    const op = validateOp.data
    if (op === undefined || !isTerminal(op.status)) return
    if (op.status === 'interrupted') return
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

  const [previousManifest, setPreviousManifest] =
    useState<RenderManifest | null>(() => readPreviousManifest(imageId))
  const [expandedFile, setExpandedFile] = useState<string | null>(null)
  const [fullFile, setFullFile] = useState<string | null>(null)
  const [diffFile, setDiffFile] = useState<string | null>(null)

  // Новый рендер завершён — перечитать render.json и сравнить с прошлым
  useEffect(() => {
    const op = renderOp.data
    if (op === undefined || !isTerminal(op.status) || op.status !== 'succeeded')
      return
    void queryClient.invalidateQueries({
      queryKey: ['library', 'images', imageId, 'render'],
    })
  }, [renderOp.data, imageId, queryClient])

  // Последний прочитанный манифест — прошлый рендер для следующего сравнения
  useEffect(() => {
    if (manifest.data !== undefined) {
      writePreviousManifest(imageId, manifest.data)
    }
  }, [manifest.data, imageId])

  const outputs = manifest.data ? Object.keys(manifest.data.outputs) : []
  const changes = useMemo(() => {
    if (previousManifest === null || manifest.data === undefined) return null
    return renderFileChanges(previousManifest, manifest.data)
  }, [previousManifest, manifest.data])
  const hasChanges =
    changes !== null &&
    (changes.added.length > 0 ||
      changes.changed.length > 0 ||
      changes.removed.length > 0)

  const startRender = () => {
    const previous = manifest.data ?? previousManifest
    setPreviousManifest(previous)
    writePreviousManifest(imageId, previous)
    setExpandedFile(null)
    setFullFile(null)
    setDiffFile(null)
    setRenderError(null)
    renderSubmit.mutate()
  }

  // Итог шага записи: что изменилось при этом рендере (detail шага)
  const writeDetail = renderOp.data?.steps?.find(
    (item) => item.id === 'write',
  )?.detail
  const verifyClean = renderOp.data?.steps?.find((item) => item.id === 'verify')
    ?.detail?.unchanged

  const result = validateResult
  const checkInterrupted = checkOp.data?.status === 'interrupted'
  const renderInterrupted = renderOp.data?.status === 'interrupted'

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
          result.interrupted ? (
            <StatusBadge tone="neutral">{t('checks.interrupted')}</StatusBadge>
          ) : result.bodyOnly ? (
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
          onClick={startRender}
          loading={renderSubmit.isPending || renderRunning}
        >
          {t('checks.render')}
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
      </div>

      {checkRunning ? (
        <p role="status" className="m-0 text-md text-fg-muted">
          {t('checks.repeatRunning')}
        </p>
      ) : null}
      {checkInterrupted ? (
        <div className="flex flex-col items-start gap-1">
          <StatusBadge tone="neutral">{t('checks.interrupted')}</StatusBadge>
          <p role="status" className="m-0 text-md text-fg-muted">
            {t('checks.interruptedHint')}
          </p>
        </div>
      ) : null}
      {checkFailure ? (
        <div className="flex flex-col items-start gap-2">
          <ApiErrorCard
            title={t('checks.repeatFailed')}
            error={checkFailure}
            namespaces={['images', 'network']}
          />
          {checkFailure.code === 'pipeline.template_missing' ? (
            <Button variant="primary" size="sm" onClick={() => onBuild?.()}>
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
      {result?.interrupted ? (
        <p role="status" className="m-0 text-md text-fg-muted">
          {t('checks.interruptedHint')}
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
      {result &&
      !result.interrupted &&
      !result.bodyOnly &&
      result.issues.length === 0 ? (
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
      {renderInterrupted ? (
        <div className="flex flex-col items-start gap-1">
          <StatusBadge tone="neutral">{t('checks.interrupted')}</StatusBadge>
          <p role="status" className="m-0 text-md text-fg-muted">
            {t('render.interrupted')}
          </p>
        </div>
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
          <ErrorState error={renderError} retry={startRender} />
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
          {changes !== null ? (
            <section
              aria-label={t('render.changesTitle')}
              className="flex flex-col gap-1 text-sm"
            >
              <p className="m-0 text-md font-medium">
                {t('render.changesTitle')}
              </p>
              {hasChanges ? (
                <ul className="m-0 flex list-disc flex-col gap-0.5 pl-5">
                  {changes.added.length > 0 ? (
                    <li>
                      {t('render.changesAdded', {
                        files: changes.added.join(', '),
                      })}
                    </li>
                  ) : null}
                  {changes.changed.length > 0 ? (
                    <li>
                      {t('render.changesChanged', {
                        files: changes.changed.join(', '),
                      })}
                    </li>
                  ) : null}
                  {changes.removed.length > 0 ? (
                    <li>
                      {t('render.changesRemoved', {
                        files: changes.removed.join(', '),
                      })}
                    </li>
                  ) : null}
                </ul>
              ) : (
                <p className="sbx-muted m-0">{t('render.changesNone')}</p>
              )}
            </section>
          ) : null}

          <div className="flex flex-col gap-2">
            {outputs.map((path) => {
              const expanded = expandedFile === path
              const content = manifest.data.contents?.[path] ?? null
              const previousContent = previousManifest?.contents?.[path] ?? null
              const added = changes?.added.includes(path) === true
              const changed = changes?.changed.includes(path) === true
              const preview = content !== null ? previewText(content) : null
              return (
                <div
                  key={path}
                  className="rounded-xs border border-border bg-surface-2"
                >
                  <button
                    type="button"
                    aria-label={path}
                    aria-expanded={expanded}
                    onClick={() => {
                      setExpandedFile(expanded ? null : path)
                      if (expanded) setFullFile(null)
                    }}
                    className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm hover:bg-surface-3"
                  >
                    {expanded ? (
                      <ChevronDown aria-hidden className="size-4 flex-none" />
                    ) : (
                      <ChevronRight aria-hidden className="size-4 flex-none" />
                    )}
                    <span className="sbx-mono">{path}</span>
                    {added ? (
                      <StatusBadge tone="success" variant="pill">
                        {t('render.fileNew')}
                      </StatusBadge>
                    ) : null}
                    {changed ? (
                      <StatusBadge tone="warning" variant="pill">
                        {t('render.fileChanged')}
                      </StatusBadge>
                    ) : null}
                    <span className="sbx-mono sbx-muted ml-auto truncate">
                      {`sha256: ${manifest.data.outputs[path]}`}
                    </span>
                  </button>
                  {expanded ? (
                    <div className="flex flex-col items-start gap-2 border-t border-border p-3">
                      {content === null ? (
                        <p className="sbx-muted m-0 text-sm">
                          {t('render.contentUnavailable')}
                        </p>
                      ) : (
                        <>
                          <pre
                            className="m-0 w-full overflow-auto rounded-xs border border-border bg-surface p-3 font-mono text-base whitespace-pre-wrap"
                            aria-label={path}
                          >
                            {fullFile === path
                              ? content
                              : (preview?.text ?? content)}
                          </pre>
                          {preview?.truncated === true ? (
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() =>
                                setFullFile(fullFile === path ? null : path)
                              }
                            >
                              {fullFile === path
                                ? t('render.collapse')
                                : t('render.showAll')}
                            </Button>
                          ) : null}
                        </>
                      )}
                      {changed &&
                      content !== null &&
                      previousContent !== null ? (
                        <Button
                          variant="secondary"
                          size="sm"
                          onClick={() => setDiffFile(path)}
                        >
                          {t('render.showDiff')}
                        </Button>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              )
            })}
          </div>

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
      <DiffDialog
        open={diffFile !== null}
        onClose={() => setDiffFile(null)}
        path={diffFile ?? ''}
        baseText={
          diffFile !== null
            ? (previousManifest?.contents?.[diffFile] ?? null)
            : null
        }
        currentText={
          diffFile !== null
            ? (manifest.data?.contents?.[diffFile] ?? null)
            : null
        }
        loading={false}
        error={false}
        onRetry={() => {}}
      />
    </div>
  )
}
