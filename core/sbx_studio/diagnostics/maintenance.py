"""Выход из Docker, обновление и сброс ``sbx``: коды контракта (T-3.6.5, T-3.6.8, T-3.6.6).

Три действия обслуживания, каждое — операцией с журналом и с подтверждением
в интерфейсе:

- выход (FR-DIA-12): ``sbx logout --yes`` останавливает работающие песочницы
  и отзывает вход в Docker;
- обновление (FR-DIA-10): ``sbx update --yes`` ставит обновление, которое демон
  скачал и проверил, и перезапускает демон — работающие песочницы останавливаются;
- сброс (FR-DIA-08, третий класс опасности): ``sbx reset --force`` возвращает
  ``sbx`` в состояние после установки — песочницы, образы, шаблоны, политика,
  SSH-настройка, ключи (если не сохранены), вход и сам демон удаляются; после
  сброса мастер первого запуска доводит окружение до готовности.
"""

from __future__ import annotations

LOGOUT_FAILED_CODE = "logout.failed"
UPDATE_FAILED_CODE = "update.failed"
RESET_FAILED_CODE = "reset.failed"

#: Заголовки шагов операций ``system.logout``, ``system.update`` и ``system.reset``.
LOGOUT_STEP_CODES = ("step.logout.command", "step.logout.verify")
UPDATE_STEP_CODES = ("step.update.command", "step.update.wait", "step.update.verify")
RESET_STEP_CODES = ("step.reset.command", "step.reset.verify", "step.reset.refresh")

__all__ = [
    "LOGOUT_FAILED_CODE",
    "LOGOUT_STEP_CODES",
    "RESET_FAILED_CODE",
    "RESET_STEP_CODES",
    "UPDATE_FAILED_CODE",
    "UPDATE_STEP_CODES",
]
