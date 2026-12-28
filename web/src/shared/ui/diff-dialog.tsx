// Диалог различий (FR-LIB-06, 12.9 «Редактор кода и различия»): версия,
// из которой загружена форма, против текущего файла. Удалённые строки —
// красным, добавленные — зелёным, с номерами строк; сравнение доступно
// с клавиатуры и экранного диктора (12.12).

import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'

import { diffLines, type DiffRow } from '@/shared/lib/diff'
import { cn } from '@/shared/lib/cn'
import { Button } from '@/shared/ui/button'
import { Dialog } from '@/shared/ui/dialog'

export interface DiffDialogProps {
  open: boolean
  onClose: () => void
  /** Путь файла: groups/<имя>.yaml, images/<имя>.yaml */
  path: string
  /** Текст версии, из которой загружена форма; null — не сохранилась */
  baseText: string | null
  /** Текст текущего файла; null — ещё не прочитан */
  currentText: string | null
  /** Текущий файл читается */
  loading: boolean
  /** Текущий файл не прочитан */
  error: boolean
  /** Повторить чтение текущего файла */
  onRetry: () => void
  /** Пояснение вместо различий (двоичный или обрезанный файл) */
  note?: string | null
}

const ROW_CLASS: Record<DiffRow['kind'], string> = {
  same: 'bg-transparent text-fg',
  added: 'bg-success-bg text-fg',
  removed: 'bg-danger-bg text-fg',
}

const MARK: Record<DiffRow['kind'], string> = {
  same: ' ',
  added: '+',
  removed: '−',
}

function DiffLine({ row }: { row: DiffRow }) {
  const { t } = useTranslation('ui')
  const screenText =
    row.kind === 'added'
      ? t('diff.addedLine', { line: row.newNumber ?? '', text: row.text })
      : row.kind === 'removed'
        ? t('diff.removedLine', { line: row.oldNumber ?? '', text: row.text })
        : t('diff.sameLine', {
            line: row.oldNumber ?? row.newNumber ?? '',
            text: row.text,
          })
  return (
    <div className={cn('flex gap-2 px-2', ROW_CLASS[row.kind])}>
      <span aria-hidden className="w-3 flex-none select-none text-center">
        {MARK[row.kind]}
      </span>
      <span
        aria-hidden
        className="w-10 flex-none select-none text-right text-fg-subtle"
      >
        {row.oldNumber ?? ''}
      </span>
      <span
        aria-hidden
        className="w-10 flex-none select-none text-right text-fg-subtle"
      >
        {row.newNumber ?? ''}
      </span>
      <span aria-hidden className="whitespace-pre">
        {row.text}
      </span>
      <span className="sr-only">{screenText}</span>
    </div>
  )
}

export function DiffDialog({
  open,
  onClose,
  path,
  baseText,
  currentText,
  loading,
  error,
  onRetry,
  note = null,
}: DiffDialogProps) {
  const { t } = useTranslation('ui')
  const rows = useMemo(
    () =>
      baseText !== null && currentText !== null
        ? diffLines(baseText, currentText)
        : [],
    [baseText, currentText],
  )
  const added = rows.filter((row) => row.kind === 'added').length
  const removed = rows.filter((row) => row.kind === 'removed').length

  return (
    <Dialog
      open={open}
      onClose={onClose}
      size="md"
      title={t('diff.title', { path })}
    >
      {loading ? <p className="m-0 text-md">{t('diff.loading')}</p> : null}
      {error ? (
        <div className="flex flex-col items-start gap-2">
          <p role="alert" className="m-0 text-md">
            {t('diff.loadFailed')}
          </p>
          <Button variant="secondary" size="sm" onClick={onRetry}>
            {t('common:actions.retry')}
          </Button>
        </div>
      ) : null}
      {!loading && !error && note !== null ? (
        <p className="m-0 text-md">{note}</p>
      ) : null}
      {!loading &&
      !error &&
      note === null &&
      (baseText === null || currentText === null) ? (
        <p className="m-0 text-md">{t('diff.unavailable')}</p>
      ) : null}
      {!loading &&
      !error &&
      note === null &&
      baseText !== null &&
      currentText !== null ? (
        <div className="flex flex-col gap-2">
          <p className="sr-only">{t('diff.summary', { added, removed })}</p>
          {added === 0 && removed === 0 ? (
            <p className="m-0 text-md">{t('diff.noChanges')}</p>
          ) : (
            <div
              className="min-h-0 overflow-auto rounded-xs border border-border bg-surface-2 p-2 font-mono text-base"
              role="document"
            >
              {rows.map((row, index) => (
                <DiffLine key={index} row={row} />
              ))}
            </div>
          )}
        </div>
      ) : null}
    </Dialog>
  )
}
