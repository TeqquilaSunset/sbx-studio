// Сеанс главного процесса с ядром по петлевому HTTP: билет и cookie,
// профили, операции и настройки оболочки. Модуль без Electron: только
// node:http, проверяется модульными тестами с поддельным сервером на петле.
import * as http from 'node:http';

const SESSION_COOKIE = 'sbx_studio_session';
const STATE_HEADER = 'X-Sbx-Studio';
const STATE_HEADER_VALUE = '1';
const BOOTSTRAP_HEADER = 'X-Sbx-Studio-Bootstrap';
const TICKET_ISSUE_PATH = '/api/v1/auth/tickets';
const TICKET_EXCHANGE_PATH = '/api/v1/auth/session';
const REQUEST_TIMEOUT_MS = 10_000;

export interface CoreSessionOptions {
  port: number;
  bootstrapToken: string;
}

export interface CoreResponse {
  status: number;
  headers: http.IncomingHttpHeaders;
  json: unknown;
}

export interface CoreOperationState {
  status: string;
  error: unknown;
}

export interface CoreShellSettings {
  autostart: boolean;
  closeToTray: boolean;
}

export interface CoreProfileRef {
  id: string;
  title: string;
}

export interface CoreSession {
  /** Запрос с cookie сеанса и заголовком `X-Sbx-Studio: 1`; при 401/403 билет берётся заново. */
  request(method: string, path: string, body?: unknown): Promise<CoreResponse>;
  /** Новый одноразовый билет по пропуску запуска — для новой страницы/окна. */
  issueTicket(): Promise<string>;
  /** Запуск профиля: POST launch -> идентификатор операции. */
  launchProfile(id: string): Promise<string>;
  /** Состояние операции: статус и тело ошибки. */
  operation(id: string): Promise<CoreOperationState>;
  /** Список профилей: идентификатор и заголовок. */
  listProfiles(): Promise<CoreProfileRef[]>;
  /** Настройки оболочки: автозапуск и сворачивание в трей. */
  readShellSettings(): Promise<CoreShellSettings>;
}

