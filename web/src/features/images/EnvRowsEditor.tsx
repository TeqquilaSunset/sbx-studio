// Редактор переменных образа (FR-ENV-01/02, SC-09; T-3.11.8): таблица
// ключ–значение поля env черновика с добавлением, удалением, перестановкой
// и вставкой строк KEY=VALUE. Своего сохранения нет — образ сохраняет
// редактор; ошибки строк проверяет сам редактор образа (validateEnvRows) и
// не даёт сохранить, ошибки ядра подсвечивают строку, предупреждения стоят
// рядом с таблицей. Строки — состояние редактора образа, а не вкладки: с
// ошибками в строках (дубликат имён) можно уйти с вкладки и вернуться.
// Прежде такой же редактор стоял на «Окружении → Переменные»; теперь образ
// редактируется только в «Образах». Словари редактора и коды env.* остались
// в пространстве environment (FR-ENV).

import { useMemo, useState, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowDown, ArrowUp, Plus, TriangleAlert, X } from 'lucide-react'

import {
  envFromRows,
  moveRow,
  parseEnvLines,
  rowsFromEnv,
  validateEnvRows,
  type EnvRow,
} from '@/features/environment/env-model'
import { issueText } from '@/features/network/issue-text'
import { TextArea } from '@/features/images/TextArea'
import { readTextFromClipboard } from '@/shared/lib/clipboard'
import { formatNumber } from '@/shared/lib/format'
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

const ISSUE_NAMESPACES = ['environment', 'images', 'common']

export interface EnvRowsEditorProps {
  /** Поле env черновика редактора образа */
  value: Record<string, string>
  /** Записать поле env черновика; порядок строк сохраняется */
  onChange: (env: Record<string, string>) => void
  /** Ошибки сохранения ядра: имя переменной → код */
  serverEnv?: Map<string, string>
  /** Строки таблицы — состояние редактора образа: дубликат имён есть только
   *  в строках (в поле env остаётся один ключ), и уход с вкладки не должен
   *  его прятать. null — строки ещё не строились, берутся из поля env */
  rows: EnvRow[] | null
  onRowsChange: (rows: EnvRow[]) => void
  /** Показывать ошибку строки: до ввода/ухода или попытки сохранить — нет */
  showError?: (index: number) => boolean
  /** Ввод или уход из поля имени строки — отметить строку тронутой */
  onRowTouched?: (index: number) => void
  /** Поля имён строк: редактор переводит фокус к первой ошибке */
  rowInputsRef?: RefObject<(HTMLInputElement | null)[]>
}

const SHOW_ALL = () => true

