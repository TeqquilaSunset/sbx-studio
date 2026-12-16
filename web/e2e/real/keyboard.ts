import { expect, type Locator, type Page } from '@playwright/test'

import { t } from './helpers'

// Клавиатурный проход сценариев F-01…F-05 (NFR-A11Y-01): только фокус,
// Tab, стрелки, Enter, Space, Escape и ввод с клавиатуры — без мыши.
// Перед каждым действием проверяется видимый фокус: элемент в фокусе,
// совпадает :focus-visible и вычисленный стиль даёт кольцо или рамку.

export class KeyboardActor {
  constructor(private readonly page: Page) {}

  /** Видимый фокус: :focus-visible и outline или box-shadow в вычисленном стиле */
  async expectVisibleFocus(locator: Locator): Promise<void> {
    await expect(locator).toBeFocused()
    const style = await locator.evaluate((element) => {
      const computed = window.getComputedStyle(element)
      return {
        focusVisible: element.matches(':focus-visible'),
        outlineStyle: computed.outlineStyle,
        outlineWidth: computed.outlineWidth,
        boxShadow: computed.boxShadow,
      }
    })
    expect(style.focusVisible, 'элемент совпадает с :focus-visible').toBe(true)
    const outlineVisible =
      style.outlineStyle !== 'none' &&
      style.outlineStyle !== 'hidden' &&
      !/^0(px)?$/.test(style.outlineWidth)
    const shadowVisible =
      style.boxShadow !== 'none' && style.boxShadow.trim() !== ''
    expect(
      outlineVisible || shadowVisible,
      `видимое кольцо фокуса: outline=${style.outlineStyle} ${style.outlineWidth}, box-shadow=${style.boxShadow}`,
    ).toBe(true)
  }

  /** Фокус на элементе с проверкой видимого кольца */
  async focus(locator: Locator): Promise<void> {
    await expect(locator).toBeVisible()
    await locator.focus()
    await this.expectVisibleFocus(locator)
  }

  /** Кнопка или ссылка: фокус + Enter (или Space) */
  async activate(
    locator: Locator,
    key: 'Enter' | 'Space' = 'Enter',
  ): Promise<void> {
    await this.focus(locator)
    await this.page.keyboard.press(key)
  }

  /** Флажок или радиокнопка: фокус + Space */
  async toggle(locator: Locator): Promise<void> {
    await this.focus(locator)
    await this.page.keyboard.press('Space')
  }

  /** Поле ввода: фокус, выделить всё, ввести текст */
  async fill(locator: Locator, text: string): Promise<void> {
    await this.focus(locator)
    await this.page.keyboard.press('Control+A')
    if (text === '') {
      await this.page.keyboard.press('Backspace')
    } else {
      await this.page.keyboard.insertText(text)
    }
    await expect(locator).toHaveValue(text)
  }

  /** Нативный select: фокус и стрелки до нужной подписи варианта */
  async select(locator: Locator, optionLabel: string): Promise<void> {
    await this.focus(locator)
    const labels = await locator.evaluate((element) =>
      Array.from((element as HTMLSelectElement).options).map((option) =>
        (option.textContent ?? '').trim(),
      ),
    )
    const index = labels.indexOf(optionLabel)
    if (index < 0) {
      throw new Error(
        `вариант «${optionLabel}» не найден среди ${JSON.stringify(labels)}`,
      )
    }
    await this.page.keyboard.press('Home')
    for (let step = 0; step < index; step += 1) {
      await this.page.keyboard.press('ArrowDown')
    }
    const selected = await locator.evaluate((element) => {
      const select = element as HTMLSelectElement
      return (select.selectedOptions[0]?.textContent ?? '').trim()
    })
    expect(selected, `выбран вариант «${optionLabel}»`).toBe(optionLabel)
  }

  /** Tab до нужного элемента; проверяет видимый фокус на нём */
  async tabTo(locator: Locator, max = 200): Promise<void> {
    await expect(locator).toBeVisible()
    for (let step = 0; step < max; step += 1) {
      const active = await locator.evaluate(
        (element) => element === document.activeElement,
      )
      if (active) {
        await this.expectVisibleFocus(locator)
        return
      }
      await this.page.keyboard.press('Tab')
    }
    throw new Error(`элемент не достигнут клавишей Tab за ${max} нажатий`)
  }

  /** Палитра команд: Ctrl+K, запрос, Enter по выбранному пункту */
  async palette(query: string, expectedLabel?: string): Promise<void> {
    await this.page.keyboard.press('Control+K')
    const dialog = this.page.getByRole('dialog', { name: t('paletteOpen') })
    await expect(dialog).toBeVisible()
    const input = dialog.getByRole('combobox')
    await expect(input).toBeFocused()
    await this.expectVisibleFocus(input)
    if (query !== '') {
      await this.page.keyboard.type(query)
    }
    const selected = dialog.locator('[role="option"][aria-selected="true"]')
    await expect(selected).toBeVisible()
    if (expectedLabel !== undefined) {
      await expect(selected).toHaveText(expectedLabel)
    }
    await this.page.keyboard.press('Enter')
    await expect(dialog).toHaveCount(0)
  }
}
