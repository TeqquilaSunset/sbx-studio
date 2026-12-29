// Тесты таблицы остальных настроек sbx (FR-SET-01, T-3.12.31): формат
// значения по типу (bool — да/нет, числа — Intl, маска как есть, простой
// массив — перечислением, объект — с разворотом), описание на русском и из
// API — в колонке настройки под ключом, колонки без «Тип» с закреплённой
// колонкой действий, ключи карточек не повторяются, поиск по ключу и
// описанию, отметка о перезапуске, заблокированная настройка без правки,
// «Сбросить» только у переопределённых.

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
        key: 'proxy.daemon',
        type: 'string',
        value: 'http://u:••••••@h:3128',
      }),
    ])

    expect(within(row('a.bool')).getByText('да')).toBeInTheDocument()
    // Числа через Intl: в ru-локали разряды разделены неразрывным пробелом
    expect(within(row('b.int')).getByText(/4\s321/)).toBeInTheDocument()
    expect(within(row('c.float')).getByText('1,5')).toBeInTheDocument()
    expect(
      within(row('proxy.daemon')).getByText('http://u:••••••@h:3128'),
    ).toBeInTheDocument()
  })

  it('json: простой массив — перечислением через запятую, да/нет и числа по языку', () => {
    renderTable([
      setting({
        key: 'no_proxy',
        type: 'json',
        value: ['corp.local', 'internal.example.com'],
      }),
      setting({ key: 'flags.set', type: 'json', value: [true, false] }),
      setting({ key: 'limits.mix', type: 'json', value: [1.5, 2] }),
    ])

    const hostsRow = row('no_proxy')
    expect(
      within(hostsRow).getByText('corp.local, internal.example.com'),
    ).toBeInTheDocument()
    expect(within(hostsRow).queryByText(/\[/)).toBeNull()
    expect(within(row('flags.set')).getByText('да, нет')).toBeInTheDocument()
    expect(within(row('limits.mix')).getByText('1,5, 2')).toBeInTheDocument()
  })

  it('json: объект — компактная запись с разворотом, источник — подпись словаря', async () => {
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
    expect(within(jsonRow).getByText('переопределена')).toBeInTheDocument()

    await user.click(within(jsonRow).getByText('{"local":true}'))
    expect(within(jsonRow).getByText(/"local": true/)).toBeInTheDocument()
  })

  it('json: вложенный массив раскрывается, а не перечисляется', async () => {
    const user = userEvent.setup()
    renderTable([
      setting({ key: 'nested.list', type: 'json', value: [['a'], ['b']] }),
    ])

    const nestedRow = row('nested.list')
    expect(within(nestedRow).getByText('[["a"],["b"]]')).toBeInTheDocument()
    await user.click(within(nestedRow).getByText('[["a"],["b"]]'))
    expect(
      within(nestedRow).getByText(/"a"/, { selector: 'pre' }),
    ).toBeInTheDocument()
  })

  it('json: длинная компактная запись — началом строки, целиком — в подсказке', async () => {
    const user = userEvent.setup()
    const value = [
      { identityRegexp: '^.*@docker', identityReplacement: 'docker' },
    ]
    const compact = JSON.stringify(value)
    renderTable([setting({ key: 'kit.trustedSigners', type: 'json', value })])

    const summary = within(row('kit.trustedSigners')).getByText(/…$/)
    expect(summary.tagName).toBe('SUMMARY')
    expect(summary.textContent).toBe(`${compact.slice(0, 24)}…`)
    expect(summary).toHaveAttribute('title', compact)

    await user.click(summary)
    expect(
      within(row('kit.trustedSigners')).getByText(/"identityRegexp": "\^/, {
        selector: 'pre',
      }),
    ).toBeInTheDocument()
  })

  it('описание на русском: известный ключ из словаря, неизвестный — из API', () => {
    renderTable([
      setting({
        key: 'proxy.daemon',
        description: 'Upstream proxy for daemon',
      }),
      setting({ key: 'future.key', description: 'English fallback' }),
      setting({ key: 'bare.key', description: '' }),
    ])

    const knownRow = row('proxy.daemon')
    const knownDescription = within(knownRow).getByText(
      /Вышестоящий прокси для демона/,
    )
    expect(knownDescription).toBeInTheDocument()
    // Описание настройки — обычным текстом, не мелким серым
    expect(knownDescription).toHaveClass('text-md')
    expect(knownDescription).not.toHaveClass('text-fg-muted')
    expect(within(knownRow).queryByText('Upstream proxy for daemon')).toBeNull()
    expect(
      within(row('future.key')).getByText('English fallback'),
    ).toBeInTheDocument()
    // Описание — в колонке настройки, под ключом; без описания — только ключ
    const knownCells = within(knownRow).getAllByRole('cell')
    expect(knownCells).toHaveLength(5)
    expect(knownCells[0]).toHaveTextContent('proxy.daemon')
    expect(knownCells[0]).toHaveTextContent(/Вышестоящий прокси для демона/)
    const bareCells = within(row('bare.key')).getAllByRole('cell')
    expect(bareCells).toHaveLength(5)
    expect(bareCells[0]).toHaveTextContent(/^bare\.key$/)
  })

  it('колонки: без «Тип» и отдельного «Описания», действия закреплены справа', () => {
    renderTable([setting({ key: 'a.bool', type: 'bool', value: true })])

    expect(screen.queryByRole('columnheader', { name: 'Тип' })).toBeNull()
    expect(
      screen.getAllByRole('columnheader').map((header) => header.textContent),
    ).toEqual(['Настройка', 'Значение', 'Источник', 'Перезапуск', 'Действия'])
    const actionsHeader = screen.getByRole('columnheader', {
      name: 'Действия',
    })
    expect(actionsHeader).toHaveClass('sticky', 'right-0', 'z-10', 'bg-surface')

    const dataRow = row('a.bool')
    expect(dataRow).toHaveClass('group')
    const cells = within(dataRow).getAllByRole('cell')
    expect(cells.at(-1)).toHaveClass(
      'sticky',
      'right-0',
      'z-10',
      'bg-surface',
      'group-hover:bg-surface-2',
    )
  })

  it('ключи карточек частых настроек в таблице не показываются', () => {
    renderTable([
      setting({ key: 'telemetry.disabled', cards: ['telemetry'] }),
      setting({ key: 'proxy', cards: ['proxy'] }),
      setting({ key: 'builder.parallel_jobs' }),
    ])

    expect(screen.queryByText('telemetry.disabled')).toBeNull()
    expect(screen.queryByText('proxy')).toBeNull()
    expect(
      within(row('builder.parallel_jobs')).getByRole('button', {
        name: 'Изменить',
      }),
    ).toBeInTheDocument()
  })

  it('требующая перезапуска строка помечена', () => {
    renderTable([setting({ key: 'daemon.metrics', requiresRestart: true })])
    expect(
      within(row('daemon.metrics')).getByText('требуется перезапуск'),
    ).toBeInTheDocument()
  })

  it('заблокированная настройка: «Изменить» выключено с пояснением, «Сбросить» нет', () => {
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
    expect(edit).toHaveAttribute(
      'aria-description',
      expect.stringContaining('переменная окружения SBX_SANDBOX_IMAGE'),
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

describe('SbxSettingsTableView — горячие клавиши сборщика китов', () => {
  it('строки kit.shortcuts.* свёрнуты в одну группу и раскрываются', async () => {
    const user = userEvent.setup()
    renderTable([
      setting({ key: 'daemon.metrics' }),
      setting({ key: 'kit.shortcuts.claude', type: 'string', value: '' }),
      setting({ key: 'kit.shortcuts.codex', type: 'string', value: '' }),
    ])

    // В основной таблице — только обычные строки
    const mainRow = row('daemon.metrics')
    expect(mainRow).toBeInTheDocument()
    expect(screen.queryByText('kit.shortcuts.claude')).not.toBeNull()
    const group = screen.getByTestId('sbx-shortcuts-group')
    expect(group.tagName).toBe('DETAILS')
    expect(group).not.toHaveAttribute('open')
    expect(
      within(group).getByText('Горячие клавиши сборщика китов'),
    ).toBeInTheDocument()
    expect(
      within(group).getByTestId('sbx-setting-row-kit.shortcuts.claude'),
    ).toBeInTheDocument()
    expect(
      within(group).getByTestId('sbx-setting-row-kit.shortcuts.codex'),
    ).toBeInTheDocument()
    // В основной таблице этих строк нет
    expect(
      within(mainRow.closest('table') as HTMLElement).queryByText(
        'kit.shortcuts.claude',
      ),
    ).toBeNull()

    await user.click(within(group).getByText('Горячие клавиши сборщика китов'))
    expect(group).toHaveAttribute('open')
  })
})

describe('SbxSettingsTableView — поиск', () => {
  const entries = [
    setting({
      key: 'telemetry.disabled',
      description: 'Disable telemetry',
      cards: ['telemetry'],
    }),
    setting({ key: 'proxy', description: 'HTTP(S) proxy', cards: ['proxy'] }),
    setting({
      key: 'builder.parallel_jobs',
      description: 'Parallel jobs for kit builder',
    }),
    setting({
      key: 'daemon.metrics',
      description: 'Expose daemon metrics endpoint',
    }),
  ]

  it('поиск по ключу находит настройку и не показывает ключи карточек', async () => {
    const user = userEvent.setup()
    renderTable(entries)
    const field = screen.getByRole('searchbox', {
      name: 'Поиск по ключу или описанию',
    })

    await user.type(field, 'parallel')
    expect(screen.getAllByRole('row')).toHaveLength(2) // шапка + строка
    expect(screen.getByText('builder.parallel_jobs')).toBeInTheDocument()

    await user.clear(field)
    await user.type(field, 'telemetry')
    expect(screen.getByText('Настройки не найдены')).toBeInTheDocument()
  })

  it('поиск по описанию: английское из API и русское из словаря', async () => {
    const user = userEvent.setup()
    renderTable(entries)
    const field = screen.getByRole('searchbox', {
      name: 'Поиск по ключу или описанию',
    })

    await user.type(field, 'HTTP(S) proxy')
    expect(screen.getByText('Настройки не найдены')).toBeInTheDocument()

    await user.clear(field)
    await user.type(field, 'kit builder')
    expect(screen.getAllByRole('row')).toHaveLength(2)
    expect(screen.getByText('builder.parallel_jobs')).toBeInTheDocument()

    await user.clear(field)
    await user.type(field, 'метрик демона')
    expect(screen.getAllByRole('row')).toHaveLength(2)
    expect(screen.getByText('daemon.metrics')).toBeInTheDocument()
  })

  it('пустой результат поиска — «Настройки не найдены»', async () => {
    const user = userEvent.setup()
    renderTable(entries)

    await user.type(
      screen.getByPlaceholderText('Поиск по ключу или описанию'),
      'нет-такого',
    )
    expect(screen.getByText('Настройки не найдены')).toBeInTheDocument()
  })

  it('все настройки в карточках — пустое состояние', () => {
    renderTable(entries.slice(0, 2))
    expect(screen.getByText('Настройки не найдены')).toBeInTheDocument()
  })
})
