// Раздел «Сервер» (FR-APP-04): порт ядра, 0 — автоматически. Значение
// применяется при следующем запуске ядра; черновик живёт в поле и не
// теряется при ошибке сохранения.

import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import type { Settings } from '@/shared/api/contracts'
import { useUpdateSettings } from '@/shared/api/queries'
import { Button } from '@/shared/ui/button'
import { Field } from '@/shared/ui/field'
import { Input } from '@/shared/ui/input'

import { SaveErrorCard } from './SaveErrorCard'

function parsePort(text: string): number | null {
  if (!/^\d{1,5}$/.test(text)) return null
  const value = Number(text)
  return value >= 0 && value <= 65535 ? value : null
}

export function PortSection({ settings }: { settings: Settings }) {
  const { t } = useTranslation('settings')
  const update = useUpdateSettings()
  const [draft, setDraft] = useState(() => String(settings.serverPort))
  // Значение сервера, которое уже показано в поле; новое подставляется
  // во время рендера, пока пользователь не начал правку (в том числе
  // после успешного сохранения)
  const [seenPort, setSeenPort] = useState(settings.serverPort)
  // Поле правили после последнего показа значения сервера: ответ сохранения,
  // пришедший во время новой правки, не затирает её (иначе кнопка «Сохранить»
  // остаётся выключенной, пока поле не сравняется с сохранённым значением)
  const [edited, setEdited] = useState(false)
  const [invalid, setInvalid] = useState(false)

  if (settings.serverPort !== seenPort) {
    setSeenPort(settings.serverPort)
    const shown = String(settings.serverPort)
    if (!edited || draft === shown) {
      setDraft(shown)
    }
  }

  const submit = () => {
    const port = parsePort(draft)
    if (port === null) {
      setInvalid(true)
      return
    }
    setInvalid(false)
    if (port === settings.serverPort) return
    update.mutate({ serverPort: port })
  }

  const titleId = 'settings-server-title'
  const portId = 'settings-server-port'
  const dirty = draft !== String(settings.serverPort)

  return (
    <section aria-labelledby={titleId} className="flex flex-col gap-4">
      <h2 id={titleId} className="m-0 text-lg font-medium">
        {t('server.title')}
      </h2>
      <form
        className="flex flex-col gap-1"
        onSubmit={(event) => {
          event.preventDefault()
          submit()
        }}
      >
        <Field
          label={t('server.port')}
          hint={t('server.portHint')}
          error={invalid ? t('server.invalid') : undefined}
          className="max-w-[280px]"
        >
          <Input
            id={portId}
            mono
            inputMode="numeric"
            value={draft}
            aria-invalid={invalid || undefined}
            autoComplete="off"
            onChange={(event) => {
              setDraft(event.target.value)
              setEdited(true)
              setInvalid(false)
            }}
          />
        </Field>
        <div className="mt-2">
          <Button
            type="submit"
            variant="secondary"
            disabled={!dirty || update.isPending}
          >
            {t('server.save')}
          </Button>
        </div>
      </form>
      {update.error ? <SaveErrorCard error={update.error} /> : null}
    </section>
  )
}
