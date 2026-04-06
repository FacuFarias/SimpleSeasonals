from __future__ import annotations

from dataclasses import asdict, dataclass
from datetime import datetime

from backend.backtesting_python.data_loader import Candle


@dataclass(slots=True)
class FirstCandleEmaIntradayParams:
    use_longs: bool = True
    use_shorts: bool = True
    ema_length: int = 20


def warmup_bars(params: FirstCandleEmaIntradayParams) -> int:
    return max(0, int(params.ema_length) - 1)


def params_to_dict(params: FirstCandleEmaIntradayParams) -> dict[str, int | float | bool]:
    return asdict(params)


def candle_session_key(candle: Candle) -> str:
    return parse_candle_timestamp(candle).date().isoformat()


def parse_candle_timestamp(candle: Candle) -> datetime:
    return datetime.fromisoformat(candle.timestamp)