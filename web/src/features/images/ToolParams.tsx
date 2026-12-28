// Параметры инструмента — форма по `paramsSchema` из каталога (FR-IMG-04):
// строка, логическое, число, перечисление; неизвестный тип — поле текстом
// с пояснением. Подпись и подсказка поля берутся из свойств схемы (title,
// description), как требует FR-GEN-08: что меняет и когда применится.

import { useId } from 'react'
import { useTranslation } from 'react-i18next'

import type { ToolEntry } from '@/shared/api/contracts'
import { Field } from '@/shared/ui/field'
import { Input } from '@/shared/ui/input'
import { Select } from '@/shared/ui/select'

import { toolParamFields, type ToolParamField } from './tool-schema'

export interface ToolParamsFormProps {
  tool: ToolEntry
  params: Record<string, unknown>
  /** Изменение набора параметров: отсутствующий ключ удаляется */
  onChange: (params: Record<string, unknown>) => void
  /** Имена параметров, которые форма не показывает (их ведёт другой блок) */
  exclude?: readonly string[]
}

export function ToolParamsForm({
  tool,
  params,
  onChange,
  exclude = [],
}: ToolParamsFormProps) {
  const { t } = useTranslation('images')
  const fields = toolParamFields(tool, exclude)
  if (fields.length === 0) {
    return <p className="sbx-muted m-0 text-md">{t('editor.toolNoParams')}</p>
  }

  const setValue = (name: string, value: unknown) => {
    const next = { ...params }
    if (value === undefined) delete next[name]
    else next[name] = value
    onChange(next)
  }

  return (
    <div className="flex flex-col gap-3">
      {fields.map((field) => (
        <ToolParamControl
          key={field.name}
          field={field}
          value={params[field.name]}
          onChange={(value) => setValue(field.name, value)}
        />
      ))}
    </div>
  )
}

function ToolParamControl({
  field,
  value,
  onChange,
}: {
  field: ToolParamField
  value: unknown
  onChange: (value: unknown) => void
}) {
  const { t } = useTranslation('images')
  const id = useId()
  const when = t('editor.toolParamWhen')
  const hint = field.description ? `${field.description} ${when}` : when

  if (field.kind === 'boolean') {
    return (
      <div className="flex flex-col gap-1">
        <label htmlFor={id} className="font-medium text-fg">
          {field.label}
        </label>
        {/* Прозрачная зона 24×24 вокруг флажка 16×16 (T-3.13.116) */}
        <label className="flex size-6 cursor-pointer items-center justify-center">
          <input
            id={id}
            type="checkbox"
            className="size-4 accent-accent-solid"
            checked={value === true}
            aria-required={field.required || undefined}
            aria-describedby={`${id}-hint`}
            onChange={(event) => onChange(event.target.checked)}
          />
        </label>
        <p
          id={`${id}-hint`}
          className="text-sm tracking-[0.01em] text-fg-muted"
        >
          {hint}
        </p>
      </div>
    )
  }

  if (field.kind === 'enum') {
    const current = typeof value === 'string' ? value : ''
    return (
      <Field label={field.label} hint={hint}>
        <Select
          value={current}
          aria-required={field.required || undefined}
          onChange={(event) => {
            const next = event.target.value
            onChange(next === '' ? undefined : next)
          }}
        >
          <option value="">{t('editor.toolParamChoose')}</option>
          {field.options.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </Select>
      </Field>
    )
  }

  if (field.kind === 'unknown') {
    const text = typeof value === 'string' ? value : ''
    const unknownHint = t('editor.toolParamUnknownType', {
      type: field.rawType ?? '—',
    })
    return (
      <Field label={field.label} hint={`${hint} ${unknownHint}`}>
        <Input
          mono
          value={text}
          aria-required={field.required || undefined}
          onChange={(event) => {
            const next = event.target.value
            onChange(next === '' ? undefined : next)
          }}
        />
      </Field>
    )
  }

  if (field.kind === 'number') {
    const text =
      typeof value === 'number'
        ? String(value)
        : typeof value === 'string'
          ? value
          : ''
    return (
      <Field label={field.label} hint={hint}>
        <Input
          mono
          type="number"
          value={text}
          aria-required={field.required || undefined}
          onChange={(event) => {
            const raw = event.target.value
            if (raw === '') {
              onChange(undefined)
              return
            }
            const parsed = Number(raw)
            onChange(Number.isNaN(parsed) ? undefined : parsed)
          }}
        />
      </Field>
    )
  }

  const text = typeof value === 'string' ? value : ''
  return (
    <Field label={field.label} hint={hint}>
      <Input
        mono
        value={text}
        aria-required={field.required || undefined}
        onChange={(event) => {
          const next = event.target.value
          onChange(next === '' ? undefined : next)
        }}
      />
    </Field>
  )
}
