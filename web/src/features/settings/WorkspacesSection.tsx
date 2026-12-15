// Раздел «Рабочие папки» (FR-APP-02, 12.10): корневая папка новых рабочих
// папок. Пустое значение — папки по умолчанию; сохранение тем же PATCH,
// что и у порта; черновик живёт в поле и не теряется при ошибке.

import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import type { Settings } from '@/shared/api/contracts'
import { useUpdateSettings } from '@/shared/api/queries'
import { Button } from '@/shared/ui/button'
import { Field } from '@/shared/ui/field'
import { Input } from '@/shared/ui/input'

import { SaveErrorCard } from './SaveErrorCard'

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

  const submit = () => {
    const value = draft.trim()
    // Пустое поле — «по умолчанию»: в настройках это null
    const next = value === '' ? null : value
    if (next === settings.workspacesRoot) return
    update.mutate({ workspacesRoot: next })
  }

  const titleId = 'settings-workspaces-title'
  const dirty = draft !== (settings.workspacesRoot ?? '')

  return (
    <section aria-labelledby={titleId} className="flex flex-col gap-4">
      <h2 id={titleId} className="m-0 text-lg font-semibold">
        {t('workspaces.title')}
      </h2>
      <form
        className="flex flex-col gap-1"
        onSubmit={(event) => {
          event.preventDefault()
          submit()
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
        <div className="mt-2">
          <Button
            type="submit"
            variant="secondary"
            disabled={!dirty || update.isPending}
          >
            {t('workspaces.save')}
          </Button>
        </div>
      </form>
      {update.error ? <SaveErrorCard error={update.error} /> : null}
    </section>
  )
}
