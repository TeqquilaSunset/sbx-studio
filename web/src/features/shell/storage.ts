// Безопасное локальное хранение каркаса (T-3.13.106): при запрете хранения
// (политика браузера, приватный режим) исключение не ломает отрисовку —
// чтение отдаёт значение по умолчанию, запись пропускается.

export function readStorage(key: string): string | null {
  try {
    return window.localStorage.getItem(key)
  } catch {
    return null
  }
}

export function writeStorage(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value)
  } catch {
    // Хранение недоступно — значение действует до конца сеанса
  }
}
