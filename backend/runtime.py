from __future__ import annotations

from datetime import UTC, datetime, timedelta
import logging
import os
import threading

from backend.algorithms.engine import build_strategy_engine
from backend.integrations.market_data import BinanceFuturesClient, YahooFinanceClient
from backend.integrations.notifications import EmailNotifier, TelegramNotifier
from backend.persistence.database import get_alert_delivery_configs, get_enabled_algorithms, insert_signal, update_runtime_state


LOGGER = logging.getLogger(__name__)


def _build_market_data_client(algorithm: dict):
    market = str(algorithm.get("market") or "").strip().lower()
    if market == "yahoo":
        return YahooFinanceClient(
            symbol=str(algorithm["symbol"]),
            timeframe=str(algorithm["timeframe"]),
        )
    return BinanceFuturesClient(
        rest_base_url="https://fapi.binance.com",
        websocket_base_url="wss://fstream.binance.com/ws",
        symbol=str(algorithm["symbol"]),
        timeframe=str(algorithm["timeframe"]),
    )


def _should_evaluate_yahoo_session_start(algorithm: dict, candles: list[dict]) -> bool:
    if not candles:
        return False
    if str(algorithm.get("market") or "").strip().lower() != "yahoo":
        return False
    if str(algorithm.get("timeframe") or "").strip().lower() != "1d":
        return False

    latest_close_dt = datetime.fromtimestamp(int(candles[-1]["close_time"]) / 1000, tz=UTC)
    today_utc = datetime.now(tz=UTC).date()
    return latest_close_dt.date() < today_utc


def _build_session_start_candles(candles: list[dict]) -> tuple[list[dict], int]:
    latest_candle = candles[-1]
    latest_close_dt = datetime.fromtimestamp(int(latest_candle["close_time"]) / 1000, tz=UTC)
    synthetic_dt = (latest_close_dt + timedelta(days=1)).replace(hour=0, minute=0, second=0, microsecond=0)
    synthetic_timestamp = int(synthetic_dt.timestamp() * 1000)
    last_close = float(latest_candle["close"])
    synthetic_candle = {
        "open_time": synthetic_timestamp,
        "open": last_close,
        "high": last_close,
        "low": last_close,
        "close": last_close,
        "volume": 0.0,
        "close_time": synthetic_timestamp,
        "is_closed": False,
    }
    return [*candles, synthetic_candle], synthetic_timestamp


def _build_signal_alarm_label(action: str) -> str:
    normalized_action = str(action or "").strip().lower()
    if normalized_action == "long":
        return "🟢 ENTRY ALARM | BUY TODAY"
    if normalized_action == "short":
        return "🔴 ENTRY ALARM | SHORT TODAY"
    if normalized_action == "flat":
        return "⚪ EXIT ALARM | CLOSE TODAY"
    return "🔔 SIGNAL ALARM"


