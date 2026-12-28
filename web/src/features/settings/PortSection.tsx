// Раздел «Сервер» (FR-APP-04, T-3.12.40): порт ядра, 0 — автоматически.
// Значение применяется при следующем запуске ядра; сохраняется общей кнопкой
// страницы, черновик живёт в поле и не теряется при ошибке сохранения.

import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import type { Settings } from '@/shared/api/contracts'
import { useUpdateSettings } from '@/shared/api/queries'
import { Field } from '@/shared/ui/field'
import { Input } from '@/shared/ui/input'

import { SaveErrorCard } from './SaveErrorCard'
import { useRegisterSettingsSave } from './settings-save'

function parsePort(text: string): number | null {
  if (!/^\d{1,5}$/.test(text)) return null
  const value = Number(text)
  return value >= 0 && value <= 65535 ? value : null
}

/** Значение поля для порта: 0 — автоматический, показывается пустым полем */
function shownPort(port: number): string {
  return port === 0 ? '' : String(port)
}

/** Ввод «0» — тоже автоматический порт: поле очищается, видна подсказка «авто» */
function normalizeDraft(text: string): string {
  return text.trim() === '0' ? '' : text
}

export function PortSection({ settings }: { settings: Settings }) {
  const { t } = useTranslation('settings')
  const update = useUpdateSettings()
  const [draft, setDraft] = useState(() => shownPort(settings.serverPort))
  // Значение сервера, которое уже показано в поле; новое подставляется
  // во время рендера, пока пользователь не начал правку (в том числе
  // после успешного сохранения)
  const [seenPort, setSeenPort] = useState(settings.serverPort)
  // Поле правили после последнего показа значения сервера: ответ сохранения,
  // пришедший во время новой правки, не затирает её
  const [edited, setEdited] = useState(false)
  const [invalid, setInvalid] = useState(false)

  if (settings.serverPort !== seenPort) {
    setSeenPort(settings.serverPort)
    const shown = shownPort(settings.serverPort)
    if (!edited || draft === shown) {
      setDraft(shown)
    }
  }

  const titleId = 'settings-server-title'
  const parsedPort = draft.trim() === '' ? 0 : parsePort(draft.trim())
  const dirty = parsedPort === null || parsedPort !== settings.serverPort

  const save = async () => {
    const port = parsedPort
    if (port === null) {
      setInvalid(true)
      return
    }
    setInvalid(false)
    if (port === settings.serverPort) return
    try {
      await update.mutateAsync({ serverPort: port })
    } catch {
      // Ошибка в состоянии мутации — карточка SaveErrorCard ниже
    }
  }

  useRegisterSettingsSave('server-port', { dirty, save })

  return (
    <section aria-labelledby={titleId} className="flex flex-col gap-4">
      <h2 id={titleId} className="m-0 text-lg font-medium">
        {t('server.title')}
      </h2>
      <form
        className="flex flex-col gap-1"
        onSubmit={(event) => {
          event.preventDefault()
          void save()
        }}
      >
        <Field
          label={t('server.port')}
          hint={t('server.portHint')}
          error={invalid ? t('server.invalid') : undefined}
          className="max-w-[280px]"
        >
          <Input
            mono
            inputMode="numeric"
            value={draft}
            placeholder={t('server.auto')}
            aria-invalid={invalid || undefined}
            autoComplete="off"
            onChange={(event) => {
              setDraft(normalizeDraft(event.target.value))
              setEdited(true)
              setInvalid(false)
            }}
          />
        </Field>
      </form>
      {update.error ? <SaveErrorCard error={update.error} /> : null}
    </section>
  )
}
