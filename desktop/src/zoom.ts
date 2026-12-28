// Масштаб окна (NFR-A11Y-02): разбор клавиш, шаг и пределы уровня.
// Модуль без Electron: чистые функции, проверяются модульными тестами.

export type ZoomAction = 'in' | 'out' | 'reset';

/** Шаг масштаба — половина уровня Electron (уровень 0 = 100 %). */
export const ZOOM_STEP = 0.5;
/** Пределы масштаба окна: уровень −3…+3. */
export const ZOOM_MIN = -3;
export const ZOOM_MAX = 3;

export interface ZoomInput {
  type: string;
  key: string;
  code?: string;
  control?: boolean;
  meta?: boolean;
  alt?: boolean;
}

/** Клавиша масштаба из before-input-event; null — событие не про масштаб. */
export function zoomActionFromInput(input: ZoomInput): ZoomAction | null {
  if (input.type !== 'keyDown' || input.alt === true) {
    return null;
  }
  if (input.control !== true && input.meta !== true) {
    return null;
  }
  const key = input.key;
  const code = input.code ?? '';
  if (key === '+' || key === '=' || code === 'NumpadAdd') {
    return 'in';
  }
  if (key === '-' || key === '_' || code === 'NumpadSubtract') {
    return 'out';
  }
  if (key === '0' || code === 'Numpad0') {
    return 'reset';
  }
  return null;
}

/** Уровень масштаба в пределах шага: конечное число, шаг 0,5, −3…+3. */
export function normalizeZoomLevel(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return 0;
  }
  const stepped = Math.round(value / ZOOM_STEP) * ZOOM_STEP;
  return Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, stepped));
}

/** Следующий уровень масштаба по действию. */
export function changeZoomLevel(current: number, action: ZoomAction): number {
  const level = normalizeZoomLevel(current);
  if (action === 'reset') {
    return 0;
  }
  const next = action === 'in' ? level + ZOOM_STEP : level - ZOOM_STEP;
  return normalizeZoomLevel(next);
}

/** Множитель масштаба для webPreferences.zoomFactor (1.2 на уровень Electron). */
export function zoomFactorForLevel(level: number): number {
  return 1.2 ** normalizeZoomLevel(level);
}
