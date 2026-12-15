// Запуск и остановка ядра: дочерний процесс, строка готовности, выход.
// Модуль без Electron — только Node, чтобы логика оставалась проверяемой.
import { spawn, execFile, type ChildProcess } from 'node:child_process';
import * as http from 'node:http';
import * as readline from 'node:readline';

/** Строка готовности ядра (контракт 10.3.2). */
export interface CoreReady {
  version: string;
  pid: number;
  port: number;
  ticket: string;
  ticketTtlSec: number;
  demo: boolean;
}

export interface CoreStartOptions {
  /** Исполняемый файл ядра или команда запуска (например, uv). */
  command: string;
  /** Аргументы командной строки; аргументы serve добавляет вызывающий. */
  args?: string[];
  /** Рабочий каталог запуска (в разработке — каталог core/). */
  cwd?: string;
  /** Пропуск запуска: передаётся в окружении SBX_STUDIO_BOOTSTRAP. */
  bootstrapToken: string;
  /** Идентификатор процесса оболочки: ядро завершается вместе с родителем. */
  parentPid: number;
}

export interface CoreHandle {
  /** Идентификатор процесса ядра или null, пока процесс не создан. */
  readonly pid: number | null;
  /** Строка готовности; вызывается один раз после старта ядра. */
  onReady(listener: (ready: CoreReady) => void): void;
  /** Завершение процесса ядра по любой причине. */
  onExit(listener: (code: number | null) => void): void;
  /**
   * Мягкая остановка: POST /api/v1/system/exit с пропуском запуска и
   * ожидание до exitTimeoutMs. true — процесс завершился сам.
   */
  stop(exitTimeoutMs: number): Promise<boolean>;
  /** Принудительное завершение дерева процессов; true — сирот не осталось. */
  forceKillTree(): Promise<boolean>;
  /** Последние строки стандартного вывода ошибок — для диагностики. */
  stderrTail(): string[];
}

/** Разбор командной строки на аргументы с учётом кавычек. */
export function splitCommandLine(line: string): string[] {
  const parts: string[] = [];
  let current = '';
  let quoted = false;
  for (const ch of line) {
    if (ch === '"') {
      quoted = !quoted;
    } else if ((ch === ' ' || ch === '\t') && !quoted) {
      if (current.length > 0) {
        parts.push(current);
        current = '';
      }
    } else {
      current += ch;
    }
  }
  if (current.length > 0) {
    parts.push(current);
  }
  return parts;
}

/** Разбор строки готовности: одна строка JSON с event === 'ready'. */
export function parseReadyLine(line: string): CoreReady | null {
  const trimmed = line.trim();
  if (trimmed.length === 0 || !trimmed.startsWith('{')) {
    return null;
  }
  let payload: unknown;
  try {
    payload = JSON.parse(trimmed);
  } catch {
    return null;
  }
  if (typeof payload !== 'object' || payload === null) {
    return null;
  }
  const record = payload as Record<string, unknown>;
  if (record['event'] !== 'ready') {
    return null;
  }
  const port = record['port'];
  const ticket = record['ticket'];
  const pid = record['pid'];
  const version = record['version'];
  if (
    typeof port !== 'number' ||
    typeof ticket !== 'string' ||
    ticket.length === 0 ||
    typeof pid !== 'number' ||
    typeof version !== 'string'
  ) {
    return null;
  }
  return {
    version,
    pid,
    port,
    ticket,
    ticketTtlSec: typeof record['ticketTtlSec'] === 'number' ? record['ticketTtlSec'] : 60,
    demo: record['demo'] === true,
  };
}

/** Жив ли процесс: tasklist на Windows, сигнал 0 на других системах. */
export function isProcessAlive(pid: number): Promise<boolean> {
  if (process.platform === 'win32') {
    return new Promise((resolve) => {
      execFile(
        'tasklist',
        ['/NH', '/FI', `PID eq ${pid}`],
        { windowsHide: true, timeout: 5000 },
        (error, stdout) => {
          if (error) {
            resolve(false);
            return;
          }
          resolve(stdout.includes(String(pid)));
        },
      );
    });
  }
  return new Promise((resolve) => {
    try {
      process.kill(pid, 0);
      resolve(true);
    } catch {
      resolve(false);
    }
  });
}

