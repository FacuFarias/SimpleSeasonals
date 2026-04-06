from __future__ import annotations

from dataclasses import asdict, dataclass
from datetime import datetime

from backend.backtesting_python.data_loader import Candle


@dataclass(slots=True)
class FirstCandleColorIntradayParams:
    use_longs: bool = True
    use_shorts: bool = True


def warmup_bars(_: FirstCandleColorIntradayParams) -> int:
    return 0


def params_to_dict(params: FirstCandleColorIntradayParams) -> dict[str, int | float | bool]:
    return asdict(params)


def candle_session_key(candle: Candle) -> str:
    return parse_candle_timestamp(candle).date().isoformat()


def parse_candle_timestamp(candle: Candle) -> datetime:
    return datetime.fromisoformat(candle.timestamp)