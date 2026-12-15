// Провайдер состояния выдвижных частей каркаса (панель операций, палитра
// команд); контекст и хук useShellUi — в shell-ui-state.ts.

import { useRef, useState, type ReactNode } from 'react'

import { ShellUiContext, type ShellUiState } from './shell-ui-state'

export function ShellUiProvider({ children }: { children: ReactNode }) {
  const [panelOpen, setPanelOpen] = useState(false)
  const [paletteOpen, setPaletteOpen] = useState(false)
  const panelTriggerRef = useRef<HTMLButtonElement | null>(null)
  const value: ShellUiState = {
    panelOpen,
    setPanelOpen,
    paletteOpen,
    setPaletteOpen,
    panelTriggerRef,
  }
  return (
    <ShellUiContext.Provider value={value}>{children}</ShellUiContext.Provider>
  )
}
