// Домен псевдотерминала (T-3.3.3, FR-SBX-08): сеансы терминала песочницы —
// открыть или подключиться, список, закрыть и само подключение к выводу по
// WebSocket `/api/v1/pty/sessions/{id}` (10.60). Один интерфейс — две
// реализации: HTTP поверх типизированного клиента ядра и режим-заглушка.
// Скелет контракта: реализации приходят задачей пакета.

import type {
  PtyAttachment,
  PtyAttachmentHandlers,
  PtyOpenBody,
  PtySessionView,
} from '../contracts'

export type {
  PtyAttachment,
  PtyAttachmentHandlers,
  PtyConnectionState,
  PtyOpenBody,
  PtySessionKind,
  PtySessionView,
  PtyState,
} from '../contracts'

/** Поверхность домена: её реализуют HTTP-клиент и режим-заглушка */
export interface PtyApi {
  /** Открыть сеанс (201) или подключиться к существующему того же вида (200) */
  openSession(sandbox: string, input?: PtyOpenBody): Promise<PtySessionView>
  /** Сеансы песочницы — открытые и завершённые, не закрытые вручную */
  listSessions(sandbox: string): Promise<PtySessionView[]>
  /** Состояние сеанса */
  getSession(sessionId: string): Promise<PtySessionView>
  /** Закрыть сеанс: Ctrl+C и закрытие без сирот; ответ — последнее состояние */
  closeSession(sessionId: string): Promise<PtySessionView>
  /** Подключение к выводу сеанса: единственное место с `new WebSocket(` после `client.ts` */
  attach(sessionId: string, handlers: PtyAttachmentHandlers): PtyAttachment
}
