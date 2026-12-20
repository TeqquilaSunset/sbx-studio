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

import asyncio
import json
from typing import Any, TypeGuard

from fastapi import WebSocket, WebSocketDisconnect

from sbx_studio.pty.service import (
    PTY_INPUT_LIMIT_CHARS,
    PTY_SESSION_NOT_FOUND_CODE,
    PtyControl,
    PtySubscription,
)
from sbx_studio.shared.problems import CodeError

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
        """Полный цикл одного соединения: приём, повтор, вывод, ввод и закрытие."""
        await websocket.accept()
        try:
            subscription = self._service.subscribe(session_id)
        except CodeError:
            await self._send_not_found(websocket, session_id)
            await websocket.close(code=CLOSE_SESSION_NOT_FOUND)
            return

        outgoing: asyncio.Queue[dict[str, Any]] = asyncio.Queue()
        writer: asyncio.Task[None] | None = None
        reader: asyncio.Task[None] | None = None
        try:
            try:
                view = self._service.get(session_id)
            except CodeError:
                await self._send_not_found(websocket, session_id)
                await websocket.close(code=CLOSE_SESSION_NOT_FOUND)
                return
            await websocket.send_text(
                json.dumps(
                    {"type": "ready", "session": view.model_dump(mode="json", by_alias=True)},
                    ensure_ascii=False,
                )
            )
            replay = subscription.replay
            if replay:
                await websocket.send_text(
                    json.dumps({"type": "output", "data": replay}, ensure_ascii=False)
                )
            loop = asyncio.get_running_loop()
            writer = loop.create_task(self._write_loop(websocket, subscription, outgoing))
            reader = loop.create_task(self._read_loop(websocket, session_id, outgoing))
            await asyncio.wait({writer, reader}, return_when=asyncio.FIRST_COMPLETED)
        except WebSocketDisconnect:
            pass
        finally:
            subscription.close()
            tasks = [task for task in (writer, reader) if task is not None]
            for task in tasks:
                if not task.done():
                    task.cancel()
            if tasks:
                await asyncio.gather(*tasks, return_exceptions=True)

    async def _send_not_found(self, websocket: WebSocket, session_id: str) -> None:
        """Сообщение об отсутствии сеанса перед закрытием кодом 4404."""
        try:
            await websocket.send_text(
                json.dumps(
                    {
                        "type": "error",
                        "code": PTY_SESSION_NOT_FOUND_CODE,
                        "params": {"id": session_id},
                    },
                    ensure_ascii=False,
                )
            )
        except WebSocketDisconnect:
            return

    async def _write_loop(
        self,
        websocket: WebSocket,
        subscription: PtySubscription,
        outgoing: asyncio.Queue[dict[str, Any]],
    ) -> None:
        """Вывод сеанса и ответы на ping; завершение — по exit или переполнению."""
        receive_task = asyncio.create_task(subscription.receive())
        outgoing_task = asyncio.create_task(outgoing.get())
        try:
            while True:
                try:
                    if subscription.overflow:
                        await websocket.close(code=CLOSE_SLOW_CLIENT)
                        return
                    done, _ = await asyncio.wait(
                        {receive_task, outgoing_task},
                        return_when=asyncio.FIRST_COMPLETED,
                    )
                    if outgoing_task in done:
                        item = outgoing_task.result()
                        await websocket.send_text(json.dumps(item, ensure_ascii=False))
                        outgoing_task = asyncio.create_task(outgoing.get())
                    if receive_task in done:
                        message = receive_task.result()
                        if message is None:
                            await websocket.close(code=CLOSE_DONE)
                            return
                        await websocket.send_text(message)
                        payload = json.loads(message)
                        if payload.get("type") == "exit":
                            await websocket.close(code=CLOSE_DONE)
                            return
                        receive_task = asyncio.create_task(subscription.receive())
                except (WebSocketDisconnect, RuntimeError):
                    return
        finally:
            for task in (receive_task, outgoing_task):
                if not task.done():
                    task.cancel()

    async def _read_loop(
        self,
        websocket: WebSocket,
        session_id: str,
        outgoing: asyncio.Queue[dict[str, Any]],
    ) -> None:
        """Сообщения клиента: ввод, размер и ping; кривые игнорируются."""
        while True:
            try:
                raw = await websocket.receive_text()
            except WebSocketDisconnect:
                return
            if len(raw) > PTY_INPUT_LIMIT_CHARS:
                await websocket.close(code=CLOSE_INPUT_TOO_LARGE)
                return
            message = self._parse(raw)
            if message is None:
                continue
            kind = message.get("type")
            if kind == "input":
                data = message.get("data")
                if not isinstance(data, str):
                    continue
                self._service.input(session_id, data)
            elif kind == "resize":
                rows = message.get("rows")
                cols = message.get("cols")
                if _is_int(rows) and _is_int(cols):
                    self._service.resize(session_id, rows, cols)
            elif kind == "ping":
                outgoing.put_nowait({"type": "pong"})

    def _parse(self, raw: str) -> dict[str, Any] | None:
        try:
            message = json.loads(raw)
        except json.JSONDecodeError:
            return None
        return message if isinstance(message, dict) else None


def _is_int(value: object) -> TypeGuard[int]:
    """Целое число, а не булево (``bool`` — подвид ``int`` в Python)."""
    return isinstance(value, int) and not isinstance(value, bool)


__all__ = [
    "CLOSE_DONE",
    "CLOSE_INPUT_TOO_LARGE",
    "CLOSE_SESSION_NOT_FOUND",
    "CLOSE_SLOW_CLIENT",
    "PtyStream",
]
