// Список хостов построчно: поле ввода на каждую запись с проверкой при
// вводе (FR-LIB-04) — ошибки и предупреждения по строке под полем.
// Используется в редакторе группы и во вкладке «Сеть» образа.

import { Plus, X } from 'lucide-react'
import { useId, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'

import { Button } from '@/shared/ui/button'
import { Field } from '@/shared/ui/field'
import { Input } from '@/shared/ui/input'

import { collectHostIssues, type HostRule } from './host-entry'
import { issueText } from './issue-text'

export interface HostLinesProps {
  /** Значения построчно; пустая строка — незаполненная запись */
  entries: string[]
  onChange: (entries: string[]) => void
  /** Подпись поля: «Хосты», «Разрешить», «Запретить»… */
  label: string
  /** Подсказка под подписью */
  hint?: string
  placeholder?: string
  /** Дополнительная проверка каждой записи (например, службы хоста) */
  validateEntry?: (entry: string) => HostRule | null
  /** Ошибки сохранения по индексам строк (details[] с key hosts.N) */
  serverErrors?: Map<number, string>
  /** Имя для aria-метки группы */
  ariaLabel?: string
  /** Показывать ли сообщение строки: по умолчанию все сообщения видны */
  showError?: (index: number) => boolean
  /** Ввод в строку или уход из неё — например, отметить строку тронутой */
  onLineTouched?: (index: number) => void
  /** Ссылки на поля строк по индексу: редактор переводит фокус к первой ошибке */
  lineInputsRef?: RefObject<(HTMLInputElement | null)[]>
}

const WARNING_CODES = new Set(['host.duplicate', 'host.covered'])

const SHOW_ALL = () => true

export function HostLines({
  entries,
  onChange,
  label,
  hint,
  placeholder,
  validateEntry,
  serverErrors,
  ariaLabel,
  showError = SHOW_ALL,
  onLineTouched,
  lineInputsRef,
}: HostLinesProps) {
  const { t, i18n } = useTranslation('network')
  const groupId = useId()

  const { byIndex } = collectHostIssues(entries)

  const rulesFor = (index: number): HostRule[] => {
    const list: HostRule[] = []
    const custom = validateEntry?.(entries[index] ?? '')
    if (custom) list.push(custom)
    const server = serverErrors?.get(index)
    if (server)
      list.push({ code: server, params: { value: entries[index] ?? '' } })
    const shared = byIndex.get(index) ?? []
    list.push(...shared)
    return list
  }

  return (
    <fieldset
      className="flex w-full min-w-0 flex-col gap-2"
      aria-label={ariaLabel ?? label}
    >
      <legend className="font-medium text-fg">{label}</legend>
      {hint ? <p className="text-sm text-fg-muted">{hint}</p> : null}
      <div className="flex flex-col gap-2">
        {entries.map((entry, index) => {
          const rules = rulesFor(index)
          const serverError = serverErrors?.get(index)
          const show = serverError !== undefined || showError(index)
          const error = show
            ? rules.find((rule) => !WARNING_CODES.has(rule.code))
            : undefined
          const warning = show
            ? rules.find((rule) => WARNING_CODES.has(rule.code))
            : undefined
          const key = `${groupId}-${index}`
          return (
            <div key={key} className="flex items-start gap-2">
              <Field
                label={
                  <span className="sr-only">
                    {t('hosts.lineLabel', { number: index + 1 })}
                  </span>
                }
                error={error ? issueText(i18n, error) : undefined}
                warning={warning ? issueText(i18n, warning) : undefined}
                className="flex-1"
              >
                <Input
                  ref={
                    lineInputsRef
                      ? (element) => {
                          lineInputsRef.current[index] = element
                        }
                      : undefined
                  }
                  mono
                  value={entry}
                  placeholder={placeholder}
                  aria-invalid={error ? true : undefined}
                  onChange={(event) => {
                    const next = [...entries]
                    next[index] = event.target.value
                    onLineTouched?.(index)
                    onChange(next)
                  }}
                  onBlur={() => onLineTouched?.(index)}
                />
              </Field>
              <Button
                variant="ghost"
                size="sm"
                className="mt-1"
                onClick={() => {
                  onChange(entries.filter((_, current) => current !== index))
                }}
              >
                <X aria-hidden />
                <span className="sr-only">
                  {t('hosts.remove', { number: index + 1, host: entry })}
                </span>
              </Button>
            </div>
          )
        })}
      </div>
      <div>
        <Button
          variant="secondary"
          size="sm"
          type="button"
          onClick={() => onChange([...entries, ''])}
        >
          <Plus aria-hidden />
          {t('hosts.add')}
        </Button>
      </div>
    </fieldset>
  )
}
