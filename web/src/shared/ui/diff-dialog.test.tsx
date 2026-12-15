// Тесты диалога различий (FR-LIB-06): строки сравнения с метками,
// итог для экранного диктора, состояния чтения текущего файла.

import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'

import '@/app/i18n'

import { DiffDialog } from './diff-dialog'

describe('DiffDialog (FR-LIB-06)', () => {
  it('показывает удалённые и добавленные строки с номерами и итогом', () => {
    render(
      <DiffDialog
        open
        onClose={() => {}}
        path="groups/opencode.yaml"
        baseText={'title: OpenCode\nhosts:\n  - a.example'}
        currentText={'title: Внешняя версия\nhosts:\n  - a.example'}
        loading={false}
        error={false}
        onRetry={() => {}}
      />,
    )
    const dialog = screen.getByRole('dialog', {
      name: 'Различия: groups/opencode.yaml',
    })
    expect(dialog).toBeInTheDocument()
    // Удалённая строка (версия формы) и добавленная (версия файла)
    expect(screen.getByText('title: OpenCode')).toBeInTheDocument()
    expect(screen.getByText('title: Внешняя версия')).toBeInTheDocument()
    // Общая строка показана один раз (запрос без начальных пробелов:
    // сравнение идёт с нормализованным текстом узла)
    expect(screen.getAllByText('- a.example')).toHaveLength(1)
    // Итог для экранного диктора
    expect(
      screen.getByText(/добавлено 1, удалено 1/),
    ).toBeInTheDocument()
    // Метки строк для диктора: удалено и добавлено с номерами
    expect(screen.getByText(/удалено, строка 1: title: OpenCode/))
    expect(screen.getByText(/добавлено, строка 1: title: Внешняя версия/))
  })

  it('одинаковые тексты — «различий нет»', () => {
    render(
      <DiffDialog
        open
        onClose={() => {}}
        path="groups/opencode.yaml"
        baseText="title: A"
        currentText="title: A"
        loading={false}
        error={false}
        onRetry={() => {}}
      />,
    )
    expect(screen.getByText('Различий нет: тексты совпадают.')).toBeInTheDocument()
  })

  it('чтение текущего файла: загрузка, ошибка с повтором', async () => {
    const user = userEvent.setup()
    const onRetry = vi.fn()
    const { rerender } = render(
      <DiffDialog
        open
        onClose={() => {}}
        path="groups/opencode.yaml"
        baseText="title: A"
        currentText={null}
        loading
        error={false}
        onRetry={onRetry}
      />,
    )
    expect(screen.getByText('Читаю текущий файл…')).toBeInTheDocument()

    rerender(
      <DiffDialog
        open
        onClose={() => {}}
        path="groups/opencode.yaml"
        baseText="title: A"
        currentText={null}
        loading={false}
        error
        onRetry={onRetry}
      />,
    )
    expect(
      screen.getByText('Текущий файл не прочитан'),
    ).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Повторить' }))
    expect(onRetry).toHaveBeenCalledTimes(1)
  })

  it('версия формы не сохранилась — различия недоступны', () => {
    render(
      <DiffDialog
        open
        onClose={() => {}}
        path="groups/opencode.yaml"
        baseText={null}
        currentText="title: A"
        loading={false}
        error={false}
        onRetry={() => {}}
      />,
    )
    expect(
      screen.getByText(/Различия недоступны/),
    ).toBeInTheDocument()
  })
})
