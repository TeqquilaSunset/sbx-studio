// Страница состояния ядра: вид состояния, тексты, причина остановки, кнопки
// и разбор действия. Модуль без Electron и без Node-модулей: его импортирует и
// браузерная сборка страницы.
import { t, type ShellLanguage, type ShellMessageKey } from './i18n';
import type {
  ShellPageAction,
  ShellPageButton,
  ShellPageKind,
  ShellPageState,
} from './types';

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

/** Действие кнопки страницы состояния ядра; иное — null. */
export function parseShellPageAction(value: unknown): ShellPageAction | null {
  return value === 'retry' || value === 'close' || value === 'open-app' ? value : null;
}

/**
 * Состояние страницы состояния ядра: текст по языку оболочки; у останова —
 * причина и кнопки «Повторить»/«Закрыть»; у блокировки — «Открыть приложение».
 */
export function buildShellPageState(
  lang: ShellLanguage,
  kind: ShellPageKind,
  reason: string | null = null,
): ShellPageState {
  if (kind === 'stopped') {
    const buttons: ShellPageButton[] = [
      { label: t(lang, 'page.retry'), action: 'retry', primary: true },
      { label: t(lang, 'page.close'), action: 'close', primary: false },
    ];
    return {
      kind,
      lang,
      message: t(lang, MESSAGE_KEYS[kind]),
      reasonLabel: reason === null ? null : t(lang, 'page.stoppedReasonLabel'),
      reason,
      buttons,
    };
  }
  if (kind === 'blocked') {
    return {
      kind,
      lang,
      message: t(lang, MESSAGE_KEYS[kind]),
      reasonLabel: null,
      reason: null,
      buttons: [{ label: t(lang, 'page.openApp'), action: 'open-app', primary: true }],
    };
  }
  return {
    kind,
    lang,
    message: t(lang, MESSAGE_KEYS[kind]),
    reasonLabel: null,
    reason: null,
    buttons: [],
  };
}

/** Последние строки вывода ядра без билетов, cookie и значений пропуска. */
export function sanitizeCoreStderrTail(lines: readonly string[], maxLines = 8): string[] {
  return lines
    .map((line) => line.trimEnd())
    .filter((line) => line.length > 0)
    .slice(-maxLines)
    .map((line) =>
      line
        .replace(/(#t=)[^\s]+/g, '$1***')
        .replace(/(sbx_studio_session=)[^;\s]+/gi, '$1***')
        .replace(/(SBX_STUDIO_BOOTSTRAP\s*[=:]\s*)\S+/gi, '$1***'),
    );
}

export interface StoppedReasonOptions {
  timedOut?: boolean;
  timeoutSeconds?: number;
  exitCode?: number | null;
}

/** Причина останова ядра: таймаут готовности, код выхода и хвост вывода. */
export function composeStoppedReason(
  lang: ShellLanguage,
  lines: readonly string[],
  options: StoppedReasonOptions = {},
): string | null {
  const parts: string[] = [];
  if (options.timedOut === true) {
    parts.push(
      t(lang, 'page.stoppedTimeout', { seconds: options.timeoutSeconds ?? 30 }),
    );
  }
  if (options.exitCode !== undefined && options.exitCode !== null) {
    parts.push(t(lang, 'page.stoppedExitCode', { code: options.exitCode }));
  }
  parts.push(...sanitizeCoreStderrTail(lines));
  return parts.length > 0 ? parts.join('\n') : null;
}
