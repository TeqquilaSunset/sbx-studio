// Раздел «Рабочие папки» (FR-APP-02, 12.10, T-3.12.40): корневая папка новых
// рабочих папок. Пустое значение — папки по умолчанию; сохранение тем же PATCH,
// что и у порта, общей кнопкой страницы; черновик живёт в поле и не теряется
// при ошибке.

import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import type { Settings } from '@/shared/api/contracts'
import { useUpdateSettings } from '@/shared/api/queries'
import { Field } from '@/shared/ui/field'
import { Input } from '@/shared/ui/input'

import { SaveErrorCard } from './SaveErrorCard'
import { useRegisterSettingsSave } from './settings-save'

export function WorkspacesSection({ settings }: { settings: Settings }) {
  const { t } = useTranslation('settings')
  const update = useUpdateSettings()
  const [draft, setDraft] = useState(() => settings.workspacesRoot ?? '')
  // Значение, которое уже показано в поле; свежее подставляется во время
  // рендера, пока пользователь не начал правку (в том числе после сохранения)
  const [seenRoot, setSeenRoot] = useState(settings.workspacesRoot)

  if (settings.workspacesRoot !== seenRoot) {
    setSeenRoot(settings.workspacesRoot)
    setDraft(settings.workspacesRoot ?? '')
  }

  const dirty = draft !== (settings.workspacesRoot ?? '')

  const save = async () => {
    const value = draft.trim()
    // Пустое поле — «по умолчанию»: в настройках это null
    const next = value === '' ? null : value
    if (next === settings.workspacesRoot) return
    try {
      await update.mutateAsync({ workspacesRoot: next })
    } catch {
      // Ошибка в состоянии мутации — карточка SaveErrorCard ниже
    }
  }

  useRegisterSettingsSave('workspaces', { dirty, save })

  const titleId = 'settings-workspaces-title'

  return (
    <section aria-labelledby={titleId} className="flex flex-col gap-4">
      <h2 id={titleId} className="m-0 text-lg font-medium">
        {t('workspaces.title')}
      </h2>
      <form
        className="flex flex-col gap-1"
        onSubmit={(event) => {
          event.preventDefault()
          void save()
        }}
      >
        <Field
          label={t('workspaces.root')}
          hint={t('workspaces.rootHint')}
          className="max-w-[420px]"
        >
          <Input
            mono
            value={draft}
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => setDraft(event.target.value)}
          />
        </Field>
      </form>
      {update.error ? <SaveErrorCard error={update.error} /> : null}
    </section>
  )
}
