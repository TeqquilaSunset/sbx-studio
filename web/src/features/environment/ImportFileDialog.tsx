// Диалог «Пакетная настройка из файла» (FR-SEC-06): вставка текста или выбор
// файла, предпросмотр таблицей «переменная → хосты» со статусами (новая /
// обновление / конфликт / ошибка) и выбором записей. Значения в предпросмотре
// не показываются — их нет в ответе ядра. Импорт подтверждённых записей —
// операцией secret.import; операция отдаётся наружу через onSuccess, чтобы
// панель шагов показалась на экране после закрытия диалога.

import { useState } from 'react'
import { useMutation } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { ApiError, api } from '@/shared/api'
import type {
  ErrorBody,
  Operation,
  SecretImportEntry,
  SecretImportPreview,
} from '@/shared/api/contracts'
import { ApiErrorCard } from '@/features/network/ApiErrorCard'
import { formatNumber } from '@/shared/lib/format'
import { Button } from '@/shared/ui/button'
import { Checkbox } from '@/shared/ui/checkbox'
import { Dialog } from '@/shared/ui/dialog'
import { Field } from '@/shared/ui/field'
import { TextArea } from '@/features/images/TextArea'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/shared/ui/table'

function toErrorBody(error: unknown): ErrorBody {
  if (error instanceof ApiError) return error.body
  return {
    code: 'api.unknown',
    params: {},
    technical: error instanceof Error ? error.message : String(error),
    details: [],
    hints: [],
    output: '',
  }
}

const ACCEPTABLE = new Set(['new', 'update'])

/** Записи, которые можно импортировать: новые и обновления */
const isAcceptable = (entry: SecretImportEntry): boolean =>
  ACCEPTABLE.has(entry.status)

/**
 * Сбрасывает мутацию: её переменные — текст файла со значениями ключей,
 * и они не должны оставаться в кеше мутаций.
 */
function dropMutation(mutation: { reset: () => void }): void {
  queueMicrotask(() => mutation.reset())
}

export interface ImportFileDialogProps {
  open: boolean
  onClose: () => void
  /** Операция импорта отдаётся экрану для панели шагов */
  onSuccess: (operation: Operation) => void
}

