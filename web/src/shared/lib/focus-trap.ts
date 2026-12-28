/*
   Помощник диалога: список фокусируемых элементов внутри контейнера
   и цикл по Tab (NFR-A11Y-01).
*/
const FOCUSABLE = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ')

function hasAriaHidden(element: HTMLElement): boolean {
  let node: HTMLElement | null = element
  while (node !== null) {
    if (node.getAttribute('aria-hidden') === 'true') return true
    node = node.parentElement
  }
  return false
}

/** Скрыт через CSS, aria-hidden, inert или не имеет видимой области */
function isHidden(element: HTMLElement): boolean {
  if (element.closest('[hidden], [inert]') !== null) return true
  if (hasAriaHidden(element)) return true
  const style = window.getComputedStyle(element)
  if (
    style.display === 'none' ||
    style.visibility === 'hidden' ||
    style.visibility === 'collapse'
  ) {
    return true
  }
  const rects = Array.from(element.getClientRects())
  return (
    rects.length === 0 ||
    rects.every((rect) => rect.width === 0 && rect.height === 0)
  )
}

export function getFocusable(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
    (element) => !isHidden(element),
  )
}

/** Tab: цикл внутри контейнера. true — событие обработано */
export function trapTabKey(
  container: HTMLElement,
  event: { key: string; shiftKey: boolean; preventDefault(): void },
): boolean {
  if (event.key !== 'Tab') {
    return false
  }
  const focusable = getFocusable(container)
  if (focusable.length === 0) {
    event.preventDefault()
    container.focus()
    return true
  }
  const active = document.activeElement
  const index = focusable.indexOf(active as HTMLElement)
  const first = focusable[0] ?? container
  const last = focusable[focusable.length - 1] ?? container
  if (index === -1) {
    event.preventDefault()
    first.focus()
    return true
  }
  if (!event.shiftKey && index === focusable.length - 1) {
    event.preventDefault()
    first.focus()
    return true
  }
  if (event.shiftKey && index === 0) {
    event.preventDefault()
    last.focus()
    return true
  }
  return false
}