/** POST /api/v1/system/exit с пропуском запуска; true — запрос принят (2xx). */
export function requestSystemExit(port: number, bootstrapToken: string): Promise<boolean> {
  return new Promise((resolve) => {
    const request = http.request(
      {
        host: '127.0.0.1',
        port,
        method: 'POST',
        path: '/api/v1/system/exit',
        headers: {
          'Content-Type': 'application/json',
          'X-Sbx-Studio-Bootstrap': bootstrapToken,
        },
        timeout: 3000,
      },
      (response) => {
        response.resume();
        resolve((response.statusCode ?? 0) >= 200 && (response.statusCode ?? 0) < 300);
      },
    );
    request.on('timeout', () => {
      request.destroy();
      resolve(false);
    });
    request.on('error', () => resolve(false));
    request.end('{}');
  });
}

/** Запускает ядро и читает строку готовности из стандартного вывода. */
export function startCore(options: CoreStartOptions): CoreHandle {
  const env: NodeJS.ProcessEnv = { ...process.env, SBX_STUDIO_BOOTSTRAP: options.bootstrapToken };
  const args = [...(options.args ?? []), '--parent-pid', String(options.parentPid)];
  const child: ChildProcess = spawn(options.command, args, {
    cwd: options.cwd,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });

  let ready: CoreReady | null = null;
  let exited = false;
  let exitCode: number | null = null;
  const readyListeners: Array<(ready: CoreReady) => void> = [];
  const exitListeners: Array<(code: number | null) => void> = [];
  const stderrLines: string[] = [];

  if (child.stdout) {
    const lines = readline.createInterface({ input: child.stdout });
    lines.on('line', (line) => {
      const parsed = parseReadyLine(line);
      if (parsed !== null && ready === null) {
        ready = parsed;
        for (const listener of readyListeners) {
          listener(parsed);
        }
      }
    });
  }
  if (child.stderr) {
    const lines = readline.createInterface({ input: child.stderr });
    lines.on('line', (line) => {
      stderrLines.push(line);
      if (stderrLines.length > 16) {
        stderrLines.shift();
      }
    });
  }
  child.on('exit', (code) => {
    exited = true;
    exitCode = code;
    for (const listener of exitListeners) {
      listener(code);
    }
  });

  function waitExit(timeoutMs: number): Promise<boolean> {
    if (exited) {
      return Promise.resolve(true);
    }
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        exitListeners.splice(index, 1);
        resolve(false);
      }, timeoutMs);
      const index = exitListeners.push(() => {
        clearTimeout(timer);
        resolve(true);
      }) - 1;
    });
  }

  return {
    get pid(): number | null {
      return child.pid ?? null;
    },
    onReady(listener) {
      if (ready !== null) {
        listener(ready);
      } else {
        readyListeners.push(listener);
      }
    },
    onExit(listener) {
      if (exited) {
        listener(exitCode);
      } else {
        exitListeners.push(listener);
      }
    },
    async stop(exitTimeoutMs): Promise<boolean> {
      if (exited) {
        return true;
      }
      if (ready === null) {
        // Порт неизвестен — мягкий выход невозможен, завершаем дерево.
        return this.forceKillTree();
      }
      await requestSystemExit(ready.port, options.bootstrapToken);
      return waitExit(exitTimeoutMs);
    },
    async forceKillTree(): Promise<boolean> {
      const pid = child.pid;
      if (pid === undefined || exited) {
        return true;
      }
      if (process.platform === 'win32') {
        await new Promise<void>((resolve) => {
          execFile(
            'taskkill',
            ['/pid', String(pid), '/T', '/F'],
            { windowsHide: true, timeout: 10000 },
            () => resolve(),
          );
        });
      } else {
        try {
          child.kill('SIGKILL');
        } catch {
          // уже завершён
        }
      }
      await waitExit(3000);
      return !(await isProcessAlive(pid));
    },
    stderrTail() {
      return [...stderrLines];
    },
  };
}
