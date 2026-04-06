from __future__ import annotations

import logging
import threading

from backend.algorithms.engine import build_strategy_engine
from backend.integrations.market_data import BinanceFuturesClient
from backend.integrations.notifications import TelegramNotifier
from backend.persistence.database import get_enabled_algorithms, get_telegram_delivery_config, insert_signal, update_runtime_state


LOGGER = logging.getLogger(__name__)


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
        delivery = get_telegram_delivery_config(self._database_url)
        for algorithm in get_enabled_algorithms(self._database_url):
            self._process_algorithm(algorithm, delivery)

    def _run_loop(self) -> None:
        while not self._stop_event.is_set():
            try:
                self.run_once()
            except Exception:
                LOGGER.exception("Unexpected runtime loop failure")
            self._stop_event.wait(self._poll_interval_seconds)

    def _process_algorithm(self, algorithm: dict, delivery: dict) -> None:
        try:
            if not str(algorithm.get("symbol") or "").strip() or not str(algorithm.get("timeframe") or "").strip():
                return
            client = BinanceFuturesClient(
                rest_base_url="https://fapi.binance.com",
                websocket_base_url="wss://fstream.binance.com/ws",
                symbol=str(algorithm["symbol"]),
                timeframe=str(algorithm["timeframe"]),
            )
            candles = client.fetch_klines(limit=int(algorithm["history_limit"]))
            if not candles:
                return
            latest_close_time = int(candles[-1]["close_time"])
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
            signal = engine.evaluate(candles)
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
                f"price={signal.price:.2f} | close_time={signal.close_time} | {signal.reason}"
            )
            self._send_telegram_message(delivery, message)
            insert_signal(
                self._database_url,
                algorithm_slug=str(algorithm["slug"]),
                symbol=signal.symbol,
                timeframe=signal.timeframe,
                action=signal.action,
                reason=signal.reason,
                price=signal.price,
                close_time=signal.close_time,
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
            notifier = TelegramNotifier(
                enabled=True,
                bot_token=bot_token,
                chat_id=str(chat.get("chat_id") or "").strip(),
            )
            notifier.send(message)
