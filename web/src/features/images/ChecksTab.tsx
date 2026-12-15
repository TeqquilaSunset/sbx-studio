// Вкладка «Проверки» (T-1.8.3, FR-IMG-05/08, FR-IMG-13): «Проверить» —
// POST /images/{id}/validate со списком ошибок и предупреждений и переходом
// к строке исходника; «Предпросмотр рендера» — POST /images/{id}/render →
// 202 и операция, результат — GET /images/{id}/render. Точка рендера может
// отсутствовать в сборке — тогда показывается состояние «недоступно».

import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { CircleAlert, CircleCheck, TriangleAlert } from 'lucide-react'

import { ApiError } from '@/shared/api'
import type { ErrorBody } from '@/shared/api/contracts'
import { EmptyState, ErrorState } from '@/features/shell/states'
import { Button } from '@/shared/ui/button'
import { StatusBadge } from '@/shared/ui/status-badge'

import {
  imageRenderResult,
  isRenderUnavailable,
  requestImageRender,
  validateImage,
} from './api'
import type { RenderResult, ValidateResult } from './api-types'
import { issueText } from '@/features/network/issue-text'

const WARNING_CODES = new Set(['host.duplicate', 'host.covered'])

export interface ChecksTabProps {
  imageId: string
  /** Переход к строке исходника по проблеме */
  onGoToLine: (line: number) => void
}

type RenderState = 'idle' | 'running' | 'done' | 'unavailable' | 'error'

export function ChecksTab({ imageId, onGoToLine }: ChecksTabProps) {
  const { t, i18n } = useTranslation('images')
  const queryClient = useQueryClient()
  const [renderState, setRenderState] = useState<RenderState>('idle')
  const [renderFiles, setRenderFiles] = useState<RenderResult | null>(null)
  const [renderError, setRenderError] = useState<ErrorBody | null>(null)
  const [openFile, setOpenFile] = useState<string | null>(null)

  const validate = useMutation({
    mutationFn: () => validateImage(imageId),
    onSuccess: (result: ValidateResult) => {
      // Список образов читает состояние проверки из кеша сеанса
      queryClient.setQueryData(
        ['library', 'images', imageId, 'validate'],
        result,
      )
    },
  })

  const runRender = async () => {
    setRenderState('running')
    setRenderFiles(null)
    setRenderError(null)
    try {
      // 202: операция рендера; результат готов после её завершения
      const operation = await requestImageRender(imageId)
      if (operation.status === 'running' || operation.status === 'queued') {
        await new Promise((resolve) => setTimeout(resolve, 1500))
      }
      const result = await imageRenderResult(imageId)
      setRenderFiles(result)
      setOpenFile(result.files[0]?.path ?? null)
      setRenderState('done')
    } catch (error) {
      if (isRenderUnavailable(error)) {
        setRenderState('unavailable')
        return
      }
      setRenderError(
        error instanceof ApiError
          ? error.body
          : {
              code: 'api.unknown',
              technical: String(error),
              details: [],
              hints: [],
            },
      )
      setRenderState('error')
    }
  }

  const result = validate.data ?? null
  const errors = result
    ? result.issues.filter((issue) => !WARNING_CODES.has(issue.code))
    : []
  const warnings = result
    ? result.issues.filter((issue) => WARNING_CODES.has(issue.code))
    : []

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-3">
        <Button
          variant="secondary"
          onClick={() => validate.mutate()}
          loading={validate.isPending}
        >
          {t('checks.validate')}
        </Button>
        {result ? (
          result.ok && warnings.length === 0 ? (
            <StatusBadge tone="success">{t('checks.ok')}</StatusBadge>
          ) : result.ok ? (
            <StatusBadge tone="warning">
              {t('checks.warningsOnly', { count: warnings.length })}
            </StatusBadge>
          ) : (
            <StatusBadge tone="danger" count={errors.length}>
              {t('checks.failed', { count: errors.length })}
            </StatusBadge>
          )
        ) : null}
        <Button
          variant="secondary"
          onClick={() => void runRender()}
          loading={renderState === 'running'}
        >
          {t('checks.render')}
        </Button>
      </div>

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
      {result && result.issues.length === 0 ? (
        <p className="m-0 flex items-center gap-2 text-md">
          <CircleCheck aria-hidden className="size-4 text-success" />
          {t('checks.noIssues')}
        </p>
      ) : null}

      {renderState === 'unavailable' ? (
        <EmptyState
          title={t('render.unavailable')}
          hint={t('render.unavailableHint')}
        />
      ) : null}
      {renderState === 'error' && renderError ? (
        <div role="alert" className="flex flex-col gap-1">
          <p className="m-0 text-md text-danger">{t('render.failed')}</p>
          <p className="sbx-mono sbx-muted m-0 text-base">{renderError.code}</p>
          <ErrorState error={renderError} retry={() => void runRender()} />
        </div>
      ) : null}
      {renderFiles ? (
        <div className="flex flex-col gap-2">
          <p className="m-0 text-md font-medium">{t('render.filesTitle')}</p>
          <div className="flex flex-wrap gap-1">
            {renderFiles.files.map((file) => (
              <Button
                key={file.path}
                variant={openFile === file.path ? 'primary' : 'secondary'}
                size="sm"
                onClick={() => setOpenFile(file.path)}
              >
                {file.path}
              </Button>
            ))}
          </div>
          {renderFiles.files
            .filter((file) => file.path === openFile)
            .map((file) => (
              <pre
                key={file.path}
                className="m-0 max-h-80 overflow-auto rounded-xs border border-border bg-surface-2 p-3 font-mono text-base whitespace-pre-wrap"
                aria-label={file.path}
              >
                {file.content}
              </pre>
            ))}
        </div>
      ) : null}
    </div>
  )
}
