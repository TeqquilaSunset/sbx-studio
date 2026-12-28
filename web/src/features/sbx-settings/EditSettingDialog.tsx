// Диалог изменения настройки sbx (FR-SET-02, FR-SET-05): поле по типу —
// переключатель / целое число / число / строка / JSON с проверкой синтаксиса.
// Для карточек proxy и proxy_exclusions — предупреждение, что sbx хранит
// адрес прокси на диске в открытом виде; если в новом значении есть учётные
// данные — предупреждение о маске в таблице. Ошибки на подаче (400) —
// карточкой в диалоге; введённое не теряется.

import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import type { ErrorBody } from '@/shared/api/contracts'
import type { SbxSetting } from '@/shared/api/domains/sbx-settings'
import { ApiErrorCard } from '@/features/network/ApiErrorCard'
import { Button } from '@/shared/ui/button'
import { Dialog } from '@/shared/ui/dialog'
import { Field } from '@/shared/ui/field'
import { Input } from '@/shared/ui/input'
import { Switch } from '@/shared/ui/switch'

import {
  CREDENTIALS_MASK,
  containsCredentials,
  draftText,
  openStorageRisk,
  PLAINTEXT_CARDS,
  valueText,
} from './setting-view'

export interface EditSettingDialogProps {
  setting: SbxSetting
  /** Ошибка подачи (400 sbx_setting.*): показывается в диалоге, у поля */
  submitError: ErrorBody | null
  /** Подача идёт: кнопка «Сохранить» неактивна */
  saving?: boolean
  onSave: (value: unknown) => void
  onClose: () => void
}

/** Разбор черновика по типу: ошибка — текст словаря, успех — значение */
function parseDraft(
  setting: SbxSetting,
  draft: string,
  checked: boolean,
  t: (key: string) => string,
): { ok: true; value: unknown } | { ok: false; error: string } {
  switch (setting.type) {
    case 'bool':
      return { ok: true, value: checked }
    case 'int': {
      if (!/^-?\d+$/.test(draft.trim())) {
        return { ok: false, error: t('sbxSettings.editDialog.invalidInt') }
      }
      return { ok: true, value: Number(draft.trim()) }
    }
    case 'float': {
      const parsed = Number(draft.trim())
      if (draft.trim() === '' || !Number.isFinite(parsed)) {
        return { ok: false, error: t('sbxSettings.editDialog.invalidFloat') }
      }
      return { ok: true, value: parsed }
    }
    case 'string':
      return { ok: true, value: draft }
    default: {
      // json: любой JSON; пустой черновик — null
      if (draft.trim() === '') return { ok: true, value: null }
      try {
        return { ok: true, value: JSON.parse(draft) as unknown }
      } catch {
        return { ok: false, error: t('sbxSettings.editDialog.invalidJson') }
      }
    }
  }
}

export function EditSettingDialog({
  setting,
  submitError,
  saving = false,
  onSave,
  onClose,
}: EditSettingDialogProps) {
  const { t } = useTranslation(['settings', 'common'])
  const [draft, setDraft] = useState(() => draftText(setting))
  const [checked, setChecked] = useState(setting.value === true)

  const parsed = parseDraft(setting, draft, checked, (key) =>
    t(key, { ns: 'settings' }),
  )

  const serialized = JSON.stringify(parsed.ok ? parsed.value : draft) ?? ''
  const plaintextWarning =
    (setting.cards?.some((id) => PLAINTEXT_CARDS.has(id)) ?? false) ||
    openStorageRisk(setting.cards, parsed.ok ? parsed.value : draft)
  const credentialsWarning = parsed.ok && containsCredentials(serialized)
  const exclusionsCard = setting.cards?.includes('proxy_exclusions') ?? false
  const maskedInput =
    draft.includes(CREDENTIALS_MASK) && setting.type !== 'json'
      ? true
      : setting.type === 'json' && serialized.includes(CREDENTIALS_MASK)
  const fieldError = maskedInput
    ? t('sbxSettings.editDialog.maskedInput')
    : parsed.ok
      ? undefined
      : parsed.error

  const save = () => {
    if (!parsed.ok || maskedInput) return
    onSave(parsed.value)
  }

  return (
    <Dialog
      open
      onClose={onClose}
      title={t('sbxSettings.editDialog.title', { key: setting.key })}
      size="md"
      onPrimary={() => {
        if (parsed.ok && !maskedInput && !saving) onSave(parsed.value)
      }}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            {t('common:actions.cancel')}
          </Button>
          <Button
            variant="primary"
            disabled={!parsed.ok || maskedInput || saving}
            onClick={save}
          >
            {t('sbxSettings.editDialog.save')}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3" data-testid="sbx-edit-dialog">
        <p className="m-0 text-sm text-fg-muted">
          {t('sbxSettings.editDialog.currentLabel')}:{' '}
          <span className="sbx-mono">{valueText(setting.value)}</span>
        </p>

        {setting.type === 'bool' ? (
          <Switch
            label={t('sbxSettings.editDialog.valueLabel')}
            checked={checked}
            onCheckedChange={setChecked}
          />
        ) : setting.type === 'json' ? (
          <Field
            label={t('sbxSettings.editDialog.valueLabel')}
            error={parsed.ok ? undefined : parsed.error}
          >
            <textarea
              className="sbx-mono h-48 w-full rounded-xs border border-border-strong bg-surface p-2 text-sm outline-none focus-visible:outline focus-visible:outline-2"
              spellCheck={false}
              aria-label={t('sbxSettings.editDialog.valueLabel')}
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
            />
          </Field>
        ) : (
          <Field
            label={t('sbxSettings.editDialog.valueLabel')}
            error={fieldError}
          >
            <Input
              mono
              autoComplete="off"
              spellCheck={false}
              value={draft}
              aria-invalid={!parsed.ok || maskedInput}
              onChange={(event) => setDraft(event.target.value)}
            />
          </Field>
        )}

        {plaintextWarning ? (
          <p role="note" className="m-0 text-sm text-warning">
            {t(
              exclusionsCard
                ? 'sbxSettings.cardExclusionsPlaintextWarning'
                : 'sbxSettings.editDialog.plaintextWarning',
            )}
          </p>
        ) : null}
        {credentialsWarning && !maskedInput ? (
          <p role="note" className="m-0 text-sm text-warning">
            {t('sbxSettings.editDialog.credentialsWarning')}
          </p>
        ) : null}

        {submitError ? (
          <ApiErrorCard
            title={t('sbxSettings.editDialog.saveFailed')}
            error={submitError}
            namespaces={['settings', 'common']}
          />
        ) : null}
      </div>
    </Dialog>
  )
}
