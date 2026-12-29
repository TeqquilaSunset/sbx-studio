// Формы слова «дней» в оповещении об истекающем сертификате (P3-«Тексты и
// локализация»-6а): ядро передаёт число с ключом count, i18next выбирает
// форму по числу — в обоих словарях есть нужные формы.

import { afterEach, describe, expect, it } from 'vitest'

import { i18n } from '@/app/i18n'
import { messageText } from '@/features/shell/message-text'
import enCommon from '@/locales/en/common.json'
import ruCommon from '@/locales/ru/common.json'

afterEach(async () => {
  await i18n.changeLanguage('ru')
})

describe('alert.certificate_expiring — формы слова «дней»', () => {
  it('ru: день, дня, дней по числу', async () => {
    await i18n.changeLanguage('ru')
    const text = (count: number) =>
      messageText(i18n, {
        code: 'alert.certificate_expiring',
        params: { file: 'corp.pem', count },
      })
    expect(text(1)).toBe('Сертификат «corp.pem» истекает — остался 1 день')
    expect(text(2)).toBe('Сертификат «corp.pem» истекает — осталось 2 дня')
    expect(text(5)).toBe('Сертификат «corp.pem» истекает — осталось 5 дней')
    expect(text(12)).toBe('Сертификат «corp.pem» истекает — осталось 12 дней')
    expect(text(21)).toBe('Сертификат «corp.pem» истекает — остался 21 день')
  })

  it('en: day, days по числу', async () => {
    await i18n.changeLanguage('en')
    const text = (count: number) =>
      messageText(i18n, {
        code: 'alert.certificate_expiring',
        params: { file: 'corp.pem', count },
      })
    expect(text(1)).toBe('Certificate "corp.pem" expires — 1 day left')
    expect(text(12)).toBe('Certificate "corp.pem" expires — 12 days left')
  })

  it('формы есть в обоих словарях', () => {
    expect(ruCommon).toHaveProperty('alert.certificate_expiring_one')
    expect(ruCommon).toHaveProperty('alert.certificate_expiring_few')
    expect(ruCommon).toHaveProperty('alert.certificate_expiring_many')
    expect(ruCommon).toHaveProperty('alert.certificate_expiring_other')
    expect(enCommon).toHaveProperty('alert.certificate_expiring_one')
    expect(enCommon).toHaveProperty('alert.certificate_expiring_other')
  })
})
