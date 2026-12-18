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

  it('api.unknown переводится на экранах без api.unknown в своём словаре', () => {
    // До правки: skills/volumes/sandboxes не знали api.unknown, а common не
    // содержал его — вместо текста печаталось слово unknownCode
    render(
      <ApiErrorCard
        title="Ошибка"
        error={{
          code: 'api.unknown',
          params: {},
          technical: '',
          details: [],
          hints: [],
          output: '',
        }}
        namespaces={['skills']}
      />,
    )

    expect(
      screen.getByText('Неизвестная ошибка — подробности в журнале операций'),
    ).toBeInTheDocument()
    expect(screen.queryByText(/unknownCode/)).not.toBeInTheDocument()
  })

  it('код операции ядра (sbx.command_failed) переводится на экране навыков', () => {
    render(
      <ApiErrorCard
        title="Ошибка"
        error={{
          code: 'sbx.command_failed',
          params: { exitCode: 1 },
          technical: '',
          details: [],
          hints: [],
          output: '',
        }}
        namespaces={['skills']}
      />,
    )

    expect(
      screen.getByText('sbx завершился с ошибкой (код 1)'),
    ).toBeInTheDocument()
    expect(screen.queryByText(/unknownCode/)).not.toBeInTheDocument()
  })

  it('неизвестный код показывает запасной unknownCode из common, а не имя ключа', () => {
    render(
      <ApiErrorCard
        title="Ошибка"
        error={{
          code: 'volume.unknown_for_test',
          params: {},
          technical: '',
          details: [],
          hints: [],
          output: '',
        }}
        namespaces={['volumes']}
      />,
    )

    expect(
      screen.getByText('Ошибка volume.unknown_for_test'),
    ).toBeInTheDocument()
    expect(screen.queryByText('unknownCode')).not.toBeInTheDocument()
  })
})
