// Карточка ошибки операции (T-2.1.13, FR-GEN-03): код выхода, вывод
// команды, причина и действие из справочника; ссылка на журнал показывается
// и при наличии подсказки (T-3.13.106).

import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'

import '@/app/i18n'
import type { ErrorBody } from '@/shared/api/contracts'

import { ErrorCard } from './states'

const base: ErrorBody = {
  code: 'sbx.command_failed',
  params: { args: ['inspect', 'demo'], exitCode: 2 },
  technical: 'inspect: sbx exited with code 2',
  details: [],
  hints: [],
  output: '',
}

describe('ErrorCard операции (T-2.1.13)', () => {
  it('показывает код выхода, вывод команды, причину и действие', () => {
    render(
      <ErrorCard
        error={{
          ...base,
          output: "error: sandbox 'demo' not found\n",
          details: [
            { code: 'cli.sandbox_not_found.cause', params: { name: 'demo' } },
          ],
          hints: ['cli.sandbox_not_found.action'],
        }}
        logLink={{ href: '#operation-log' }}
      />,
    )

    expect(screen.getByText('Код выхода: 2')).toBeInTheDocument()
    expect(screen.getByText('Вывод команды')).toBeInTheDocument()
    const output = screen.getByText(/error: sandbox 'demo' not found/)
    expect(output.tagName).toBe('PRE')
    expect(output).toHaveClass('font-mono')
    expect(screen.getByText(/Песочница «demo» не найдена/)).toBeInTheDocument()
    expect(
      screen.getByText(/Откройте раздел «Песочницы», нажмите «Обновить»/),
    ).toBeInTheDocument()
    // Ссылка на журнал видна и при наличии подсказки
    expect(
      screen.getByRole('link', { name: 'Открыть журнал операции' }),
    ).toHaveAttribute('href', '#operation-log')
  })

  it('у нераспознанной ошибки — действие «Открыть журнал операции» по logLink', async () => {
    const user = userEvent.setup()
    const onClick = vi.fn()
    render(
      <ErrorCard
        error={{
          ...base,
          params: { exitCode: 1 },
          output: 'error: unexpected failure\n',
        }}
        logLink={{ href: '#operation-log', onClick }}
      />,
    )

    expect(screen.getByText('Ошибка')).toBeInTheDocument()
    expect(screen.getByText('Код выхода: 1')).toBeInTheDocument()
    const link = screen.getByRole('link', {
      name: 'Открыть журнал операции',
    })
    expect(link).toHaveAttribute('href', '#operation-log')
    await user.click(link)
    expect(onClick).toHaveBeenCalledOnce()
  })

  it('ссылка-кнопка тоже работает; без вывода и кода выхода строк нет', async () => {
    const user = userEvent.setup()
    const onClick = vi.fn()
    render(
      <ErrorCard
        error={{ ...base, params: {}, technical: '' }}
        logLink={{ onClick }}
      />,
    )

    expect(screen.queryByText('Вывод команды')).not.toBeInTheDocument()
    expect(screen.queryByText(/Код выхода/)).not.toBeInTheDocument()
    await user.click(
      screen.getByRole('button', { name: 'Открыть журнал операции' }),
    )
    expect(onClick).toHaveBeenCalledOnce()
  })

  it('у известной причины ссылка на журнал показывается вместе с подсказкой', () => {
    render(
      <ErrorCard
        error={{
          ...base,
          details: [{ code: 'cli.sbx_timeout.cause' }],
          hints: ['cli.sbx_timeout.action'],
        }}
        logLink={{ href: '#operation-log' }}
      />,
    )

    expect(
      screen.getByRole('link', { name: 'Открыть журнал операции' }),
    ).toHaveAttribute('href', '#operation-log')
  })
})
