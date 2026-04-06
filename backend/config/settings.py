from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import yaml


@dataclass(slots=True)
class AppConfig:
    symbol: str
    market: str
    timeframe: str
    history_limit: int
    evaluate_on_close_only: bool
    state_file: Path


@dataclass(slots=True)
class ExchangeConfig:
    name: str
    rest_base_url: str
    websocket_base_url: str


@dataclass(slots=True)
class TelegramConfig:
    enabled: bool
    bot_token: str | None
    chat_id: str | None


@dataclass(slots=True)
class StrategyConfig:
    name: str
    params: dict[str, Any]


@dataclass(slots=True)
class Settings:
    app: AppConfig
    exchange: ExchangeConfig
    telegram: TelegramConfig
    strategy: StrategyConfig


def load_settings(config_path: str | Path | None = None) -> Settings:
    backend_dir = Path(__file__).resolve().parents[1]
    settings_path = Path(config_path) if config_path else backend_dir / "config" / "settings.yaml"

    with settings_path.open("r", encoding="utf-8") as handle:
        data = yaml.safe_load(handle)

    app_data = data["app"]
    exchange_data = data["exchange"]
    telegram_data = data.get("telegram", {})
    strategy_data = data["strategy"]

    return Settings(
        app=AppConfig(
            symbol=app_data["symbol"],
            market=app_data["market"],
            timeframe=app_data["timeframe"],
            history_limit=int(app_data["history_limit"]),
            evaluate_on_close_only=bool(app_data["evaluate_on_close_only"]),
            state_file=backend_dir / app_data["state_file"],
        ),
        exchange=ExchangeConfig(
            name=exchange_data["name"],
            rest_base_url=exchange_data["rest_base_url"],
            websocket_base_url=exchange_data["websocket_base_url"],
        ),
        telegram=TelegramConfig(
            enabled=bool(telegram_data.get("enabled", False)),
            bot_token=os.getenv("TELEGRAM_BOT_TOKEN"),
            chat_id=os.getenv("TELEGRAM_CHAT_ID"),
        ),
        strategy=StrategyConfig(
            name=strategy_data["name"],
            params=dict(strategy_data.get("params", {})),
        ),
    )
