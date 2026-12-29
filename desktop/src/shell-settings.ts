// Каталог данных и собственные настройки оболочки: язык, масштаб окна,
// границы окна. Каталог данных по умолчанию повторяет правило ядра
// (core/sbx_studio/app/paths.py::default_data_dir): %LOCALAPPDATA%\sbx-studio,
// без LOCALAPPDATA — ~/.local/share/sbx-studio. Модуль без Electron.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { parseCoreLaunchOptions } from './core';
import { normalizeZoomLevel } from './zoom';

export const APP_DIR_NAME = 'sbx-studio';
const CORE_SETTINGS_FILE = 'settings.json';
const SHELL_SETTINGS_FILE = 'shell-settings.json';

/** Каталог данных ядра по умолчанию — то же правило, что в paths.py ядра. */
export function defaultDataDir(
  env: NodeJS.ProcessEnv = process.env,
  home: string = os.homedir(),
): string {
  const base = env.LOCALAPPDATA;
  if (base !== undefined && base.length > 0) {
    return path.join(base, APP_DIR_NAME);
  }
  return path.join(home, '.local', 'share', APP_DIR_NAME);
}

/** Каталог данных: из `--data-dir`, иначе значение по умолчанию. */
export function resolveDataDir(
  argv: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
  home: string = os.homedir(),
): string {
  const options = parseCoreLaunchOptions(argv);
  if (options.dataDir !== undefined && options.dataDir.length > 0) {
    return options.dataDir;
  }
  return defaultDataDir(env, home);
}

/** settings.json ядра как объект; null — файла нет или он не разбирается. */
function readCoreSettings(dataDir: string): Record<string, unknown> | null {
  try {
    const text = readFileSync(path.join(dataDir, CORE_SETTINGS_FILE), 'utf8');
    const parsed: unknown = JSON.parse(text);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/** Значение ключа `language` из settings.json ядра; null — файла нет или не читается. */
export function readCoreLanguage(dataDir: string): unknown {
  const settings = readCoreSettings(dataDir);
  return settings === null ? null : settings['language'];
}

/**
 * Значение `shell.closeToTray` из settings.json ядра — тем же правилом, что
 * читает ядро (логическое значение или значение по умолчанию); null — файла
 * нет или ключ не логический.
 */
export function readCoreCloseToTray(dataDir: string): boolean | null {
  const settings = readCoreSettings(dataDir);
  if (settings === null) {
    return null;
  }
  const shell = settings['shell'];
  return isRecord(shell) && typeof shell['closeToTray'] === 'boolean' ? shell['closeToTray'] : null;
}

export interface WindowBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ShellSettings {
  /** Уровень масштаба главного окна (см. zoom.ts). */
  zoomLevel: number;
  /** Последние размер и положение главного окна; null — ещё не сохранялись. */
  windowBounds: WindowBounds | null;
}

export function defaultShellSettings(): ShellSettings {
  return { zoomLevel: 0, windowBounds: null };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Границы окна из файла: конечные числа, разумные размеры; иное — null. */
export function normalizeWindowBounds(value: unknown): WindowBounds | null {
  if (!isRecord(value)) {
    return null;
  }
  const x = value['x'];
  const y = value['y'];
  const width = value['width'];
  const height = value['height'];
  if (
    typeof x !== 'number' ||
    typeof y !== 'number' ||
    typeof width !== 'number' ||
    typeof height !== 'number' ||
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    !Number.isFinite(width) ||
    !Number.isFinite(height)
  ) {
    return null;
  }
  if (width < 320 || height < 240 || width > 20000 || height > 20000) {
    return null;
  }
  return { x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) };
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

const MIN_VISIBLE_WIDTH = 100;
const MIN_VISIBLE_HEIGHT = 50;

function intersectionSize(a: WindowBounds, b: Rect): { width: number; height: number } {
  const left = Math.max(a.x, b.x);
  const right = Math.min(a.x + a.width, b.x + b.width);
  const top = Math.max(a.y, b.y);
  const bottom = Math.min(a.y + a.height, b.y + b.height);
  return {
    width: Math.max(0, right - left),
    height: Math.max(0, bottom - top),
  };
}

/**
 * Границы окна для восстановления: сохранённые, если они попадают в видимую
 * область хотя бы одного экрана; иначе null — значения по умолчанию.
 */
export function resolveWindowBounds(
  saved: WindowBounds | null,
  workAreas: readonly Rect[],
): WindowBounds | null {
  const bounds = normalizeWindowBounds(saved);
  if (bounds === null || workAreas.length === 0) {
    return null;
  }
  const visible = workAreas.some((area) => {
    const part = intersectionSize(bounds, area);
    return part.width >= MIN_VISIBLE_WIDTH && part.height >= MIN_VISIBLE_HEIGHT;
  });
  return visible ? bounds : null;
}

/** Настройки оболочки из `<каталог данных>/shell-settings.json`; сбой — значения по умолчанию. */
export function readShellSettings(dataDir: string): ShellSettings {
  try {
    const text = readFileSync(path.join(dataDir, SHELL_SETTINGS_FILE), 'utf8');
    const parsed: unknown = JSON.parse(text);
    if (!isRecord(parsed)) {
      return defaultShellSettings();
    }
    return {
      zoomLevel: normalizeZoomLevel(parsed['zoomLevel']),
      windowBounds: normalizeWindowBounds(parsed['windowBounds']),
    };
  } catch {
    return defaultShellSettings();
  }
}

/** Запись настроек оболочки атомарно: временный файл и переименование. */
export function writeShellSettings(dataDir: string, settings: ShellSettings): void {
  mkdirSync(dataDir, { recursive: true });
  const target = path.join(dataDir, SHELL_SETTINGS_FILE);
  const temporary = `${target}.${process.pid}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(settings)}\n`, 'utf8');
  renameSync(temporary, target);
}
