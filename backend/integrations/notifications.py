from __future__ import annotations

from dataclasses import dataclass
import os
import smtplib
from email.message import EmailMessage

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


@dataclass(slots=True)
class EmailNotifier:
    enabled: bool
    smtp_host: str | None = None
    smtp_port: int | None = None
    smtp_username: str | None = None
    smtp_password: str | None = None
    use_tls: bool = True
    use_ssl: bool = False
    from_address: str | None = None

    def send(self, subject: str, message: str, recipients: list[str]) -> None:
        if not self.enabled:
            return
        active_recipients = [item.strip() for item in recipients if str(item or "").strip()]
        smtp_host = str(self.smtp_host or os.getenv("SMTP_HOST") or "").strip()
        smtp_port = int(self.smtp_port or int(os.getenv("SMTP_PORT") or (465 if self.use_ssl else 587)))
        from_address = str(self.from_address or os.getenv("SMTP_FROM") or "").strip()
        username = str(self.smtp_username or os.getenv("SMTP_USERNAME") or "").strip()
        password = str(self.smtp_password or os.getenv("SMTP_PASSWORD") or "").strip()
        if not active_recipients:
            raise ValueError("Email habilitado sin destinatarios")
        if not smtp_host:
            raise ValueError("SMTP_HOST no esta configurado")
        if not from_address:
            raise ValueError("SMTP_FROM no esta configurado")

        email = EmailMessage()
        email["Subject"] = subject
        email["From"] = from_address
        email["To"] = ", ".join(active_recipients)
        email.set_content(message)

        if self.use_ssl:
            with smtplib.SMTP_SSL(smtp_host, smtp_port, timeout=15) as client:
                if username:
                    client.login(username, password)
                client.send_message(email)
            return

        with smtplib.SMTP(smtp_host, smtp_port, timeout=15) as client:
            if self.use_tls:
                client.starttls()
            if username:
                client.login(username, password)
            client.send_message(email)
