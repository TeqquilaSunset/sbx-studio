// Реестр сохранений разделов настроек (T-3.12.40): сводный признак правок,
// общее сохранение по порядку регистрации и состояние «идёт сохранение».

import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'

import { useRegisterSettingsSave, useSettingsSaves } from './settings-save'
import { SettingsSaveProvider } from './settings-save-context'

function Section({
  id,
  dirty,
  save,
}: {
  id: string
  dirty: boolean
  save: () => Promise<unknown>
}) {
  useRegisterSettingsSave(id, { dirty, save })
  return null
}

function Probe() {
  const { dirty, saving, saveAll } = useSettingsSaves()
  return (
    <div>
      <p>{dirty ? 'есть правки' : 'правок нет'}</p>
      <p>{saving ? 'сохраняется' : 'ожидание'}</p>
      <button type="button" onClick={() => void saveAll()}>
        Сохранить всё
      </button>
    </div>
  )
}

describe('settings-save', () => {
  it('сводный dirty: есть правки хотя бы в одном разделе', async () => {
    const save = vi.fn(async () => undefined)
    const { rerender } = render(
      <SettingsSaveProvider>
        <Section id="one" dirty={false} save={save} />
        <Probe />
      </SettingsSaveProvider>,
    )
    expect(screen.getByText('правок нет')).toBeInTheDocument()

    rerender(
      <SettingsSaveProvider>
        <Section id="one" dirty={true} save={save} />
        <Probe />
      </SettingsSaveProvider>,
    )
    await waitFor(() =>
      expect(screen.getByText('есть правки')).toBeInTheDocument(),
    )

    rerender(
      <SettingsSaveProvider>
        <Section id="one" dirty={false} save={save} />
        <Probe />
      </SettingsSaveProvider>,
    )
    await waitFor(() =>
      expect(screen.getByText('правок нет')).toBeInTheDocument(),
    )
  })

  it('saveAll вызывает save только у разделов с правками и по порядку регистрации', async () => {
    const user = userEvent.setup()
    const calls: string[] = []
    const saveFirst = vi.fn(async () => {
      calls.push('first')
    })
    const saveSecond = vi.fn(async () => {
      calls.push('second')
    })
    const saveThird = vi.fn(async () => {
      calls.push('third')
    })
    render(
      <SettingsSaveProvider>
        <Section id="first" dirty={true} save={saveFirst} />
        <Section id="second" dirty={false} save={saveSecond} />
        <Section id="third" dirty={true} save={saveThird} />
        <Probe />
      </SettingsSaveProvider>,
    )
    await waitFor(() =>
      expect(screen.getByText('есть правки')).toBeInTheDocument(),
    )

    await user.click(screen.getByRole('button', { name: 'Сохранить всё' }))

    await waitFor(() => expect(calls).toEqual(['first', 'third']))
    expect(saveSecond).not.toHaveBeenCalled()
  })

  it('сбой одного раздела не мешает сохранить остальные', async () => {
    const user = userEvent.setup()
    const saveFailed = vi.fn(async () => {
      throw new Error('сбой')
    })
    const saveNext = vi.fn(async () => undefined)
    render(
      <SettingsSaveProvider>
        <Section id="failed" dirty={true} save={saveFailed} />
        <Section id="next" dirty={true} save={saveNext} />
        <Probe />
      </SettingsSaveProvider>,
    )
    await waitFor(() =>
      expect(screen.getByText('есть правки')).toBeInTheDocument(),
    )

    await user.click(screen.getByRole('button', { name: 'Сохранить всё' }))

    await waitFor(() => expect(saveNext).toHaveBeenCalledTimes(1))
    await waitFor(() =>
      expect(screen.getByText('ожидание')).toBeInTheDocument(),
    )
  })

  it('во время сохранения saving равно true', async () => {
    const user = userEvent.setup()
    let finish: (() => void) | undefined
    const save = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve
        }),
    )
    render(
      <SettingsSaveProvider>
        <Section id="one" dirty={true} save={save} />
        <Probe />
      </SettingsSaveProvider>,
    )
    await waitFor(() =>
      expect(screen.getByText('есть правки')).toBeInTheDocument(),
    )

    await user.click(screen.getByRole('button', { name: 'Сохранить всё' }))
    await waitFor(() =>
      expect(screen.getByText('сохраняется')).toBeInTheDocument(),
    )

    finish?.()
    await waitFor(() =>
      expect(screen.getByText('ожидание')).toBeInTheDocument(),
    )
  })

  it('размонтированный раздел снимается с регистрации', async () => {
    const save = vi.fn(async () => undefined)
    const { rerender } = render(
      <SettingsSaveProvider>
        <Section id="one" dirty={true} save={save} />
        <Probe />
      </SettingsSaveProvider>,
    )
    await waitFor(() =>
      expect(screen.getByText('есть правки')).toBeInTheDocument(),
    )

    rerender(
      <SettingsSaveProvider>
        <Probe />
      </SettingsSaveProvider>,
    )
    await waitFor(() =>
      expect(screen.getByText('правок нет')).toBeInTheDocument(),
    )
  })
})
