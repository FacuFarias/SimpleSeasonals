from __future__ import annotations

from dataclasses import asdict, dataclass
from datetime import datetime

from backend.backtesting_python.data_loader import Candle


@dataclass(slots=True)
class FirstCandleAtrIntradayParams:
    use_longs: bool = True
    use_shorts: bool = True
    atr_length: int = 14
    min_first_candle_atr_ratio: float = 0.8
    atr_target_mult: float = 1.5
    require_breakout: bool = True


def warmup_bars(params: FirstCandleAtrIntradayParams) -> int:
    return max(0, int(params.atr_length) - 1)


def params_to_dict(params: FirstCandleAtrIntradayParams) -> dict[str, int | float | bool]:
    return asdict(params)


def candle_session_key(candle: Candle) -> str:
    return parse_candle_timestamp(candle).date().isoformat()


def parse_candle_timestamp(candle: Candle) -> datetime:
    return datetime.fromisoformat(candle.timestamp)