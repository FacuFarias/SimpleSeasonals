from __future__ import annotations

from dataclasses import asdict, dataclass

from backend.algorithms.indicators import PriceZone, build_dynamic_sr_zones
from backend.backtesting_python.data_loader import Candle
from backend.backtesting_python.indicators import atr, ema, macd, rsi


@dataclass(slots=True)
class SupportResistanceRsiMacdParams:
    use_longs: bool = True
    use_shorts: bool = False
    rsi_length: int = 14
    rsi_long_floor: float = 45.0
    rsi_short_ceiling: float = 55.0
    macd_fast_length: int = 12
    macd_slow_length: int = 26
    macd_signal_length: int = 9
    atr_length: int = 14
    atr_stop_mult: float = 1.6
    atr_target_mult: float = 2.4
    trend_ema_length: int = 50
    pivot_left_bars: int = 3
    pivot_right_bars: int = 3
    zone_lookback: int = 120
    zone_atr_width: float = 0.6
    zone_buffer_atr: float = 0.25
    min_zone_touches: int = 2
    min_reward_risk: float = 1.6
    exit_rsi_long: float = 62.0
    exit_rsi_short: float = 38.0


@dataclass(slots=True)
class StrategyState:
    support_zones: list[PriceZone | None]
    resistance_zones: list[PriceZone | None]
    rsi_values: list[float | None]
    atr_values: list[float]
    trend_ema: list[float]
    macd_line: list[float]
    macd_signal: list[float]
    macd_histogram: list[float]


def build_state(candles: list[Candle], params: SupportResistanceRsiMacdParams) -> StrategyState:
    closes = [candle.close for candle in candles]
    highs = [candle.high for candle in candles]
    lows = [candle.low for candle in candles]
    rsi_values = rsi(closes, params.rsi_length)
    atr_values = atr(highs, lows, closes, params.atr_length)
    trend_ema = ema(closes, params.trend_ema_length)
    macd_line, macd_signal, macd_histogram = macd(closes, params.macd_fast_length, params.macd_slow_length, params.macd_signal_length)
    support_zones, resistance_zones = build_dynamic_sr_zones(
        highs,
        lows,
        closes,
        atr_values,
        pivot_left_bars=params.pivot_left_bars,
        pivot_right_bars=params.pivot_right_bars,
        zone_lookback=params.zone_lookback,
        zone_atr_width=params.zone_atr_width,
        min_zone_touches=params.min_zone_touches,
    )
    return StrategyState(
        support_zones=support_zones,
        resistance_zones=resistance_zones,
        rsi_values=rsi_values,
        atr_values=atr_values,
        trend_ema=trend_ema,
        macd_line=macd_line,
        macd_signal=macd_signal,
        macd_histogram=macd_histogram,
    )


def warmup_bars(params: SupportResistanceRsiMacdParams) -> int:
    return max(
        params.rsi_length + 1,
        params.atr_length,
        params.trend_ema_length,
        params.macd_slow_length + params.macd_signal_length,
        params.zone_lookback,
        params.pivot_left_bars + params.pivot_right_bars + 2,
    ) + 5


