// Очистка остановленных песочниц (T-3.9.10, FR-SBX-12): предпросмотр со
// списком, выбор удаляемых, защищённая системная песочница недоступна;
// подтверждение опасного действия с числом и подача операции sandbox.cleanup.

import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useMutation, useQuery } from '@tanstack/react-query'

import { api } from '@/shared/api'
import type { CleanupItem, ErrorBody, Operation } from '@/shared/api/contracts'
import { ApiErrorCard } from '@/features/network/ApiErrorCard'
import { messageText } from '@/features/shell/message-text'
import { EmptyState, ErrorState, LoadingState } from '@/features/shell/states'
import { formatNumber } from '@/shared/lib/format'
import { useLocale } from '@/shared/lib/language'
import { Button } from '@/shared/ui/button'
import { Checkbox } from '@/shared/ui/checkbox'
import { ConfirmDialog } from '@/shared/ui/confirm-dialog'
import { Dialog } from '@/shared/ui/dialog'
import { StatusBadge } from '@/shared/ui/status-badge'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/shared/ui/table'

import { sandboxErrorBody } from './error-body'

export interface CleanupDialogProps {
  open: boolean
  onClose: () => void
  /** Операция очистки подана — родитель ведёт её в журнал */
  onSubmitted: (operation: Operation) => void
}

function statusLabel(item: CleanupItem, t: (key: string) => string): string {
  if (item.status === 'stopped') return t('list.statusStopped')
  if (item.status === 'running') return t('list.statusRunning')
  return item.status || '—'
}