/** Ошибка запроса к ядру с кодом из тела ошибки (для сообщения пользователю). */
export class CoreRequestError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, technical = '') {
    super(technical !== '' ? technical : code);
    this.name = 'CoreRequestError';
    this.status = status;
    this.code = code;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function errorCodeOf(json: unknown, fallback: string): string {
  if (isRecord(json) && isRecord(json['error'])) {
    const code = json['error']['code'];
    if (typeof code === 'string' && code !== '') {
      return code;
    }
  }
  return fallback;
}

function readTicket(json: unknown): string | null {
  if (isRecord(json) && typeof json['ticket'] === 'string' && json['ticket'] !== '') {
    return json['ticket'];
  }
  return null;
}

function ensureOk(response: CoreResponse, what: string): unknown {
  if (response.status < 200 || response.status >= 300) {
    throw new CoreRequestError(
      response.status,
      errorCodeOf(response.json, 'request.http_error'),
      `${what} failed with status ${response.status}`,
    );
  }
  return response.json;
}

export function createCoreSession(options: CoreSessionOptions): CoreSession {
  const { port, bootstrapToken } = options;
  let cookie: string | null = null;
  let exchanging: Promise<void> | null = null;

  function rawRequest(
    method: string,
    path: string,
    body: unknown,
    extraHeaders: Record<string, string>,
  ): Promise<CoreResponse> {
    return new Promise((resolve, reject) => {
      const payload = body === undefined ? undefined : JSON.stringify(body);
      const headers: Record<string, string> = {
        ...extraHeaders,
        [STATE_HEADER]: STATE_HEADER_VALUE,
      };
      if (payload !== undefined) {
        headers['Content-Type'] = 'application/json';
        headers['Content-Length'] = String(Buffer.byteLength(payload));
      }
      const request = http.request(
        {
          host: '127.0.0.1',
          port,
          method,
          path,
          headers,
          timeout: REQUEST_TIMEOUT_MS,
        },
        (response) => {
          const chunks: Buffer[] = [];
          response.on('data', (chunk: Buffer) => {
            chunks.push(chunk);
          });
          response.on('end', () => {
            const text = Buffer.concat(chunks).toString('utf8');
            let json: unknown = null;
            if (text.length > 0) {
              try {
                json = JSON.parse(text);
              } catch {
                json = null;
              }
            }
            resolve({ status: response.statusCode ?? 0, headers: response.headers, json });
          });
        },
      );
      request.on('timeout', () => {
        request.destroy(new Error('core request timed out'));
      });
      request.on('error', (error: Error) => {
        reject(new CoreRequestError(0, 'request.failed', error.message));
      });
      if (payload !== undefined) {
        request.write(payload);
      }
      request.end();
    });
  }

  function extractCookie(headers: http.IncomingHttpHeaders): string | null {
    const raw = headers['set-cookie'];
    const values = Array.isArray(raw) ? raw : raw === undefined ? [] : [raw];
    for (const value of values) {
      const pair = (value.split(';', 1)[0] ?? '').trim();
      if (pair.startsWith(`${SESSION_COOKIE}=`)) {
        return pair;
      }
    }
    return null;
  }

  async function issueTicket(): Promise<string> {
    const ticketResponse = await rawRequest(
      'POST',
      TICKET_ISSUE_PATH,
      {},
      { [BOOTSTRAP_HEADER]: bootstrapToken },
    );
    if (ticketResponse.status !== 200) {
      throw new CoreRequestError(
        ticketResponse.status,
        errorCodeOf(ticketResponse.json, 'auth.ticket_invalid'),
        `ticket issue failed with status ${ticketResponse.status}`,
      );
    }
    const ticket = readTicket(ticketResponse.json);
    if (ticket === null) {
      throw new CoreRequestError(
        ticketResponse.status,
        'auth.ticket_invalid',
        'ticket response malformed',
      );
    }
    return ticket;
  }

  async function renewSession(): Promise<void> {
    const ticket = await issueTicket();
    const exchange = await rawRequest('POST', TICKET_EXCHANGE_PATH, { ticket }, {});
    if (exchange.status !== 204 && exchange.status !== 200) {
      throw new CoreRequestError(
        exchange.status,
        errorCodeOf(exchange.json, 'auth.ticket_invalid'),
        `ticket exchange failed with status ${exchange.status}`,
      );
    }
    const next = extractCookie(exchange.headers);
    if (next === null) {
      throw new CoreRequestError(exchange.status, 'auth.required', 'session cookie missing');
    }
    cookie = next;
  }

  async function ensureSession(force: boolean): Promise<void> {
    if (!force && cookie !== null) {
      return;
    }
    if (force) {
      cookie = null;
    }
    while (cookie === null) {
      let current = exchanging;
      if (current === null) {
        const run = renewSession();
        exchanging = run;
        const tracked = run.finally(() => {
          if (exchanging === run) {
            exchanging = null;
          }
        });
        // Отказ получит тот, кто ждёт tracked; здесь только снятие отметки обмена.
        void tracked.catch(() => undefined);
        current = tracked;
      }
      await current;
    }
  }

  function cookieHeaders(): Record<string, string> {
    const headers: Record<string, string> = {};
    if (cookie !== null) {
      headers['Cookie'] = cookie;
    }
    return headers;
  }

  async function send(method: string, path: string, body?: unknown): Promise<CoreResponse> {
    await ensureSession(false);
    let response = await rawRequest(method, path, body, cookieHeaders());
    if (response.status === 401 || response.status === 403) {
      await ensureSession(true);
      response = await rawRequest(method, path, body, cookieHeaders());
    }
    return response;
  }

  return {
    request: send,
    issueTicket,

    async launchProfile(id) {
      const response = await send('POST', `/api/v1/profiles/${encodeURIComponent(id)}/launch`);
      const json = ensureOk(response, 'profile launch');
      if (isRecord(json) && typeof json['id'] === 'string' && json['id'] !== '') {
        return json['id'];
      }
      throw new CoreRequestError(response.status, 'request.invalid', 'launch response malformed');
    },

    async operation(id) {
      const response = await send('GET', `/api/v1/operations/${encodeURIComponent(id)}`);
      const json = ensureOk(response, 'operation');
      if (!isRecord(json) || typeof json['status'] !== 'string') {
        throw new CoreRequestError(
          response.status,
          'request.invalid',
          'operation response malformed',
        );
      }
      return { status: json['status'], error: json['error'] ?? null };
    },

    async listProfiles() {
      const response = await send('GET', '/api/v1/profiles');
      const json = ensureOk(response, 'profiles');
      const items = Array.isArray(json) ? json : [];
      const profiles: CoreProfileRef[] = [];
      for (const item of items) {
        if (!isRecord(item) || !isRecord(item['profile'])) {
          continue;
        }
        const profile = item['profile'];
        const id = profile['id'];
        if (typeof id !== 'string' || id === '') {
          continue;
        }
        const title = profile['title'];
        profiles.push({
          id,
          title: typeof title === 'string' && title !== '' ? title : id,
        });
      }
      return profiles;
    },

    async readShellSettings() {
      const response = await send('GET', '/api/v1/settings');
      const json = ensureOk(response, 'settings');
      if (!isRecord(json)) {
        throw new CoreRequestError(
          response.status,
          'request.invalid',
          'settings response malformed',
        );
      }
      const shell = isRecord(json['shell']) ? json['shell'] : {};
      return {
        autostart: typeof shell['autostart'] === 'boolean' ? shell['autostart'] : false,
        closeToTray: typeof shell['closeToTray'] === 'boolean' ? shell['closeToTray'] : true,
      };
    },
  };
}
