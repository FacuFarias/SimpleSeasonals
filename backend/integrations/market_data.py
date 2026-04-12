from __future__ import annotations

import json
import math
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any

import requests
import websocket
import yfinance as yf

from backend.backtesting_python.download_yahoo_ohlcv import normalize_interval, normalize_timestamp


@dataclass(slots=True)
class KlineEvent:
    symbol: str
    timeframe: str
    open_time: int
    close_time: int
    open_price: float
    high_price: float
    low_price: float
    close_price: float
    volume: float
    is_closed: bool


class BinanceFuturesClient:
    def __init__(self, rest_base_url: str, websocket_base_url: str, symbol: str, timeframe: str) -> None:
        self._rest_base_url = rest_base_url.rstrip("/")
        self._websocket_base_url = websocket_base_url.rstrip("/")
        self._symbol = symbol.upper()
        self._timeframe = timeframe.lower()

    @property
    def stream_url(self) -> str:
        stream_name = f"{self._symbol.lower()}@kline_{self._timeframe}"
        return f"{self._websocket_base_url}/{stream_name}"

    def fetch_klines(self, limit: int = 300) -> list[dict[str, Any]]:
        response = requests.get(
            f"{self._rest_base_url}/fapi/v1/klines",
            params={"symbol": self._symbol, "interval": self._timeframe, "limit": limit},
            timeout=15,
        )
        response.raise_for_status()
        rows = response.json()
        candles: list[dict[str, Any]] = []
        for row in rows:
            candles.append(
                {
                    "open_time": int(row[0]),
                    "open": float(row[1]),
                    "high": float(row[2]),
                    "low": float(row[3]),
                    "close": float(row[4]),
                    "volume": float(row[5]),
                    "close_time": int(row[6]),
                    "is_closed": True,
                }
            )
        return candles

    def listen(self, on_event) -> None:
        def handle_message(_: websocket.WebSocketApp, message: str) -> None:
            payload = json.loads(message)
            event = self._parse_kline_event(payload)
            on_event(event)

        ws = websocket.WebSocketApp(self.stream_url, on_message=handle_message)
        ws.run_forever(ping_interval=20, ping_timeout=10)

    def _parse_kline_event(self, payload: dict[str, Any]) -> KlineEvent:
        kline = payload["k"]
        return KlineEvent(
            symbol=str(payload["s"]),
            timeframe=str(kline["i"]),
            open_time=int(kline["t"]),
            close_time=int(kline["T"]),
            open_price=float(kline["o"]),
            high_price=float(kline["h"]),
            low_price=float(kline["l"]),
            close_price=float(kline["c"]),
            volume=float(kline["v"]),
            is_closed=bool(kline["x"]),
        )


class YahooFinanceClient:
    def __init__(self, symbol: str, timeframe: str) -> None:
        self._symbol = symbol.upper()
        self._timeframe = timeframe.lower()
        self._interval_label, self._yf_interval = normalize_interval(self._timeframe)

    def fetch_klines(self, limit: int = 300) -> list[dict[str, Any]]:
        response = yf.download(
            self._symbol,
            period=self._resolve_period(limit),
            interval=self._yf_interval,
            auto_adjust=True,
            progress=False,
            threads=False,
        )
        if response.empty:
            return []

        if getattr(response.columns, "nlevels", 1) > 1:
            response.columns = response.columns.get_level_values(0)

        candles: list[dict[str, Any]] = []
        for timestamp_value, row in response.tail(limit).iterrows():
            timestamp_iso = normalize_timestamp(timestamp_value)
            timestamp_dt = datetime.fromisoformat(timestamp_iso)
            if timestamp_dt.tzinfo is None:
                timestamp_dt = timestamp_dt.replace(tzinfo=timezone.utc)
            else:
                timestamp_dt = timestamp_dt.astimezone(timezone.utc)
            timestamp_ms = int(timestamp_dt.timestamp() * 1000)
            candles.append(
                {
                    "open_time": timestamp_ms,
                    "open": float(row["Open"]),
                    "high": float(row["High"]),
                    "low": float(row["Low"]),
                    "close": float(row["Close"]),
                    "volume": float(row["Volume"]),
                    "close_time": timestamp_ms,
                    "is_closed": True,
                }
            )
        return candles

    def _resolve_period(self, limit: int) -> str:
        if self._interval_label == "1d":
            required_years = max(2, math.ceil(max(limit, 1) / 240) + 1)
            return f"{required_years}y"
        return "60d"
