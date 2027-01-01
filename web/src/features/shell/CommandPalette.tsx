// Палитра команд (Ctrl+K / Cmd+K): переходы по разделам, отмена операции,
// переключение темы и языка — действия приходят из реестра команд.

import { useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { registerDialog } from '@/shared/ui/dialog-stack'

import { useCommandRegistry } from './commands'
import { useShellUi } from './shell-ui-state'

export function CommandPalette() {
  const { t } = useTranslation('shell')
  const registry = useCommandRegistry()
  const { paletteOpen, setPaletteOpen } = useShellUi()
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const restoreFocusRef = useRef<HTMLElement | null>(null)

  const all = useMemo(
    () => (paletteOpen ? registry.list() : []),
    [paletteOpen, registry],
  )

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase()
    if (needle === '') return all
    return all.filter((item) => item.label.toLowerCase().includes(needle))
  }, [all, query])

  // Выбор зажимается выводом, без эффекта
  const activeIndex = Math.min(selected, Math.max(0, filtered.length - 1))

  useEffect(() => {
    if (!paletteOpen) return
    if (restoreFocusRef.current === null) {
      restoreFocusRef.current = document.activeElement as HTMLElement | null
    }
    inputRef.current?.focus()
  }, [paletteOpen])

  // Закрытие сбрасывает ввод и возвращает фокус тому, кто открыл
  const close = (restoreFocus: boolean) => {
    setPaletteOpen(false)
    setQuery('')
    setSelected(0)
    const target = restoreFocusRef.current
    restoreFocusRef.current = null
    if (restoreFocus) target?.focus()
  }

  const runItem = (index: number) => {
    const item = filtered[index]
    if (!item) return
    close(false)
    item.run()
  }

  // Открытая палитра — в стеке модальных окон: «Назад» закрывает её
  const closeRef = useRef(close)
  useEffect(() => {
    closeRef.current = close
  })
  useEffect(() => {
    if (!paletteOpen) return
    return registerDialog(() => closeRef.current(true))
  }, [paletteOpen])

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      close(true)
      return
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      setSelected(Math.min(activeIndex + 1, filtered.length - 1))
      return
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault()
      setSelected(Math.max(activeIndex - 1, 0))
      return
    }
    if (event.key === 'Enter') {
      event.preventDefault()
      runItem(activeIndex)
      return
    }
    if (event.key === 'Tab') {
      // Фокус остаётся в палитре: единственное поле — ввод
      event.preventDefault()
    }
  }

  const scrollToActive = () => {
    listRef.current
      ?.querySelector(`[data-option-index="${activeIndex}"]`)
      ?.scrollIntoView({ block: 'nearest' })
  }

  if (!paletteOpen) return null

  return (
    <>
      <div
        className="sbx-palette-backdrop"
        onClick={() => close(true)}
        aria-hidden="true"
      />
      <div
        className="sbx-palette"
        role="dialog"
        aria-modal="true"
        aria-label={t('palette.open')}
        onKeyDown={onKeyDown}
      >
        <input
          ref={inputRef}
          className="sbx-palette-input"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value)
            setSelected(0)
          }}
          placeholder={t('palette.placeholder')}
          role="combobox"
          aria-expanded={true}
          aria-controls="sbx-palette-list"
          aria-activedescendant={
            filtered.length > 0
              ? `sbx-palette-option-${activeIndex}`
              : undefined
          }
          aria-label={t('palette.placeholder')}
          aria-autocomplete="list"
        />
        <div
          className="sbx-palette-list"
          ref={listRef}
          role="listbox"
          id="sbx-palette-list"
          aria-label={t('palette.listLabel')}
        >
          {filtered.map((item, index) => {
            const showGroup =
              index === 0 || filtered[index - 1]?.groupKey !== item.groupKey
            return (
              <div key={item.id}>
                {showGroup ? (
                  <div className="sbx-palette-group">{t(item.groupKey)}</div>
                ) : null}
                <div
                  id={`sbx-palette-option-${index}`}
                  role="option"
                  aria-selected={index === activeIndex}
                  data-selected={index === activeIndex}
                  data-option-index={index}
                  className="sbx-palette-option"
                  onClick={() => runItem(index)}
                  onMouseMove={() => {
                    if (activeIndex !== index) {
                      setSelected(index)
                      scrollToActive()
                    }
                  }}
                >
                  {item.label}
                </div>
              </div>
            )
          })}
          {filtered.length === 0 ? (
            <div className="sbx-palette-group" aria-live="polite">
              {t('palette.empty')}
            </div>
          ) : null}
        </div>
        <div className="sbx-muted px-4 pb-2 pt-1 text-sm">
          {t('palette.hint')}
        </div>
      </div>
    </>
  )
}
