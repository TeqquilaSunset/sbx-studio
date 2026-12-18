// Исходник YAML образа: просмотр с номерами строк и правка текста (FR-IMG-06,
// FR-LIB-07). По проблеме проверки подсвечивается и показывается нужная
// строка — форма и исходник изображают один документ (FR-IMG-03). Файлы
// групп остаются только для чтения; ошибка сохранения — карточкой с
// переходом к строке, конфликт library.file_changed — предложением перечитать.

import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useQuery, useQueryClient } from '@tanstack/react-query'

import { ApiError } from '@/shared/api'
import type { ErrorBody, SourceFile } from '@/shared/api/contracts'
import { LoadingState, ErrorState } from '@/features/shell/states'
import { ApiErrorCard } from '@/features/network/ApiErrorCard'
import { Button } from '@/shared/ui/button'

import { readFileSource, saveFileSource } from './api'

export interface SourcePanelProps {
  /** Относительный путь файла: images/<имя>.yaml */
  path: string
  /** Строка для подсветки (из списка проблем проверки) */
  highlightLine: number | null
  /** Заголовок панели */
  title: string
  className?: string
  /** Файл образа можно править текстом (FR-LIB-07); прочие — только чтение */
  editable?: boolean
  /** Исходник сохранён: родитель перечитывает документ и показывает значения */
  onSaved?: (source: SourceFile) => void
}

function unknownErrorBody(error: unknown): ErrorBody {
  return {
    code: 'api.unknown',
    technical: String(error),
    details: [],
    hints: [],
    output: '',
  }
}

