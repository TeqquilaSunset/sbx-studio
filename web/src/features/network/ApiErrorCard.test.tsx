// Карточка ошибки API: подсказки кодов ядра ищутся и в запасном словаре
// common (cli.*.action), а не только в пространстве имён экрана.

import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import '@/app/i18n'
import ruCommon from '@/locales/ru/common.json'

import { ApiErrorCard } from './ApiErrorCard'

describe('ApiErrorCard', () => {
  it('подсказка из common (cli.*.action) переводится, а не показывается заглушкой', () => {
    render(
      <ApiErrorCard
        title="Ошибка"
        error={{
          code: 'sbx.command_failed',
          params: { exitCode: 1 },
          technical: '',
          details: [
            {
              code: 'cli.sandbox_not_found.cause',
              params: { name: 'demo' },
            },
          ],
          hints: ['cli.sandbox_not_found.action'],
          output: '',
        }}
        namespaces={['network']}
      />,
    )

    expect(
      screen.getByText(ruCommon['cli.sandbox_not_found.action']),
    ).toBeInTheDocument()
    expect(
      screen.queryByText(/Подсказка: cli\.sandbox_not_found\.action/),
    ).not.toBeInTheDocument()
  })
})
