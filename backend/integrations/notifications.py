from __future__ import annotations

from dataclasses import dataclass

import requests


@dataclass(slots=True)
class TelegramNotifier:
    enabled: bool
    bot_token: str | None
    chat_id: str | None

    def send(self, message: str) -> None:
        if not self.enabled:
            return
        if not self.bot_token or not self.chat_id:
            raise ValueError("Telegram is enabled but bot token or chat id is missing")

        response = requests.post(
            f"https://api.telegram.org/bot{self.bot_token}/sendMessage",
            json={"chat_id": self.chat_id, "text": message},
            timeout=15,
        )
        response.raise_for_status()
