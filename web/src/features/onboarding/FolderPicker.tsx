// Браузер каталогов мастера (FR-SBX-03, TD-08): диски и папки ядра через
// GET /browse. Папки с манифестом library.yaml помечены — удобно открывать
// существующую библиотеку; пустую папку можно создать на месте.
//
// В окне приложения папку выбирает системный диалог проводника (10.61):
// вызов моста уходит один раз на открытие, свой диалог остаётся вкладке
// браузера и запасом на случай отказа моста.

import { useEffect, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { ArrowUp, Folder, HardDrive } from 'lucide-react'

import { ApiError, api } from '@/shared/api'
import type { ErrorBody } from '@/shared/api/contracts'
import { hasSystemFolderPicker, pickSystemFolder } from '@/shared/desktop'
import { ApiErrorCard } from '@/features/network/ApiErrorCard'
import { Button } from '@/shared/ui/button'
import { Dialog } from '@/shared/ui/dialog'
import { LoadingState } from '@/features/shell/states'
import { cn } from '@/shared/lib/cn'

export interface FolderPickerProps {
  open: boolean
  onClose: () => void
  onChoose: (path: string) => void
  /** Папка, на которой открывается браузер (текущее значение поля) */
  initialPath?: string
}

function startPath(initialPath: string | undefined): string | null {
  const trimmed = initialPath?.trim() ?? ''
  return trimmed === '' ? null : trimmed
}

export function FolderPicker({
  open,
  onClose,
  onChoose,
  initialPath,
}: FolderPickerProps) {
  const { t } = useTranslation('onboarding')
  // Браузер монтируется на каждое открытие — старт с текущей папки поля
  const [path, setPath] = useState<string | null>(() => startPath(initialPath))
  // Мост отказал — до закрытия выбора работает свой диалог
  const [bridgeFailed, setBridgeFailed] = useState(false)
  // Пока системный диалог открыт (он модален окну), свой не показывается
  const systemPending = open && !bridgeFailed && hasSystemFolderPicker()
  // Ответы родителя меняются на каждом рендере — эффект ждёт только открытие
  const callbacksRef = useRef({ onClose, onChoose })
  useEffect(() => {
    callbacksRef.current = { onClose, onChoose }
  })

  useEffect(() => {
    if (!open) return
    const pick = pickSystemFolder({
      title: t('library.picker.title'),
      defaultPath: startPath(initialPath) ?? undefined,
    })
    if (pick === undefined) return
    let cancelled = false
    pick
      .then((chosen) => {
        if (cancelled) return
        if (chosen === null) callbacksRef.current.onClose()
        else callbacksRef.current.onChoose(chosen)
      })
      .catch(() => {
        // Мост отказал — выбор остаётся возможным своим диалогом
        if (!cancelled) setBridgeFailed(true)
      })
    return () => {
      cancelled = true
    }
    // Заголовок и стартовая папка читаются на открытии
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  const listing = useQuery({
    queryKey: ['browse', path],
    queryFn: () => api.browseDirectories(path ?? undefined),
    enabled: open && !systemPending,
    staleTime: 0,
  })

  const currentPath = listing.data?.path ?? null
  const data = listing.data
  const entries = data?.entries ?? []
  const errorBody =
    listing.error instanceof ApiError ? listing.error.body : null

  // Пока открыт системный диалог (он модален окну), свой не показывается
  if (systemPending) return null

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={t('library.picker.title')}
      size="md"
      onPrimary={() => {
        if (currentPath !== null && !listing.isFetching) onChoose(currentPath)
      }}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            {t('actions.cancel')}
          </Button>
          <Button
            variant="primary"
            disabled={currentPath === null || listing.isFetching}
            onClick={() => {
              if (currentPath !== null) onChoose(currentPath)
            }}
          >
            {t('library.picker.chooseCurrent')}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <div className="flex items-center gap-2">
          <Button
            variant="ghost"
            size="sm"
            disabled={path === null}
            onClick={() => setPath(data?.parent ?? null)}
          >
            <ArrowUp size={14} aria-hidden />
            {t('actions.up')}
          </Button>
          <p className="sbx-mono m-0 min-w-0 flex-1 truncate text-sm text-fg-muted">
            {currentPath ?? '—'}
          </p>
        </div>
        {listing.isPending ? (
          <LoadingState label={t('library.picker.loading')} />
        ) : errorBody ? (
          <ApiErrorCard
            title={t('library.picker.title')}
            error={errorBody as ErrorBody}
            namespaces={['settings', 'onboarding']}
          />
        ) : entries.length === 0 ? (
          <p className="sbx-muted m-0 text-sm">{t('library.picker.empty')}</p>
        ) : (
          <ul className="m-0 flex max-h-72 list-none flex-col gap-0.5 overflow-y-auto p-0">
            {entries.map((entry) => {
              const Icon = entry.kind === 'drive' ? HardDrive : Folder
              return (
                <li key={entry.path}>
                  <button
                    type="button"
                    onClick={() => setPath(entry.path)}
                    className={cn(
                      'flex w-full cursor-pointer items-center gap-2 rounded-xs px-2 py-1.5 text-left text-md hover:bg-surface-2',
                    )}
                  >
                    <Icon size={16} aria-hidden className="flex-none" />
                    <span className="min-w-0 flex-1 truncate">
                      {entry.name}
                    </span>
                    {entry.hasManifest ? (
                      <span className="sbx-subtle flex-none text-sm">
                        {t('library.picker.manifestMark')}
                      </span>
                    ) : null}
                  </button>
                </li>
              )
            })}
          </ul>
        )}
      </div>
    </Dialog>
  )
}
