// Виртуализация списка песочниц (T-2.8.6, NFR-PERF-04): до 1000
// отфильтрованных строк включительно — обычная таблица, больше — окно
// TanStack Virtual по прокручиваемому контейнеру.

import { useRef } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'

/** Порог включения виртуализации: свыше этого числа строк — окно */
export const LIST_VIRTUAL_THRESHOLD = 1000

/** Оценка высоты строки до измерения, px */
const ESTIMATED_ROW_HEIGHT = 40

export function useListVirtualization(
  count: number,
  getItemKey?: (index: number) => string | number,
) {
  const virtualize = count > LIST_VIRTUAL_THRESHOLD
  const scrollRef = useRef<HTMLDivElement>(null)
  const virtualizer = useVirtualizer({
    count: virtualize ? count : 0,
    getScrollElement: () => scrollRef.current,
    getItemKey,
    estimateSize: () => ESTIMATED_ROW_HEIGHT,
    overscan: 12,
    // jsdom не считает offsetHeight — запасная оценка для строк без раскладки
    measureElement: (element) => {
      const height = element.getBoundingClientRect().height
      return height > 0 ? Math.round(height) : ESTIMATED_ROW_HEIGHT
    },
  })
  return { virtualize, virtualizer, scrollRef }
}
