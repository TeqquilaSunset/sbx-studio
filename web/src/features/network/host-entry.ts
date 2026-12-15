// Проверка записи хоста при вводе (FR-LIB-04, FR-NET-03) — перенос правил
// check_host_entry / host_is_covered из ядра (core/sbx_studio/library/validate.py).
// Правила один в один: домены, `*.domain`, `**.domain`, IP и CIDR, `host:port`;
// запрещены схема, путь, пробелы, звёзды внутри имени, верхний регистр.
// Дубликаты и покрытие шаблоном — предупреждения, а не ошибки.

export interface HostRule {
  code: string
  params: Record<string, string | number>
}

// IPv4: четыре октета 0-255 без ведущих нулей (как ipaddress в Python)
const IPV4_RE =
  /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/

// IPv6: полная структурная форма, со сжатием `::` и хвостом IPv4.
// Части собираются в один RegExp: так проще не сбиться в скобках.
const V4_OCTET = '(25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)'
const IPV6_PARTS = [
  '([0-9a-fA-F]{1,4}:){7}[0-9a-fA-F]{1,4}',
  '([0-9a-fA-F]{1,4}:){1,7}:',
  '([0-9a-fA-F]{1,4}:){1,6}:[0-9a-fA-F]{1,4}',
  '([0-9a-fA-F]{1,4}:){1,5}(:[0-9a-fA-F]{1,4}){1,2}',
  '([0-9a-fA-F]{1,4}:){1,4}(:[0-9a-fA-F]{1,4}){1,3}',
  '([0-9a-fA-F]{1,4}:){1,3}(:[0-9a-fA-F]{1,4}){1,4}',
  '([0-9a-fA-F]{1,4}:){1,2}(:[0-9a-fA-F]{1,4}){1,5}',
  '[0-9a-fA-F]{1,4}:((:[0-9a-fA-F]{1,4}){1,6})',
  ':((:[0-9a-fA-F]{1,4}){1,7}|:)',
  `::(ffff(:0{1,4})?:)?(${V4_OCTET}\\.){3}${V4_OCTET}`,
  `([0-9a-fA-F]{1,4}:){1,4}:(${V4_OCTET}\\.){3}${V4_OCTET}`,
]
const IPV6_RE = new RegExp(`^(?:${IPV6_PARTS.join('|')})$`)

/** Разбирается ли значение как адрес IPv4 или IPv6 (аналог ipaddress.ip_address) */
function isIpAddress(value: string): boolean {
  return IPV4_RE.test(value) || IPV6_RE.test(value)
}

/** Разбирается ли значение как сеть IPv4/IPv6 (аналог ip_network(strict=False)) */
function isIpNetwork(value: string): boolean {
  const slash = value.indexOf('/')
  if (slash === -1) return isIpAddress(value)
  const address = value.slice(0, slash)
  const prefix = value.slice(slash + 1)
  if (!/^\d{1,3}$/.test(prefix)) return false
  const bits = Number(prefix)
  if (IPV4_RE.test(address)) return bits <= 32
  if (IPV6_RE.test(address)) return bits <= 128
  return false
}

// Домен: метки из букв, цифр, знаков подчёркивания и дефисов (включая
// кириллицу), 1-63 символа, без дефисов по краям (как _is_domain в ядре)
function isDomain(domain: string): boolean {
  if (!domain) return false
  for (const label of domain.split('.')) {
    if (label.length < 1 || label.length > 63) return false
    if (label !== label.replaceAll(/^-+|-+$/g, '')) return false
    if (/^[\p{L}\p{Nd}_-]+$/u.test(label) === false) return false
  }
  return true
}

/**
 * Правило записи хоста: возвращает {code, params} или null, если запись верна.
 * Коды совпадают с кодами ядра — словарь интерфейса переводит их по коду.
 */
export function checkHostEntry(entry: string): HostRule | null {
  if (entry === '') return { code: 'host.empty', params: {} }
  if (entry !== entry.trim()) {
    return { code: 'host.spaces', params: { value: entry } }
  }
  if (entry.includes('://')) {
    return { code: 'host.scheme', params: { value: entry } }
  }
  // IP и CIDR проверяются раньше пути: в CIDR есть слэш
  if (isIpAddress(entry)) return null
  if (isIpNetwork(entry)) return null
  if (entry.includes('/')) {
    return { code: 'host.path', params: { value: entry } }
  }
  let hostPart = entry
  let port: string | null = null
  if (entry.startsWith('[')) {
    const match = /^\[(.+)\]:(\d+)$/.exec(entry)
    if (match === null) {
      return { code: 'host.port_invalid', params: { value: entry } }
    }
    hostPart = match[1] as string
    port = match[2] as string
  } else if (entry.includes(':')) {
    const index = entry.lastIndexOf(':')
    hostPart = entry.slice(0, index)
    port = entry.slice(index + 1)
    if (!/^\d+$/.test(port)) {
      return { code: 'host.port_invalid', params: { value: entry } }
    }
  }
  if (port !== null) {
    const value = Number(port)
    if (!Number.isSafeInteger(value) || value < 1 || value > 65535) {
      return { code: 'host.port_invalid', params: { value: entry } }
    }
  }
  // Хост после отделения порта может оказаться адресом IPv6 ([::1]:443)
  if (isIpAddress(hostPart)) return null
  if (entry !== entry.toLowerCase()) {
    return { code: 'host.uppercase', params: { value: entry } }
  }
  let domain: string
  if (hostPart.startsWith('**.')) {
    domain = hostPart.slice(3)
  } else if (hostPart.startsWith('*.')) {
    domain = hostPart.slice(2)
  } else if (hostPart.includes('*')) {
    return { code: 'host.wildcard_position', params: { value: entry } }
  } else {
    domain = hostPart
  }
  if (!isDomain(domain)) {
    return { code: 'host.domain_invalid', params: { value: entry } }
  }
  return null
}

