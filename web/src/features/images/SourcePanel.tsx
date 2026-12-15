// Исходник YAML образа: только чтение (FR-IMG-06, версия 0.1), с номерами
// строк. По проблеме проверки подсвечивается и показывается нужная строка —
// форма и исходник изображают один документ (FR-IMG-03).

import { useEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { useQuery } from '@tanstack/react-query'

import { LoadingState, ErrorState } from '@/features/shell/states'
import { readFileSource } from './api'

export interface SourcePanelProps {
  /** Относительный путь файла: images/<имя>.yaml */
  path: string
  /** Строка для подсветки (из списка проблем проверки) */
  highlightLine: number | null
  /** Заголовок панели */
  title: string
  className?: string
}

export function SourcePanel({
  path,
  highlightLine,
  title,
  className,
}: SourcePanelProps) {
  const { t } = useTranslation('images')
  const source = useQuery({
    queryKey: ['library', 'source', path],
    queryFn: () => readFileSource(path),
  })
  const highlightRef = useRef<HTMLDivElement | null>(null)

  // Переход к строке: прокрутка внутри панели
  useEffect(() => {
    if (highlightLine !== null && highlightRef.current) {
      highlightRef.current.scrollIntoView({ block: 'center' })
    }
  }, [highlightLine, source.data])

  const lines = (source.data?.content ?? '').split('\n')

  return (
    <aside
      aria-label={title}
      className={
        className ??
        'flex min-h-0 min-w-0 flex-1 flex-col gap-2 rounded-sm border border-border bg-surface-2 p-3'
      }
    >
      <p className="m-0 text-md font-medium">{title}</p>
      {source.isPending ? <LoadingState label={t('source.loading')} /> : null}
      {source.isError ? (
        <ErrorState error={source.error} retry={() => void source.refetch()} />
      ) : null}
      {source.isSuccess ? (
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
          {source.data.path} · {t('source.readOnly')}
        </p>
      ) : null}
    </aside>
  )
}
