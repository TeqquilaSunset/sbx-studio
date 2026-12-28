// Тексты сообщений ядра по коду (12.13): класс очереди в параметрах переводится
// по словарю, подсказка ядра — по коду. Без этого в карточках оставались
// сырые коды («render», «yaml.edit_source») — находка ревью экранов.

import { describe, expect, it } from 'vitest'

import { i18n } from '@/app/i18n'

import { hintText, messageText, queueLabel } from './message-text'

describe('messageText', () => {
  it('класс очереди в параметрах переводится, объект после двоеточия сохраняется', () => {
    expect(
      messageText(i18n, {
        code: 'op.step.queued',
        params: { queueClass: 'render', ahead: 1 },
      }),
    ).toBe('Ожидание очереди Рендер: впереди 1')
    expect(
      messageText(i18n, {
        code: 'op.step.queued',
        params: { queueClass: 'sandbox:demo', ahead: 2 },
      }),
    ).toBe('Ожидание очереди Песочница: demo: впереди 2')
  })

  it('подсказка ядра переводится по коду; неизвестная — заглушка с кодом', () => {
    expect(hintText(i18n, 'yaml.edit_source')).toBe(
      'Отредактируйте файл во внешнем редакторе: приложение сохранило бы его иначе, чем он записан',
    )
    expect(hintText(i18n, 'no.such_hint')).toBe('Подсказка ядра: no.such_hint')
  })

  it('launch.server_not_ready: адрес или песочница, подсказка с именем песочницы', () => {
    expect(
      messageText(i18n, {
        code: 'launch.server_not_ready',
        params: { sandbox: 'demo', address: 'http://127.0.0.1:4096' },
      }),
    ).toBe(
      'Сервер агента не ответил по адресу http://127.0.0.1:4096 за 60 секунд',
    )
    expect(
      messageText(i18n, {
        code: 'launch.server_not_ready',
        params: { sandbox: 'demo', address: null },
      }),
    ).toBe('Сервер агента в песочнице demo не ответил за 60 секунд')
    expect(
      hintText(i18n, 'launch.hint.service_status', { sandbox: 'demo' }),
    ).toBe(
      'Проверьте сервис агента командой: sbx exec demo -- opencode service status',
    )
  })

  it('причина и действие известной ошибки CLI переводятся из common (T-2.1.13)', () => {
    expect(
      messageText(i18n, {
        code: 'cli.sandbox_not_found.cause',
        params: { name: 'demo' },
      }),
    ).toBe(
      'Песочница «demo» не найдена: имя указано с опечаткой или песочницу уже удалили.',
    )
    expect(hintText(i18n, 'cli.sandbox_not_found.action')).toBe(
      'Откройте раздел «Песочницы», нажмите «Обновить» и сверьте имя с сообщением о причине; список песочниц выводит команда sbx ls.',
    )
  })
})

describe('queueLabel', () => {
  it('базовый класс — из словаря, объект — как есть; неизвестный класс — код', () => {
    expect(queueLabel(i18n, 'render')).toBe('Рендер')
    expect(queueLabel(i18n, 'build')).toBe('Сборка')
    expect(queueLabel(i18n, 'sandbox:demo-agent-tools')).toBe(
      'Песочница: demo-agent-tools',
    )
    expect(queueLabel(i18n, 'custom:x')).toBe('custom: x')
  })
})
