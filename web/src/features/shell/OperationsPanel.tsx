// Панель операций (6.3, 12.10): выдвижная, 368 px. Выполняющиеся с
// прогрессом, последние завершённые, переход в журнал. Esc закрывает,
// фокус возвращается на кнопку «Операции».

import { useEffect, useRef } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'
import { X } from 'lucide-react'

import { isActiveOperationStatus } from '@/shared/api'
import { useOperations } from '@/shared/api/queries'
import type { Operation } from '@/shared/api/contracts'
import { Button } from '@/shared/ui/button'
import { registerDialog } from '@/shared/ui/dialog-stack'

import { EmptyState, ErrorState, LoadingState } from './states'
import { useShellUi } from './shell-ui-state'
import { OperationListItem } from '@/features/operations/OperationListItem'

const FINISHED_LIMIT = 6

const isActive = (item: Operation) => isActiveOperationStatus(item.status)

export function OperationsPanel() {
  const { t } = useTranslation('shell')
  const operations = useOperations()
  const navigate = useNavigate()
  const { panelOpen, setPanelOpen, panelTriggerRef } = useShellUi()
  const panelRef = useRef<HTMLElement>(null)
  const closeRef = useRef<HTMLButtonElement>(null)

  // Открытая панель — в стеке модальных окон: «Назад» закрывает её
  useEffect(() => {
    if (!panelOpen) return
    return registerDialog(() => {
      setPanelOpen(false)
      panelTriggerRef.current?.focus()
    })
  }, [panelOpen, setPanelOpen, panelTriggerRef])

  useEffect(() => {
    if (!panelOpen) return
    // Фокус уходит в панель; по Esc возвращается на кнопку «Операции»
    closeRef.current?.focus()
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation()
        setPanelOpen(false)
        panelTriggerRef.current?.focus()
        return
      }
      if (event.key !== 'Tab') return
      // Простой цикл: фокус не покидает панель, пока она открыта
      const focusable = panelRef.current?.querySelectorAll<HTMLElement>(
        'button:not([disabled]), [href], input:not([disabled]), [tabindex]:not([tabindex="-1"])',
      )
      if (!focusable || focusable.length === 0) return
      const first = focusable[0]
      const last = focusable[focusable.length - 1]
      if (!first || !last) return
      const current = document.activeElement
      const inside = panelRef.current?.contains(current) ?? false
      if (event.shiftKey && (current === first || !inside)) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && (current === last || !inside)) {
        event.preventDefault()
        first.focus()
      }
    }
    document.addEventListener('keydown', onKeyDown, true)
    return () => document.removeEventListener('keydown', onKeyDown, true)
  }, [panelOpen, setPanelOpen, panelTriggerRef])

  const openLog = (id: string) => {
    setPanelOpen(false)
    void navigate({ to: '/operations/$id', params: { id } })
  }

  const openAll = () => {
    setPanelOpen(false)
    void navigate({ to: '/operations' })
  }

  const all = operations.data ?? []
  const active = all.filter(isActive)
  const finished = all
    .filter((item) => !isActive(item))
    .slice(0, FINISHED_LIMIT)
  // Пустое состояние одно на всю панель, когда нет ни идущих, ни завершённых
  const isEmpty = active.length === 0 && finished.length === 0

  return (
    <>
      {panelOpen ? (
        <div
          className="sbx-panel-backdrop"
          onClick={() => setPanelOpen(false)}
          aria-hidden="true"
        />
      ) : null}
      <aside
        ref={panelRef}
        className="sbx-panel"
        data-open={panelOpen}
        role="dialog"
        aria-modal={panelOpen ? true : undefined}
        aria-label={t('panel.title')}
      >
        <div className="sbx-panel-header">
          <h2 className="m-0 flex-1 text-sm font-medium">{t('panel.title')}</h2>
          <button
            type="button"
            ref={closeRef}
            className="sbx-icon-btn"
            onClick={() => {
              setPanelOpen(false)
              panelTriggerRef.current?.focus()
            }}
            aria-label={t('panel.close')}
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>
        <div className="sbx-panel-body">
          {operations.isPending ? (
            <LoadingState label={t('panel.loading')} />
          ) : null}
          {operations.isError ? (
            <ErrorState
              error={operations.error}
              retry={() => void operations.refetch()}
            />
          ) : null}
          {operations.isSuccess && isEmpty ? (
            <EmptyState title={t('panel.empty')} hint={t('panel.emptyHint')} />
          ) : null}
          {!isEmpty ? (
            <>
              {active.map((item) => (
                <OperationListItem
                  key={item.id}
                  operation={item}
                  onOpen={openLog}
                />
              ))}
              {active.length > 0 && finished.length > 0 ? (
                <div className="sbx-nav-group-label">{t('panel.finished')}</div>
              ) : null}
              {finished.map((item) => (
                <OperationListItem
                  key={item.id}
                  operation={item}
                  onOpen={openLog}
                />
              ))}
            </>
          ) : null}
        </div>
        <div className="border-t border-border-subtle p-2">
          <Button
            variant="ghost"
            size="sm"
            className="w-full"
            onClick={openAll}
          >
            {t('panel.allOperations')}
          </Button>
        </div>
      </aside>
    </>
  )
}
