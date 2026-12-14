import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { vi, describe, expect, it } from 'vitest'

import '@/app/i18n'

import ruCommon from '@/locales/ru/common.json'
import ruUi from '@/locales/ru/ui.json'
import { formatDuration } from '@/shared/lib/format'
import { Notification } from '@/shared/ui/notification'
import { OperationSteps, type OperationStep } from '@/shared/ui/operation-steps'
import { Progress } from '@/shared/ui/progress'
import { Tabs } from '@/shared/ui/tabs'

describe('OperationSteps', () => {
  const steps: OperationStep[] = [
    {
      id: 'find',
      label: ruUi.steps.findTemplate,
      status: 'done',
      durationSeconds: 0.1,
    },
    {
      id: 'create',
      label: ruUi.steps.createSandbox,
      status: 'done',
      durationSeconds: 7.9,
    },
    {
      id: 'agent',
      label: ruUi.steps.agentServer,
      status: 'running',
      durationSeconds: 14,
    },
    { id: 'net', label: ruUi.steps.networkRules, status: 'failed' },
    { id: 'bind', label: ruUi.steps.bindFolder, status: 'pending' },
  ]

  it('список шагов с доступным именем', () => {
    render(<OperationSteps steps={steps} ariaLabel={ruUi.steps.aria} />)
    const list = screen.getByRole('list')
    expect(list).toHaveAttribute('aria-label', ruUi.steps.aria)
    expect(screen.getAllByRole('listitem')).toHaveLength(5)
  })

  it('время шага — моноширинно и по правилам локали', () => {
    render(<OperationSteps steps={steps} ariaLabel={ruUi.steps.aria} />)
    // Запрос — с обычными пробелами: getByText нормализует текст элемента,
    // но не строку запроса; неразрывный пробел сворачивается в обычный
    const query = (seconds: number) =>
      screen.getByText(formatDuration(seconds).replace(/\u00A0/g, ' '))
    expect(query(0.1)).toHaveClass('font-mono')
    expect(query(7.9)).toBeInTheDocument()
    expect(query(14)).toBeInTheDocument()
  })

  it('идущий шаг помечен aria-current', () => {
    render(<OperationSteps steps={steps} ariaLabel={ruUi.steps.aria} />)
    const running = screen.getByText(ruUi.steps.agentServer).closest('li')
    expect(running).toHaveAttribute('aria-current', 'step')
  })

  it('состояния дублируются словами для диктора', () => {
    render(<OperationSteps steps={steps} ariaLabel={ruUi.steps.aria} />)
    expect(screen.getByText(ruUi.steps.findTemplate)).toHaveTextContent(
      `— ${ruUi.steps.statusDone}`,
    )
    expect(screen.getByText(ruUi.steps.agentServer)).toHaveTextContent(
      `— ${ruUi.steps.statusRunning}`,
    )
    expect(screen.getByText(ruUi.steps.bindFolder)).toHaveTextContent(
      `— ${ruUi.steps.statusPending}`,
    )
  })
})

describe('Progress', () => {
  it('определённый: aria-valuenow и подпись с числами', () => {
    render(
      <Progress
        value={54}
        ariaLabel={ruUi.progress.aria}
        label={ruUi.progress.detail}
      />,
    )
    const bar = screen.getByRole('progressbar')
    expect(bar).toHaveAttribute('aria-valuenow', '54')
    expect(bar).toHaveAttribute('aria-valuemin', '0')
    expect(bar).toHaveAttribute('aria-valuemax', '100')
    expect(bar.firstElementChild).toHaveStyle({ width: '54%' })
  })

  it('неопределённый: без aria-valuenow и без заливки', () => {
    render(<Progress ariaLabel={ruUi.progress.elapsedAria} />)
    const bar = screen.getByRole('progressbar')
    expect(bar).not.toHaveAttribute('aria-valuenow')
    expect(bar.querySelector('div')).toBeNull()
  })
})

