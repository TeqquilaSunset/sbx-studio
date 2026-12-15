"""Адаптер sbx CLI: вызовы, разбор ответов, записанные ответы, поддельный sbx.

Публичный интерфейс (по нему кодируют другие модули):
- ``SbxClient`` и ``SbxApi`` — единственная точка вызова CLI и общий протокол с подделкой;
- ``FakeSbx`` — та же интерфейсная функция на записанных ответах (демо-режим, тесты);
- ``RecordStore`` / ``SbxRecord`` — записи fixtures/sbx;
- ``Capabilities`` — возможности установленной версии, кеш по client.version;
- ``SbxError`` — ошибка вызова/разбора с кодом для интерфейса.

Опрос по подписке (песочницы 3 с, разрешения 5 с) — общий, в пакете events
(``sbx_studio.events.polling``).
"""

from sbx_studio.sbx.capabilities import Capabilities, CapabilitySnapshot
from sbx_studio.sbx.client import SbxApi, SbxClient
from sbx_studio.sbx.fake import FakeSbx
from sbx_studio.sbx.fixtures import RecordStore, SbxRecord
from sbx_studio.sbx.parsers import SbxError

__all__ = [
    "Capabilities",
    "CapabilitySnapshot",
    "FakeSbx",
    "RecordStore",
    "SbxApi",
    "SbxClient",
    "SbxError",
    "SbxRecord",
]