export function EnvRowsEditor({
  value,
  onChange,
  serverEnv,
  rows: liftedRows,
  onRowsChange,
  showError = SHOW_ALL,
  onRowTouched,
  rowInputsRef,
}: EnvRowsEditorProps) {
  const { t, i18n } = useTranslation('environment')
  const ownRows = useMemo(() => rowsFromEnv(value), [value])
  const rows = liftedRows ?? ownRows
  const [pasteText, setPasteText] = useState('')
  const [pasteNotice, setPasteNotice] = useState<string | null>(null)
  const [clipboardFailed, setClipboardFailed] = useState(false)

  const validation = useMemo(() => validateEnvRows(rows), [rows])

  const touchRows = (next: EnvRow[]) => {
    onRowsChange(next)
    onChange(envFromRows(next))
  }

  const updateRow = (index: number, changes: Partial<EnvRow>) => {
    touchRows(
      rows.map((row, current) =>
        current === index ? { ...row, ...changes } : row,
      ),
    )
  }

  const appendParsed = (text: string) => {
    const parsed = parseEnvLines(text)
    if (parsed.length > 0) touchRows([...rows, ...parsed])
    const count = formatNumber(parsed.length, { lang: i18n.language })
    setPasteNotice(t('variables.editor.pasteAdded', { count }))
    return parsed.length
  }

  const applyPaste = () => {
    appendParsed(pasteText)
    setClipboardFailed(false)
    setPasteText('')
  }

  const pasteFromClipboard = async () => {
    const text = await readTextFromClipboard()
    if (text === null) {
      setClipboardFailed(true)
      setPasteNotice(null)
      return
    }
    setClipboardFailed(false)
    appendParsed(text)
  }

  const warningTexts = new Set<string>()
  for (const issue of validation.warnings) {
    warningTexts.add(issueText(i18n, issue, ISSUE_NAMESPACES))
  }

  return (
    <section
      aria-label={t('variables.editor.title')}
      className="flex flex-col gap-3 rounded-sm border border-border p-3"
    >
      <p className="sbx-muted m-0 max-w-[70ch] text-sm">
        {t('variables.editor.hint')}
      </p>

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
                const serverCode =
                  row.key === '' ? undefined : serverEnv?.get(row.key)
                const showRowErrors = showError(index)
                const visibleRowErrors = showRowErrors ? rowIssues : []
                const invalid =
                  (rowIssues.length > 0 && showRowErrors) ||
                  serverCode !== undefined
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
                        ref={
                          rowInputsRef
                            ? (element) => {
                                rowInputsRef.current[index] = element
                              }
                            : undefined
                        }
                        mono
                        value={row.key}
                        aria-label={t('variables.editor.nameAria', {
                          number: formatNumber(index + 1, {
                            lang: i18n.language,
                          }),
                        })}
                        aria-invalid={invalid || undefined}
                        placeholder={t('variables.editor.nameLabel')}
                        onChange={(event) => {
                          onRowTouched?.(index)
                          updateRow(index, { key: event.target.value })
                        }}
                        onBlur={() => onRowTouched?.(index)}
                      />
                      {visibleRowErrors.map((issue) => (
                        <p
                          key={issue.code}
                          role="alert"
                          className="m-0 mt-1 text-sm text-danger"
                        >
                          {issueText(i18n, issue, ISSUE_NAMESPACES)}
                        </p>
                      ))}
                      {serverCode !== undefined ? (
                        <p
                          role="alert"
                          className="m-0 mt-1 text-sm text-danger"
                        >
                          {issueText(
                            i18n,
                            { code: serverCode, params: { name: row.key } },
                            ['images', 'network'],
                          )}
                        </p>
                      ) : null}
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
                          onClick={() => touchRows(moveRow(rows, index, -1))}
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
                          onClick={() => touchRows(moveRow(rows, index, 1))}
                        >
                          <ArrowDown aria-hidden />
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          aria-label={t('variables.editor.remove', {
                            name: label,
                          })}
                          onClick={() =>
                            touchRows(
                              rows.filter((_, current) => current !== index),
                            )
                          }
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

      {validation.errors.some((issue) => showError(issue.row)) ? (
        <div
          role="alert"
          aria-label={t('variables.editor.errorsTitle')}
          className="flex flex-col gap-1 rounded-xs border border-danger bg-surface px-3 py-2"
        >
          <p className="m-0 text-sm font-medium text-danger">
            {t('variables.editor.fixBeforeSave')}
          </p>
          <ul className="m-0 list-disc pl-5 text-sm">
            {validation.errors
              .filter((issue) => showError(issue.row))
              .map((issue, index) => (
                <li key={`${issue.code}-${issue.row}-${index}`}>
                  {t('variables.editor.rowNumber', {
                    number: formatNumber(issue.row + 1, {
                      lang: i18n.language,
                    }),
                  })}
                  {': '}
                  {issueText(i18n, issue, ISSUE_NAMESPACES)}
                </li>
              ))}
          </ul>
        </div>
      ) : null}

      {warningTexts.size > 0 ? (
        <div
          aria-label={t('variables.editor.warningsTitle')}
          role="status"
          className="flex flex-col gap-1 rounded-xs border border-warning bg-surface px-3 py-2"
        >
          <p className="m-0 text-sm font-medium text-warning">
            {t('variables.editor.warningsTitle')}
          </p>
          <ul className="m-0 flex list-none flex-col gap-1 p-0 text-sm">
            {[...warningTexts].map((warning) => (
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

      <div>
        <Button
          variant="secondary"
          size="sm"
          onClick={() => touchRows([...rows, { key: '', value: '' }])}
        >
          <Plus aria-hidden />
          {t('variables.editor.add')}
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
