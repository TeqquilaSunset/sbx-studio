import { cleanup } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { afterEach } from 'vitest'

afterEach(() => {
  cleanup()
})

// NFR-L10N-01: язык интерфейса по умолчанию — язык ОС (navigator.language).
// В тестовой среде язык ОС — русский: проверки словарей идут на русском;
// отдельные проверки подменяют язык через Object.defineProperty.
Object.defineProperty(window.navigator, 'language', {
  value: 'ru-RU',
  configurable: true,
})

// jsdom не реализует ResizeObserver (нужен TanStack Virtual), matchMedia
// и scrollIntoView — минимальные заглушки только для тестовой среды.
// Заглушка повторяет уведомление, пока элемент наблюдается: размеры в jsdom
// могут появиться после подписки.
class ResizeObserverStub {
  private callback: ResizeObserverCallback
  private timer: ReturnType<typeof setInterval> | null = null

  constructor(callback: ResizeObserverCallback) {
    this.callback = callback
  }

  observe(): void {
    if (this.timer) return
    this.timer = setInterval(() => {
      this.callback([], this as unknown as ResizeObserver)
    }, 50)
  }

  unobserve(): void {
    this.stop()
  }

  disconnect(): void {
    this.stop()
  }

  private stop(): void {
    if (this.timer) {
      clearInterval(this.timer)
      this.timer = null
    }
  }
}

if (typeof globalThis.ResizeObserver === 'undefined') {
  globalThis.ResizeObserver =
    ResizeObserverStub as unknown as typeof ResizeObserver
}

if (typeof window.matchMedia !== 'function') {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: (query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    }),
  })
}

if (typeof Element.prototype.scrollIntoView !== 'function') {
  Element.prototype.scrollIntoView = () => {}
}

// jsdom не считает раскладку: getClientRects у видимого элемента пуст.
// Помощник фокуса отсекает элементы нулевого размера, поэтому элементам,
// не скрытым разметкой или вычисленным стилем, даём ненулевой прямоугольник.
HTMLElement.prototype.getClientRects = function getClientRects(): DOMRectList {
  const style = window.getComputedStyle(this)
  if (
    style.display === 'none' ||
    style.visibility === 'hidden' ||
    style.visibility === 'collapse' ||
    this.closest('[hidden], [inert]') !== null
  ) {
    return [] as unknown as DOMRectList
  }
  const rect = {
    x: 0,
    y: 0,
    width: 10,
    height: 10,
    top: 0,
    left: 0,
    right: 10,
    bottom: 10,
    toJSON() {
      return {}
    },
  }
  return [rect] as unknown as DOMRectList
}

// Прокручивается область содержания каркаса (6.3): маршрутизатор при
// переходе сбрасывает её вызовом element.scrollTo — в jsdom его нет
if (typeof Element.prototype.scrollTo !== 'function') {
  Element.prototype.scrollTo = () => {}
}
