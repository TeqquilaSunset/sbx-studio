// Доверие выпуску (T-3.14.9, FR-REG-15, 13.11.3): подтверждение того, что код
// образа берётся из хранилища, спрашивается один раз на хранилище за сеанс —
// перед первым «Запустить», «Скачать на машину» или «Запускать из хранилища».
// Признак живёт в sessionStorage вкладки, в настройки ядра не пишется.

const TRUST_PREFIX = 'sbx.catalog.trust.'
/** Запасное хранилище, когда sessionStorage недоступно */
const memory = new Set<string>()

function sessionStorageOrNull(): Storage | null {
  try {
    return typeof window !== 'undefined' ? window.sessionStorage : null
  } catch {
    return null
  }
}

function trustKey(storeId: string): string {
  return `${TRUST_PREFIX}${storeId}`
}

/** Хранилище уже подтверждено в этом сеансе */
export function isStoreTrusted(storeId: string): boolean {
  if (storeId === '') return false
  const storage = sessionStorageOrNull()
  if (storage !== null) {
    try {
      if (storage.getItem(trustKey(storeId)) === '1') return true
    } catch {
      // запрет чтения — смотрим запасную память
    }
  }
  return memory.has(storeId)
}

/** Отметить хранилище доверенным до конца сеанса вкладки */
export function trustStore(storeId: string): void {
  if (storeId === '') return
  memory.add(storeId)
  const storage = sessionStorageOrNull()
  if (storage === null) return
  try {
    storage.setItem(trustKey(storeId), '1')
  } catch {
    // запрет записи — признак остаётся в памяти
  }
}

/** Тестам: сбросить подтверждения доверия в памяти и sessionStorage */
export function __resetCatalogTrustForTests(): void {
  memory.clear()
  const storage = sessionStorageOrNull()
  if (storage === null) return
  try {
    const keys: string[] = []
    for (let index = 0; index < storage.length; index += 1) {
      const key = storage.key(index)
      if (key !== null && key.startsWith(TRUST_PREFIX)) keys.push(key)
    }
    for (const key of keys) storage.removeItem(key)
  } catch {
    // при ошибке доступа остаётся только память
  }
}
