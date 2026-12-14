import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { vi, describe, expect, it } from 'vitest'

import '@/app/i18n'

import ruUi from '@/locales/ru/ui.json'
import { Checkbox } from '@/shared/ui/checkbox'
import { Radio } from '@/shared/ui/radio'
import { Switch } from '@/shared/ui/switch'

describe('Checkbox', () => {
  it('роль checkbox и переключение пробелом', async () => {
    const user = userEvent.setup()
    const onChange = vi.fn()
    render(
      <Checkbox
        label={ruUi.checkbox.label}
        inputProps={{ onChange, checked: true, readOnly: false }}
      />,
    )
    const box = screen.getByRole('checkbox', { name: ruUi.checkbox.label })
    box.focus()
    await user.keyboard(' ')
    expect(onChange).toHaveBeenCalledOnce()
  })

  it('включённое состояние видно и недоступность не переключает', async () => {
    const user = userEvent.setup()
    const onChange = vi.fn()
    render(
      <Checkbox
        label={ruUi.checkbox.label}
        inputProps={{ checked: true, disabled: true, onChange, readOnly: true }}
      />,
    )
    const box = screen.getByRole('checkbox', { name: ruUi.checkbox.label })
    expect(box).toBeChecked()
    expect(box).toBeDisabled()
    await user.click(box)
    expect(onChange).not.toHaveBeenCalled()
  })
})

describe('Radio', () => {
  it('группа радиокнопок: выбор одним, стрелки переключают', async () => {
    const user = userEvent.setup()
    render(
      <fieldset>
        <legend>{ruUi.radio.group}</legend>
        <div>
          <Radio
            name="client"
            label={ruUi.radio.browser}
            inputProps={{ value: 'browser' }}
          />
          <Radio
            name="client"
            label={ruUi.radio.terminal}
            inputProps={{ value: 'terminal', defaultChecked: true }}
          />
        </div>
      </fieldset>,
    )
    const browser = screen.getByRole('radio', { name: ruUi.radio.browser })
    const terminal = screen.getByRole('radio', { name: ruUi.radio.terminal })
    expect(terminal).toBeChecked()
    browser.focus()
    await user.keyboard('{ArrowRight}')
    expect(terminal).toBeChecked()
    expect(browser).not.toBeChecked()
    await user.click(browser)
    expect(browser).toBeChecked()
    expect(terminal).not.toBeChecked()
  })
})

describe('Switch', () => {
  it('роль switch и aria-checked; Space переключает', async () => {
    const user = userEvent.setup()
    const onCheckedChange = vi.fn()
    render(
      <Switch
        label={ruUi.switch.label}
        checked={false}
        onCheckedChange={onCheckedChange}
      />,
    )
    const toggle = screen.getByRole('switch', { name: ruUi.switch.label })
    expect(toggle).toHaveAttribute('aria-checked', 'false')
    toggle.focus()
    await user.keyboard(' ')
    expect(onCheckedChange).toHaveBeenCalledWith(true)
    await user.keyboard('{Enter}')
    expect(onCheckedChange).toHaveBeenCalledTimes(2)
  })

  it('включён — заливка акцента без текста; недоступен — не переключается', async () => {
    const user = userEvent.setup()
    const onCheckedChange = vi.fn()
    render(
      <Switch
        label={ruUi.switch.label}
        checked={true}
        disabled
        onCheckedChange={onCheckedChange}
      />,
    )
    const toggle = screen.getByRole('switch', { name: ruUi.switch.label })
    expect(toggle).toBeDisabled()
    expect(toggle.querySelector('span[aria-hidden]')).toHaveClass(
      'bg-accent-solid',
    )
    await user.click(toggle)
    expect(onCheckedChange).not.toHaveBeenCalled()
  })
})