export function ImportFileDialog({
  open,
  onClose,
  onSuccess,
}: ImportFileDialogProps) {
  const { t, i18n } = useTranslation('environment')
  const [content, setContent] = useState('')
  const [fileName, setFileName] = useState('')
  // Предпросмотр привязан к тексту, для которого получен: после правки текста
  // старые индексы записей не годятся для импорта
  const [preview, setPreview] = useState<{
    data: SecretImportPreview
    text: string
  } | null>(null)
  const [selected, setSelected] = useState<ReadonlySet<number>>(new Set())
  const [previewError, setPreviewError] = useState<ErrorBody | null>(null)
  const [submitError, setSubmitError] = useState<ErrorBody | null>(null)
  const [nothingSelected, setNothingSelected] = useState(false)

  // Повторное открытие — с чистого состояния: текст со значениями и
  // предпросмотр не живут между сессиями диалога
  const close = (): void => {
    setContent('')
    setFileName('')
    setPreview(null)
    setSelected(new Set())
    setPreviewError(null)
    setSubmitError(null)
    setNothingSelected(false)
    onClose()
  }

  const previewMutation = useMutation({
    mutationFn: (text: string) => api.previewImport(text),
    onSuccess: (next, text) => {
      setPreview({ data: next, text })
      setSelected(
        new Set(
          next.entries
            .filter((entry) => isAcceptable(entry))
            .map((entry) => entry.index),
        ),
      )
      setPreviewError(null)
      // Текст файла со значениями не остаётся в кеше мутаций
      dropMutation(previewMutation)
    },
    onError: (error) => {
      setPreview(null)
      setSelected(new Set())
      setPreviewError(toErrorBody(error))
      dropMutation(previewMutation)
    },
  })

  const importMutation = useMutation({
    mutationFn: (variables: { text: string; entries: number[] }) =>
      api.importFromFile({
        content: variables.text,
        entries: variables.entries,
        stopOnError: false,
      }),
    onSuccess: (operation) => {
      dropMutation(importMutation)
      close()
      onSuccess(operation)
    },
    onError: (error) => {
      setSubmitError(toErrorBody(error))
      dropMutation(importMutation)
    },
  })

  const toggle = (index: number, on: boolean): void => {
    setSelected((previous) => {
      const next = new Set(previous)
      if (on) next.add(index)
      else next.delete(index)
      return next
    })
  }

  const statusText = (entry: SecretImportEntry): string => {
    switch (entry.status) {
      case 'new':
        return t('keys.importFile.statusNew')
      case 'update':
        return t('keys.importFile.statusUpdate')
      case 'conflict':
        return t('keys.importFile.statusConflict')
      case 'invalid':
        return t('keys.importFile.statusInvalid')
    }
  }

  const submit = (): void => {
    if (preview === null || preview.text !== content) return
    const entries = [...selected].sort((a, b) => a - b)
    if (entries.length === 0) {
      setNothingSelected(true)
      return
    }
    setNothingSelected(false)
    if (importMutation.isPending) return
    importMutation.mutate({ text: preview.text, entries })
  }

  const previewStale = preview !== null && preview.text !== content
  const previewData = previewStale ? null : (preview?.data ?? null)
  const entries = previewData?.entries ?? []
  const acceptableCount = entries.filter(isAcceptable).length

  return (
    <Dialog
      open={open}
      onClose={close}
      title={t('keys.importFile.title')}
      size="md"
      onPrimary={() => {
        if (preview !== null) submit()
      }}
      footer={
        <>
          <Button
            variant="secondary"
            onClick={close}
            disabled={importMutation.isPending}
          >
            {t('keys.importFile.cancel')}
          </Button>
          <Button
            variant="primary"
            disabled={previewData === null}
            loading={importMutation.isPending}
            onClick={submit}
          >
            {importMutation.isPending
              ? t('keys.importFile.submitting')
              : t('keys.importFile.submit')}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <p className="sbx-muted m-0 max-w-[70ch] text-sm">
          {t('keys.importFile.intro')}
        </p>
        <Field
          label={t('keys.importFile.contentLabel')}
          hint={t('keys.importFile.contentHint')}
        >
          <div className="flex flex-col gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <label className="inline-flex cursor-pointer items-center gap-2 rounded-xs border border-border bg-surface px-2 py-1 text-sm hover:bg-surface-2">
                <span>{t('keys.importFile.fileLabel')}</span>
                <input
                  type="file"
                  accept=".txt,.env,.conf"
                  className="sr-only"
                  onChange={(event) => {
                    const file = event.target.files?.[0]
                    if (!file) return
                    void file.text().then((text) => {
                      setContent(text)
                      setFileName(file.name)
                    })
                  }}
                />
              </label>
              {fileName !== '' ? (
                <span role="status" className="text-sm text-fg-muted">
                  {t('keys.importFile.fileRead', { name: fileName })}
                </span>
              ) : null}
            </div>
            <TextArea
              mono
              rows={6}
              value={content}
              placeholder={t('keys.importFile.contentPlaceholder')}
              onChange={(event) => setContent(event.target.value)}
            />
          </div>
        </Field>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="secondary"
            loading={previewMutation.isPending}
            disabled={content.trim() === ''}
            onClick={() => {
              setSubmitError(null)
              setNothingSelected(false)
              previewMutation.mutate(content)
            }}
          >
            {previewMutation.isPending
              ? t('keys.importFile.previewing')
              : t('keys.importFile.preview')}
          </Button>
          {previewData ? (
            <span role="status" className="text-sm text-fg-muted">
              {t('keys.importFile.summary', {
                total: formatNumber(previewData.total, {
                  lang: i18n.language,
                }),
                accepted: formatNumber(previewData.accepted, {
                  lang: i18n.language,
                }),
              })}
            </span>
          ) : null}
        </div>

        {previewStale ? (
          <p role="status" className="m-0 text-sm text-fg-muted">
            {t('keys.importFile.previewStale')}
          </p>
        ) : null}

        {previewError ? (
          <ApiErrorCard
            title={t('keys.importFile.previewFailed')}
            error={previewError}
            namespaces={['environment', 'common']}
          />
        ) : null}
        {submitError ? (
          <ApiErrorCard
            title={t('keys.importFile.submitFailed')}
            error={submitError}
            namespaces={['environment', 'common']}
          />
        ) : null}

        {previewData !== null && entries.length > 0 ? (
          <div className="overflow-x-auto">
            <Table aria-label={t('keys.importFile.tableLabel')}>
              <TableHeader>
                <TableRow>
                  <TableHead scope="col" className="w-10" />
                  <TableHead scope="col">
                    {t('keys.importFile.columnEnv')}
                  </TableHead>
                  <TableHead scope="col">
                    {t('keys.importFile.columnHosts')}
                  </TableHead>
                  <TableHead scope="col">
                    {t('keys.importFile.columnStatus')}
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {entries.map((entry) => (
                  <TableRow key={entry.index}>
                    <TableCell>
                      {isAcceptable(entry) ? (
                        <Checkbox
                          label=""
                          inputProps={{
                            'aria-label': t('keys.importFile.select', {
                              env: entry.env,
                            }),
                            checked: selected.has(entry.index),
                            onChange: (event) =>
                              toggle(entry.index, event.target.checked),
                          }}
                        />
                      ) : null}
                    </TableCell>
                    <TableCell className="sbx-mono">
                      {entry.env !== '' ? entry.env : '—'}
                    </TableCell>
                    <TableCell className="sbx-mono">
                      {entry.hosts.length > 0 ? entry.hosts.join(', ') : '—'}
                    </TableCell>
                    <TableCell>
                      {statusText(entry)}
                      {entry.status === 'conflict' ? (
                        <p className="sbx-muted m-0 text-sm">
                          {t('keys.importFile.conflictHint')}
                        </p>
                      ) : entry.status === 'invalid' ? (
                        <p className="sbx-muted m-0 text-sm">
                          {t('keys.importFile.invalidHint')}
                        </p>
                      ) : null}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        ) : null}

        {nothingSelected ? (
          <p role="alert" className="m-0 text-sm text-danger">
            {t('keys.importFile.nothingSelected')}
          </p>
        ) : null}
        {previewData !== null && acceptableCount === 0 ? (
          <p role="alert" className="m-0 text-sm text-danger">
            {t('keys.importFile.nothingSelected')}
          </p>
        ) : null}
      </div>
    </Dialog>
  )
}
