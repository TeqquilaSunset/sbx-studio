// Исходник YAML образа: просмотр с номерами строк и правка текста (FR-IMG-06,
// FR-LIB-07). Правка — часть черновика формы: текст, режим правки и ошибки
// держит родитель (ImageEditor); панель показывает текст, вызывает действия и
// перечитывает файл при конфликте library.file_changed. По проблеме проверки
// подсвечивается нужная строка; файлы групп остаются только для чтения.

import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useQuery } from '@tanstack/react-query'

import type { ErrorBody, SourceFile } from '@/shared/api/contracts'
import { LoadingState, ErrorState } from '@/features/shell/states'
import { ApiErrorCard } from '@/features/network/ApiErrorCard'
import { Button } from '@/shared/ui/button'

import { readFileSource } from './api'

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
  /** Текст правки из черновика формы */
  value?: string
  /** Идёт правка текста */
  editing?: boolean
  /** «Изменить»: начать правку с содержимого файла */
  onStartEdit?: (content: string) => void
  /** Текст изменён */
  onChangeText?: (text: string) => void
  /** «Отмена»: выйти из правки без сохранения */
  onCancelEdit?: () => void
  /** «Сохранить»: сохранить черновик формы (документ и исходник) */
  onSave?: () => void
  /** Сохранение идёт */
  saving?: boolean
  /** Ошибка сохранения исходника; показывается после попытки сохранить */
  saveError?: ErrorBody | null
  /** Файл перечитан после library.file_changed — родитель обновляет черновик */
  onReload?: (source: SourceFile) => void
}

export function SourcePanel({
  path,
  highlightLine,
  title,
  className,
  editable,
  value = '',
  editing = false,
  onStartEdit,
  onChangeText,
  onCancelEdit,
  onSave,
  saving = false,
  saveError = null,
  onReload,
}: SourcePanelProps) {
  const { t } = useTranslation('images')
  // Правка текста — только у исходника образа (images/<имя>.yaml)
  const canEdit = editable ?? /^images\/[\w-]+\.yaml$/.test(path)
  const source = useQuery({
    queryKey: ['library', 'source', path],
    queryFn: () => readFileSource(path),
  })
  const highlightRef = useRef<HTMLDivElement | null>(null)
  const gutterRef = useRef<HTMLDivElement | null>(null)
  const [selectedError, setSelectedError] = useState<{
    error: ErrorBody
    line: number
  } | null>(null)

  // Переход к строке: прокрутка внутри панели
  useEffect(() => {
    if (highlightLine !== null && highlightRef.current) {
      highlightRef.current.scrollIntoView({ block: 'center' })
    }
  }, [highlightLine, source.data])

  const lines = (source.data?.content ?? '').split('\n')
  const editLines = value.split('\n')

  const reloadSource = async () => {
    const result = await source.refetch()
    if (result.data) {
      onReload?.(result.data)
    }
  }

  const selectedErrorLine =
    selectedError !== null && selectedError.error === saveError
      ? selectedError.line
      : null

  const jumpToErrorLine = (line: number) => {
    if (saveError !== null) setSelectedError({ error: saveError, line })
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
  const errorLine =
    selectedErrorLine !== null && errorLines.includes(selectedErrorLine)
      ? selectedErrorLine
      : (errorLines[0] ?? null)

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
          <Button
            variant="secondary"
            size="sm"
            onClick={() => onStartEdit?.(source.data.content)}
          >
            {t('source.edit')}
          </Button>
        ) : null}
        {editing ? (
          <>
            <Button
              variant="secondary"
              size="sm"
              disabled={saving}
              onClick={() => onCancelEdit?.()}
            >
              {t('source.cancel')}
            </Button>
            <Button
              variant="primary"
              size="sm"
              loading={saving}
              onClick={() => onSave?.()}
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
            value={value}
            onChange={(event) => onChangeText?.(event.target.value)}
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
