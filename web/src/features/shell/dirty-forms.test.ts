// Тесты соответствия экранных форм и пунктов меню (T-3.12.20):
// несохранённая форма помечает свой пункт меню, чистые и чужие — нет.

import { describe, expect, it } from 'vitest'

import { FORM_NAV, navHasDirtyForms } from './dirty-forms'

describe('dirty-forms: формы и пункты меню', () => {
  it('каждая экранная форма отмечена у своего пункта меню', () => {
    expect(FORM_NAV).toEqual({
      'image-new': 'images',
      'image-edit': 'images',
      profile: 'runs',
      provider: 'env-providers',
      'network-group': 'network',
      secret: 'env-keys',
    })
  })

  it('несохранённая форма ключа помечает пункт «Ключи»', () => {
    const dirty = new Map([['secret', { dirty: true }]])
    expect(navHasDirtyForms('env-keys', dirty)).toBe(true)
    expect(navHasDirtyForms('env-providers', dirty)).toBe(false)
  })

  it('пункт меню помечен, только пока его форма несохранена', () => {
    const dirty = new Map([['profile', { dirty: true }]])
    expect(navHasDirtyForms('runs', dirty)).toBe(true)
    expect(navHasDirtyForms('images', dirty)).toBe(false)
    expect(navHasDirtyForms('network', dirty)).toBe(false)

    const clean = new Map([['profile', { dirty: false }]])
    expect(navHasDirtyForms('runs', clean)).toBe(false)
    expect(navHasDirtyForms('runs', new Map())).toBe(false)
  })

  it('у пункта с двумя формами достаточно одной несохранённой', () => {
    const states = new Map([
      ['image-new', { dirty: false }],
      ['image-edit', { dirty: true }],
    ])
    expect(navHasDirtyForms('images', states)).toBe(true)
  })

  it('неизвестная форма пункт меню не помечает', () => {
    const states = new Map([['unknown-form', { dirty: true }]])
    expect(navHasDirtyForms('runs', states)).toBe(false)
  })
})
