// Провайдер реестра сохранений разделов настроек (T-3.12.40): общее
// сохранение идёт по порядку регистрации, сбой одного раздела не мешает
// остальным; контекст и хуки — в settings-save.ts.

import { useCallback, useMemo, useRef, useState, type ReactNode } from 'react'

import {
  SettingsSaveContext,
  createSaveStore,
  type SettingsSaveContextValue,
} from './settings-save'

export function SettingsSaveProvider({ children }: { children: ReactNode }) {
  const [store] = useState(createSaveStore)
  const [saving, setSaving] = useState(false)
  const savingRef = useRef(false)

  const saveAll = useCallback(async () => {
    if (savingRef.current) return
    savingRef.current = true
    setSaving(true)
    try {
      const pending = [...store.entries.entries()].filter(
        ([, entry]) => entry.dirty,
      )
      for (const [, entry] of pending) {
        try {
          await entry.save()
        } catch {
          // Ошибку показывает сам раздел (SaveErrorCard); остальные
          // разделы сохраняются до конца
        }
      }
    } finally {
      savingRef.current = false
      setSaving(false)
    }
  }, [store])

  const value = useMemo<SettingsSaveContextValue>(
    () => ({ store, saving, saveAll }),
    [store, saving, saveAll],
  )

  return <SettingsSaveContext value={value}>{children}</SettingsSaveContext>
}
