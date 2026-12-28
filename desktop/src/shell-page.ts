// Страница состояния ядра: разбор вида состояния и тексты. Модуль без
// Electron и без Node-модулей: его импортирует и браузерная сборка страницы.
import { t, type ShellLanguage, type ShellMessageKey } from './i18n';
import type { ShellPageKind, ShellPageState } from './types';

const MESSAGE_KEYS: Record<ShellPageKind, ShellMessageKey> = {
  starting: 'page.starting',
  restart: 'page.restart',
  stopped: 'page.stopped',
  blocked: 'page.blocked',
};

/** Вид состояния по фрагменту адреса страницы (`#starting`, `#stopped`…); иное — null. */
export function parseShellPageKind(value: string): ShellPageKind | null {
  return value === 'starting' || value === 'restart' || value === 'stopped' || value === 'blocked'
    ? value
    : null;
}

/** Состояние страницы состояния ядра: текст по языку оболочки. */
export function buildShellPageState(lang: ShellLanguage, kind: ShellPageKind): ShellPageState {
  return { kind, lang, message: t(lang, MESSAGE_KEYS[kind]) };
}