class SignalRuntime:
    def __init__(self, database_url: str, poll_interval_seconds: int = 20) -> None:
        self._database_url = database_url
        self._poll_interval_seconds = poll_interval_seconds
        self._stop_event = threading.Event()
        self._thread: threading.Thread | None = None

    def start(self) -> None:
        if self._thread is not None and self._thread.is_alive():
            return
        self._thread = threading.Thread(target=self._run_loop, name="signal-runtime", daemon=True)
        self._thread.start()

    def stop(self) -> None:
        self._stop_event.set()
        if self._thread is not None:
            self._thread.join(timeout=5)

    def run_once(self) -> None:
        for algorithm in get_enabled_algorithms(self._database_url):
            self._process_algorithm(algorithm)

    def _run_loop(self) -> None:
        while not self._stop_event.is_set():
            try:
                self.run_once()
            except Exception:
                LOGGER.exception("Unexpected runtime loop failure")
            self._stop_event.wait(self._poll_interval_seconds)

    def _process_algorithm(self, algorithm: dict) -> None:
        try:
            if not str(algorithm.get("symbol") or "").strip() or not str(algorithm.get("timeframe") or "").strip():
                return
            client = _build_market_data_client(algorithm)
            candles = client.fetch_klines(limit=int(algorithm["history_limit"]))
            if not candles:
                return
            evaluation_candles = candles
            latest_close_time = int(candles[-1]["close_time"])
            if _should_evaluate_yahoo_session_start(algorithm, candles):
                evaluation_candles, latest_close_time = _build_session_start_candles(candles)
            if algorithm["last_checked_close_time"] == latest_close_time:
                return

            engine = build_strategy_engine(
                name=str(algorithm["engine_name"]),
                symbol=str(algorithm["symbol"]),
                timeframe=str(algorithm["timeframe"]),
                params=dict(algorithm["params"]),
            )
            engine.set_runtime_state(
                action=str(algorithm["last_action"] or "flat"),
                entry_price=(float(algorithm["entry_price"]) if algorithm.get("entry_price") is not None else None),
                entry_close_time=(int(algorithm["entry_close_time"]) if algorithm.get("entry_close_time") is not None else None),
            )
            signal = engine.evaluate(evaluation_candles)
            if signal is None:
                update_runtime_state(
                    self._database_url,
                    str(algorithm["slug"]),
                    last_checked_close_time=latest_close_time,
                    last_error=None,
                )
                return

            message = (
                f"{algorithm['name']} | {signal.symbol} {signal.timeframe} | {signal.action.upper()} | "
                f"price={signal.price:.2f} | {_build_signal_alarm_label(signal.action)} | {signal.reason}"
            )
            delivery_configs = get_alert_delivery_configs(self._database_url, owner_user_id=algorithm.get("owner_user_id"))
            self._send_notifications(delivery_configs, algorithm, message)
            insert_signal(
                self._database_url,
                algorithm_slug=str(algorithm["slug"]),
                symbol=signal.symbol,
                timeframe=signal.timeframe,
                action=signal.action,
                reason=signal.reason,
                price=signal.price,
                close_time=signal.close_time,
                owner_user_id=algorithm.get("owner_user_id"),
            )
            update_runtime_state(
                self._database_url,
                str(algorithm["slug"]),
                last_action=signal.action,
                entry_price=(signal.price if signal.action in {"long", "short"} else None),
                entry_close_time=(signal.close_time if signal.action in {"long", "short"} else None),
                last_checked_close_time=latest_close_time,
                last_signal_close_time=signal.close_time,
                last_error=None,
            )
        except Exception as exc:
            LOGGER.exception("Failed to process algorithm %s", algorithm["slug"])
            update_runtime_state(
                self._database_url,
                str(algorithm["slug"]),
                last_error=str(exc),
            )

    def _send_notifications(self, delivery_configs: list[dict], algorithm: dict, message: str) -> None:
        for config in delivery_configs:
            self._send_telegram_message(config.get("telegram") or {}, message)
            self._send_email_message(config.get("email") or {}, algorithm, message)

    def _send_telegram_message(self, delivery: dict, message: str) -> None:
        if not delivery.get("enabled"):
            return
        bot_token = str(delivery.get("bot_token") or "").strip()
        if not bot_token:
            return
        enabled_chats = [chat for chat in delivery.get("chats", []) if chat.get("enabled")]
        if not enabled_chats:
            return
        for chat in enabled_chats:
            notifier = TelegramNotifier(enabled=True, bot_token=bot_token, chat_id=str(chat.get("chat_id") or "").strip())
            notifier.send(message)

    def _send_email_message(self, delivery: dict, algorithm: dict, message: str) -> None:
        if not delivery.get("enabled"):
            return
        recipients = [str(item.get("email") or "").strip() for item in delivery.get("recipients", []) if item.get("enabled")]
        if not recipients:
            return
        subject_prefix = str(delivery.get("subject_prefix") or "SimpleSeasonal").strip() or "SimpleSeasonal"
        subject = f"{subject_prefix} | {algorithm['name']} | {algorithm['symbol']} {algorithm['timeframe']}"
        notifier = EmailNotifier(
            enabled=True,
            use_tls=str(os.getenv("SMTP_USE_TLS", "true")).strip().lower() in {"1", "true", "yes", "on"},
            use_ssl=str(os.getenv("SMTP_USE_SSL", "false")).strip().lower() in {"1", "true", "yes", "on"},
        )
        notifier.send(subject, message, recipients)
