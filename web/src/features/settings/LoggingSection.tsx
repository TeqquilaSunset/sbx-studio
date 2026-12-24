// Раздел «Журнал» (FR-OPS-07, FR-APP-05, T-3.12.40): уровень журнала ядра, срок
// хранения журналов и число операций в журнале. Значения сохраняются одним
// PATCH общей кнопкой страницы и применяются сразу; черновик живёт в полях
// и не теряется при ошибке.

import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import type { Settings } from '@/shared/api/contracts'
import { useUpdateSettings } from '@/shared/api/queries'
import { Field } from '@/shared/ui/field'
import { Input } from '@/shared/ui/input'
import { Select } from '@/shared/ui/select'

import { SaveErrorCard } from './SaveErrorCard'
import { useRegisterSettingsSave } from './settings-save'

type LogLevel = Settings['logging']['level']

const LEVELS: readonly LogLevel[] = ['error', 'warning', 'info', 'debug']
const RETENTION_MIN = 1
const RETENTION_MAX = 365
const OPERATIONS_MIN = 10
const OPERATIONS_MAX = 5000

function parseNumberInRange(
  text: string,
  min: number,
  max: number,
): number | null {
  if (!/^\d+$/.test(text.trim())) return null
  const value = Number(text)
  return value >= min && value <= max ? value : null
}

export function LoggingSection({ settings }: { settings: Settings }) {
  const { t } = useTranslation('settings')
  const update = useUpdateSettings()
  const logging = settings.logging
  const [level, setLevel] = useState<LogLevel>(logging.level)
  const [retention, setRetention] = useState(String(logging.retentionDays))
  const [maxOperations, setMaxOperations] = useState(
    String(logging.maxOperations),
  )
  // Значение, которое уже показано в полях; свежее подставляется во время
  // рендера, пока пользователь не начал правку (в том числе после сохранения)
  const [seen, setSeen] = useState(logging)
  const [invalid, setInvalid] = useState<'retention' | 'maxOperations' | null>(
    null,
  )

  if (
    seen.level !== logging.level ||
    seen.retentionDays !== logging.retentionDays ||
    seen.maxOperations !== logging.maxOperations
  ) {
    setSeen(logging)
    setLevel(logging.level)
    setRetention(String(logging.retentionDays))
    setMaxOperations(String(logging.maxOperations))
  }

  const retentionValue = parseNumberInRange(
    retention,
    RETENTION_MIN,
    RETENTION_MAX,
  )
  const maxOperationsValue = parseNumberInRange(
    maxOperations,
    OPERATIONS_MIN,
    OPERATIONS_MAX,
  )
  const dirty =
    level !== logging.level ||
    retention !== String(logging.retentionDays) ||
    maxOperations !== String(logging.maxOperations)

  const save = async () => {
    if (retentionValue === null) {
      setInvalid('retention')
      return
    }
    if (maxOperationsValue === null) {
      setInvalid('maxOperations')
      return
    }
    setInvalid(null)
    if (!dirty) return
    try {
      await update.mutateAsync({
        logging: {
          level,
          retentionDays: retentionValue,
          maxOperations: maxOperationsValue,
        },
      })
    } catch {
      // Ошибка в состоянии мутации — карточка SaveErrorCard ниже
    }
  }

  useRegisterSettingsSave('logging', { dirty, save })

  const titleId = 'settings-logging-title'

  return (
    <section aria-labelledby={titleId} className="flex flex-col gap-4">
      <h2 id={titleId} className="m-0 text-lg font-medium">
        {t('logging.title')}
      </h2>
      <form
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault()
          void save()
        }}
      >
        <Field
          label={t('logging.level')}
          hint={t('logging.levelHint')}
          className="max-w-[320px]"
        >
          <Select
            value={level}
            onChange={(event) => setLevel(event.target.value as LogLevel)}
          >
            {LEVELS.map((value) => (
              <option key={value} value={value}>
                {t(`logging.levels.${value}`)}
              </option>
            ))}
          </Select>
        </Field>
        <Field
          label={t('logging.retention')}
          hint={t('logging.retentionHint')}
          error={
            invalid === 'retention' ? t('logging.retentionInvalid') : undefined
          }
          className="max-w-[280px]"
        >
          <Input
            mono
            inputMode="numeric"
            value={retention}
            aria-invalid={invalid === 'retention' || undefined}
            autoComplete="off"
            onChange={(event) => {
              setRetention(event.target.value)
              setInvalid(null)
            }}
          />
        </Field>
        <Field
          label={t('logging.maxOperations')}
          hint={t('logging.maxOperationsHint')}
          error={
            invalid === 'maxOperations'
              ? t('logging.maxOperationsInvalid')
              : undefined
          }
          className="max-w-[280px]"
        >
          <Input
            mono
            inputMode="numeric"
            value={maxOperations}
            aria-invalid={invalid === 'maxOperations' || undefined}
            autoComplete="off"
            onChange={(event) => {
              setMaxOperations(event.target.value)
              setInvalid(null)
            }}
          />
        </Field>
      </form>
      {update.error ? <SaveErrorCard error={update.error} /> : null}
    </section>
  )
}