/** Разобрать CIDR: адрес и длина префикса; иначе null */
function parseNetwork(
  value: string,
): { version: 4 | 6; prefix: number; base: bigint } | null {
  const slash = value.indexOf('/')
  if (slash === -1) return null
  const address = value.slice(0, slash)
  const prefix = value.slice(slash + 1)
  if (!/^\d{1,3}$/.test(prefix)) return null
  const bits = Number(prefix)
  const parsed = ipToBits(address)
  if (!parsed || bits > (parsed.version === 4 ? 32 : 128)) return null
  return { version: parsed.version, prefix: bits, base: parsed.bits }
}

/** Адрес в числовом виде и его семейство; иначе null */
function ipToBits(value: string): { version: 4 | 6; bits: bigint } | null {
  if (IPV4_RE.test(value)) {
    const octets = value.split('.').map(Number)
    let bits = 0n
    for (const octet of octets) bits = (bits << 8n) | BigInt(octet)
    return { version: 4, bits }
  }
  if (!IPV6_RE.test(value)) return null
  // Хвост IPv4 (::ffff:1.2.3.4) — младшие 32 бита адреса
  let v4Tail: bigint | null = null
  let rest = value
  if (value.includes('.')) {
    const lastColon = value.lastIndexOf(':')
    const parsed = ipToBits(value.slice(lastColon + 1))
    if (!parsed || parsed.version !== 4) return null
    v4Tail = parsed.bits
    rest = value.slice(0, lastColon + 1)
  }
  const parts = rest.split('::')
  if (parts.length > 2) return null
  const groupsOf = (text: string) =>
    text.split(':').filter((part) => part !== '')
  const left = groupsOf(parts[0] ?? '')
  const right = parts.length === 2 ? groupsOf(parts[1] ?? '') : []
  const fixed = v4Tail !== null ? 2 : 0
  if (parts.length === 1 && left.length + fixed !== 8) return null
  const fill = 8 - left.length - right.length - fixed
  if (fill < 0) return null
  let bits = 0n
  for (const part of left) bits = (bits << 16n) | BigInt(parseInt(part, 16))
  for (let i = 0; i < fill; i += 1) bits <<= 16n
  for (const part of right) bits = (bits << 16n) | BigInt(parseInt(part, 16))
  if (v4Tail !== null) bits = (bits << 32n) | v4Tail
  return { version: 6, bits }
}

/**
 * Покрыт ли точный хост шаблоном `*.`/`**.` или CIDR из того же списка
 * (предупреждение, не ошибка) — перенос host_is_covered из ядра.
 */
export function hostIsCovered(entry: string, entries: string[]): boolean {
  if (entry.includes('*') || entry.includes('/')) return false
  for (const other of entries) {
    if (other === entry || other === `*.${entry}` || other === `**.${entry}`) {
      continue
    }
    if (other.startsWith('*.') && entry.endsWith(`.${other.slice(2)}`)) {
      return true
    }
    if (other.startsWith('**.') && entry.endsWith(`.${other.slice(3)}`)) {
      return true
    }
    if (other.includes('/')) {
      const network = parseNetwork(other)
      const address = ipToBits(entry)
      if (
        network &&
        address &&
        network.version === address.version &&
        // Хост внутри сети: старшие биты совпадают с базой сети
        address.bits >>
          BigInt((network.version === 4 ? 32 : 128) - network.prefix) ===
          network.base >>
            BigInt((network.version === 4 ? 32 : 128) - network.prefix)
      ) {
        return true
      }
    }
  }
  return false
}

/** Итог проверки списка хостов: проблемы по индексам строк */
export interface HostListIssues {
  /** Ошибки и предупреждения по индексу строки */
  byIndex: Map<number, HostRule[]>
  /** Есть ли хотя бы одна ошибка (не предупреждение) */
  hasErrors: boolean
}

const WARNING_CODES = new Set(['host.duplicate', 'host.covered'])

/**
 * Проверка всего списка: запись каждой строки, дубликаты и покрытие —
 * как _check_host_list в ядре. `firstAt` дубликата — ключ первой строки.
 */
export function collectHostIssues(entries: string[]): HostListIssues {
  const byIndex = new Map<number, HostRule[]>()
  let hasErrors = false
  const push = (index: number, rule: HostRule) => {
    const list = byIndex.get(index) ?? []
    list.push(rule)
    byIndex.set(index, list)
    if (!WARNING_CODES.has(rule.code)) hasErrors = true
  }
  const seen = new Map<string, number>()
  entries.forEach((entry, index) => {
    const rule = checkHostEntry(entry)
    if (rule !== null) push(index, rule)
    const first = seen.get(entry)
    if (first !== undefined) {
      push(index, {
        code: 'host.duplicate',
        params: { value: entry, firstAt: `hosts.${first}` },
      })
    } else {
      seen.set(entry, index)
    }
    if (hostIsCovered(entry, entries)) {
      push(index, { code: 'host.covered', params: { value: entry } })
    }
  })
  return { byIndex, hasErrors }
}

/** Запись службы хоста `localhost:1234`, порт 1-65535 (5.2.3, 5.2.5) */
export function checkHostService(entry: string): HostRule | null {
  if (entry === '') return { code: 'host.empty', params: {} }
  const match = /^localhost:(\d+)$/.exec(entry)
  if (match === null) {
    return { code: 'host.service_invalid', params: { value: entry } }
  }
  const port = Number(match[1])
  if (port < 1 || port > 65535) {
    return { code: 'host.port_invalid', params: { value: entry } }
  }
  return null
}
