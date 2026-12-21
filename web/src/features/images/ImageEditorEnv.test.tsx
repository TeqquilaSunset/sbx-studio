// Редактор переменных в редакторе образа (FR-ENV-01/02, T-3.11.8): вкладка
// «Переменные» — единственное место правки поля env; сохранение — кнопка
// редактора, ошибки строк не дают сохранить.

import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, describe, expect, it } from 'vitest'

import '@/app/i18n'
import '@/app/i18n-namespaces'
import { i18n } from '@/app/i18n'
import { api } from '@/shared/api'
import { resetMockLibrary } from '@/shared/api/mock/world'

import { ImageEditor } from './ImageEditor'

function renderEditor() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  return render(
    <QueryClientProvider client={client}>
      <ImageEditor id="dotnet10" onBack={() => {}} />
    </QueryClientProvider>,
  )
}

async function openEnvTab() {
  const user = userEvent.setup()
  renderEditor()
  await screen.findByLabelText('Название')
  await user.click(screen.getByRole('tab', { name: 'Переменные' }))
  return user
}

beforeEach(() => {
  resetMockLibrary()
})

describe('ImageEditor: вкладка «Переменные» (T-3.11.8)', () => {
  it('вставка KEY=VALUE и сохранение образа вместе с переменными', async () => {
    const user = await openEnvTab()
    expect(screen.getByLabelText('Имя переменной, строка 1')).toHaveValue(
      'DOTNET_CLI_TELEMETRY_OPTOUT',
    )

    await user.type(
      screen.getByLabelText('Вставка строк KEY=VALUE'),
      'E2E_FLAG=one=two',
    )
    await user.click(screen.getByRole('button', { name: 'Добавить строки' }))
    expect(screen.getByLabelText('Значение переменной, строка 2')).toHaveValue(
      'one=two',
    )

    const save = screen.getByRole('button', { name: 'Сохранить' })
    expect(save).toBeEnabled()
    await user.click(save)
    await waitFor(async () => {
      const saved = await api.readImage('dotnet10')
      const env = (saved.document as { env: Record<string, string> }).env
      expect(env.E2E_FLAG).toBe('one=two')
      expect(env.DOTNET_CLI_TELEMETRY_OPTOUT).toBe('1')
    })
  })

  it('дубликат в таблице блокирует сохранение всей формы и помечает вкладку', async () => {
    const user = await openEnvTab()
    await user.click(
      screen.getByRole('button', { name: 'Добавить переменную' }),
    )
    await user.type(
      screen.getByLabelText('Имя переменной, строка 2'),
      'dotnet_cli_telemetry_optout',
    )
    expect(screen.getByRole('button', { name: 'Сохранить' })).toBeDisabled()
    // Вкладка помечена ошибкой — значок со словом для диктора в имени
    const tab = screen.getByRole('tab', { name: /Переменные/ })
    expect(tab.querySelector('svg')).not.toBeNull()
    expect(
      within(tab).getByText(i18n.t('states.error', { ns: 'common' })),
    ).toBeInTheDocument()

    await user.click(
      screen.getByRole('button', {
        name: 'Удалить переменную dotnet_cli_telemetry_optout',
      }),
    )
    expect(screen.getByRole('button', { name: 'Сохранить' })).toBeEnabled()
  })
})
