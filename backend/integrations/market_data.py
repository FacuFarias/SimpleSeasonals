from __future__ import annotations

import json
from dataclasses import dataclass
from typing import Any

import requests
import websocket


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
