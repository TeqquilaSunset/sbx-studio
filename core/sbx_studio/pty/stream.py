"""WebSocket сеанса терминала: `/pty/sessions/{id}` (FR-SBX-08, T-3.3.2; 10.60).

Протокол (JSON-сообщения). Сервер → клиент: `{"type":"ready","session":{…}}`,
`{"type":"output","data":"…"}` (сначала повтор буфера, затем живой вывод),
`{"type":"exit","code":0}` (затем закрытие 1000), `{"type":"pong"}`; нет сеанса —
`{"type":"error","code":"pty.session_not_found","params":{"id":"…"}}` и закрытие
кодом 4404. Клиент → сервер: `{"type":"input","data":"…"}`,
`{"type":"resize","rows":24,"cols":80}`, `{"type":"ping"}`. Медленный клиент
закрывается кодом 1013 — как у `/events`; сообщение длиннее предела — кодом 1009.
Проверки Origin и cookie при установке соединения делает корень композиции.
"""

from __future__ import annotations

from fastapi import WebSocket

from sbx_studio.pty.service import PtyControl

#: Коды закрытия: 4404 — нет сеанса, 1009 — сообщение длиннее предела,
#: 1013 — медленный клиент, 1000 — сеанс завершён.
CLOSE_SESSION_NOT_FOUND = 4404
CLOSE_INPUT_TOO_LARGE = 1009
CLOSE_SLOW_CLIENT = 1013
CLOSE_DONE = 1000


class PtyStream:
    """Ведёт одно соединение: приём, повтор буфера, доставка вывода, закрытие."""

    def __init__(self, service: PtyControl) -> None:
        self._service = service

    async def handle(self, websocket: WebSocket, session_id: str) -> None:
        """Полный цикл одного соединения. Скелет контракта: реализация — задача пакета."""
        del session_id
        await websocket.accept()
        await websocket.close(code=1011)


__all__ = [
    "CLOSE_DONE",
    "CLOSE_INPUT_TOO_LARGE",
    "CLOSE_SESSION_NOT_FOUND",
    "CLOSE_SLOW_CLIENT",
    "PtyStream",
]