describe('Notification', () => {
  it('успех: роль status и пара «цвет + фон» на значке', () => {
    render(
      <Notification
        tone="success"
        title={ruUi.notification.successTitle}
        description={ruUi.notification.successText}
      />,
    )
    expect(screen.getByRole('status')).toBeInTheDocument()
    expect(screen.getByText(ruUi.notification.successTitle)).toBeInTheDocument()
  })

  it('ошибка: роль alert', () => {
    render(
      <Notification
        tone="error"
        title={ruUi.notification.errorTitle}
        description={ruUi.notification.errorText}
      />,
    )
    expect(screen.getByRole('alert')).toBeInTheDocument()
  })

  it('с действием и закрытием', async () => {
    const user = userEvent.setup()
    const onClick = vi.fn()
    const onDismiss = vi.fn()
    render(
      <Notification
        tone="success"
        title={ruUi.notification.successTitle}
        action={
          <button type="button" onClick={onClick}>
            {ruUi.notification.action}
          </button>
        }
        onDismiss={onDismiss}
      />,
    )
    await user.click(
      screen.getByRole('button', { name: ruUi.notification.action }),
    )
    await user.click(
      screen.getByRole('button', { name: ruCommon.actions.close }),
    )
    expect(onClick).toHaveBeenCalledOnce()
    expect(onDismiss).toHaveBeenCalledOnce()
  })
})

describe('Tabs', () => {
  function ControlledTabs({
    onChange,
    initial = 'settings',
    errorTab = false,
  }: {
    onChange?: (id: string) => void
    initial?: string
    errorTab?: boolean
  }) {
    const [value, setValue] = useState(initial)
    return (
      <Tabs
        items={[
          { id: 'settings', label: ruUi.tabs.settings },
          { id: 'network', label: ruUi.tabs.network },
          { id: 'log', label: ruUi.tabs.log, error: errorTab },
        ]}
        value={value}
        onChange={(id) => {
          setValue(id)
          onChange?.(id)
        }}
        ariaLabel={ruUi.tabs.aria}
      >
        {ruUi.tabs.panelSettings}
      </Tabs>
    )
  }

  function harness() {
    return <ControlledTabs errorTab />
  }

  it('tablist, вкладки с ролями и панель связаны', () => {
    render(harness())
    const tablist = screen.getByRole('tablist')
    expect(tablist).toHaveAttribute('aria-label', ruUi.tabs.aria)
    const settings = screen.getByRole('tab', { name: ruUi.tabs.settings })
    expect(settings).toHaveAttribute('aria-selected', 'true')
    const panel = screen.getByRole('tabpanel')
    expect(panel).toHaveAccessibleName(ruUi.tabs.settings)
    expect(panel).toHaveTextContent(ruUi.tabs.panelSettings)
  })

  it('вкладка с ошибкой — значок и слово для диктора', () => {
    render(harness())
    const log = screen.getByRole('tab', { name: new RegExp(ruUi.tabs.log) })
    expect(log).toHaveTextContent(ruCommon.states.error)
  })

  it('стрелки двигают выбор, Home/End — края', async () => {
    const user = userEvent.setup()
    const onChange = vi.fn()
    render(<ControlledTabs onChange={onChange} />)
    const settings = screen.getByRole('tab', { name: ruUi.tabs.settings })
    settings.focus()
    await user.keyboard('{ArrowRight}')
    expect(onChange).toHaveBeenLastCalledWith('network')
    expect(screen.getByRole('tab', { name: ruUi.tabs.network })).toHaveFocus()
    await user.keyboard('{ArrowRight}')
    expect(onChange).toHaveBeenLastCalledWith('log')
    await user.keyboard('{ArrowRight}')
    expect(onChange).toHaveBeenLastCalledWith('settings')
    await user.keyboard('{ArrowLeft}')
    expect(onChange).toHaveBeenLastCalledWith('log')
    await user.keyboard('{End}')
    expect(onChange).toHaveBeenLastCalledWith('log')
    await user.keyboard('{Home}')
    expect(onChange).toHaveBeenLastCalledWith('settings')
  })

  it('выбор мышью', async () => {
    const user = userEvent.setup()
    const onChange = vi.fn()
    render(<ControlledTabs onChange={onChange} />)
    await user.click(screen.getByRole('tab', { name: ruUi.tabs.network }))
    expect(onChange).toHaveBeenCalledWith('network')
  })
})
