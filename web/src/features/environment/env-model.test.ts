// Тесты логики переменных окружения (FR-ENV-04): разбор KEY=VALUE с
// равенством в значении, проверка дубликатов и предупреждений, перестановка
// строк.

import { describe, expect, it } from 'vitest'

import {
  envFromRows,
  envSourceText,
  moveRow,
  parseEnvLines,
  rowsFromEnv,
  validateEnvRows,
} from './env-model'

describe('parseEnvLines', () => {
  it('делит строку по первому «=» и сохраняет равенства в значении', () => {
    const rows = parseEnvLines(
      [
        'PLAIN=value',
        'CONNECTION=host=db;port=5432;ssl=require',
        'WITH_EQUALS=a=b=c',
      ].join('\n'),
    )
    expect(rows).toEqual([
      { key: 'PLAIN', value: 'value' },
      { key: 'CONNECTION', value: 'host=db;port=5432;ssl=require' },
      { key: 'WITH_EQUALS', value: 'a=b=c' },
    ])
  })

  it('пропускает пустые строки, комментарии и строки без «=»', () => {
    const rows = parseEnvLines(
      ['', '# comment', 'A=1', 'BROKEN', '  ', 'B=2'].join('\r\n'),
    )
    expect(rows).toEqual([
      { key: 'A', value: '1' },
      { key: 'B', value: '2' },
    ])
  })

  it('обрезает пробелы вокруг имени, но не значение', () => {
    const rows = parseEnvLines('  KEY = value with spaces  ')
    expect(rows).toEqual([{ key: 'KEY', value: ' value with spaces  ' }])
  })
})

describe('validateEnvRows', () => {
  it('ловит дубликаты имён без учёта регистра и подсвечивает строку', () => {
    const result = validateEnvRows([
      { key: 'API_KEY', value: 'one' },
      { key: 'api_key', value: 'two' },
    ])
    expect(result.errors).toEqual([
      {
        code: 'env.duplicate_name',
        params: { key: 'api_key', first: 'API_KEY' },
        row: 1,
      },
    ])
    expect(result.rowErrors.get(1)?.map((issue) => issue.code)).toEqual([
      'env.duplicate_name',
    ])
  })

  it('даёт предупреждения пустого значения, PATH, прокси и служебных sbx', () => {
    const result = validateEnvRows([
      { key: 'PATH', value: '/opt/bin:' },
      { key: 'HTTPS_PROXY', value: 'http://proxy' },
      { key: 'SSL_CERT_FILE', value: '/etc/ssl/cert.pem' },
      { key: 'EMPTY', value: '' },
    ])
    expect(result.errors).toEqual([])
    expect(result.warnings.map((issue) => issue.code)).toEqual([
      'env.warning.path',
      'env.warning.proxy',
      'env.warning.sbx_managed',
      'env.empty_value',
    ])
    expect(result.warnings[3]?.params).toEqual({ name: 'EMPTY' })
  })

  it('неверное имя — ошибка строки', () => {
    const result = validateEnvRows([{ key: '2BAD', value: 'x' }])
    expect(result.errors.map((issue) => issue.code)).toEqual([
      'env.invalid_name',
    ])
    expect(result.rowErrors.get(0)).toHaveLength(1)
  })
})

describe('таблица и порядок', () => {
  it('преобразует строки в env и обратно, сохраняя порядок', () => {
    const rows = [
      { key: 'B', value: '2' },
      { key: 'A', value: '1=2' },
    ]
    const env = envFromRows(rows)
    expect(Object.keys(env)).toEqual(['B', 'A'])
    expect(rowsFromEnv(env)).toEqual(rows)
  })

  it('меняет местами соседние строки и не выходит за края', () => {
    const rows = [
      { key: 'A', value: '1' },
      { key: 'B', value: '2' },
    ]
    expect(moveRow(rows, 1, -1)).toEqual([
      { key: 'B', value: '2' },
      { key: 'A', value: '1' },
    ])
    expect(moveRow(rows, 0, -1)).toEqual(rows)
    expect(moveRow(rows, 1, 1)).toEqual(rows)
  })
})

describe('envSourceText', () => {
  const t = (key: string, options?: Record<string, unknown>) =>
    options?.id !== undefined ? `${key}:${String(options.id)}` : key

  it('переводит источники образа и песочницы в понятные подписи', () => {
    expect(envSourceText('image', 'image', t)).toBe(
      'variables.imageSection.source.image',
    )
    expect(envSourceText('tool:dotnet', 'image', t)).toBe(
      'variables.imageSection.source.tool:dotnet',
    )
    expect(envSourceText('agent:opencode', 'image', t)).toBe(
      'variables.imageSection.source.agent:opencode',
    )
    expect(envSourceText('sbx', 'sandbox', t)).toBe(
      'variables.sandboxSection.source.sbx',
    )
    expect(envSourceText('sandbox', 'sandbox', t)).toBe(
      'variables.sandboxSection.source.sandbox',
    )
    expect(envSourceText('other', 'sandbox', t)).toBe('other')
  })
})
