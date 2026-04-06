from __future__ import annotations

import math


def sma(values: list[float], length: int) -> list[float | None]:
    if length <= 0:
        raise ValueError("length must be positive")
    result: list[float | None] = [None] * len(values)
    running_sum = 0.0
    for index, value in enumerate(values):
        running_sum += value
        if index >= length:
            running_sum -= values[index - length]
        if index >= length - 1:
            result[index] = running_sum / length
    return result


def rolling_stddev(values: list[float], length: int) -> list[float | None]:
    if length <= 0:
        raise ValueError("length must be positive")
    result: list[float | None] = [None] * len(values)
    for index in range(length - 1, len(values)):
        window = values[index - length + 1 : index + 1]
        mean = sum(window) / length
        variance = sum((value - mean) ** 2 for value in window) / length
        result[index] = math.sqrt(variance)
    return result


def ema(values: list[float], length: int) -> list[float]:
    if not values or length <= 0:
        return []
    multiplier = 2 / (length + 1)
    ema_value = values[0]
    result: list[float] = []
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

    result[length] = 100.0 if avg_loss == 0 else 100 - (100 / (1 + (avg_gain / avg_loss)))

    for index in range(length + 1, len(values)):
        avg_gain = ((avg_gain * (length - 1)) + gains[index]) / length
        avg_loss = ((avg_loss * (length - 1)) + losses[index]) / length
        result[index] = 100.0 if avg_loss == 0 else 100 - (100 / (1 + (avg_gain / avg_loss)))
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
    return ema(true_range(highs, lows, closes), length)


