from __future__ import annotations

from dataclasses import dataclass


@dataclass(slots=True)
class PriceZone:
    lower: float
    upper: float
    center: float
    touches: int


def sma(values: list[float], length: int) -> list[float | None]:
    if not values or length <= 0:
        return []

    result: list[float | None] = []
    window_sum = 0.0
    for index, value in enumerate(values):
        window_sum += value
        if index >= length:
            window_sum -= values[index - length]
        if index + 1 < length:
            result.append(None)
        else:
            result.append(window_sum / length)
    return result


def rolling_stddev(values: list[float], length: int) -> list[float | None]:
    if not values or length <= 1:
        return []

    averages = sma(values, length)
    result: list[float | None] = []
    for index, average in enumerate(averages):
        if average is None:
            result.append(None)
            continue
        start = index - length + 1
        window = values[start : index + 1]
        variance = sum((item - average) ** 2 for item in window) / length
        result.append(variance ** 0.5)
    return result


def ema(values: list[float], length: int) -> list[float]:
    if not values or length <= 0:
        return []

    multiplier = 2 / (length + 1)
    result: list[float] = []
    ema_value = values[0]
    for value in values:
        ema_value = (value - ema_value) * multiplier + ema_value
        result.append(ema_value)
    return result


def rsi(values: list[float], length: int) -> list[float | None]:
    if len(values) < length + 1:
        return [None for _ in values]

    gains = [0.0]
    losses = [0.0]
    for index in range(1, len(values)):
        change = values[index] - values[index - 1]
        gains.append(max(change, 0.0))
        losses.append(abs(min(change, 0.0)))

    avg_gain = sum(gains[1 : length + 1]) / length
    avg_loss = sum(losses[1 : length + 1]) / length
    result: list[float | None] = [None] * len(values)

    if avg_loss == 0:
        result[length] = 100.0
    else:
        rs = avg_gain / avg_loss
        result[length] = 100 - (100 / (1 + rs))

    for index in range(length + 1, len(values)):
        avg_gain = ((avg_gain * (length - 1)) + gains[index]) / length
        avg_loss = ((avg_loss * (length - 1)) + losses[index]) / length
        if avg_loss == 0:
            result[index] = 100.0
        else:
            rs = avg_gain / avg_loss
            result[index] = 100 - (100 / (1 + rs))
    return result


def macd(values: list[float], fast_length: int, slow_length: int, signal_length: int) -> tuple[list[float], list[float], list[float]]:
    fast_ema = ema(values, fast_length)
    slow_ema = ema(values, slow_length)
    macd_line = [fast_ema[index] - slow_ema[index] for index in range(len(values))]
    signal_line = ema(macd_line, signal_length)
    histogram = [macd_line[index] - signal_line[index] for index in range(len(values))]
    return macd_line, signal_line, histogram


def true_range(highs: list[float], lows: list[float], closes: list[float]) -> list[float]:
    if not highs:
        return []
    result = [highs[0] - lows[0]]
    for index in range(1, len(highs)):
        result.append(max(highs[index] - lows[index], abs(highs[index] - closes[index - 1]), abs(lows[index] - closes[index - 1])))
    return result


def atr(highs: list[float], lows: list[float], closes: list[float], length: int) -> list[float]:
    ranges = true_range(highs, lows, closes)
    return ema(ranges, length)


def session_vwap(
    highs: list[float],
    lows: list[float],
    closes: list[float],
    volumes: list[float],
    session_keys: list[str],
) -> list[float]:
    if not highs:
        return []

    result: list[float] = []
    cumulative_price_volume = 0.0
    cumulative_volume = 0.0
    previous_session_key: str | None = None
    for high, low, close, volume, session_key in zip(highs, lows, closes, volumes, session_keys, strict=True):
        if session_key != previous_session_key:
            cumulative_price_volume = 0.0
            cumulative_volume = 0.0
            previous_session_key = session_key
        typical_price = (high + low + close) / 3
        cumulative_price_volume += typical_price * volume
        cumulative_volume += volume
        result.append(close if cumulative_volume <= 0 else cumulative_price_volume / cumulative_volume)
    return result


