import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { vi, describe, expect, it } from 'vitest'

import '@/app/i18n'

import ruCommon from '@/locales/ru/common.json'
import ruUi from '@/locales/ru/ui.json'
import { ConfirmDialog } from '@/shared/ui/confirm-dialog'
import { Dialog } from '@/shared/ui/dialog'

function DialogHarness({
  onClose,
  onConfirm,
  destructive = false,
  requireName,
  confirmDisabled,
  consequences,
  keeps,
}: {
  onClose?: () => void
  onConfirm?: () => void
  destructive?: boolean
  requireName?: string
  confirmDisabled?: boolean
  consequences?: string[]
  keeps?: string[]
}) {
  const [open, setOpen] = useState(true)
  const common = {
    open,
    onClose: () => {
      setOpen(false)
      onClose?.()
    },
    onConfirm: () => {
      onConfirm?.()
    },
    title: ruUi.dialog.confirmTitle,
    description: ruUi.dialog.confirmText,
    requireName,
    confirmDisabled,
    keeps,
  }
  return destructive ? (
    <ConfirmDialog
      {...common}
      destructive
      consequences={consequences ?? [ruUi.dialog.consequence1]}
    />
  ) : (
    <ConfirmDialog {...common} consequences={consequences} />
  )
}

describe('Dialog', () => {
  it('роль dialog, заголовок связан, aria-modal', () => {
    render(
      <Dialog open onClose={() => {}} title={ruUi.dialog.confirmTitle}>
        {ruUi.dialog.confirmText}
      </Dialog>,
    )
    const dialog = screen.getByRole('dialog')
    expect(dialog).toHaveAttribute('aria-modal', 'true')
    expect(screen.getByText(ruUi.dialog.confirmText)).toBeInTheDocument()
  })

  it('закрыт — ничего не рисует', () => {
    render(
      <Dialog
        open={false}
        onClose={() => {}}
        title={ruUi.dialog.confirmTitle}
      />,
    )
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('Escape закрывает', async () => {
    const user = userEvent.setup()
    const onClose = vi.fn()
    render(<Dialog open onClose={onClose} title={ruUi.dialog.confirmTitle} />)
    await user.keyboard('{Escape}')
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('Tab не выходит за пределы диалога', async () => {
    const user = userEvent.setup()
    render(
      <Dialog
        open
        onClose={() => {}}
        title={ruUi.dialog.confirmTitle}
        footer={<button type="button">{ruCommon.actions.confirm}</button>}
      >
        <button type="button">{ruCommon.actions.open}</button>
      </Dialog>,
    )
    const dialog = screen.getByRole('dialog')
    const close = screen.getByRole('button', { name: ruCommon.actions.close })
    // Панель получает фокус при открытии
    expect(dialog).toHaveFocus()
    // Обход по кругу: закрыть → содержимое → подвал → снова закрыть
    await user.tab()
    expect(close).toHaveFocus()
    await user.tab()
    expect(
      screen.getByRole('button', { name: ruCommon.actions.open }),
    ).toHaveFocus()
    await user.tab()
    expect(
      screen.getByRole('button', { name: ruCommon.actions.confirm }),
    ).toHaveFocus()
    await user.tab()
    expect(close).toHaveFocus()
    // В обратную сторону — тоже
    await user.keyboard('{Shift>}{Tab}{/Shift}')
    expect(
      screen.getByRole('button', { name: ruCommon.actions.confirm }),
    ).toHaveFocus()
    expect(dialog).toBeInTheDocument()
  })

  it('фокус возвращается на открывший элемент после закрытия', async () => {
    const user = userEvent.setup()
    function Harness() {
      const [open, setOpen] = useState(false)
      return (
        <div>
          <button type="button" onClick={() => setOpen(true)}>
            {ruCommon.actions.open}
          </button>
          <Dialog
            open={open}
            onClose={() => setOpen(false)}
            title={ruUi.dialog.confirmTitle}
          />
        </div>
      )
    }
    render(<Harness />)
    await user.click(
      screen.getByRole('button', { name: ruCommon.actions.open }),
    )
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(
      screen.getByRole('button', { name: ruCommon.actions.open }),
    ).toHaveFocus()
  })

  it('клик по подложке закрывает', async () => {
    const user = userEvent.setup()
    const onClose = vi.fn()
    render(<Dialog open onClose={onClose} title={ruUi.dialog.confirmTitle} />)
    const overlay = screen.getByRole('dialog').parentElement?.firstElementChild
    if (overlay) {
      await user.click(overlay)
    }
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('Ctrl+Enter и Meta+Enter вызывают onPrimary в любом месте диалога', async () => {
    const user = userEvent.setup()
    const onPrimary = vi.fn()
    render(
      <Dialog
        open
        onClose={() => {}}
        title={ruUi.dialog.confirmTitle}
        onPrimary={onPrimary}
        footer={<button type="button">{ruCommon.actions.confirm}</button>}
      >
        <input aria-label={ruUi.dialog.nameLabel} />
      </Dialog>,
    )
    screen.getByRole('button', { name: ruCommon.actions.close }).focus()
    await user.keyboard('{Control>}{Enter}{/Control}')
    expect(onPrimary).toHaveBeenCalledTimes(1)

    screen.getByRole('button', { name: ruCommon.actions.confirm }).focus()
    await user.keyboard('{Control>}{Enter}{/Control}')
    expect(onPrimary).toHaveBeenCalledTimes(2)

    screen.getByLabelText(ruUi.dialog.nameLabel).focus()
    await user.keyboard('{Meta>}{Enter}{/Meta}')
    expect(onPrimary).toHaveBeenCalledTimes(3)
  })

  it('в многострочном поле Ctrl+Enter не вызывает onPrimary', async () => {
    const user = userEvent.setup()
    const onPrimary = vi.fn()
    render(
      <Dialog
        open
        onClose={() => {}}
        title={ruUi.dialog.confirmTitle}
        onPrimary={onPrimary}
      >
        <textarea aria-label={ruUi.dialog.nameLabel} />
      </Dialog>,
    )
    screen.getByLabelText(ruUi.dialog.nameLabel).focus()
    await user.keyboard('{Control>}{Enter}{/Control}')
    expect(onPrimary).not.toHaveBeenCalled()
  })
})

describe('ConfirmDialog', () => {
  it('подтверждение и отмена', async () => {
    const user = userEvent.setup()
    const onConfirm = vi.fn()
    const onClose = vi.fn()
    render(<DialogHarness onConfirm={onConfirm} onClose={onClose} />)
    await user.click(
      screen.getByRole('button', { name: ruCommon.actions.confirm }),
    )
    expect(onConfirm).toHaveBeenCalledOnce()
    await user.click(
      screen.getByRole('button', { name: ruCommon.actions.cancel }),
    )
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('перечень последствий: что пропадёт и что сохранится', () => {
    render(
      <DialogHarness
        destructive
        consequences={[ruUi.dialog.consequence1, ruUi.dialog.consequence2]}
        keeps={[ruUi.dialog.keep1]}
      />,
    )
    expect(screen.getByText(ruUi.dialog.consequencesTitle)).toBeInTheDocument()
    expect(screen.getByText(ruUi.dialog.consequence1)).toBeInTheDocument()
    expect(screen.getByText(ruUi.dialog.consequence2)).toBeInTheDocument()
    expect(screen.getByText(ruUi.dialog.keepsTitle)).toBeInTheDocument()
  })

  it('разрушающее действие: кнопка неактивна до совпадения имени', async () => {
    const user = userEvent.setup()
    const onConfirm = vi.fn()
    render(
      <DialogHarness
        destructive
        requireName="corp-oc 1.0.0"
        onConfirm={onConfirm}
      />,
    )
    const confirm = screen.getByRole('button', { name: ruUi.dialog.delete })
    expect(confirm).toBeDisabled()
    const input = screen.getByLabelText(ruUi.dialog.nameLabel)
    await user.type(input, 'corp-oc')
    expect(confirm).toBeDisabled()
    await user.type(input, ' 1.0.0')
    expect(input).toHaveValue('corp-oc 1.0.0')
    expect(confirm).toBeEnabled()
    await user.click(confirm)
    expect(onConfirm).toHaveBeenCalledOnce()
  })

  it('Ctrl+Enter подтверждает при совпадении имени', async () => {
    const user = userEvent.setup()
    const onConfirm = vi.fn()
    render(
      <DialogHarness
        destructive
        requireName="corp-oc 1.0.0"
        onConfirm={onConfirm}
      />,
    )
    await user.type(
      screen.getByLabelText(ruUi.dialog.nameLabel),
      'corp-oc 1.0.0',
    )
    await user.keyboard('{Control>}{Enter}{/Control}')
    expect(onConfirm).toHaveBeenCalledOnce()
  })

  it('confirmDisabled выключает кнопку подтверждения', () => {
    const onConfirm = vi.fn()
    render(<DialogHarness confirmDisabled onConfirm={onConfirm} />)
    expect(
      screen.getByRole('button', { name: ruCommon.actions.confirm }),
    ).toBeDisabled()
  })

  it('Ctrl+Enter не подтверждает при выключенной кнопке', async () => {
    const user = userEvent.setup()
    const onConfirm = vi.fn()
    render(
      <DialogHarness
        destructive
        requireName="corp-oc 1.0.0"
        confirmDisabled
        onConfirm={onConfirm}
      />,
    )
    await user.type(
      screen.getByLabelText(ruUi.dialog.nameLabel),
      'corp-oc 1.0.0',
    )
    await user.keyboard('{Control>}{Enter}{/Control}')
    expect(onConfirm).not.toHaveBeenCalled()
  })

  it('фокус возвращается на панель, когда сфокусированная кнопка удалена', async () => {
    const user = userEvent.setup()
    function ReplacingHarness() {
      const [done, setDone] = useState(false)
      return (
        <Dialog
          open
          onClose={() => {}}
          title={ruUi.dialog.confirmTitle}
          onPrimary={done ? () => setDone(false) : undefined}
          footer={
            done ? (
              <span>{ruUi.dialog.confirmText}</span>
            ) : (
              <button type="button" onClick={() => setDone(true)}>
                {ruCommon.actions.confirm}
              </button>
            )
          }
        >
          {ruUi.dialog.confirmText}
        </Dialog>
      )
    }
    render(<ReplacingHarness />)
    await user.click(
      screen.getByRole('button', { name: ruCommon.actions.confirm }),
    )
    await waitFor(() => {
      expect(screen.getByRole('dialog')).toHaveFocus()
    })
  })

  it('поле имени получает фокус при открытии', async () => {
    render(<DialogHarness destructive requireName="corp-oc 1.0.0" />)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(screen.getByLabelText(ruUi.dialog.nameLabel)).toHaveFocus()
  })

  it('введённое имя сбрасывается при закрытии снаружи', async () => {
    const user = userEvent.setup()
    const onConfirm = vi.fn()
    const props = {
      onClose: () => {},
      onConfirm,
      title: ruUi.dialog.confirmTitle,
      destructive: true as const,
      requireName: 'corp-oc 1.0.0',
      consequences: [ruUi.dialog.consequence1],
    }
    const { rerender } = render(<ConfirmDialog open {...props} />)
    await user.type(
      screen.getByLabelText(ruUi.dialog.nameLabel),
      'corp-oc 1.0.0',
    )
    expect(
      screen.getByRole('button', { name: ruUi.dialog.delete }),
    ).toBeEnabled()

    rerender(<ConfirmDialog open={false} {...props} />)
    rerender(<ConfirmDialog open {...props} />)
    expect(screen.getByLabelText(ruUi.dialog.nameLabel)).toHaveValue('')
    expect(
      screen.getByRole('button', { name: ruUi.dialog.delete }),
    ).toBeDisabled()
    await user.keyboard('{Control>}{Enter}{/Control}')
    expect(onConfirm).not.toHaveBeenCalled()
  })
})