def evaluate_signals(
    candles: list[Candle],
    state: StrategyState,
    params: SupportResistanceRsiMacdParams,
    index: int,
    position: int,
) -> dict[str, bool]:
    candle = candles[index]
    support_zone = state.support_zones[index]
    resistance_zone = state.resistance_zones[index]
    rsi_value = state.rsi_values[index]
    if rsi_value is None:
        return {
            "long_signal": False,
            "short_signal": False,
            "exit_long_signal": False,
            "exit_short_signal": False,
        }

    previous_rsi = state.rsi_values[index - 1] if index > 0 else rsi_value
    if previous_rsi is None:
        previous_rsi = rsi_value
    previous_histogram = state.macd_histogram[index - 1] if index > 0 else state.macd_histogram[index]
    atr_value = state.atr_values[index]
    zone_buffer = atr_value * params.zone_buffer_atr

    bullish_rejection = candle.close > candle.open and _lower_wick(candle) >= _body_size(candle) * 0.5
    bearish_rejection = candle.close < candle.open and _upper_wick(candle) >= _body_size(candle) * 0.5
    long_trend_ok = candle.close >= state.trend_ema[index] or state.trend_ema[index] >= state.trend_ema[max(0, index - 3)]
    short_trend_ok = candle.close <= state.trend_ema[index] or state.trend_ema[index] <= state.trend_ema[max(0, index - 3)]
    macd_bullish = _cross_over(state.macd_line, state.macd_signal, index) or (
        state.macd_histogram[index] > previous_histogram and state.macd_line[index] >= state.macd_signal[index]
    )
    macd_bearish = _cross_under(state.macd_line, state.macd_signal, index) or (
        state.macd_histogram[index] < previous_histogram and state.macd_line[index] <= state.macd_signal[index]
    )
    rsi_recovering = previous_rsi <= params.rsi_long_floor and rsi_value > previous_rsi
    rsi_fading = previous_rsi >= params.rsi_short_ceiling and rsi_value < previous_rsi

    long_signal = False
    short_signal = False
    if support_zone is not None and params.use_longs:
        near_support = candle.low <= support_zone.upper + zone_buffer and candle.close >= support_zone.lower - zone_buffer
        reward_ok = _reward_risk_ok(resistance_zone, candle.close, atr_value * params.atr_stop_mult, params.min_reward_risk, long_side=True)
        long_signal = position <= 0 and near_support and bullish_rejection and long_trend_ok and rsi_recovering and macd_bullish and reward_ok
    if resistance_zone is not None and params.use_shorts:
        near_resistance = candle.high >= resistance_zone.lower - zone_buffer and candle.close <= resistance_zone.upper + zone_buffer
        reward_ok = _reward_risk_ok(support_zone, candle.close, atr_value * params.atr_stop_mult, params.min_reward_risk, long_side=False)
        short_signal = position >= 0 and near_resistance and bearish_rejection and short_trend_ok and rsi_fading and macd_bearish and reward_ok

    exit_long_signal = position > 0 and (
        (resistance_zone is not None and candle.high >= resistance_zone.lower)
        or (rsi_value >= params.exit_rsi_long and state.macd_histogram[index] < previous_histogram)
    )
    exit_short_signal = position < 0 and (
        (support_zone is not None and candle.low <= support_zone.upper)
        or (rsi_value <= params.exit_rsi_short and state.macd_histogram[index] > previous_histogram)
    )

    return {
        "long_signal": long_signal,
        "short_signal": short_signal,
        "exit_long_signal": exit_long_signal,
        "exit_short_signal": exit_short_signal,
    }


def params_to_dict(params: SupportResistanceRsiMacdParams) -> dict[str, int | float | bool]:
    return asdict(params)


def _cross_over(first: list[float], second: list[float], index: int) -> bool:
    if index == 0:
        return False
    return first[index] > second[index] and first[index - 1] <= second[index - 1]


def _cross_under(first: list[float], second: list[float], index: int) -> bool:
    if index == 0:
        return False
    return first[index] < second[index] and first[index - 1] >= second[index - 1]


def _body_size(candle: Candle) -> float:
    return abs(candle.close - candle.open)


def _lower_wick(candle: Candle) -> float:
    return min(candle.open, candle.close) - candle.low


def _upper_wick(candle: Candle) -> float:
    return candle.high - max(candle.open, candle.close)


def _reward_risk_ok(
    target_zone: PriceZone | None,
    entry_price: float,
    risk_distance: float,
    min_reward_risk: float,
    *,
    long_side: bool,
) -> bool:
    if target_zone is None or risk_distance <= 0:
        return True
    if long_side:
        reward_distance = target_zone.lower - entry_price
    else:
        reward_distance = entry_price - target_zone.upper
    if reward_distance <= 0:
        return False
    return reward_distance / risk_distance >= min_reward_risk