from __future__ import annotations

from dataclasses import asdict, dataclass

from backend.backtesting_python.data_loader import Candle
from backend.backtesting_python.indicators import atr, ema, rolling_stddev, rsi, sma


@dataclass(slots=True)
class BBRsiAtrVolatilityAdaptiveParams:
    use_longs: bool = True
    use_shorts: bool = False
    allow_counter_trend: bool = True
    bb_length: int = 20
    bb_mult: float = 2.0
    rsi_length: int = 14
    atr_length: int = 14
    trend_ema_length: int = 50
    trend_slope_bars: int = 5
    atr_min_ratio: float = 0.0030
    atr_stop_mult: float = 1.8
    atr_target_mult: float = 2.6
    regime_lookback: int = 60
    volatility_floor: float = 0.70
    volatility_ceiling: float = 1.30
    low_vol_long_rsi: float = 50.0
    high_vol_long_rsi: float = 42.0
    low_vol_short_rsi: float = 54.0
    high_vol_short_rsi: float = 62.0
    entry_zone_fraction: float = 0.65
    entry_atr_padding: float = 0.80
    zone_touch_lookback: int = 3
    exit_rsi_long: float = 58.0
    exit_rsi_short: float = 42.0


@dataclass(slots=True)
class StrategyState:
    basis: list[float | None]
    upper_band: list[float | None]
    lower_band: list[float | None]
    lower_entry_zone: list[float | None]
    upper_entry_zone: list[float | None]
    rsi_values: list[float | None]
    atr_values: list[float]
    atr_ratio: list[float]
    trend_ema: list[float]
    dynamic_long_rsi: list[float]
    dynamic_short_rsi: list[float]
    volatility_score: list[float]


def clamp(value: float, min_value: float, max_value: float) -> float:
    return max(min_value, min(value, max_value))


def build_state(candles: list[Candle], params: BBRsiAtrVolatilityAdaptiveParams) -> StrategyState:
    closes = [candle.close for candle in candles]
    highs = [candle.high for candle in candles]
    lows = [candle.low for candle in candles]
    basis = sma(closes, params.bb_length)
    deviation = rolling_stddev(closes, params.bb_length)

    upper_band: list[float | None] = []
    lower_band: list[float | None] = []
    lower_entry_zone: list[float | None] = []
    upper_entry_zone: list[float | None] = []
    bb_width: list[float] = []
    for base_value, deviation_value in zip(basis, deviation, strict=True):
        if base_value is None or deviation_value is None:
            upper_band.append(None)
            lower_band.append(None)
            lower_entry_zone.append(None)
            upper_entry_zone.append(None)
            bb_width.append(0.0)
            continue
        scaled_deviation = deviation_value * params.bb_mult
        upper_value = base_value + scaled_deviation
        lower_value = base_value - scaled_deviation
        upper_band.append(upper_value)
        lower_band.append(lower_value)
        lower_entry_zone.append(base_value - scaled_deviation * params.entry_zone_fraction)
        upper_entry_zone.append(base_value + scaled_deviation * params.entry_zone_fraction)
        bb_width.append(0.0 if base_value == 0.0 else (upper_value - lower_value) / base_value)

    rsi_values = rsi(closes, params.rsi_length)
    atr_values = atr(highs, lows, closes, params.atr_length)
    atr_ratio = [0.0 if candle.close == 0.0 else atr_value / candle.close for candle, atr_value in zip(candles, atr_values, strict=True)]
    trend_ema = ema(closes, params.trend_ema_length)
    bb_width_baseline = sma(bb_width, params.regime_lookback)
    atr_ratio_baseline = sma(atr_ratio, params.regime_lookback)

    volatility_score: list[float] = []
    dynamic_long_rsi: list[float] = []
    dynamic_short_rsi: list[float] = []
    score_range = max(params.volatility_ceiling - params.volatility_floor, 0.0001)
    for width_value, width_baseline, ratio_value, ratio_baseline in zip(
        bb_width,
        bb_width_baseline,
        atr_ratio,
        atr_ratio_baseline,
        strict=True,
    ):
        bb_volatility_score = width_value / width_baseline if width_baseline not in (None, 0.0) else 1.0
        atr_volatility_score = ratio_value / ratio_baseline if ratio_baseline not in (None, 0.0) else 1.0
        volatility_score_raw = (bb_volatility_score + atr_volatility_score) / 2.0
        score = clamp(volatility_score_raw, params.volatility_floor, params.volatility_ceiling)
        blend = clamp((score - params.volatility_floor) / score_range, 0.0, 1.0)
        volatility_score.append(score)
        dynamic_long_rsi.append(params.low_vol_long_rsi + (params.high_vol_long_rsi - params.low_vol_long_rsi) * blend)
        dynamic_short_rsi.append(params.low_vol_short_rsi + (params.high_vol_short_rsi - params.low_vol_short_rsi) * blend)

    return StrategyState(
        basis=basis,
        upper_band=upper_band,
        lower_band=lower_band,
        lower_entry_zone=lower_entry_zone,
        upper_entry_zone=upper_entry_zone,
        rsi_values=rsi_values,
        atr_values=atr_values,
        atr_ratio=atr_ratio,
        trend_ema=trend_ema,
        dynamic_long_rsi=dynamic_long_rsi,
        dynamic_short_rsi=dynamic_short_rsi,
        volatility_score=volatility_score,
    )


