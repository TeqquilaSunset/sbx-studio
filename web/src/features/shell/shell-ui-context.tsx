// Состояние выдвижных частей каркаса: панель операций и палитра команд.
// Возвращает фокус на кнопку, открывшую панель (12.12).

import {
  createContext,
  useContext,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from 'react'

interface ShellUiState {
  panelOpen: boolean
  setPanelOpen: (open: boolean) => void
  paletteOpen: boolean
  setPaletteOpen: (open: boolean) => void
  /** Кнопка «Операции» — к ней возвращается фокус при закрытии панели */
  panelTriggerRef: RefObject<HTMLButtonElement | null>
}

const ShellUiContext = createContext<ShellUiState | null>(null)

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

export function useShellUi(): ShellUiState {
  const value = useContext(ShellUiContext)
  if (!value) {
    throw new Error('useShellUi: нет ShellUiProvider')
  }
  return value
}