export function SourcePanel({
  path,
  highlightLine,
  title,
  className,
  editable,
  onSaved,
}: SourcePanelProps) {
  const { t } = useTranslation('images')
  const queryClient = useQueryClient()
  // Правка текста — только у исходника образа (images/<имя>.yaml)
  const canEdit = editable ?? /^images\/[\w-]+\.yaml$/.test(path)
  const source = useQuery({
    queryKey: ['library', 'source', path],
    queryFn: () => readFileSource(path),
  })
  const highlightRef = useRef<HTMLDivElement | null>(null)
  const gutterRef = useRef<HTMLDivElement | null>(null)

  const [editing, setEditing] = useState(false)
  const [text, setText] = useState('')
  const [baseHash, setBaseHash] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<ErrorBody | null>(null)
  const [errorLine, setErrorLine] = useState<number | null>(null)

  // Переход к строке: прокрутка внутри панели
  useEffect(() => {
    if (highlightLine !== null && highlightRef.current) {
      highlightRef.current.scrollIntoView({ block: 'center' })
    }
  }, [highlightLine, source.data])

  const lines = (source.data?.content ?? '').split('\n')
  const editLines = text.split('\n')

  const startEdit = () => {
    const data = source.data
    if (!data) return
    setText(data.content)
    setBaseHash(data.hash)
    setSaveError(null)
    setErrorLine(null)
    setEditing(true)
  }

  const cancelEdit = () => {
    setEditing(false)
    setSaveError(null)
    setErrorLine(null)
  }

  const reloadSource = async () => {
    const result = await source.refetch()
    if (result.data) {
      setText(result.data.content)
      setBaseHash(result.data.hash)
      setSaveError(null)
      setErrorLine(null)
    }
  }

  const save = async () => {
    if (saving) return
    setSaving(true)
    setSaveError(null)
    setErrorLine(null)
    try {
      const saved = await saveFileSource({ path, content: text, baseHash })
      const imageMatch = /^images\/([\w-]+)\.yaml$/.exec(path)
      const imageId = imageMatch?.[1]
      const invalidations: Array<Promise<void>> = [
        queryClient.invalidateQueries({
          queryKey: ['library', 'source', path],
        }),
      ]
      if (imageId !== undefined) {
        invalidations.push(
          queryClient.invalidateQueries({
            queryKey: ['library', 'images', 'image', imageId],
          }),
          queryClient.invalidateQueries({
            queryKey: ['library', 'images', 'list'],
          }),
          queryClient.invalidateQueries({
            queryKey: ['library', 'images', 'states'],
          }),
        )
        queryClient.removeQueries({
          queryKey: ['library', 'images', imageId, 'validate'],
        })
      }
      await Promise.all(invalidations)
      setEditing(false)
      onSaved?.(saved)
    } catch (error) {
      const body =
        error instanceof ApiError ? error.body : unknownErrorBody(error)
      setSaveError(body)
      const line = body.details?.find(
        (detail) => typeof detail.line === 'number',
      )?.line
      setErrorLine(typeof line === 'number' ? line : null)
    } finally {
      setSaving(false)
    }
  }

  const jumpToErrorLine = (line: number) => {
    setErrorLine(line)
    const element = document.getElementById(`src-edit-line-${line}`)
    element?.scrollIntoView({ block: 'center' })
  }

  const errorLines = [
    ...new Set(
      (saveError?.details ?? [])
        .map((detail) => detail.line)
        .filter((line): line is number => typeof line === 'number'),
    ),
  ]

  return (
    <aside
      aria-label={title}
      className={
        className ??
        'flex min-h-0 min-w-0 flex-1 flex-col gap-2 rounded-sm border border-border bg-surface-2 p-3'
      }
    >
      <div className="flex flex-wrap items-center gap-2">
        <p className="m-0 flex-1 text-md font-medium">{title}</p>
        {canEdit && !editing && source.isSuccess ? (
          <Button variant="secondary" size="sm" onClick={startEdit}>
            {t('source.edit')}
          </Button>
        ) : null}
        {editing ? (
          <>
            <Button
              variant="secondary"
              size="sm"
              disabled={saving}
              onClick={cancelEdit}
            >
              {t('source.cancel')}
            </Button>
            <Button
              variant="primary"
              size="sm"
              loading={saving}
              onClick={() => void save()}
            >
              {t('source.save')}
            </Button>
          </>
        ) : null}
      </div>
      {saveError ? (
        <div className="flex flex-col items-start gap-2">
          <ApiErrorCard
            title={t('source.saveFailed')}
            error={saveError}
            namespaces={['images', 'network']}
            className="w-full"
          />
          {saveError.code === 'library.file_changed' ? (
            <Button
              variant="secondary"
              size="sm"
              onClick={() => void reloadSource()}
            >
              {t('source.reload')}
            </Button>
          ) : null}
          {errorLines.length > 0 ? (
            <div className="flex flex-wrap gap-1">
              {errorLines.map((line) => (
                <Button
                  key={line}
                  variant="ghost"
                  size="sm"
                  onClick={() => jumpToErrorLine(line)}
                >
                  {t('source.goToLine', { line })}
                </Button>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}
      {source.isPending ? <LoadingState label={t('source.loading')} /> : null}
      {source.isError ? (
        <ErrorState error={source.error} retry={() => void source.refetch()} />
      ) : null}
      {source.isSuccess && editing ? (
        <div className="flex min-h-60 flex-1 overflow-hidden rounded-xs border border-border bg-surface font-mono text-base">
          <div
            ref={gutterRef}
            aria-hidden
            className="w-12 flex-none overflow-hidden border-r border-border bg-surface-2 py-1 text-right text-fg-subtle select-none"
          >
            {editLines.map((_, index) => {
              const number = index + 1
              const highlighted = number === errorLine
              return (
                <div
                  key={number}
                  id={`src-edit-line-${number}`}
                  className={
                    highlighted
                      ? 'bg-accent-bg px-2 leading-5 text-fg'
                      : 'px-2 leading-5'
                  }
                >
                  {number}
                </div>
              )
            })}
          </div>
          <textarea
            aria-label={t('source.editorLabel')}
            className="min-h-60 flex-1 resize-none overflow-auto bg-surface p-1 pl-2 font-mono text-base leading-5 whitespace-pre text-fg outline-none"
            wrap="off"
            spellCheck={false}
            value={text}
            onChange={(event) => setText(event.target.value)}
            onScroll={(event) => {
              if (gutterRef.current) {
                gutterRef.current.scrollTop = event.currentTarget.scrollTop
              }
            }}
          />
        </div>
      ) : null}
      {source.isSuccess && !editing ? (
        <div
          className="min-h-0 flex-1 overflow-auto rounded-xs border border-border bg-surface font-mono text-base"
          role="document"
        >
          <div className="flex min-w-max flex-col">
            {lines.map((line, index) => {
              const number = index + 1
              const highlighted = number === highlightLine
              return (
                <div
                  key={number}
                  id={`src-line-${number}`}
                  ref={highlighted ? highlightRef : undefined}
                  className={
                    highlighted
                      ? 'flex gap-3 bg-accent-bg px-2 text-fg'
                      : 'flex gap-3 px-2'
                  }
                >
                  <span
                    aria-hidden
                    className="w-10 flex-none text-right text-fg-subtle select-none"
                  >
                    {number}
                  </span>
                  <span className="whitespace-pre text-fg">{line}</span>
                </div>
              )
            })}
          </div>
        </div>
      ) : null}
      {source.isSuccess ? (
        <p className="sbx-mono sbx-muted m-0 text-base">
          {source.data.path} ·{' '}
          {canEdit ? t('source.editHint') : t('source.readOnly')}
        </p>
      ) : null}
    </aside>
  )
}
