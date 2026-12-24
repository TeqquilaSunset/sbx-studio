// Раздел «Пароль сервера агента» (T-3.11.14, FR-PRF-06, T-3.12.40): где хранить
// пароль сервера агента профилей запуска — одна настройка приложения на все
// профили; прежде место выбиралось в каждом профиле. Значение сохраняется одним
// PATCH общей кнопкой страницы; уже сохранённые пароли переносятся в новое
// место при первом обращении к ним. Черновик живёт в поле: предупреждение
// о файле видно до сохранения.

import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import type { Settings } from '@/shared/api/contracts'
import { useUpdateSettings } from '@/shared/api/queries'
import { Field } from '@/shared/ui/field'
import { Select } from '@/shared/ui/select'

import { SaveErrorCard } from './SaveErrorCard'
import { useRegisterSettingsSave } from './settings-save'

type PasswordStore = Settings['serverPasswordStore']

const STORES: readonly PasswordStore[] = ['keyring', 'memory', 'file']

export function PasswordStoreSection({ settings }: { settings: Settings }) {
  const { t } = useTranslation('settings')
  const update = useUpdateSettings()
  const saved = settings.serverPasswordStore ?? 'keyring'
  const [draft, setDraft] = useState<PasswordStore>(saved)
  // Сохранённое значение, которое уже показано в поле; новое подставляется во
  // время рендера, пока пользователь не начал правку (в том числе после сохранения)
  const [seen, setSeen] = useState(saved)
  // Поле правили после последнего показа сохранённого значения: ответ
  // сохранения, пришедший во время новой правки, не затирает её (как в «Сервере»)
  const [edited, setEdited] = useState(false)
  if (seen !== saved) {
    setSeen(saved)
    if (!edited || draft === saved) {
      setDraft(saved)
      setEdited(false)
    }
  }

  const dirty = draft !== saved

  const save = async () => {
    if (!dirty) return
    try {
      await update.mutateAsync({ serverPasswordStore: draft })
    } catch {
      // Ошибка в состоянии мутации — карточка SaveErrorCard ниже
    }
  }

  useRegisterSettingsSave('password-store', { dirty, save })

  const titleId = 'settings-password-store-title'

  return (
    <section aria-labelledby={titleId} className="flex flex-col gap-4">
      <h2 id={titleId} className="m-0 text-lg font-medium">
        {t('passwordStore.title')}
      </h2>
      <form
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault()
          void save()
        }}
      >
        <Field
          label={t('passwordStore.label')}
          hint={t(`passwordStore.hints.${draft}`)}
          warning={
            draft === 'file' ? t('passwordStore.fileWarning') : undefined
          }
          className="max-w-[320px]"
        >
          <Select
            value={draft}
            onChange={(event) => {
              setDraft(event.target.value as PasswordStore)
              setEdited(true)
            }}
          >
            {STORES.map((value) => (
              <option key={value} value={value}>
                {t(`passwordStore.stores.${value}`)}
              </option>
            ))}
          </Select>
        </Field>
        <p className="m-0 max-w-[70ch] text-sm tracking-[0.01em] text-fg-muted">
          {t('passwordStore.applyHint')}
        </p>
      </form>
      {update.error ? <SaveErrorCard error={update.error} /> : null}
    </section>
  )
}