export function CleanupDialog({
  open,
  onClose,
  onSubmitted,
}: CleanupDialogProps) {
  const { t, i18n } = useTranslation('sandboxes')
  const locale = useLocale()
  const [selected, setSelected] = useState<string[]>([])
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [submitError, setSubmitError] = useState<ErrorBody | null>(null)

  const preview = useQuery({
    queryKey: ['sandboxes', 'cleanup', 'preview'],
    queryFn: () => api.cleanupPreview(),
    enabled: open,
  })

  const submit = useMutation({
    mutationFn: (names: string[]) => api.submitCleanup({ names }),
  })

  const items = preview.data?.items ?? []
  const removable = items.filter((item) => item.removable)
  const selectedCount = selected.length
  const allSelected =
    removable.length > 0 &&
    removable.every((item) => selected.includes(item.name))

  const closePreview = () => {
    if (submit.isPending) return
    setSubmitError(null)
    onClose()
  }

  const toggle = (name: string, checked: boolean) => {
    setSelected((current) =>
      checked
        ? current.includes(name)
          ? current
          : [...current, name]
        : current.filter((item) => item !== name),
    )
  }

  const handleSubmit = async () => {
    if (submit.isPending || selected.length === 0) return
    setSubmitError(null)
    try {
      const operation = await submit.mutateAsync(selected)
      setConfirmOpen(false)
      setSubmitError(null)
      onClose()
      onSubmitted(operation)
    } catch (error) {
      setConfirmOpen(false)
      setSubmitError(sandboxErrorBody(error))
    }
  }

  return (
    <>
      <Dialog
        open={open && !confirmOpen}
        onClose={closePreview}
        title={t('cleanup.title')}
        size="md"
        onPrimary={() => {
          if (selectedCount > 0 && !preview.isPending) setConfirmOpen(true)
        }}
        footer={
          <>
            <Button variant="secondary" onClick={closePreview}>
              {t('actions.cancel', { ns: 'common' })}
            </Button>
            <Button
              variant="destructive"
              disabled={selectedCount === 0 || preview.isPending}
              onClick={() => setConfirmOpen(true)}
            >
              {t('cleanup.confirmButton')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-3">
          <p className="sbx-muted m-0 text-md">{t('cleanup.description')}</p>
          {submitError ? (
            <ApiErrorCard
              title={t('cleanup.failed')}
              error={submitError}
              namespaces={['sandboxes', 'common']}
            />
          ) : null}
          {preview.isPending ? (
            <LoadingState label={t('cleanup.loading')} />
          ) : null}
          {preview.isError ? (
            <ErrorState
              error={preview.error}
              retry={() => void preview.refetch()}
            />
          ) : null}
          {preview.isSuccess && items.length === 0 ? (
            <EmptyState
              title={t('cleanup.empty')}
              hint={t('cleanup.emptyHint')}
            />
          ) : null}
          {preview.isSuccess && items.length > 0 ? (
            <>
              {/* Выбирать нечего: все остановленные — системные. Прежде здесь
                  стоял молча выключенный флажок — выглядело как «не нажимается» */}
              {removable.length === 0 ? (
                <p role="status" className="m-0 text-md text-fg">
                  {t('cleanup.nothingRemovable')}
                </p>
              ) : (
                <Checkbox
                  label={t('cleanup.selectAll')}
                  inputProps={{
                    checked: allSelected,
                    onChange: (event) =>
                      setSelected(
                        event.target.checked
                          ? removable.map((item) => item.name)
                          : [],
                      ),
                  }}
                />
              )}
              <div className="overflow-x-auto">
                <Table dense aria-label={t('cleanup.tableLabel')}>
                  <TableHeader>
                    <TableRow>
                      <TableHead scope="col">
                        <span className="sr-only">
                          {t('cleanup.columnSelect')}
                        </span>
                      </TableHead>
                      <TableHead scope="col">
                        {t('cleanup.columnName')}
                      </TableHead>
                      <TableHead scope="col">
                        {t('cleanup.columnAgent')}
                      </TableHead>
                      <TableHead scope="col">
                        {t('cleanup.columnStatus')}
                      </TableHead>
                      <TableHead scope="col">
                        {t('cleanup.columnImage')}
                      </TableHead>
                      <TableHead scope="col">
                        {t('cleanup.columnNote')}
                      </TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {items.map((item) => {
                      const checked = selected.includes(item.name)
                      return (
                        <TableRow
                          key={item.name}
                          data-cleanup-name={item.name}
                          selected={checked}
                          // Доступная строка переключается кликом по любому месту:
                          // сам флажок мал (16 px). Клик по флажку и его подписи
                          // уже переключил — иначе получится двойное переключение
                          onClick={(event) => {
                            if (!item.removable) return
                            if (
                              (event.target as HTMLElement).closest(
                                'label, input, button, a',
                              ) !== null
                            ) {
                              return
                            }
                            toggle(item.name, !checked)
                          }}
                          className={
                            item.removable ? 'cursor-pointer' : undefined
                          }
                        >
                          <TableCell>
                            <Checkbox
                              label={
                                <span className="sr-only">
                                  {t('cleanup.select', { name: item.name })}
                                </span>
                              }
                              inputProps={{
                                checked,
                                disabled: !item.removable,
                                onChange: (event) =>
                                  toggle(item.name, event.target.checked),
                              }}
                            />
                          </TableCell>
                          <TableCell className="sbx-mono">
                            {item.name}
                          </TableCell>
                          <TableCell className="sbx-mono">
                            {item.agent || '—'}
                          </TableCell>
                          <TableCell>{statusLabel(item, t)}</TableCell>
                          <TableCell className="sbx-mono break-all">
                            {item.image || '—'}
                          </TableCell>
                          <TableCell>
                            {item.system ? (
                              <StatusBadge tone="neutral" variant="pill">
                                {t('cleanup.systemProtected')}
                              </StatusBadge>
                            ) : !item.removable ? (
                              <span className="sbx-muted text-sm">
                                {item.reason
                                  ? messageText(i18n, item.reason)
                                  : t('cleanup.protected')}
                              </span>
                            ) : null}
                          </TableCell>
                        </TableRow>
                      )
                    })}
                  </TableBody>
                </Table>
              </div>
              <p role="status" className="m-0 text-md font-medium">
                {t('cleanup.selected', {
                  count: formatNumber(selectedCount, { lang: locale }),
                })}
              </p>
            </>
          ) : null}
        </div>
      </Dialog>

      <ConfirmDialog
        open={open && confirmOpen}
        onClose={() => setConfirmOpen(false)}
        onConfirm={() => void handleSubmit()}
        destructive
        title={t('cleanup.confirmTitle', {
          count: formatNumber(selectedCount, { lang: locale }),
        })}
        description={t('cleanup.confirmDescription', {
          count: formatNumber(selectedCount, { lang: locale }),
        })}
        consequences={[t('cleanup.confirmConsequence')]}
        confirmLabel={t('cleanup.confirmAction')}
      />
    </>
  )
}
