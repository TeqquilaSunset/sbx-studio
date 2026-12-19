// Тесты таблицы настроек sbx (FR-SET-01): формат значения по типу (bool —
// да/нет, числа — Intl, маска как есть, json с разворотом), подписи типа и
// источника, отметка о перезапуске, заблокированная настройка без правки,
// «Сбросить» только у переопределённых, фильтры по тексту и по карточке.

import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import '@/app/i18n'
import { i18n } from '@/app/i18n'
import type {
  SbxSetting,
  SbxSettingsTable,
} from '@/shared/api/domains/sbx-settings'

import { SbxSettingsTableView } from './SbxSettingsTableView'

function setting(overrides: Partial<SbxSetting> = {}): SbxSetting {
  return {
    key: 'example.key',
    value: 'value',
    defaultValue: null,
    source: 'default',
    type: 'string',
    description: 'Example setting',
    requiresRestart: false,
    envVar: null,
    masked: false,
    locked: false,
    overridden: false,
    cards: [],
    ...overrides,
  }
}

function table(entries: SbxSetting[]): SbxSettingsTable {
  return {
    checkedAt: '2026-12-19T10:00:00.000Z',
    cards: [
      { id: 'telemetry', keys: ['telemetry.disabled'] },
      { id: 'proxy', keys: ['proxy'] },
    ],
    entries,
  }
}

function renderTable(
  entries: SbxSetting[],
  props: Partial<Parameters<typeof SbxSettingsTableView>[0]> = {},
) {
  const onEdit = vi.fn()
  const onReset = vi.fn()
  render(
    <SbxSettingsTableView
      table={table(entries)}
      cardTitle={(id) => (id === 'telemetry' ? 'Телеметрия' : 'Прокси')}
      onEdit={onEdit}
      onReset={onReset}
      {...props}
    />,
  )
  return { onEdit, onReset }
}

function row(key: string) {
  const rowElement = screen
    .getAllByRole('row')
    .find((item) => within(item).queryByText(key) !== null)
  if (rowElement === undefined) throw new Error(`row not found: ${key}`)
  return rowElement
}

afterEach(async () => {
  await i18n.changeLanguage('ru')
  vi.restoreAllMocks()
})

describe('SbxSettingsTableView — строки таблицы', () => {
  it('значение по типу: bool — да/нет, числа — Intl, строка с маской как есть', async () => {
    await i18n.changeLanguage('ru')
    renderTable([
      setting({ key: 'a.bool', type: 'bool', value: true }),
      setting({ key: 'b.int', type: 'int', value: 4321 }),
      setting({ key: 'c.float', type: 'float', value: 1.5 }),
      setting({
        key: 'proxy',
        type: 'string',
        value: 'http://u:••••••@h:3128',
      }),
    ])

    expect(within(row('a.bool')).getByText('да')).toBeInTheDocument()
    // Числа через Intl: в ru-локали разряды разделены неразрывным пробелом
    expect(within(row('b.int')).getByText(/4\s321/)).toBeInTheDocument()
    expect(within(row('c.float')).getByText('1,5')).toBeInTheDocument()
    expect(
      within(row('proxy')).getByText('http://u:••••••@h:3128'),
    ).toBeInTheDocument()
  })

  it('json: компактная запись с разворотом, тип и источник — подписи словаря', async () => {
    const user = userEvent.setup()
    await i18n.changeLanguage('ru')
    renderTable([
      setting({
        key: 'kit.sources',
        type: 'json',
        value: { local: true },
        source: 'override',
      }),
    ])

    const jsonRow = row('kit.sources')
    expect(within(jsonRow).getByText('{"local":true}')).toBeInTheDocument()
    expect(within(jsonRow).getByText('JSON')).toBeInTheDocument()
    expect(within(jsonRow).getByText('переопределена')).toBeInTheDocument()

    await user.click(within(jsonRow).getByText('{"local":true}'))
    expect(within(jsonRow).getByText(/"local": true/)).toBeInTheDocument()
  })

  it('требующая перезапуска строка помечена', () => {
    renderTable([setting({ key: 'daemon.metrics', requiresRestart: true })])
    expect(
      within(row('daemon.metrics')).getByText('требуется перезапуск'),
    ).toBeInTheDocument()
  })

  it('заблокированная настройка: «Изменить» выключено с пояснением, «Сбросить» нет', async () => {
    renderTable([
      setting({
        key: 'sandbox.image',
        source: 'env',
        envVar: 'SBX_SANDBOX_IMAGE',
        locked: true,
      }),
    ])

    const lockedRow = row('sandbox.image')
    const edit = within(lockedRow).getByRole('button', { name: 'Изменить' })
    expect(edit).toBeDisabled()
    expect(edit).toHaveAccessibleDescription(
      /переменная окружения SBX_SANDBOX_IMAGE/,
    )
    expect(
      within(lockedRow).queryByRole('button', { name: 'Сбросить' }),
    ).toBeNull()
  })

  it('«Сбросить» только у переопределённых; действия вызывают обработчики', async () => {
    const user = userEvent.setup()
    const { onEdit, onReset } = renderTable([
      setting({ key: 'overridden.one', source: 'override', overridden: true }),
      setting({ key: 'default.one' }),
    ])

    const overriddenRow = row('overridden.one')
    await user.click(
      within(overriddenRow).getByRole('button', { name: 'Изменить' }),
    )
    expect(onEdit).toHaveBeenCalledWith(
      expect.objectContaining({ key: 'overridden.one' }),
    )
    await user.click(
      within(overriddenRow).getByRole('button', { name: 'Сбросить' }),
    )
    expect(onReset).toHaveBeenCalledWith(
      expect.objectContaining({ key: 'overridden.one' }),
    )
    expect(
      within(row('default.one')).queryByRole('button', { name: 'Сбросить' }),
    ).toBeNull()
  })
})

describe('SbxSettingsTableView — фильтры', () => {
  const entries = [
    setting({ key: 'telemetry.disabled', description: 'Disable telemetry' }),
    setting({ key: 'proxy', description: 'HTTP(S) proxy', cards: ['proxy'] }),
    setting({ key: 'kit.sources', type: 'json', description: 'Kit sources' }),
  ]

  it('фильтр по тексту ищет по ключу и описанию', async () => {
    const user = userEvent.setup()
    renderTable(entries)
    const field = screen.getByPlaceholderText('Ключ или часть описания')

    await user.type(field, 'telemetry')
    expect(screen.getAllByRole('row')).toHaveLength(2) // шапка + строка
    await user.clear(field)
    await user.type(field, 'прокси не найдётся, а вот proxy — да')
    await user.clear(field)
    await user.type(field, 'HTTP(S) proxy')
    expect(screen.getAllByRole('row')).toHaveLength(2)
  })

  it('фильтр по карточке оставляет только её настройки', async () => {
    const user = userEvent.setup()
    renderTable(entries)

    await user.selectOptions(screen.getByLabelText('Карточка'), 'proxy')
    const body = screen.getAllByRole('row')
    expect(body).toHaveLength(2)
    expect(within(body[1]!).getByText('proxy')).toBeInTheDocument()
  })

  it('пустой результат фильтра — пояснение вместо таблицы строк', async () => {
    const user = userEvent.setup()
    renderTable(entries)
    await user.type(
      screen.getByPlaceholderText('Ключ или часть описания'),
      'нет-такого',
    )
    expect(screen.getByText('По фильтру ничего не найдено')).toBeInTheDocument()
  })
})
