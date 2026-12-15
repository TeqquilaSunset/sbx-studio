// Состояние выдвижных частей каркаса: панель операций и палитра команд.
// Контекст и хук — без компонентов (react-refresh); провайдер — в
// shell-ui-context.tsx. Возвращает фокус на кнопку, открывшую панель (12.12).

import { createContext, useContext, type RefObject } from 'react'

export interface ShellUiState {
  panelOpen: boolean
  setPanelOpen: (open: boolean) => void
  paletteOpen: boolean
  setPaletteOpen: (open: boolean) => void
  /** Кнопка «Операции» — к ней возвращается фокус при закрытии панели */
  panelTriggerRef: RefObject<HTMLButtonElement | null>
}

export const ShellUiContext = createContext<ShellUiState | null>(null)

export function useShellUi(): ShellUiState {
  const value = useContext(ShellUiContext)
  if (!value) {
    throw new Error('useShellUi: нет ShellUiProvider')
  }
  return value
}
