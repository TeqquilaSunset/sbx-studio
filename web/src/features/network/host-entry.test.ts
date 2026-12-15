// Правила записи хоста — перенос check_host_entry из ядра. Тесты сверяют
// коды ошибок и предупреждений с ядром (FR-LIB-04, FR-NET-03).

import { describe, expect, it } from 'vitest'

import {
  checkHostEntry,
  checkHostService,
  collectHostIssues,
  hostIsCovered,
} from './host-entry'

const code = (entry: string) => checkHostEntry(entry)?.code ?? null

describe('checkHostEntry — допустимые записи', () => {
  it('точный домен, поддомен с кириллицей и подчёркиванием', () => {
    expect(code('example.com')).toBeNull()
    expect(code('sub.example-1.com')).toBeNull()
    expect(code('мой-домен.рф')).toBeNull()
    expect(code('_dmarc.example.com')).toBeNull()
  })

  it('шаблоны *.домен и **.домен', () => {
    expect(code('*.example.com')).toBeNull()
    expect(code('**.example.com')).toBeNull()
  })

  it('адреса IPv4 и IPv6, сети CIDR', () => {
    expect(code('127.0.0.1')).toBeNull()
    expect(code('::1')).toBeNull()
    expect(code('2001:db8::1')).toBeNull()
    expect(code('::ffff:192.168.0.1')).toBeNull()
    expect(code('10.0.0.0/8')).toBeNull()
    expect(code('2001:db8::/32')).toBeNull()
  })

  it('хост с портом, включая IPv6 в скобках', () => {
    expect(code('example.com:443')).toBeNull()
    expect(code('127.0.0.1:8080')).toBeNull()
    expect(code('[::1]:443')).toBeNull()
  })
})

describe('checkHostEntry — ошибки', () => {
  it('пустая запись и пробелы', () => {
    expect(code('')).toBe('host.empty')
    expect(code(' example.com ')).toBe('host.spaces')
  })

  it('схема и путь', () => {
    expect(code('https://example.com')).toBe('host.scheme')
    expect(code('ftp://host')).toBe('host.scheme')
    expect(code('example.com/api')).toBe('host.path')
  })

  it('порт неверный', () => {
    expect(code('example.com:0')).toBe('host.port_invalid')
    expect(code('example.com:70000')).toBe('host.port_invalid')
    expect(code('example.com:порт')).toBe('host.port_invalid')
    expect(code('example.com:')).toBe('host.port_invalid')
    expect(code('[::1')).toBe('host.port_invalid')
  })

  it('верхний регистр и звёздочка внутри имени', () => {
    expect(code('Example.COM')).toBe('host.uppercase')
    expect(code('ex*ample.com')).toBe('host.wildcard_position')
  })

  it('не домен', () => {
    expect(code('-bad.com')).toBe('host.domain_invalid')
    expect(code('bad..com')).toBe('host.domain_invalid')
    expect(code('exa mple.com')).toBe('host.domain_invalid')
  })
})

describe('hostIsCovered и collectHostIssues — предупреждения', () => {
  it('точный хост покрыт шаблоном', () => {
    expect(hostIsCovered('api.example.com', ['*.example.com'])).toBe(true)
    expect(hostIsCovered('a.b.example.com', ['**.example.com'])).toBe(true)
    expect(hostIsCovered('example.com', ['*.example.com'])).toBe(false)
    expect(hostIsCovered('10.0.0.5', ['10.0.0.0/24'])).toBe(true)
    expect(hostIsCovered('10.1.0.5', ['10.0.0.0/24'])).toBe(false)
  })

  it('дубль — предупреждение с ключом первой строки; покрытие — предупреждение', () => {
    const { byIndex, hasErrors } = collectHostIssues([
      'example.com',
      '*.example.com',
      'example.com',
      'api.example.com',
    ])
    expect(hasErrors).toBe(false)
    const duplicate = byIndex
      .get(2)
      ?.find((rule) => rule.code === 'host.duplicate')
    expect(duplicate?.params.firstAt).toBe('hosts.0')
    expect(byIndex.get(3)?.some((rule) => rule.code === 'host.covered')).toBe(
      true,
    )
  })

  it('ошибки записи делают список недопустимым', () => {
    const { hasErrors } = collectHostIssues([
      'example.com',
      'https://example.com',
    ])
    expect(hasErrors).toBe(true)
  })
})

describe('checkHostService — службы хоста', () => {
  it('localhost:порт', () => {
    expect(checkHostService('localhost:4096')).toBeNull()
    expect(checkHostService('127.0.0.1:80')?.code).toBe('host.service_invalid')
    expect(checkHostService('localhost:0')?.code).toBe('host.port_invalid')
  })
})
