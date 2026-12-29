// Правило навигации оболочки: какие адреса окно может показывать (NFR-SEC-06).
import * as path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export function isExternalUrl(url: string): boolean {
  return url.startsWith('http://') || url.startsWith('https://');
}

/** Адреса отличаются только фрагментом: переход внутри документа, без перезагрузки. */
export function isSameDocumentUrl(from: string, to: string): boolean {
  try {
    const current = new URL(from);
    const next = new URL(to);
    return current.origin === next.origin && current.pathname === next.pathname && current.search === next.search;
  } catch {
    return false;
  }
}

// file:// разрешён только страницам каталога сборки оболочки. Адрес
// превращается в путь средствами Node: на Windows pathname адреса
// начинается с «/C:\», и сравнение строк с каталогом сборки всегда ложно —
// собственная страница останова отклонялась как чужая. Вложенность пути
// отсекает и соседний каталог с тем же началом имени.
export function isShellPageUrl(url: string, shellDir: string): boolean {
  if (!url.startsWith('file://')) {
    return false;
  }
  let page: string;
  try {
    page = fileURLToPath(url);
  } catch {
    return false;
  }
  const relative = path.relative(path.resolve(shellDir), path.resolve(page));
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

/** Страница ядра, а не страница состояния из каталога сборки: на ней ставятся метки запуска. */
export function isCorePageUrl(url: string, shellDir: string): boolean {
  return !isShellPageUrl(url, shellDir);
}

// Адрес локальной страницы: file:///… с фрагментом состояния (`#restart`…).
export function shellPageUrl(page: string, shellDir: string): string {
  const [file, fragment] = page.split('#');
  const url = pathToFileURL(path.join(shellDir, file));
  if (fragment !== undefined) {
    url.hash = fragment;
  }
  return url.href;
}
