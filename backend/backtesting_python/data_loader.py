from __future__ import annotations

import csv
from dataclasses import dataclass
from pathlib import Path


@dataclass(slots=True)
class Candle:
    timestamp: str
    open: float
    high: float
    low: float
    close: float
    volume: float


TIMESTAMP_KEYS = ("timestamp", "date", "datetime", "time")


def load_ohlcv_csv(file_path: str | Path) -> list[Candle]:
    path = Path(file_path)
    candles: list[Candle] = []

    with path.open("r", encoding="utf-8-sig", newline="") as handle:
        reader = csv.DictReader(handle)
        if reader.fieldnames is None:
            raise ValueError("CSV file has no header row")

        normalized = {field.lower().strip(): field for field in reader.fieldnames}
        timestamp_column = next((normalized[key] for key in TIMESTAMP_KEYS if key in normalized), None)
        if timestamp_column is None:
            raise ValueError("CSV must contain one of these timestamp columns: timestamp, date, datetime, time")

        required = ("open", "high", "low", "close", "volume")
        missing = [name for name in required if name not in normalized]
        if missing:
            raise ValueError(f"CSV is missing required columns: {', '.join(missing)}")

        for row in reader:
            candles.append(
                Candle(
                    timestamp=str(row[timestamp_column]),
                    open=float(row[normalized["open"]]),
                    high=float(row[normalized["high"]]),
                    low=float(row[normalized["low"]]),
                    close=float(row[normalized["close"]]),
                    volume=float(row[normalized["volume"]]),
                )
            )
    return candles


