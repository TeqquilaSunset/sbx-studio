// Навигация по истории из окна приложения (T-3.14.23, FR-NAV-02, 10.83):
// Alt+←/→, боковые кнопки мыши. Модуль без Electron: чистые функции,
// проверяются модульными тестами (desktop/scripts/unit.mjs).

export type HistoryDirection = 'back' | 'forward';

export interface HistoryKeyInput {
  type: string;
  key: string;
  alt?: boolean;
  control?: boolean;
  shift?: boolean;
  meta?: boolean;
}

/**
 * Направление истории из before-input-event: Alt+←/→ без Ctrl, Shift и Meta;
 * запасной путь не-Windows для боковых кнопок мыши — BrowserBack и
 * BrowserForward (если Electron отдаёт их клавишами).
 */
export function historyActionFromInput(input: HistoryKeyInput): HistoryDirection | null {
  if (input.type !== 'keyDown') {
    return null;
  }
  if (input.key === 'BrowserBack') {
    return 'back';
  }
  if (input.key === 'BrowserForward') {
    return 'forward';
  }
  if (input.alt !== true || input.control === true || input.shift === true || input.meta === true) {
    return null;
  }
  if (input.key === 'ArrowLeft') {
    return 'back';
  }
  if (input.key === 'ArrowRight') {
    return 'forward';
  }
  return null;
}

/** Команда app-command Windows (боковые кнопки мыши): browser-backward и browser-forward. */
export function historyActionFromAppCommand(command: string): HistoryDirection | null {
  if (command === 'browser-backward') {
    return 'back';
  }
  if (command === 'browser-forward') {
    return 'forward';
  }
  return null;
}