def build_dynamic_sr_zones(
    highs: list[float],
    lows: list[float],
    closes: list[float],
    atr_values: list[float],
    *,
    pivot_left_bars: int,
    pivot_right_bars: int,
    zone_lookback: int,
    zone_atr_width: float,
    min_zone_touches: int,
) -> tuple[list[PriceZone | None], list[PriceZone | None]]:
    support_zones: list[PriceZone | None] = [None] * len(closes)
    resistance_zones: list[PriceZone | None] = [None] * len(closes)
    pivot_lows = _detect_pivot_lows(lows, pivot_left_bars, pivot_right_bars)
    pivot_highs = _detect_pivot_highs(highs, pivot_left_bars, pivot_right_bars)

    for index, close in enumerate(closes):
        tolerance = atr_values[index] * zone_atr_width if index < len(atr_values) else 0.0
        if tolerance <= 0:
            tolerance = abs(close) * 0.003 if close != 0 else 1.0
        start_index = max(0, index - zone_lookback)
        confirmed_end = index - pivot_right_bars
        if confirmed_end < start_index:
            continue

        recent_low_levels = [
            lows[pivot_index]
            for pivot_index in range(start_index, confirmed_end + 1)
            if pivot_lows[pivot_index]
        ]
        recent_high_levels = [
            highs[pivot_index]
            for pivot_index in range(start_index, confirmed_end + 1)
            if pivot_highs[pivot_index]
        ]

        support_zones[index] = _select_zone(
            recent_low_levels,
            current_price=close,
            tolerance=tolerance,
            min_touches=min_zone_touches,
            prefer_below=True,
        )
        resistance_zones[index] = _select_zone(
            recent_high_levels,
            current_price=close,
            tolerance=tolerance,
            min_touches=min_zone_touches,
            prefer_below=False,
        )

    return support_zones, resistance_zones


def _detect_pivot_lows(values: list[float], left_bars: int, right_bars: int) -> list[bool]:
    result = [False] * len(values)
    for index in range(left_bars, len(values) - right_bars):
        window = values[index - left_bars : index + right_bars + 1]
        pivot_value = values[index]
        if pivot_value == min(window):
            result[index] = True
    return result


def _detect_pivot_highs(values: list[float], left_bars: int, right_bars: int) -> list[bool]:
    result = [False] * len(values)
    for index in range(left_bars, len(values) - right_bars):
        window = values[index - left_bars : index + right_bars + 1]
        pivot_value = values[index]
        if pivot_value == max(window):
            result[index] = True
    return result


def _select_zone(
    levels: list[float],
    *,
    current_price: float,
    tolerance: float,
    min_touches: int,
    prefer_below: bool,
) -> PriceZone | None:
    if not levels:
        return None
    clusters = _cluster_levels(levels, tolerance)
    candidates: list[PriceZone] = []
    for cluster in clusters:
        if len(cluster) < min_touches:
            continue
        center = sum(cluster) / len(cluster)
        if prefer_below and center > current_price + tolerance:
            continue
        if not prefer_below and center < current_price - tolerance:
            continue
        candidates.append(
            PriceZone(
                lower=center - tolerance,
                upper=center + tolerance,
                center=center,
                touches=len(cluster),
            )
        )

    if not candidates:
        return None
    if prefer_below:
        return max(candidates, key=lambda zone: zone.center)
    return min(candidates, key=lambda zone: zone.center)


def _cluster_levels(levels: list[float], tolerance: float) -> list[list[float]]:
    clusters: list[list[float]] = []
    for level in sorted(levels):
        matched_cluster: list[float] | None = None
        for cluster in clusters:
            center = sum(cluster) / len(cluster)
            if abs(level - center) <= tolerance:
                matched_cluster = cluster
                break
        if matched_cluster is None:
            clusters.append([level])
        else:
            matched_cluster.append(level)
    return clusters
