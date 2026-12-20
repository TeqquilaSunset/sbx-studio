// Выбор источника значения ключа (FR-SEC-07, SC-16): «вставить» (маскированное
// поле, как в версии 0.1), «из переменной окружения» (найденные переменные
// или ввод имени), «команда», «ссылка на хранилище» с политикой обновления.
// Используется формой пользовательского ключа и блоком сервисного ключа.
// Пометка о том, что значение не сохраняется в приложении, — под переключателем.

import { useTranslation } from 'react-i18next'

import type { EnvKeyCandidate } from '@/shared/api/contracts'
import { Field } from '@/shared/ui/field'
import { Input } from '@/shared/ui/input'
import { Radio } from '@/shared/ui/radio'
import { Select } from '@/shared/ui/select'

import {
  SOURCE_KINDS,
  sourceMissingField,
  type SecretSourceState,
} from './secret-source-model'

/** Заголовки видов источника в словаре keys.source.kind* */
const KIND_LABELS: Record<string, string> = {
  value: 'keys.source.kindValue',
  env: 'keys.source.kindEnv',
  command: 'keys.source.kindCommand',
  ref: 'keys.source.kindRef',
}

export interface SecretSourcePickerProps {
  state: SecretSourceState
  onChange: (next: SecretSourceState) => void
  /** Найденные переменные окружения хоста (source=env) */
  candidates: EnvKeyCandidate[]
  /** Показывать ошибки обязательных полей (после попытки отправки) */
  attempted: boolean
  /** Префикс имён radio группы, чтобы формы не мешали друг другу */
  namePrefix: string
}

export function SecretSourcePicker({
  state,
  onChange,
  candidates,
  attempted,
  namePrefix,
}: SecretSourcePickerProps) {
  const { t } = useTranslation('environment')
  const missing = attempted ? sourceMissingField(state) : null

  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="mb-1 font-medium">{t('keys.source.label')}</legend>
      {SOURCE_KINDS.map((kind) => (
        <Radio
          key={kind}
          label={t(KIND_LABELS[kind] ?? 'keys.source.kindValue')}
          name={`${namePrefix}-source-kind`}
          inputProps={{
            value: kind,
            checked: state.kind === kind,
            onChange: () => onChange({ ...state, kind }),
          }}
        />
      ))}
      <p role="status" className="sbx-muted m-0 text-sm">
        {t('keys.source.privacy')}
      </p>

      {state.kind === 'value' ? (
        <Field
          label={t('keys.source.valueLabel')}
          hint={t('keys.source.valueHint')}
          error={
            missing === 'value' ? t('keys.source.valueRequired') : undefined
          }
        >
          <Input
            mono
            type="password"
            autoComplete="off"
            spellCheck={false}
            value={state.value}
            aria-invalid={missing === 'value' ? true : undefined}
            onChange={(event) =>
              onChange({ ...state, value: event.target.value })
            }
          />
        </Field>
      ) : null}

      {state.kind === 'env' ? (
        <>
          <Field
            label={t('keys.source.candidatesLabel')}
            hint={t('keys.source.candidatesHint')}
            className="max-w-sm"
          >
            {candidates.length === 0 ? (
              <p className="sbx-muted m-0 text-sm">
                {t('keys.source.candidatesEmpty')}
              </p>
            ) : (
              <Select
                value=""
                onChange={(event) => {
                  const chosen = event.target.value
                  if (chosen !== '') onChange({ ...state, envName: chosen })
                }}
              >
                <option value="">—</option>
                {candidates.map((candidate) => (
                  <option key={candidate.env} value={candidate.env}>
                    {t('keys.source.candidatesOption', {
                      env: candidate.env,
                      service: candidate.service,
                    })}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field
            label={t('keys.source.envLabel')}
            hint={t('keys.source.envHint')}
            error={missing === 'env' ? t('keys.source.envRequired') : undefined}
          >
            <Input
              mono
              value={state.envName}
              placeholder={t('keys.source.envPlaceholder')}
              aria-invalid={missing === 'env' ? true : undefined}
              onChange={(event) =>
                onChange({ ...state, envName: event.target.value })
              }
            />
          </Field>
        </>
      ) : null}

      {state.kind === 'command' ? (
        <Field
          label={t('keys.source.commandLabel')}
          hint={t('keys.source.commandHint')}
          error={
            missing === 'command' ? t('keys.source.commandRequired') : undefined
          }
        >
          <Input
            mono
            value={state.command}
            placeholder={t('keys.source.commandPlaceholder')}
            aria-invalid={missing === 'command' ? true : undefined}
            onChange={(event) =>
              onChange({ ...state, command: event.target.value })
            }
          />
        </Field>
      ) : null}

      {state.kind === 'ref' ? (
        <>
          <Field
            label={t('keys.source.refLabel')}
            hint={t('keys.source.refHint')}
            error={missing === 'ref' ? t('keys.source.refRequired') : undefined}
          >
            <Input
              mono
              value={state.ref}
              placeholder={t('keys.source.refPlaceholder')}
              aria-invalid={missing === 'ref' ? true : undefined}
              onChange={(event) =>
                onChange({ ...state, ref: event.target.value })
              }
            />
          </Field>
          <Field
            label={t('keys.source.refreshLabel')}
            hint={t('keys.source.refreshHint')}
            className="max-w-xs"
          >
            <Input
              mono
              value={state.refresh}
              placeholder={t('keys.source.refreshPlaceholder')}
              onChange={(event) =>
                onChange({ ...state, refresh: event.target.value })
              }
            />
          </Field>
        </>
      ) : null}
    </fieldset>
  )
}
