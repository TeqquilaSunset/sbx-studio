import { afterEach, describe, expect, it, vi } from 'vitest'

import { getFocusable, trapTabKey } from '@/shared/lib/focus-trap'

function mount(html: string): HTMLDivElement {
  const root = document.createElement('div')
  root.innerHTML = html
  document.body.appendChild(root)
  return root
}

describe('focus-trap', () => {
  afterEach(() => {
    document.body.innerHTML = ''
  })

  it('getFocusable исключает скрытые, недоступные и нулевые по размеру элементы', () => {
    const root = mount(`
      <a id="link" href="#x">ссылка</a>
      <button id="button">кнопка</button>
      <input id="input" />
      <select id="select"></select>
      <textarea id="area"></textarea>
      <button id="disabled" disabled>выключена</button>
      <button id="hidden-attr" hidden>скрыта атрибутом</button>
      <button id="display-none" style="display: none">нет</button>
      <button id="visibility-hidden" style="visibility: hidden">невидима</button>
      <button id="aria-hidden" aria-hidden="true">для диктора скрыта</button>
      <span aria-hidden="true"><button id="aria-child">внутри</button></span>
      <div inert><button id="inert-child">инертна</button></div>
      <button id="zero-size">нулевой размер</button>
    `)
    const zero = root.querySelector<HTMLElement>('#zero-size')
    if (zero === null) throw new Error('Элемент не найден')
    vi.spyOn(zero, 'getClientRects').mockReturnValue(
      [] as unknown as DOMRectList,
    )

    expect(getFocusable(root).map((element) => element.id)).toEqual([
      'link',
      'button',
      'input',
      'select',
      'area',
    ])
  })

  it('trapTabKey пропускает скрытые элементы при обходе по кругу', () => {
    const root = mount(`
      <button id="first">первая</button>
      <button id="hidden" style="display: none">скрытая</button>
      <button id="last">последняя</button>
    `)
    const first = root.querySelector<HTMLElement>('#first')
    const last = root.querySelector<HTMLElement>('#last')
    if (first === null || last === null) throw new Error('Кнопки не найдены')

    last.focus()
    const forward = { key: 'Tab', shiftKey: false, preventDefault: vi.fn() }
    expect(trapTabKey(root, forward)).toBe(true)
    expect(forward.preventDefault).toHaveBeenCalledOnce()
    expect(document.activeElement).toBe(first)

    const backward = { key: 'Tab', shiftKey: true, preventDefault: vi.fn() }
    expect(trapTabKey(root, backward)).toBe(true)
    expect(backward.preventDefault).toHaveBeenCalledOnce()
    expect(document.activeElement).toBe(last)
  })

  it('trapTabKey не перехватывает другие клавиши', () => {
    const root = mount('<button id="only">одна</button>')
    const event = { key: 'Enter', shiftKey: false, preventDefault: vi.fn() }
    expect(trapTabKey(root, event)).toBe(false)
    expect(event.preventDefault).not.toHaveBeenCalled()
  })
})
