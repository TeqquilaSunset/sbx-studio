// Диалог диагностического архива (T-3.6.7, FR-DIA-09, NFR-OBS-04):
// перечень частей `ArchivePlan` с галочками (недоступные выключены с
// причиной), папка назначения (по умолчанию — от ядра), пояснение про
// сокрытие секретов и личных данных. «Сохранить» подаёт операцию
// `system.diagnostics_export`; недоступная папка (400
// archive.destination_invalid) — текстом у поля.

import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import type { ErrorBody, Operation } from '@/shared/api/contracts'
import type {
  ArchiveEntryId,
  ArchivePlan,
} from '@/shared/api/domains/diagnostics'
import { ApiErrorCard } from '@/features/network/ApiErrorCard'
import { messageText } from '@/features/shell/message-text'
import { ErrorState, LoadingState } from '@/features/shell/states'
import { formatSize } from '@/shared/lib/format'
import { useLocale } from '@/shared/lib/language'
import { Button } from '@/shared/ui/button'
import { Checkbox } from '@/shared/ui/checkbox'
import { Dialog } from '@/shared/ui/dialog'
import { Field } from '@/shared/ui/field'
import { Input } from '@/shared/ui/input'

import { apiErrorBody, useSubmitArchive } from './disk-queries'

export interface ArchiveDialogProps {
  open: boolean
  onClose: () => void
  /** План архива — общий запрос родителя */
  plan: ArchivePlan | undefined
  planPending: boolean
  planError: unknown
  onRetryPlan: () => void
  /** Операция подана — родитель ведёт её на месте */
  onSubmitted: (operation: Operation) => void
}

/** Причина недоступности папки из params ошибки */
function destinationReason(body: ErrorBody): string {
  const raw = body.params?.['reason']
  return typeof raw === 'string' ? raw : ''
}

export function ArchiveDialog({
  open,
  onClose,
  plan,
  planPending,
  planError,
  onRetryPlan,
  onSubmitted,
}: ArchiveDialogProps) {
  const { t, i18n } = useTranslation('diagnostics')
  const locale = useLocale()
  const submit = useSubmitArchive()
  // Отмеченные части; null — ещё не инициализировано планом
  const [selected, setSelected] = useState<string[] | null>(null)
  const [destination, setDestination] = useState('')
  // Причина archive.destination_invalid у поля (not_absolute и т. п.)
  const [fieldReason, setFieldReason] = useState('')
  const [submitError, setSubmitError] = useState<ErrorBody | null>(null)

  const entries = plan?.entries ?? []

  // План приехал — начальное состояние: включённые по умолчанию доступные
  // части и папка от ядра (вывод во время рендера, по смене плана)
  const [initialisedFor, setInitialisedFor] = useState<ArchivePlan | null>(null)
  if (plan !== undefined && initialisedFor !== plan) {
    setInitialisedFor(plan)
    setSelected(
      entries
        .filter((entry) => entry.available && entry.includedByDefault)
        .map((entry) => entry.id),
    )
    setDestination(plan.defaultDestination ?? '')
  }

  const close = () => {
    if (submit.isPending) return
    setSubmitError(null)
    setFieldReason('')
    onClose()
  }

  const toggle = (id: string, checked: boolean) => {
    setSelected((current) =>
      checked
        ? current?.includes(id)
          ? current
          : [...(current ?? []), id]
        : (current ?? []).filter((item) => item !== id),
    )
  }

  const handleSubmit = async () => {
    if (submit.isPending || selected === null || selected.length === 0) return
    setSubmitError(null)
    setFieldReason('')
    try {
      const operation = await submit.mutateAsync({
        destination,
        entries: selected as ArchiveEntryId[],
      })
      onClose()
      // Отметки и папка — заново из плана при следующем открытии
      setInitialisedFor(null)
      onSubmitted(operation)
    } catch (error) {
      const body = apiErrorBody(error)
      if (body !== null && body.code === 'archive.destination_invalid') {
        // Причина у поля: not_absolute / not_dir / not_writable
        setFieldReason(destinationReason(body))
        return
      }
      setSubmitError(
        body ?? {
          code: 'api.unknown',
          params: {},
          technical: error instanceof Error ? error.message : String(error),
          details: [],
          hints: [],
          output: '',
        },
      )
    }
  }

  return (
    <Dialog
      open={open}
      onClose={close}
      title={t('archive.dialogTitle')}
      size="md"
      onPrimary={() => void handleSubmit()}
      footer={
        <>
          <Button variant="secondary" onClick={close}>
            {t('actions.cancel', { ns: 'common' })}
          </Button>
          <Button
            variant="primary"
            disabled={selected === null || selected.length === 0}
            loading={submit.isPending}
            onClick={() => void handleSubmit()}
          >
            {t('archive.save')}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <p className="sbx-muted m-0 text-md">{t('archive.hint')}</p>
        <p className="sbx-muted m-0 text-sm">{t('archive.redactNote')}</p>

        {submitError ? (
          <ApiErrorCard
            title={t('archive.failedTitle')}
            error={submitError}
            namespaces={['diagnostics', 'common']}
          />
        ) : null}

        {planPending ? <LoadingState label={t('archive.loading')} /> : null}
        {planError ? (
          <ErrorState error={planError} retry={onRetryPlan} />
        ) : null}

        {plan !== undefined ? (
          <>
            <fieldset className="m-0 flex min-w-0 flex-col gap-2 border-0 p-0">
              <legend className="p-0 text-sm font-medium">
                {t('archive.entriesTitle')}
              </legend>
              <ul className="m-0 flex list-none flex-col gap-1 p-0">
                {entries.map((entry) => (
                  <li key={entry.id} data-archive-entry={entry.id}>
                    <Checkbox
                      label={
                        <span className="flex flex-wrap items-baseline gap-x-2">
                          <span>{t(`archive.entry.${entry.id}`)}</span>
                          {entry.available ? (
                            entry.sizeBytes !== null &&
                            entry.sizeBytes !== undefined ? (
                              <span className="sbx-muted text-sm">
                                {formatSize(entry.sizeBytes, { lang: locale })}
                              </span>
                            ) : null
                          ) : (
                            <span className="sbx-muted text-sm">
                              {typeof entry.reason === 'string' &&
                              entry.reason !== ''
                                ? messageText(i18n, {
                                    code: entry.reason,
                                    params: {},
                                  })
                                : null}
                            </span>
                          )}
                        </span>
                      }
                      inputProps={{
                        checked: selected?.includes(entry.id) ?? false,
                        disabled: !entry.available,
                        onChange: (event) =>
                          toggle(entry.id, event.target.checked),
                      }}
                    />
                  </li>
                ))}
              </ul>
            </fieldset>
            <Field
              label={t('archive.destination')}
              hint={t('archive.destinationHint')}
            >
              <Input
                mono
                autoComplete="off"
                spellCheck={false}
                value={destination}
                aria-invalid={fieldReason !== ''}
                onChange={(event) => {
                  setDestination(event.target.value)
                  setFieldReason('')
                }}
              />
            </Field>
            {fieldReason !== '' ? (
              <p className="m-0 text-sm text-danger" role="alert">
                {t(`archive.reason.${fieldReason}`, {
                  defaultValue: fieldReason,
                })}
              </p>
            ) : null}
          </>
        ) : null}
      </div>
    </Dialog>
  )
}