def warmup_bars(params: BBRsiAtrVolatilityAdaptiveParams) -> int:
    return max(
        params.bb_length,
        params.rsi_length + 1,
        params.atr_length,
        params.trend_ema_length,
        params.trend_slope_bars + 1,
        params.regime_lookback,
        params.zone_touch_lookback,
    ) + 2


def _lowest_low(candles: list[Candle], end_index: int, length: int) -> float:
    start_index = max(0, end_index - length + 1)
    return min(candle.low for candle in candles[start_index : end_index + 1])


def _highest_high(candles: list[Candle], end_index: int, length: int) -> float:
    start_index = max(0, end_index - length + 1)
    return max(candle.high for candle in candles[start_index : end_index + 1])


def _cross_over_value(previous_value: float, current_value: float, threshold: float) -> bool:
    return current_value > threshold and previous_value <= threshold


def _cross_under_value(previous_value: float, current_value: float, threshold: float) -> bool:
    return current_value < threshold and previous_value >= threshold


def evaluate_signals(
    candles: list[Candle],
    state: StrategyState,
    params: BBRsiAtrVolatilityAdaptiveParams,
    index: int,
    position: int,
) -> dict[str, bool]:
    basis = state.basis[index]
    upper_band = state.upper_band[index]
    lower_band = state.lower_band[index]
    lower_entry_zone = state.lower_entry_zone[index]
    upper_entry_zone = state.upper_entry_zone[index]
    rsi_value = state.rsi_values[index]

    if basis is None or upper_band is None or lower_band is None or lower_entry_zone is None or upper_entry_zone is None or rsi_value is None:
        return {
            "long_signal": False,
            "short_signal": False,
            "exit_long_signal": False,
            "exit_short_signal": False,
        }

    candle = candles[index]
    previous_rsi = state.rsi_values[index - 1]
    if previous_rsi is None:
        previous_rsi = rsi_value

    trend_bullish = state.trend_ema[index] >= state.trend_ema[index - params.trend_slope_bars]
    trend_bearish = state.trend_ema[index] <= state.trend_ema[index - params.trend_slope_bars]
    long_trend_ok = True if params.allow_counter_trend else trend_bullish
    short_trend_ok = True if params.allow_counter_trend else trend_bearish

    zone_padding = state.atr_values[index] * params.entry_atr_padding
    recent_lower_zone_touch = _lowest_low(candles, index, params.zone_touch_lookback) <= lower_entry_zone + zone_padding
    recent_upper_zone_touch = _highest_high(candles, index, params.zone_touch_lookback) >= upper_entry_zone - zone_padding
    near_lower_zone = candle.close <= lower_entry_zone + zone_padding or recent_lower_zone_touch or candle.low <= lower_band
    near_upper_zone = candle.close >= upper_entry_zone - zone_padding or recent_upper_zone_touch or candle.high >= upper_band

    dynamic_long_rsi = state.dynamic_long_rsi[index]
    dynamic_short_rsi = state.dynamic_short_rsi[index]
    rsi_recovering_long = rsi_value <= dynamic_long_rsi or _cross_over_value(previous_rsi, rsi_value, dynamic_long_rsi)
    rsi_fading_short = rsi_value >= dynamic_short_rsi or _cross_under_value(previous_rsi, rsi_value, dynamic_short_rsi)

    volatility_ok = state.atr_ratio[index] >= params.atr_min_ratio
    long_signal = params.use_longs and position <= 0 and volatility_ok and long_trend_ok and near_lower_zone and rsi_recovering_long
    short_signal = params.use_shorts and position >= 0 and volatility_ok and short_trend_ok and near_upper_zone and rsi_fading_short
    exit_long_signal = position > 0 and (candle.close >= basis or candle.close >= upper_entry_zone or rsi_value >= params.exit_rsi_long)
    exit_short_signal = position < 0 and (candle.close <= basis or candle.close <= lower_entry_zone or rsi_value <= params.exit_rsi_short)

    return {
        "long_signal": long_signal,
        "short_signal": short_signal,
        "exit_long_signal": exit_long_signal,
        "exit_short_signal": exit_short_signal,
    }


def params_to_dict(params: BBRsiAtrVolatilityAdaptiveParams) -> dict[str, int | float | bool]:
    return asdict(params)

