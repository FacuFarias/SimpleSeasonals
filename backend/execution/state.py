from __future__ import annotations

from collections import deque
from dataclasses import dataclass


@dataclass(slots=True)
class Candle:
    open_time: int
    close_time: int
    open: float
    high: float
    low: float
    close: float
    volume: float
    is_closed: bool = True


class CandleManager:
    def __init__(self, maxlen: int = 500) -> None:
        self._candles: deque[Candle] = deque(maxlen=maxlen)

    def seed(self, rows: list[dict]) -> None:
        for row in rows:
            self._candles.append(
                Candle(
                    open_time=int(row["open_time"]),
                    close_time=int(row["close_time"]),
                    open=float(row["open"]),
                    high=float(row["high"]),
                    low=float(row["low"]),
                    close=float(row["close"]),
                    volume=float(row["volume"]),
                    is_closed=bool(row.get("is_closed", True)),
                )
            )

    def update_from_stream(self, row: dict) -> Candle:
        candle = Candle(
            open_time=int(row["open_time"]),
            close_time=int(row["close_time"]),
            open=float(row["open"]),
            high=float(row["high"]),
            low=float(row["low"]),
            close=float(row["close"]),
            volume=float(row["volume"]),
            is_closed=bool(row.get("is_closed", False)),
        )

        if self._candles and self._candles[-1].open_time == candle.open_time:
            self._candles[-1] = candle
        else:
            self._candles.append(candle)
        return candle

    def to_ohlcv(self) -> list[dict[str, float | int | bool]]:
        return [
            {
                "open_time": candle.open_time,
                "close_time": candle.close_time,
                "open": candle.open,
                "high": candle.high,
                "low": candle.low,
                "close": candle.close,
                "volume": candle.volume,
                "is_closed": candle.is_closed,
            }
            for candle in self._candles
        ]

    @property
    def candles(self) -> list[Candle]:
        return list(self._candles)
