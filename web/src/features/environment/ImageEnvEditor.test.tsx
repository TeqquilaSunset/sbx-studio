// Тесты редактора переменных образа: вставка строк KEY=VALUE с равенством
// в значении, предупреждения, дубликаты блокируют сохранение и подсвечивают
// строку, сохранение уходит тем же вызовом saveImage и обновляет образ.

import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import '@/app/i18n'
import '@/app/i18n-namespaces'
import { api } from '@/shared/api'
import { resetMockLibrary } from '@/shared/api/mock/world'

import { ImageEnvEditor } from './ImageEnvEditor'

function renderEditor(imageId = 'dotnet10') {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  return render(
    <QueryClientProvider client={client}>
      <ImageEnvEditor imageId={imageId} />
    </QueryClientProvider>,
  )
}

beforeEach(() => {
  resetMockLibrary()
})

afterEach(() => {
  Object.defineProperty(navigator, 'clipboard', {
    value: undefined,
    configurable: true,
  })
})

describe('ImageEnvEditor', () => {
  it('вставляет строки KEY=VALUE, показывает предупреждения и сохраняет образ', async () => {
    const user = userEvent.setup()
    renderEditor()

    expect(
      await screen.findByLabelText('Имя переменной, строка 1'),
    ).toHaveValue('DOTNET_CLI_TELEMETRY_OPTOUT')

    const paste = screen.getByLabelText('Вставка строк KEY=VALUE')
    await user.type(
      paste,
      'E2E_FLAG=one=two{enter}EMPTY={enter}PATH=/out/bin:$PATH{enter}# comment{enter}NOEQ',
    )
    await user.click(screen.getByRole('button', { name: 'Добавить строки' }))

    expect(screen.getByLabelText('Имя переменной, строка 2')).toHaveValue(
      'E2E_FLAG',
    )
    expect(screen.getByLabelText('Значение переменной, строка 2')).toHaveValue(
      'one=two',
    )
    expect(screen.getByLabelText('Имя переменной, строка 3')).toHaveValue(
      'EMPTY',
    )
    expect(screen.getByLabelText('Имя переменной, строка 4')).toHaveValue(
      'PATH',
    )
    expect(screen.queryByDisplayValue('NOEQ')).not.toBeInTheDocument()

    expect(
      screen.getByText(/У переменной «EMPTY» пустое значение/),
    ).toBeInTheDocument()
    expect(screen.getByText(/«PATH» собирается слоями/)).toBeInTheDocument()

    const save = screen.getByRole('button', { name: 'Сохранить переменные' })
    expect(save).toBeEnabled()
    await user.click(save)

    expect(
      await screen.findByText(
        'Переменные образа сохранены. Изменения применятся после пересборки образа.',
      ),
    ).toBeInTheDocument()

    await waitFor(async () => {
      const saved = await api.readImage('dotnet10')
      const env = (saved.document as { env: Record<string, string> }).env
      expect(env.E2E_FLAG).toBe('one=two')
      expect(env.EMPTY).toBe('')
      expect(env.PATH).toBe('/out/bin:$PATH')
      expect(env.NOEQ).toBeUndefined()
    })
  })

  it('дубликат имени без учёта регистра блокирует сохранение и подсвечивает строку', async () => {
    const user = userEvent.setup()
    renderEditor()
    await screen.findByLabelText('Имя переменной, строка 1')

    await user.click(
      screen.getByRole('button', { name: 'Добавить переменную' }),
    )
    await user.type(
      screen.getByLabelText('Имя переменной, строка 2'),
      'dotnet_cli_telemetry_optout',
    )
    await user.type(screen.getByLabelText('Значение переменной, строка 2'), '2')

    expect(
      (
        await screen.findAllByText(
          /Переменная «dotnet_cli_telemetry_optout» повторяет «DOTNET_CLI_TELEMETRY_OPTOUT»/,
        )
      ).length,
    ).toBeGreaterThan(0)
    expect(
      screen.getByRole('button', { name: 'Сохранить переменные' }),
    ).toBeDisabled()
    const badRow = document.querySelector('[data-env-row="1"]')
    expect(badRow).toHaveAttribute('data-row-error')

    await user.click(
      screen.getByRole('button', {
        name: 'Удалить переменную dotnet_cli_telemetry_optout',
      }),
    )
    expect(
      screen.getByRole('button', { name: 'Сохранить переменные' }),
    ).toBeEnabled()
  })

  it('перестановка строк меняет порядок и кнопка буфера добавляет строки', async () => {
    const user = userEvent.setup()
    Object.defineProperty(navigator, 'clipboard', {
      value: { readText: () => Promise.resolve('CLIP_VAR=a=b') },
      configurable: true,
    })
    renderEditor()
    await screen.findByLabelText('Имя переменной, строка 1')

    await user.click(
      screen.getByRole('button', { name: 'Добавить переменную' }),
    )
    await user.type(screen.getByLabelText('Имя переменной, строка 2'), 'A')
    await user.type(screen.getByLabelText('Значение переменной, строка 2'), '1')
    await user.click(
      screen.getByRole('button', { name: 'Поднять переменную A' }),
    )
    expect(screen.getByLabelText('Имя переменной, строка 1')).toHaveValue('A')
    expect(screen.getByLabelText('Имя переменной, строка 2')).toHaveValue(
      'DOTNET_CLI_TELEMETRY_OPTOUT',
    )

    await user.click(screen.getByRole('button', { name: 'Вставить из буфера' }))
    expect(screen.getByLabelText('Имя переменной, строка 3')).toHaveValue(
      'CLIP_VAR',
    )
    expect(screen.getByLabelText('Значение переменной, строка 3')).toHaveValue(
      'a=b',
    )
  })
})
