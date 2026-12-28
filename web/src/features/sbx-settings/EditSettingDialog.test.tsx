// Тесты диалога изменения настройки sbx (FR-SET-02, FR-SET-05): поле по
// типу с проверкой (переключатель, целое, число, строка, JSON), маска и
// учётные данные во вводе, предупреждение об открытом хранении адреса
// прокси и карточка ошибки подачи в диалоге.

import { fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import '@/app/i18n'
import { i18n } from '@/app/i18n'
import type { ErrorBody } from '@/shared/api/contracts'
import type { SbxSetting } from '@/shared/api/domains/sbx-settings'

import { EditSettingDialog } from './EditSettingDialog'

function setting(overrides: Partial<SbxSetting> = {}): SbxSetting {
  return {
    key: 'telemetry.disabled',
    value: false,
    defaultValue: false,
    source: 'default',
    type: 'bool',
    description: 'Disable telemetry',
    requiresRestart: false,
    envVar: null,
    masked: false,
    locked: false,
    overridden: false,
    cards: [],
    ...overrides,
  }
}

const TYPE_ERROR: ErrorBody = {
  code: 'sbx_setting.type_mismatch',
  params: { key: 'proxy', expected: 'string', got: 'bool' },
  technical: '',
  details: [],
  hints: [],
  output: '',
}

function renderDialog(
  target: SbxSetting,
  props: Partial<Parameters<typeof EditSettingDialog>[0]> = {},
) {
  const onSave = vi.fn()
  const onClose = vi.fn()
  render(
    <EditSettingDialog
      setting={target}
      submitError={null}
      onSave={onSave}
      onClose={onClose}
      {...props}
    />,
  )
  return { onSave, onClose }
}

afterEach(async () => {
  await i18n.changeLanguage('ru')
  vi.restoreAllMocks()
})

describe('EditSettingDialog — поле по типу', () => {
  it('bool: переключатель, сохранение передаёт новое логическое значение', async () => {
    const user = userEvent.setup()
    const { onSave } = renderDialog(setting({ type: 'bool', value: false }))

    const save = screen.getByRole('button', { name: 'Сохранить' })
    await user.click(save)
    expect(onSave).toHaveBeenCalledWith(false)

    await user.click(screen.getByRole('switch'))
    await user.click(save)
    expect(onSave).toHaveBeenLastCalledWith(true)
  })

  it('int: только целое число, ошибка у поля и неактивная кнопка', async () => {
    const user = userEvent.setup()
    const { onSave } = renderDialog(
      setting({ key: 'builder.parallel_jobs', type: 'int', value: 4 }),
    )
    const field = screen.getByLabelText('Значение')

    await user.clear(field)
    await user.type(field, '1.5')
    expect(screen.getByRole('button', { name: 'Сохранить' })).toBeDisabled()
    expect(screen.getByText('Введите целое число')).toBeInTheDocument()

    await user.clear(field)
    await user.type(field, '8')
    await user.click(screen.getByRole('button', { name: 'Сохранить' }))
    expect(onSave).toHaveBeenCalledWith(8)
  })

  it('float: дробное число принимается', async () => {
    const user = userEvent.setup()
    const { onSave } = renderDialog(
      setting({ key: 'agent.retry_backoff', type: 'float', value: 1.5 }),
    )
    const field = screen.getByLabelText('Значение')

    await user.clear(field)
    await user.type(field, '2.5')
    await user.click(screen.getByRole('button', { name: 'Сохранить' }))
    expect(onSave).toHaveBeenCalledWith(2.5)
  })

  it('json: битый синтаксис — ошибка, корректный — разобранное значение', async () => {
    const user = userEvent.setup()
    const { onSave } = renderDialog(
      setting({
        key: 'kit.sources',
        type: 'json',
        value: { official: 'https://kits.sbx.dev' },
      }),
    )
    const editor = screen.getByLabelText('Значение')

    await user.clear(editor)
    await user.type(editor, 'not json at all')
    expect(screen.getByRole('button', { name: 'Сохранить' })).toBeDisabled()
    expect(screen.getByText(/JSON не разобрать/)).toBeInTheDocument()

    // Фигурные скобки user-event понимает как клавиши: значение ставим напрямую
    fireEvent.change(editor, { target: { value: '{"local": true}' } })
    await user.click(screen.getByRole('button', { name: 'Сохранить' }))
    expect(onSave).toHaveBeenCalledWith({ local: true })
  })

  it('string: значение с учётными данными — предупреждение о маске в таблице', async () => {
    const user = userEvent.setup()
    const { onSave } = renderDialog(
      setting({ key: 'proxy', type: 'string', value: '', cards: ['proxy'] }),
    )
    const field = screen.getByLabelText('Значение')

    expect(
      screen.getByText(
        /sbx хранит значение этой настройки на диске в открытом виде/,
      ),
    ).toBeInTheDocument()

    await user.type(field, 'http://user:secret@host:3128')
    expect(
      screen.getByText(/в таблице значение будет показано маской/),
    ).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Сохранить' }))
    expect(onSave).toHaveBeenCalledWith('http://user:secret@host:3128')
  })

  it('исключения прокси — предупреждение об открытом хранении с своим текстом', () => {
    renderDialog(
      setting({
        key: 'no_proxy',
        type: 'json',
        value: ['internal.example.com'],
        cards: ['proxy_exclusions'],
      }),
    )
    expect(
      screen.getByText(
        'sbx хранит исключения прокси на диске в открытом виде.',
      ),
    ).toBeInTheDocument()
  })

  it('обычное поле с учётными данными — предупреждение об открытом хранении', async () => {
    const user = userEvent.setup()
    renderDialog(
      setting({
        key: 'platform.images.registryMirror',
        type: 'string',
        value: '',
      }),
    )
    const field = screen.getByLabelText('Значение')
    expect(
      screen.queryByText(
        /sbx хранит значение этой настройки на диске в открытом виде/,
      ),
    ).toBeNull()

    await user.type(field, 'http://user:secret@mirror.local')
    expect(
      screen.getByText(
        /sbx хранит значение этой настройки на диске в открытом виде/,
      ),
    ).toBeInTheDocument()
  })

  it('маска во вводе — ошибка у поля и «Сохранить» неактивна', async () => {
    renderDialog(
      setting({ key: 'proxy', type: 'string', value: 'http://u:••••••@h:1' }),
    )

    expect(
      screen.getByText(/маска «••••••» в значении не допускается/),
    ).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Сохранить' })).toBeDisabled()
  })

  it('ошибка подачи (400) показывается карточкой с переведённым кодом', () => {
    renderDialog(setting({ key: 'proxy' }), { submitError: TYPE_ERROR })

    expect(screen.getByRole('alert')).toHaveTextContent(
      'Значение настройки «proxy» должно быть типа string, а получено bool',
    )
  })

  it('ошибка проверки значения sbx_setting.verify_mismatch переведена', () => {
    const verifyError: ErrorBody = {
      code: 'sbx_setting.verify_mismatch',
      params: {
        key: 'proxy',
        expected: 'http://a:3128',
        actual: 'http://b:3128',
      },
      technical: '',
      details: [],
      hints: [],
      output: '',
    }
    renderDialog(setting({ key: 'proxy', type: 'string', value: '' }), {
      submitError: verifyError,
    })

    expect(screen.getByRole('alert')).toHaveTextContent(
      'Настройка proxy прочиталась с другим значением: ожидалось http://a:3128, получено http://b:3128.',
    )
  })

  it('закрытие вызывает onClose', async () => {
    const user = userEvent.setup()
    const { onClose } = renderDialog(setting())
    await user.click(screen.getByRole('button', { name: 'Отменить' }))
    expect(onClose).toHaveBeenCalled()
  })
})
