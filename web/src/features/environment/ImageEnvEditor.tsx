// Редактор переменных образа (SC-15, FR-ENV-01/02, T-2.7.4): таблица
// ключ–значение поля env выбранного образа с добавлением, удалением,
// перестановкой и вставкой строк KEY=VALUE. Сохранение — тем же вызовом
// saveImage, что у редактора образа; ошибки проверки не дают сохранить и
// подсвечивают строку, предупреждения показываются рядом с таблицей.

import { useMemo, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { ArrowDown, ArrowUp, Plus, TriangleAlert, X } from 'lucide-react'

import { ApiError } from '@/shared/api'
import type { DocumentEnvelope, ErrorBody, Issue } from '@/shared/api/contracts'
import { readImage, saveImage } from '@/features/images/api'
import { normalizeImageDocument } from '@/features/images/model'
import { ApiErrorCard } from '@/features/network/ApiErrorCard'
import { issueText } from '@/features/network/issue-text'
import { ErrorState, LoadingState } from '@/features/shell/states'
import { readTextFromClipboard } from '@/shared/lib/clipboard'
import { formatNumber } from '@/shared/lib/format'
import { TextArea } from '@/features/images/TextArea'
import { Button } from '@/shared/ui/button'
import { Field } from '@/shared/ui/field'
import { Input } from '@/shared/ui/input'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/shared/ui/table'

import {
  envFromRows,
  moveRow,
  parseEnvLines,
  rowsFromEnv,
  validateEnvRows,
  type EnvRow,
} from './env-model'

const ISSUE_NAMESPACES = ['environment', 'images', 'common']

function errorBody(error: unknown): ErrorBody {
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

export interface ImageEnvEditorProps {
  imageId: string
}

/** Загрузка документа образа; форма получает готовый конверт и живёт своей копией строк */
export function ImageEnvEditor({ imageId }: ImageEnvEditorProps) {
  const { t } = useTranslation('environment')
  const query = useQuery({
    queryKey: ['library', 'images', 'image', imageId],
    queryFn: () => readImage(imageId),
  })

  if (query.isPending) {
    return <LoadingState label={t('variables.editor.loading')} />
  }
  if (query.isError) {
    return (
      <div className="flex flex-col items-start gap-2">
        {query.error instanceof ApiError ? (
          <ApiErrorCard
            title={t('variables.editor.loadFailed')}
            error={query.error.body}
            namespaces={ISSUE_NAMESPACES}
          />
        ) : (
          <ErrorState error={query.error} retry={() => void query.refetch()} />
        )}
        <Button
          variant="secondary"
          size="sm"
          onClick={() => void query.refetch()}
        >
          {t('common:actions.retry')}
        </Button>
      </div>
    )
  }
  return <ImageEnvEditorForm imageId={imageId} envelope={query.data} />
}

interface ImageEnvEditorFormProps {
  imageId: string
  envelope: DocumentEnvelope
}

function ImageEnvEditorForm({ imageId, envelope }: ImageEnvEditorFormProps) {
  const { t, i18n } = useTranslation('environment')
  const queryClient = useQueryClient()
  const initialDocument = normalizeImageDocument(envelope.document)

  const [rows, setRows] = useState<EnvRow[]>(() =>
    rowsFromEnv(initialDocument.env),
  )
  const [baseHash, setBaseHash] = useState<string | undefined>(envelope.hash)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<ErrorBody | null>(null)
  const [serverWarnings, setServerWarnings] = useState<Issue[]>(
    envelope.warnings ?? [],
  )
  const [saved, setSaved] = useState(false)
  const [pasteText, setPasteText] = useState('')
  const [pasteNotice, setPasteNotice] = useState<string | null>(null)
  const [clipboardFailed, setClipboardFailed] = useState(false)

  const validation = useMemo(() => validateEnvRows(rows), [rows])
  const hasErrors = validation.errors.length > 0

  const touchRows = (next: EnvRow[]) => {
    setRows(next)
    setSaved(false)
    setSaveError(null)
    setServerWarnings([])
  }

  const updateRow = (index: number, changes: Partial<EnvRow>) => {
    touchRows(
      rows.map((row, current) =>
        current === index ? { ...row, ...changes } : row,
      ),
    )
  }

  const removeRow = (index: number) => {
    touchRows(rows.filter((_, current) => current !== index))
  }

  const reorder = (index: number, delta: -1 | 1) => {
    touchRows(moveRow(rows, index, delta))
  }

  const appendParsed = (text: string) => {
    const parsed = parseEnvLines(text)
    if (parsed.length > 0) {
      touchRows([...rows, ...parsed])
    }
    return parsed.length
  }

  const applyPaste = () => {
    const count = appendParsed(pasteText)
    setClipboardFailed(false)
    setPasteText('')
    setPasteNotice(
      t('variables.editor.pasteAdded', {
        count: formatNumber(count, { lang: i18n.language }),
      }),
    )
  }

  const pasteFromClipboard = async () => {
    const text = await readTextFromClipboard()
    if (text === null) {
      setClipboardFailed(true)
      setPasteNotice(null)
      return
    }
    const count = appendParsed(text)
    setClipboardFailed(false)
    setPasteNotice(
      t('variables.editor.pasteAdded', {
        count: formatNumber(count, { lang: i18n.language }),
      }),
    )
  }

  const save = async () => {
    if (hasErrors || saving) return
    setSaving(true)
    setSaveError(null)
    setSaved(false)
    try {
      const result = await saveImage(
        imageId,
        { ...initialDocument, env: envFromRows(rows) },
        baseHash,
      )
      const savedRows = rowsFromEnv(normalizeImageDocument(result.document).env)
      setRows(savedRows)
      setBaseHash(result.hash)
      setServerWarnings(result.warnings ?? [])
      setSaved(true)
      queryClient.setQueryData(['library', 'images', 'image', imageId], result)
      await Promise.all([
        queryClient.invalidateQueries({
          queryKey: ['library', 'images', 'list'],
        }),
        queryClient.invalidateQueries({
          queryKey: ['environment', 'image-env', imageId],
        }),
      ])
    } catch (error) {
      setSaveError(errorBody(error))
    } finally {
      setSaving(false)
    }
  }

  const warningTexts = new Set<string>()
  for (const issue of validation.warnings) {
    warningTexts.add(issueText(i18n, issue, ISSUE_NAMESPACES))
  }
  for (const issue of serverWarnings) {
    warningTexts.add(issueText(i18n, issue, ISSUE_NAMESPACES))
  }
  const warnings = [...warningTexts]

  return (
    <section
      aria-label={t('variables.editor.title')}
      className="flex flex-col gap-3 rounded-sm border border-border p-3"
    >
      <div className="flex flex-col gap-1">
        <h3 className="m-0 text-md font-medium">
          {t('variables.editor.title')}
        </h3>
        <p className="sbx-muted m-0 max-w-[70ch] text-sm">
          {t('variables.editor.hint')}
        </p>
      </div>

      {saveError ? (
        <ApiErrorCard
          title={t('variables.editor.saveFailed')}
          error={saveError}
          namespaces={ISSUE_NAMESPACES}
        />
      ) : null}
      {saved ? (
        <p role="status" className="m-0 text-sm text-success">
          {t('variables.editor.saved')}
        </p>
      ) : null}

      {rows.length === 0 ? (
        <p className="sbx-muted m-0 text-md">
          {t('variables.imageSection.empty')}
        </p>
      ) : (
        <div className="overflow-x-auto">
          <Table aria-label={t('variables.editor.title')}>
            <TableHeader>
              <TableRow>
                <TableHead scope="col">
                  {t('variables.editor.columnName')}
                </TableHead>
                <TableHead scope="col">
                  {t('variables.editor.columnValue')}
                </TableHead>
                <TableHead scope="col">
                  {t('variables.editor.columnActions')}
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((row, index) => {
                const rowIssues = validation.rowErrors.get(index) ?? []
                const invalid = rowIssues.length > 0
                const label = row.key === '' ? `#${index + 1}` : row.key
                return (
                  <TableRow
                    key={index}
                    data-env-row={index}
                    data-row-error={invalid || undefined}
                    className={invalid ? 'bg-danger-bg' : undefined}
                  >
                    <TableCell className="align-top">
                      <Input
                        mono
                        value={row.key}
                        aria-label={t('variables.editor.nameAria', {
                          number: formatNumber(index + 1, {
                            lang: i18n.language,
                          }),
                        })}
                        aria-invalid={invalid || undefined}
                        placeholder={t('variables.editor.nameLabel')}
                        onChange={(event) =>
                          updateRow(index, { key: event.target.value })
                        }
                      />
                      {rowIssues.map((issue) => (
                        <p
                          key={issue.code}
                          role="alert"
                          className="m-0 mt-1 text-sm text-danger"
                        >
                          {issueText(i18n, issue, ISSUE_NAMESPACES)}
                        </p>
                      ))}
                    </TableCell>
                    <TableCell className="align-top">
                      <Input
                        mono
                        value={row.value}
                        aria-label={t('variables.editor.valueAria', {
                          number: formatNumber(index + 1, {
                            lang: i18n.language,
                          }),
                        })}
                        placeholder={t('variables.editor.valueLabel')}
                        onChange={(event) =>
                          updateRow(index, { value: event.target.value })
                        }
                      />
                    </TableCell>
                    <TableCell className="align-top">
                      <div className="flex items-center gap-1">
                        <Button
                          variant="ghost"
                          size="sm"
                          disabled={index === 0}
                          aria-label={t('variables.editor.moveUp', {
                            name: label,
                          })}
                          onClick={() => reorder(index, -1)}
                        >
                          <ArrowUp aria-hidden />
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          disabled={index === rows.length - 1}
                          aria-label={t('variables.editor.moveDown', {
                            name: label,
                          })}
                          onClick={() => reorder(index, 1)}
                        >
                          <ArrowDown aria-hidden />
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          aria-label={t('variables.editor.remove', {
                            name: label,
                          })}
                          onClick={() => removeRow(index)}
                        >
                          <X aria-hidden />
                        </Button>
                      </div>
                    </TableCell>
                  </TableRow>
                )
              })}
            </TableBody>
          </Table>
        </div>
      )}

      {validation.errors.length > 0 ? (
        <div
          role="alert"
          aria-label={t('variables.editor.errorsTitle')}
          className="flex flex-col gap-1 rounded-xs border border-danger bg-surface px-3 py-2"
        >
          <p className="m-0 text-sm font-medium text-danger">
            {t('variables.editor.fixBeforeSave')}
          </p>
          <ul className="m-0 list-disc pl-5 text-sm">
            {validation.errors.map((issue, index) => (
              <li key={`${issue.code}-${issue.row}-${index}`}>
                {t('variables.editor.rowNumber', {
                  number: formatNumber(issue.row + 1, { lang: i18n.language }),
                })}
                {': '}
                {issueText(i18n, issue, ISSUE_NAMESPACES)}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {warnings.length > 0 ? (
        <div
          aria-label={t('variables.editor.warningsTitle')}
          role="status"
          className="flex flex-col gap-1 rounded-xs border border-warning bg-surface px-3 py-2"
        >
          <p className="m-0 text-sm font-medium text-warning">
            {t('variables.editor.warningsTitle')}
          </p>
          <ul className="m-0 flex list-none flex-col gap-1 p-0 text-sm">
            {warnings.map((warning) => (
              <li key={warning} className="flex items-start gap-2">
                <TriangleAlert
                  aria-hidden
                  className="mt-0.5 size-4 flex-none text-warning"
                />
                <span>{warning}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="secondary"
          size="sm"
          onClick={() => touchRows([...rows, { key: '', value: '' }])}
        >
          <Plus aria-hidden />
          {t('variables.editor.add')}
        </Button>
        <Button
          variant="primary"
          size="sm"
          disabled={hasErrors || saving}
          loading={saving}
          onClick={() => void save()}
        >
          {saving ? t('variables.editor.saving') : t('variables.editor.save')}
        </Button>
      </div>

      <div className="flex max-w-2xl flex-col gap-2 rounded-sm border border-border-subtle p-3">
        <Field
          label={t('variables.editor.pasteLabel')}
          hint={t('variables.editor.pasteHint')}
          error={
            clipboardFailed ? t('variables.editor.clipboardFailed') : undefined
          }
        >
          <TextArea
            mono
            rows={3}
            placeholder={t('variables.editor.pastePlaceholder')}
            value={pasteText}
            onChange={(event) => setPasteText(event.target.value)}
          />
        </Field>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="secondary"
            size="sm"
            disabled={pasteText.trim() === ''}
            onClick={applyPaste}
          >
            {t('variables.editor.pasteApply')}
          </Button>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void pasteFromClipboard()}
          >
            {t('variables.editor.pasteFromClipboard')}
          </Button>
          {pasteNotice ? (
            <span role="status" className="text-sm text-fg-muted">
              {pasteNotice}
            </span>
          ) : null}
        </div>
      </div>
    </section>
  )
}
