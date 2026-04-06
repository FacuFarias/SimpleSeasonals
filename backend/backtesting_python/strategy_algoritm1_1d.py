from __future__ import annotations

from dataclasses import dataclass, asdict

from backend.backtesting_python.data_loader import Candle
from backend.backtesting_python.indicators import atr, ema, macd, rolling_stddev, rsi, sma


@dataclass(slots=True)
class Algoritm1Params:
    use_longs: bool = True
    use_shorts: bool = True
    bb_length: int = 20
    bb_mult: float = 2.0
    rsi_length: int = 14
    rsi_long_floor: int = 50
    rsi_short_ceiling: int = 50
    atr_length: int = 14
    atr_min_ratio: float = 0.002
    atr_stop_mult: float = 1.6
    atr_target_mult: float = 2.1
    ema_fast_length: int = 9
    ema_slow_length: int = 21
    macd_fast_length: int = 12
    macd_slow_length: int = 26
    macd_signal_length: int = 9
    pullback_lookback: int = 5


@dataclass(slots=True)
class StrategyState:
    basis: list[float | None]
    upper_band: list[float | None]
    lower_band: list[float | None]
    rsi_values: list[float | None]
    atr_values: list[float]
    atr_ratio: list[float]
    ema_fast: list[float]
    ema_slow: list[float]
    macd_line: list[float]
    macd_signal: list[float]
    macd_histogram: list[float]


def build_state(candles: list[Candle], params: Algoritm1Params) -> StrategyState:
    closes = [candle.close for candle in candles]
    highs = [candle.high for candle in candles]
    lows = [candle.low for candle in candles]
    basis = sma(closes, params.bb_length)
    deviation = rolling_stddev(closes, params.bb_length)
    upper_band: list[float | None] = []
    lower_band: list[float | None] = []
    for base_value, deviation_value in zip(basis, deviation, strict=True):
        if base_value is None or deviation_value is None:
            upper_band.append(None)
            lower_band.append(None)
        else:
            upper_band.append(base_value + deviation_value * params.bb_mult)
            lower_band.append(base_value - deviation_value * params.bb_mult)

    rsi_values = rsi(closes, params.rsi_length)
    atr_values = atr(highs, lows, closes, params.atr_length)
    atr_ratio = [0.0 if candle.close == 0 else atr_value / candle.close for candle, atr_value in zip(candles, atr_values, strict=True)]
    ema_fast = ema(closes, params.ema_fast_length)
    ema_slow = ema(closes, params.ema_slow_length)
    macd_line, macd_signal, macd_histogram = macd(closes, params.macd_fast_length, params.macd_slow_length, params.macd_signal_length)
    return StrategyState(
        basis=basis,
        upper_band=upper_band,
        lower_band=lower_band,
        rsi_values=rsi_values,
        atr_values=atr_values,
        atr_ratio=atr_ratio,
        ema_fast=ema_fast,
        ema_slow=ema_slow,
        macd_line=macd_line,
        macd_signal=macd_signal,
        macd_histogram=macd_histogram,
    )


def warmup_bars(params: Algoritm1Params) -> int:
    return max(
        params.bb_length,
        params.rsi_length + 1,
        params.atr_length,
        params.ema_slow_length,
        params.macd_slow_length + params.macd_signal_length,
        params.pullback_lookback,
    ) + 2


def _lowest_low(candles: list[Candle], end_index: int, length: int) -> float:
    start_index = max(0, end_index - length + 1)
    return min(candle.low for candle in candles[start_index : end_index + 1])


def _highest_high(candles: list[Candle], end_index: int, length: int) -> float:
    start_index = max(0, end_index - length + 1)
    return max(candle.high for candle in candles[start_index : end_index + 1])


def evaluate_signals(candles: list[Candle], state: StrategyState, params: Algoritm1Params, index: int, position: int) -> dict[str, bool]:
    basis = state.basis[index]
    upper_band = state.upper_band[index]
    lower_band = state.lower_band[index]
    rsi_value = state.rsi_values[index]

    if basis is None or upper_band is None or lower_band is None or rsi_value is None:
        return {
            "long_signal": False,
            "short_signal": False,
            "exit_long_signal": False,
            "exit_short_signal": False,
            "long_stop": False,
            "long_target": False,
            "short_stop": False,
            "short_target": False,
        }

    close = candles[index].close
    volatility_ok = state.atr_ratio[index] >= params.atr_min_ratio
    trend_bullish = state.ema_fast[index] > state.ema_slow[index] and close > state.ema_slow[index]
    trend_bearish = state.ema_fast[index] < state.ema_slow[index] and close < state.ema_slow[index]
    recent_pullback_long = _lowest_low(candles, index, params.pullback_lookback) <= basis
    recent_pullback_short = _highest_high(candles, index, params.pullback_lookback) >= basis
    macd_bullish = _cross_over(state.macd_line, state.macd_signal, index) or (state.macd_line[index] > state.macd_signal[index] and state.macd_histogram[index] > state.macd_histogram[index - 1])
    macd_bearish = _cross_under(state.macd_line, state.macd_signal, index) or (state.macd_line[index] < state.macd_signal[index] and state.macd_histogram[index] < state.macd_histogram[index - 1])
    rsi_bullish = rsi_value >= params.rsi_long_floor and rsi_value < 72
    rsi_bearish = rsi_value <= params.rsi_short_ceiling and rsi_value > 28

    long_signal = params.use_longs and position <= 0 and trend_bullish and volatility_ok and recent_pullback_long and macd_bullish and rsi_bullish
    short_signal = params.use_shorts and position >= 0 and trend_bearish and volatility_ok and recent_pullback_short and macd_bearish and rsi_bearish
    exit_long_signal = position > 0 and (close >= upper_band or (not trend_bullish) or _cross_under(state.macd_line, state.macd_signal, index) or rsi_value < 48)
    exit_short_signal = position < 0 and (close <= lower_band or (not trend_bearish) or _cross_over(state.macd_line, state.macd_signal, index) or rsi_value > 52)

    return {
        "long_signal": long_signal,
        "short_signal": short_signal,
        "exit_long_signal": exit_long_signal,
        "exit_short_signal": exit_short_signal,
    }


def _cross_over(first: list[float], second: list[float], index: int) -> bool:
    if index == 0:
        return False
    return first[index] > second[index] and first[index - 1] <= second[index - 1]


def _cross_under(first: list[float], second: list[float], index: int) -> bool:
    if index == 0:
        return False
    return first[index] < second[index] and first[index - 1] >= second[index - 1]


def params_to_dict(params: Algoritm1Params) -> dict[str, int | float | bool]:
    return asdict(params)


