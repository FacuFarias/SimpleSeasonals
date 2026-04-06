from __future__ import annotations

from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from typing import Any

from backend.algorithms.indicators import PriceZone, atr, build_dynamic_sr_zones, ema, macd, rolling_stddev, rsi, session_vwap, sma


@dataclass(slots=True)
class Signal:
    symbol: str
    timeframe: str
    action: str
    reason: str
    close_time: int
    price: float


class BaseStrategyEngine:
    def __init__(self, symbol: str, timeframe: str, params: dict[str, Any]) -> None:
        self._symbol = symbol
        self._timeframe = timeframe
        self._params = params
        self._last_action = "flat"
        self._entry_price: float | None = None
        self._entry_close_time: int | None = None

    def evaluate(self, candles: list[dict[str, Any]]) -> Signal | None:
        raise NotImplementedError

    def set_last_action(self, action: str) -> None:
        self._last_action = action

    def set_runtime_state(self, action: str, entry_price: float | None = None, entry_close_time: int | None = None) -> None:
        self._last_action = action
        self._entry_price = entry_price
        self._entry_close_time = entry_close_time


class RsiMacdEmaEngine(BaseStrategyEngine):
    def evaluate(self, candles: list[dict[str, Any]]) -> Signal | None:
        if len(candles) < 60:
            return None

        closes = [float(candle["close"]) for candle in candles]
        rsi_values = rsi(closes, int(self._params["rsi_length"]))
        ema_fast = ema(closes, int(self._params["ema_fast_length"]))
        ema_slow = ema(closes, int(self._params["ema_slow_length"]))
        macd_line, signal_line, _ = macd(
            closes,
            int(self._params["macd_fast_length"]),
            int(self._params["macd_slow_length"]),
            int(self._params["macd_signal_length"]),
        )

        latest = candles[-1]
        latest_rsi = rsi_values[-1]
        if latest_rsi is None:
            return None

        trend_bullish = ema_fast[-1] > ema_slow[-1]
        trend_bearish = ema_fast[-1] < ema_slow[-1]
        momentum_bullish = latest_rsi > float(self._params["rsi_long_threshold"]) and macd_line[-1] > signal_line[-1]
        momentum_bearish = latest_rsi < float(self._params["rsi_short_threshold"]) and macd_line[-1] < signal_line[-1]

        next_action = self._last_action
        reason = ""

        if trend_bullish and momentum_bullish:
            next_action = "long"
            reason = "EMA trend bullish with RSI and MACD confirmation"
        elif trend_bearish and momentum_bearish:
            next_action = "short"
            reason = "EMA trend bearish with RSI and MACD confirmation"
        elif self._last_action == "long" and (trend_bearish or latest_rsi < 50):
            next_action = "flat"
            reason = "Long exit by trend reversal or RSI loss"
        elif self._last_action == "short" and (trend_bullish or latest_rsi > 50):
            next_action = "flat"
            reason = "Short exit by trend reversal or RSI loss"

        if next_action == self._last_action:
            return None

        self._last_action = next_action
        return Signal(
            symbol=self._symbol,
            timeframe=self._timeframe,
            action=next_action,
            reason=reason,
            close_time=int(latest["close_time"]),
            price=float(latest["close"]),
        )


class Algoritm11dEngine(BaseStrategyEngine):
    def evaluate(self, candles: list[dict[str, Any]]) -> Signal | None:
        if len(candles) < 60:
            return None

        closes = [float(candle["close"]) for candle in candles]
        highs = [float(candle["high"]) for candle in candles]
        lows = [float(candle["low"]) for candle in candles]
        basis = sma(closes, int(self._params["bb_length"]))
        deviation = rolling_stddev(closes, int(self._params["bb_length"]))
        upper_band: list[float | None] = []
        lower_band: list[float | None] = []
        for base_value, deviation_value in zip(basis, deviation, strict=True):
            if base_value is None or deviation_value is None:
                upper_band.append(None)
                lower_band.append(None)
            else:
                upper_band.append(base_value + deviation_value * float(self._params["bb_mult"]))
                lower_band.append(base_value - deviation_value * float(self._params["bb_mult"]))

        rsi_values = rsi(closes, int(self._params["rsi_length"]))
        atr_values = atr(highs, lows, closes, int(self._params["atr_length"]))
        atr_ratio = [0.0 if close == 0 else atr_value / close for close, atr_value in zip(closes, atr_values, strict=True)]
        ema_fast = ema(closes, int(self._params["ema_fast_length"]))
        ema_slow = ema(closes, int(self._params["ema_slow_length"]))
        macd_line, signal_line, histogram = macd(
            closes,
            int(self._params["macd_fast_length"]),
            int(self._params["macd_slow_length"]),
            int(self._params["macd_signal_length"]),
        )

        latest_index = len(candles) - 1
        latest = candles[latest_index]
        latest_rsi = rsi_values[latest_index]
        latest_basis = basis[latest_index]
        latest_upper_band = upper_band[latest_index]
        latest_lower_band = lower_band[latest_index]
        if latest_rsi is None or latest_basis is None or latest_upper_band is None or latest_lower_band is None:
            return None

        position = 1 if self._last_action == "long" else -1 if self._last_action == "short" else 0
        close = float(latest["close"])
        trend_bullish = ema_fast[latest_index] > ema_slow[latest_index] and close > ema_slow[latest_index]
        trend_bearish = ema_fast[latest_index] < ema_slow[latest_index] and close < ema_slow[latest_index]
        volatility_ok = atr_ratio[latest_index] >= float(self._params["atr_min_ratio"])
        recent_pullback_long = min(lows[max(0, latest_index - int(self._params["pullback_lookback"]) + 1) : latest_index + 1]) <= latest_basis
        recent_pullback_short = max(highs[max(0, latest_index - int(self._params["pullback_lookback"]) + 1) : latest_index + 1]) >= latest_basis
        macd_bullish = self._cross_over(macd_line, signal_line, latest_index) or (
            macd_line[latest_index] > signal_line[latest_index] and histogram[latest_index] > histogram[latest_index - 1]
        )
        macd_bearish = self._cross_under(macd_line, signal_line, latest_index) or (
            macd_line[latest_index] < signal_line[latest_index] and histogram[latest_index] < histogram[latest_index - 1]
        )
        rsi_bullish = latest_rsi >= float(self._params["rsi_long_floor"]) and latest_rsi < 72
        rsi_bearish = latest_rsi <= float(self._params["rsi_short_ceiling"]) and latest_rsi > 28

        use_longs = bool(self._params.get("use_longs", True))
        use_shorts = bool(self._params.get("use_shorts", True))
        long_signal = use_longs and position <= 0 and trend_bullish and volatility_ok and recent_pullback_long and macd_bullish and rsi_bullish
        short_signal = use_shorts and position >= 0 and trend_bearish and volatility_ok and recent_pullback_short and macd_bearish and rsi_bearish
        exit_long_signal = position > 0 and (close >= latest_upper_band or (not trend_bullish) or self._cross_under(macd_line, signal_line, latest_index) or latest_rsi < 48)
        exit_short_signal = position < 0 and (close <= latest_lower_band or (not trend_bearish) or self._cross_over(macd_line, signal_line, latest_index) or latest_rsi > 52)

        next_action = self._last_action
        reason = ""
        if long_signal:
            next_action = "long"
            reason = "Algoritm1 long by trend, pullback, MACD and RSI confirmation"
        elif short_signal:
            next_action = "short"
            reason = "Algoritm1 short by trend, pullback, MACD and RSI confirmation"
        elif exit_long_signal or exit_short_signal:
            next_action = "flat"
            reason = "Algoritm1 exit by band target, trend loss or MACD/RSI reversal"

        if next_action == self._last_action:
            return None

        self._last_action = next_action
        return Signal(
            symbol=self._symbol,
            timeframe=self._timeframe,
            action=next_action,
            reason=reason,
            close_time=int(latest["close_time"]),
            price=close,
        )

    @staticmethod
    def _cross_over(first: list[float], second: list[float], index: int) -> bool:
        if index == 0:
            return False
        return first[index] > second[index] and first[index - 1] <= second[index - 1]

    @staticmethod
    def _cross_under(first: list[float], second: list[float], index: int) -> bool:
        if index == 0:
            return False
        return first[index] < second[index] and first[index - 1] >= second[index - 1]


class BBRsiAtrVolatilityAdaptiveEngine(BaseStrategyEngine):
    def evaluate(self, candles: list[dict[str, Any]]) -> Signal | None:
        if len(candles) < 80:
            return None

        closes = [float(candle["close"]) for candle in candles]
        highs = [float(candle["high"]) for candle in candles]
        lows = [float(candle["low"]) for candle in candles]
        basis = sma(closes, int(self._params["bb_length"]))
        deviation = rolling_stddev(closes, int(self._params["bb_length"]))

        upper_band: list[float | None] = []
        lower_band: list[float | None] = []
        lower_entry_zone: list[float | None] = []
        upper_entry_zone: list[float | None] = []
        bb_width: list[float] = []
        entry_zone_fraction = float(self._params["entry_zone_fraction"])
        bb_mult = float(self._params["bb_mult"])
        for base_value, deviation_value in zip(basis, deviation, strict=True):
            if base_value is None or deviation_value is None:
                upper_band.append(None)
                lower_band.append(None)
                lower_entry_zone.append(None)
                upper_entry_zone.append(None)
                bb_width.append(0.0)
                continue
            scaled_deviation = deviation_value * bb_mult
            upper_value = base_value + scaled_deviation
            lower_value = base_value - scaled_deviation
            upper_band.append(upper_value)
            lower_band.append(lower_value)
            lower_entry_zone.append(base_value - scaled_deviation * entry_zone_fraction)
            upper_entry_zone.append(base_value + scaled_deviation * entry_zone_fraction)
            bb_width.append(0.0 if base_value == 0 else (upper_value - lower_value) / base_value)

        rsi_values = rsi(closes, int(self._params["rsi_length"]))
        atr_values = atr(highs, lows, closes, int(self._params["atr_length"]))
        atr_ratio = [0.0 if close == 0 else atr_value / close for close, atr_value in zip(closes, atr_values, strict=True)]
        trend_ema = ema(closes, int(self._params["trend_ema_length"]))
        regime_lookback = int(self._params["regime_lookback"])
        bb_width_baseline = sma(bb_width, regime_lookback)
        atr_ratio_baseline = sma(atr_ratio, regime_lookback)

        volatility_floor = float(self._params["volatility_floor"])
        volatility_ceiling = float(self._params["volatility_ceiling"])
        low_vol_long_rsi = float(self._params["low_vol_long_rsi"])
        high_vol_long_rsi = float(self._params["high_vol_long_rsi"])
        low_vol_short_rsi = float(self._params["low_vol_short_rsi"])
        high_vol_short_rsi = float(self._params["high_vol_short_rsi"])
        score_range = max(volatility_ceiling - volatility_floor, 0.0001)

        dynamic_long_rsi: list[float] = []
        dynamic_short_rsi: list[float] = []
        for width_value, width_baseline, ratio_value, ratio_baseline in zip(
            bb_width,
            bb_width_baseline,
            atr_ratio,
            atr_ratio_baseline,
            strict=True,
        ):
            bb_volatility_score = width_value / width_baseline if width_baseline not in (None, 0.0) else 1.0
            atr_volatility_score = ratio_value / ratio_baseline if ratio_baseline not in (None, 0.0) else 1.0
            raw_score = (bb_volatility_score + atr_volatility_score) / 2.0
            score = max(volatility_floor, min(raw_score, volatility_ceiling))
            blend = max(0.0, min((score - volatility_floor) / score_range, 1.0))
            dynamic_long_rsi.append(low_vol_long_rsi + (high_vol_long_rsi - low_vol_long_rsi) * blend)
            dynamic_short_rsi.append(low_vol_short_rsi + (high_vol_short_rsi - low_vol_short_rsi) * blend)

        latest_index = len(candles) - 1
        latest = candles[latest_index]
        latest_rsi = rsi_values[latest_index]
        latest_basis = basis[latest_index]
        latest_lower_entry_zone = lower_entry_zone[latest_index]
        latest_upper_entry_zone = upper_entry_zone[latest_index]
        latest_lower_band = lower_band[latest_index]
        latest_upper_band = upper_band[latest_index]
        if (
            latest_rsi is None
            or latest_basis is None
            or latest_lower_entry_zone is None
            or latest_upper_entry_zone is None
            or latest_lower_band is None
            or latest_upper_band is None
        ):
            return None

        position = 1 if self._last_action == "long" else -1 if self._last_action == "short" else 0
        trend_slope_bars = int(self._params["trend_slope_bars"])
        trend_bullish = trend_ema[latest_index] >= trend_ema[latest_index - trend_slope_bars]
        trend_bearish = trend_ema[latest_index] <= trend_ema[latest_index - trend_slope_bars]
        allow_counter_trend = bool(self._params.get("allow_counter_trend", True))
        long_trend_ok = True if allow_counter_trend else trend_bullish
        short_trend_ok = True if allow_counter_trend else trend_bearish
        zone_touch_lookback = int(self._params["zone_touch_lookback"])
        zone_padding = atr_values[latest_index] * float(self._params["entry_atr_padding"])
        recent_lower_zone_touch = min(lows[max(0, latest_index - zone_touch_lookback + 1) : latest_index + 1]) <= latest_lower_entry_zone + zone_padding
        recent_upper_zone_touch = max(highs[max(0, latest_index - zone_touch_lookback + 1) : latest_index + 1]) >= latest_upper_entry_zone - zone_padding
        close = float(latest["close"])
        near_lower_zone = close <= latest_lower_entry_zone + zone_padding or recent_lower_zone_touch or float(latest["low"]) <= latest_lower_band
        near_upper_zone = close >= latest_upper_entry_zone - zone_padding or recent_upper_zone_touch or float(latest["high"]) >= latest_upper_band
        previous_rsi = rsi_values[latest_index - 1] if rsi_values[latest_index - 1] is not None else latest_rsi
        long_rsi_threshold = dynamic_long_rsi[latest_index]
        short_rsi_threshold = dynamic_short_rsi[latest_index]
        rsi_recovering_long = latest_rsi <= long_rsi_threshold or (latest_rsi > long_rsi_threshold and previous_rsi <= long_rsi_threshold)
        rsi_fading_short = latest_rsi >= short_rsi_threshold or (latest_rsi < short_rsi_threshold and previous_rsi >= short_rsi_threshold)
        volatility_ok = atr_ratio[latest_index] >= float(self._params["atr_min_ratio"])
        use_longs = bool(self._params.get("use_longs", True))
        use_shorts = bool(self._params.get("use_shorts", False))

        long_signal = use_longs and position <= 0 and volatility_ok and long_trend_ok and near_lower_zone and rsi_recovering_long
        short_signal = use_shorts and position >= 0 and volatility_ok and short_trend_ok and near_upper_zone and rsi_fading_short
        exit_long_signal = position > 0 and (close >= latest_basis or close >= latest_upper_entry_zone or latest_rsi >= float(self._params["exit_rsi_long"]))
        exit_short_signal = position < 0 and (close <= latest_basis or close <= latest_lower_entry_zone or latest_rsi <= float(self._params["exit_rsi_short"]))

        next_action = self._last_action
        reason = ""
        if long_signal:
            next_action = "long"
            reason = "Adaptive long por zona inferior, volatilidad y RSI dinamico"
        elif short_signal:
            next_action = "short"
            reason = "Adaptive short por zona superior, volatilidad y RSI dinamico"
        elif exit_long_signal or exit_short_signal:
            next_action = "flat"
            reason = "Adaptive exit por regreso a media o umbral RSI"

        if next_action == self._last_action:
            return None

        self._last_action = next_action
        return Signal(
            symbol=self._symbol,
            timeframe=self._timeframe,
            action=next_action,
            reason=reason,
            close_time=int(latest["close_time"]),
            price=close,
        )


class SupportResistanceRsiMacdEngine(BaseStrategyEngine):
    def evaluate(self, candles: list[dict[str, Any]]) -> Signal | None:
        minimum_bars = max(
            int(self._params.get("rsi_length", 14)) + 1,
            int(self._params.get("atr_length", 14)),
            int(self._params.get("trend_ema_length", 50)),
            int(self._params.get("macd_slow_length", 26)) + int(self._params.get("macd_signal_length", 9)),
            int(self._params.get("zone_lookback", 120)),
            int(self._params.get("pivot_left_bars", 3)) + int(self._params.get("pivot_right_bars", 3)) + 2,
        ) + 5
        if len(candles) < minimum_bars:
            return None

        closes = [float(candle["close"]) for candle in candles]
        highs = [float(candle["high"]) for candle in candles]
        lows = [float(candle["low"]) for candle in candles]
        rsi_values = rsi(closes, int(self._params["rsi_length"]))
        atr_values = atr(highs, lows, closes, int(self._params["atr_length"]))
        trend_ema = ema(closes, int(self._params["trend_ema_length"]))
        macd_line, signal_line, histogram = macd(
            closes,
            int(self._params["macd_fast_length"]),
            int(self._params["macd_slow_length"]),
            int(self._params["macd_signal_length"]),
        )
        support_zones, resistance_zones = build_dynamic_sr_zones(
            highs,
            lows,
            closes,
            atr_values,
            pivot_left_bars=int(self._params["pivot_left_bars"]),
            pivot_right_bars=int(self._params["pivot_right_bars"]),
            zone_lookback=int(self._params["zone_lookback"]),
            zone_atr_width=float(self._params["zone_atr_width"]),
            min_zone_touches=int(self._params["min_zone_touches"]),
        )

        latest_index = len(candles) - 1
        latest = candles[latest_index]
        latest_rsi = rsi_values[latest_index]
        if latest_rsi is None:
            return None
        previous_rsi = rsi_values[latest_index - 1] if rsi_values[latest_index - 1] is not None else latest_rsi
        previous_histogram = histogram[latest_index - 1]
        support_zone = support_zones[latest_index]
        resistance_zone = resistance_zones[latest_index]
        atr_value = atr_values[latest_index]
        zone_buffer = atr_value * float(self._params["zone_buffer_atr"])
        close = float(latest["close"])
        open_price = float(latest["open"])
        low_price = float(latest["low"])
        high_price = float(latest["high"])
        lower_wick = min(open_price, close) - low_price
        upper_wick = high_price - max(open_price, close)
        body_size = abs(close - open_price)
        bullish_rejection = close > open_price and lower_wick >= body_size * 0.5
        bearish_rejection = close < open_price and upper_wick >= body_size * 0.5
        long_trend_ok = close >= trend_ema[latest_index] or trend_ema[latest_index] >= trend_ema[max(0, latest_index - 3)]
        short_trend_ok = close <= trend_ema[latest_index] or trend_ema[latest_index] <= trend_ema[max(0, latest_index - 3)]
        macd_bullish = self._cross_over(macd_line, signal_line, latest_index) or (
            histogram[latest_index] > previous_histogram and macd_line[latest_index] >= signal_line[latest_index]
        )
        macd_bearish = self._cross_under(macd_line, signal_line, latest_index) or (
            histogram[latest_index] < previous_histogram and macd_line[latest_index] <= signal_line[latest_index]
        )
        rsi_recovering = previous_rsi <= float(self._params["rsi_long_floor"]) and latest_rsi > previous_rsi
        rsi_fading = previous_rsi >= float(self._params["rsi_short_ceiling"]) and latest_rsi < previous_rsi

        position = 1 if self._last_action == "long" else -1 if self._last_action == "short" else 0
        long_signal = False
        short_signal = False
        if support_zone is not None and bool(self._params.get("use_longs", True)):
            near_support = low_price <= support_zone.upper + zone_buffer and close >= support_zone.lower - zone_buffer
            reward_ok = self._reward_risk_ok(
                resistance_zone,
                entry_price=close,
                risk_distance=atr_value * float(self._params["atr_stop_mult"]),
                min_reward_risk=float(self._params["min_reward_risk"]),
                long_side=True,
            )
            long_signal = position <= 0 and near_support and bullish_rejection and long_trend_ok and rsi_recovering and macd_bullish and reward_ok
        if resistance_zone is not None and bool(self._params.get("use_shorts", False)):
            near_resistance = high_price >= resistance_zone.lower - zone_buffer and close <= resistance_zone.upper + zone_buffer
            reward_ok = self._reward_risk_ok(
                support_zone,
                entry_price=close,
                risk_distance=atr_value * float(self._params["atr_stop_mult"]),
                min_reward_risk=float(self._params["min_reward_risk"]),
                long_side=False,
            )
            short_signal = position >= 0 and near_resistance and bearish_rejection and short_trend_ok and rsi_fading and macd_bearish and reward_ok

        exit_long_signal = position > 0 and (
            (resistance_zone is not None and high_price >= resistance_zone.lower)
            or (latest_rsi >= float(self._params["exit_rsi_long"]) and histogram[latest_index] < previous_histogram)
        )
        exit_short_signal = position < 0 and (
            (support_zone is not None and low_price <= support_zone.upper)
            or (latest_rsi <= float(self._params["exit_rsi_short"]) and histogram[latest_index] > previous_histogram)
        )

        next_action = self._last_action
        reason = ""
        if long_signal:
            next_action = "long"
            reason = "Rebote confirmado en soporte dinamico con RSI y MACD"
        elif short_signal:
            next_action = "short"
            reason = "Rechazo confirmado en resistencia dinamica con RSI y MACD"
        elif exit_long_signal or exit_short_signal:
            next_action = "flat"
            reason = "Salida por llegada a zona opuesta o deterioro de momentum"

        if next_action == self._last_action:
            return None

        self._last_action = next_action
        return Signal(
            symbol=self._symbol,
            timeframe=self._timeframe,
            action=next_action,
            reason=reason,
            close_time=int(latest["close_time"]),
            price=close,
        )

    @staticmethod
    def _cross_over(first: list[float], second: list[float], index: int) -> bool:
        if index == 0:
            return False
        return first[index] > second[index] and first[index - 1] <= second[index - 1]

    @staticmethod
    def _cross_under(first: list[float], second: list[float], index: int) -> bool:
        if index == 0:
            return False
        return first[index] < second[index] and first[index - 1] >= second[index - 1]

    @staticmethod
    def _reward_risk_ok(
        target_zone: PriceZone | None,
        *,
        entry_price: float,
        risk_distance: float,
        min_reward_risk: float,
        long_side: bool,
    ) -> bool:
        if target_zone is None or risk_distance <= 0:
            return True
        reward_distance = (target_zone.lower - entry_price) if long_side else (entry_price - target_zone.upper)
        if reward_distance <= 0:
            return False
        return reward_distance / risk_distance >= min_reward_risk


class FirstCandleVwapIntradayEngine(BaseStrategyEngine):
    def evaluate(self, candles: list[dict[str, Any]]) -> Signal | None:
        if len(candles) < 2:
            return None

        session_keys = [_session_key_from_runtime_candle(candle) for candle in candles]
        latest_index = len(candles) - 1
        latest = candles[latest_index]
        current_session_key = session_keys[latest_index]
        first_index = session_keys.index(current_session_key)
        session_length = latest_index - first_index + 1
        if session_length < 2:
            return None

        closes = [float(candle["close"]) for candle in candles]
        highs = [float(candle["high"]) for candle in candles]
        lows = [float(candle["low"]) for candle in candles]
        volumes = [float(candle.get("volume", 0.0) or 0.0) for candle in candles]
        vwap_values = session_vwap(highs, lows, closes, volumes, session_keys)

        first_candle = candles[first_index]
        first_open = float(first_candle["open"])
        first_close = float(first_candle["close"])
        first_low = float(first_candle["low"])
        first_high = float(first_candle["high"])
        close = closes[latest_index]
        latest_low = lows[latest_index]
        latest_high = highs[latest_index]
        latest_vwap = vwap_values[latest_index]
        position = 1 if self._last_action == "long" else -1 if self._last_action == "short" else 0
        use_longs = bool(self._params.get("use_longs", True))
        use_shorts = bool(self._params.get("use_shorts", True))
        bullish_bias = first_close > first_open
        bearish_bias = first_close < first_open
        second_candle_index = first_index + 1
        is_second_candle = latest_index == second_candle_index
        end_of_session = _is_last_bar_of_utc_day(int(latest["close_time"]), str(self._timeframe))

        next_action = self._last_action
        reason = ""
        if position > 0 and latest_low <= first_low:
            next_action = "flat"
            reason = "First candle VWAP exit por stop en minimo de la primera vela"
        elif position < 0 and latest_high >= first_high:
            next_action = "flat"
            reason = "First candle VWAP exit por stop en maximo de la primera vela"
        elif position > 0 and close <= latest_vwap:
            next_action = "flat"
            reason = "First candle VWAP exit por perdida de VWAP"
        elif position < 0 and close >= latest_vwap:
            next_action = "flat"
            reason = "First candle VWAP exit por recuperacion sobre VWAP"
        elif position != 0 and end_of_session:
            next_action = "flat"
            reason = "First candle VWAP exit al cierre de la sesion UTC"
        elif position == 0 and is_second_candle and bullish_bias and use_longs and close > latest_vwap:
            next_action = "long"
            reason = "Primera vela verde y segunda vela confirma por encima del VWAP"
        elif position == 0 and is_second_candle and bearish_bias and use_shorts and close < latest_vwap:
            next_action = "short"
            reason = "Primera vela roja y segunda vela confirma por debajo del VWAP"

        if next_action == self._last_action:
            return None

        self._last_action = next_action
        return Signal(
            symbol=self._symbol,
            timeframe=self._timeframe,
            action=next_action,
            reason=reason,
            close_time=int(latest["close_time"]),
            price=close,
        )


def _session_key_from_runtime_candle(candle: dict[str, Any]) -> str:
    close_time = int(candle["close_time"])
    return datetime.fromtimestamp(close_time / 1000, tz=UTC).date().isoformat()


def _is_last_bar_of_utc_day(close_time_ms: int, timeframe: str) -> bool:
    bar_duration = _timeframe_to_timedelta(timeframe)
    close_instant = datetime.fromtimestamp(close_time_ms / 1000, tz=UTC)
    next_bar_instant = close_instant + timedelta(milliseconds=1) + bar_duration
    return close_instant.date() != next_bar_instant.date()


def _timeframe_to_timedelta(timeframe: str) -> timedelta:
    value = timeframe.strip().lower()
    if value.endswith("m"):
        return timedelta(minutes=int(value[:-1]))
    if value.endswith("h"):
        return timedelta(hours=int(value[:-1]))
    if value.endswith("d"):
        return timedelta(days=int(value[:-1]))
    raise ValueError(f"Unsupported timeframe for intraday session handling: {timeframe}")


class FirstCandleEmaIntradayEngine(BaseStrategyEngine):
    def evaluate(self, candles: list[dict[str, Any]]) -> Signal | None:
        ema_length = int(self._params.get("ema_length", 20))
        if len(candles) < max(2, ema_length):
            return None

        session_keys = [_session_key_from_runtime_candle(candle) for candle in candles]
        latest_index = len(candles) - 1
        latest = candles[latest_index]
        current_session_key = session_keys[latest_index]
        first_index = session_keys.index(current_session_key)
        session_length = latest_index - first_index + 1
        if session_length < 2:
            return None

        closes = [float(candle["close"]) for candle in candles]
        ema_values = ema(closes, ema_length)
        first_candle = candles[first_index]
        first_open = float(first_candle["open"])
        first_close = float(first_candle["close"])
        first_low = float(first_candle["low"])
        first_high = float(first_candle["high"])
        close = closes[latest_index]
        latest_low = float(latest["low"])
        latest_high = float(latest["high"])
        latest_ema = ema_values[latest_index]
        position = 1 if self._last_action == "long" else -1 if self._last_action == "short" else 0
        use_longs = bool(self._params.get("use_longs", True))
        use_shorts = bool(self._params.get("use_shorts", True))
        bullish_bias = first_close > first_open
        bearish_bias = first_close < first_open
        second_candle_index = first_index + 1
        is_second_candle = latest_index == second_candle_index
        end_of_session = _is_last_bar_of_utc_day(int(latest["close_time"]), str(self._timeframe))

        next_action = self._last_action
        reason = ""
        if position > 0 and latest_low <= first_low:
            next_action = "flat"
            reason = "First candle EMA exit por stop en minimo de la primera vela"
        elif position < 0 and latest_high >= first_high:
            next_action = "flat"
            reason = "First candle EMA exit por stop en maximo de la primera vela"
        elif position > 0 and close <= latest_ema:
            next_action = "flat"
            reason = "First candle EMA exit por perdida de EMA"
        elif position < 0 and close >= latest_ema:
            next_action = "flat"
            reason = "First candle EMA exit por recuperacion sobre EMA"
        elif position != 0 and end_of_session:
            next_action = "flat"
            reason = "First candle EMA exit al cierre de la sesion UTC"
        elif position == 0 and is_second_candle and bullish_bias and use_longs and close > latest_ema:
            next_action = "long"
            reason = "Primera vela verde y segunda vela confirma por encima de la EMA"
        elif position == 0 and is_second_candle and bearish_bias and use_shorts and close < latest_ema:
            next_action = "short"
            reason = "Primera vela roja y segunda vela confirma por debajo de la EMA"

        if next_action == self._last_action:
            return None

        self._last_action = next_action
        return Signal(
            symbol=self._symbol,
            timeframe=self._timeframe,
            action=next_action,
            reason=reason,
            close_time=int(latest["close_time"]),
            price=close,
        )


class FirstCandleAtrIntradayEngine(BaseStrategyEngine):
    def evaluate(self, candles: list[dict[str, Any]]) -> Signal | None:
        atr_length = int(self._params.get("atr_length", 14))
        if len(candles) < max(2, atr_length):
            return None

        session_keys = [_session_key_from_runtime_candle(candle) for candle in candles]
        latest_index = len(candles) - 1
        latest = candles[latest_index]
        current_session_key = session_keys[latest_index]
        first_index = session_keys.index(current_session_key)
        second_candle_index = first_index + 1
        session_length = latest_index - first_index + 1
        if session_length < 2 or second_candle_index >= len(candles):
            return None

        closes = [float(candle["close"]) for candle in candles]
        highs = [float(candle["high"]) for candle in candles]
        lows = [float(candle["low"]) for candle in candles]
        atr_values = atr(highs, lows, closes, atr_length)

        first_candle = candles[first_index]
        second_candle = candles[second_candle_index]
        first_open = float(first_candle["open"])
        first_close = float(first_candle["close"])
        first_low = float(first_candle["low"])
        first_high = float(first_candle["high"])
        first_range = first_high - first_low
        atr_reference = atr_values[first_index]
        range_ratio = 0.0 if atr_reference <= 0 else first_range / atr_reference
        minimum_ratio = float(self._params.get("min_first_candle_atr_ratio", 0.8))
        breakout_required = bool(self._params.get("require_breakout", True))
        close = closes[latest_index]
        latest_low = lows[latest_index]
        latest_high = highs[latest_index]
        position = 1 if self._last_action == "long" else -1 if self._last_action == "short" else 0
        use_longs = bool(self._params.get("use_longs", True))
        use_shorts = bool(self._params.get("use_shorts", True))
        bullish_bias = first_close > first_open
        bearish_bias = first_close < first_open
        second_close = float(second_candle["close"])
        atr_at_entry = atr_values[second_candle_index]
        long_target = second_close + atr_at_entry * float(self._params.get("atr_target_mult", 1.5))
        short_target = second_close - atr_at_entry * float(self._params.get("atr_target_mult", 1.5))
        second_breaks_high = float(second_candle["high"]) > first_high
        second_breaks_low = float(second_candle["low"]) < first_low
        breakout_long_ok = second_breaks_high if breakout_required else True
        breakout_short_ok = second_breaks_low if breakout_required else True
        is_second_candle = latest_index == second_candle_index
        end_of_session = _is_last_bar_of_utc_day(int(latest["close_time"]), str(self._timeframe))

        next_action = self._last_action
        reason = ""
        if position > 0 and latest_low <= first_low:
            next_action = "flat"
            reason = "First candle ATR exit por stop en minimo de la primera vela"
        elif position < 0 and latest_high >= first_high:
            next_action = "flat"
            reason = "First candle ATR exit por stop en maximo de la primera vela"
        elif position > 0 and latest_high >= long_target:
            next_action = "flat"
            reason = "First candle ATR exit por objetivo ATR alcanzado"
        elif position < 0 and latest_low <= short_target:
            next_action = "flat"
            reason = "First candle ATR exit por objetivo ATR alcanzado"
        elif position != 0 and end_of_session:
            next_action = "flat"
            reason = "First candle ATR exit al cierre de la sesion UTC"
        elif (
            position == 0
            and is_second_candle
            and bullish_bias
            and use_longs
            and range_ratio >= minimum_ratio
            and breakout_long_ok
        ):
            next_action = "long"
            reason = "Primera vela alcista con rango suficiente vs ATR y ruptura de continuidad"
        elif (
            position == 0
            and is_second_candle
            and bearish_bias
            and use_shorts
            and range_ratio >= minimum_ratio
            and breakout_short_ok
        ):
            next_action = "short"
            reason = "Primera vela bajista con rango suficiente vs ATR y ruptura de continuidad"

        if next_action == self._last_action:
            return None

        self._last_action = next_action
        return Signal(
            symbol=self._symbol,
            timeframe=self._timeframe,
            action=next_action,
            reason=reason,
            close_time=int(latest["close_time"]),
            price=close,
        )


class CustomMultiIndicatorEngine(BaseStrategyEngine):
    def evaluate(self, candles: list[dict[str, Any]]) -> Signal | None:
        use_rsi = bool(self._params.get("enable_rsi", False))
        use_macd = bool(self._params.get("enable_macd", False))
        use_atr = bool(self._params.get("enable_atr", False))
        use_vwap = bool(self._params.get("enable_vwap", False))
        required_bars = 2
        if use_rsi:
            required_bars = max(required_bars, int(self._params.get("rsi_length", 14)) + 1)
        if use_macd:
            required_bars = max(required_bars, int(self._params.get("macd_slow_length", 26)) + int(self._params.get("macd_signal_length", 9)))
        if use_atr:
            required_bars = max(required_bars, int(self._params.get("atr_length", 14)) + 1)
        if len(candles) < required_bars:
            return None

        latest = candles[-1]
        latest_close_time = int(latest["close_time"])
        close = float(latest["close"])
        position = 1 if self._last_action == "long" else -1 if self._last_action == "short" else 0
        entry_window_open = _custom_filters_allow_trading(latest_close_time, self._params)
        seasonal_only_candidate = not any((use_rsi, use_macd, use_atr, use_vwap))
        if not entry_window_open and position == 0 and not seasonal_only_candidate:
            return None

        closes = [float(candle["close"]) for candle in candles]
        highs = [float(candle["high"]) for candle in candles]
        lows = [float(candle["low"]) for candle in candles]
        long_checks: list[tuple[str, bool]] = []
        short_checks: list[tuple[str, bool]] = []

        if use_rsi:
            rsi_values = rsi(closes, int(self._params.get("rsi_length", 14)))
            latest_rsi = rsi_values[-1]
            if latest_rsi is None:
                return None
            long_checks.append(("RSI", latest_rsi >= float(self._params.get("rsi_long_threshold", 55.0))))
            short_checks.append(("RSI", latest_rsi <= float(self._params.get("rsi_short_threshold", 45.0))))
        if use_macd:
            macd_line, signal_line, histogram = macd(
                closes,
                int(self._params.get("macd_fast_length", 12)),
                int(self._params.get("macd_slow_length", 26)),
                int(self._params.get("macd_signal_length", 9)),
            )
            long_checks.append(("MACD", macd_line[-1] > signal_line[-1] and histogram[-1] >= 0))
            short_checks.append(("MACD", macd_line[-1] < signal_line[-1] and histogram[-1] <= 0))
        if use_atr:
            atr_values = atr(highs, lows, closes, int(self._params.get("atr_length", 14)))
            atr_ratio = 0.0 if close == 0 else atr_values[-1] / close
            volatility_ok = atr_ratio >= float(self._params.get("atr_min_ratio", 0.002))
            long_checks.append(("ATR", volatility_ok))
            short_checks.append(("ATR", volatility_ok))
        if use_vwap:
            volumes = [float(candle.get("volume", 0.0) or 0.0) for candle in candles]
            session_keys = [_session_key_from_runtime_candle(candle) for candle in candles]
            vwap_values = session_vwap(highs, lows, closes, volumes, session_keys)
            long_checks.append(("VWAP", close > vwap_values[-1]))
            short_checks.append(("VWAP", close < vwap_values[-1]))

        use_longs = bool(self._params.get("use_longs", True))
        use_shorts = bool(self._params.get("use_shorts", True))
        seasonal_only = not long_checks and not short_checks
        seasonal_entry_triggered = _seasonal_entry_triggered(candles, self._params) if seasonal_only else False
        bullish_alignment = all(check for _, check in long_checks) if long_checks else seasonal_only and use_longs and not use_shorts and seasonal_entry_triggered
        bearish_alignment = all(check for _, check in short_checks) if short_checks else seasonal_only and use_shorts and not use_longs and seasonal_entry_triggered
        take_profit_hit, take_profit_reason = self._check_take_profit(close, candles)
        stop_loss_hit, stop_loss_reason = self._check_stop_loss(close, candles)

        next_action = self._last_action
        reason = ""
        if position != 0 and take_profit_hit:
            next_action = "flat"
            reason = take_profit_reason
        elif position != 0 and stop_loss_hit:
            next_action = "flat"
            reason = stop_loss_reason
        elif use_longs and bullish_alignment and position <= 0:
            next_action = "long"
            reason = "Long por ventana estacional activa" if seasonal_only else f"Long por alineacion de filtros: {_format_custom_filter_names(long_checks)}"
        elif use_shorts and bearish_alignment and position >= 0:
            next_action = "short"
            reason = "Short por ventana estacional activa" if seasonal_only else f"Short por alineacion de filtros: {_format_custom_filter_names(short_checks)}"
        elif position > 0 and not bullish_alignment and not seasonal_only:
            next_action = "flat"
            reason = "Salida long por fin de ventana estacional" if seasonal_only else f"Salida long por perdida de filtros: {_format_custom_filter_names(long_checks)}"
        elif position < 0 and not bearish_alignment and not seasonal_only:
            next_action = "flat"
            reason = "Salida short por fin de ventana estacional" if seasonal_only else f"Salida short por perdida de filtros: {_format_custom_filter_names(short_checks)}"

        if next_action == self._last_action:
            return None

        self._last_action = next_action
        return Signal(
            symbol=self._symbol,
            timeframe=self._timeframe,
            action=next_action,
            reason=reason,
            close_time=latest_close_time,
            price=close,
        )

    def _check_take_profit(self, close: float, candles: list[dict[str, Any]]) -> tuple[bool, str]:
        return self._check_exit_rule(close, candles, "take_profit")

    def _check_stop_loss(self, close: float, candles: list[dict[str, Any]]) -> tuple[bool, str]:
        return self._check_exit_rule(close, candles, "stop_loss")

    def _check_exit_rule(self, close: float, candles: list[dict[str, Any]], prefix: str) -> tuple[bool, str]:
        position = 1 if self._last_action == "long" else -1 if self._last_action == "short" else 0
        if position == 0 or self._entry_price is None or self._entry_close_time is None:
            return False, ""
        rule_type = str(self._params.get(f"{prefix}_type") or "none").lower()
        if rule_type == "none":
            return False, ""

        if rule_type == "date":
            current_date = datetime.fromtimestamp(int(candles[-1]["close_time"]) / 1000, tz=UTC).date()
            previous_date = datetime.fromtimestamp(int(candles[-2]["close_time"]) / 1000, tz=UTC).date() if len(candles) > 1 else None
            start_rule, end_rule = _extract_custom_exit_window(self._params, prefix)
            if not _date_rule_has_month_day(start_rule) or not _date_rule_has_month_day(end_rule):
                return False, ""
            if _matches_exit_date_window(previous_date, current_date, start_rule, end_rule):
                return True, f"Salida por {prefix.replace('_', ' ')} en ventana {_format_date_window(start_rule, end_rule)}"
            return False, ""

        raw_value = float(self._params.get(f"{prefix}_value", 0.0) or 0.0)

        if rule_type == "price_pct":
            if raw_value <= 0:
                return False, ""
            price_ratio = (close - self._entry_price) / self._entry_price if self._entry_price else 0.0
            threshold = raw_value / 100.0
            hit = price_ratio >= threshold if prefix == "take_profit" and position > 0 else False
            hit = hit or (price_ratio <= -threshold if prefix == "stop_loss" and position > 0 else False)
            hit = hit or (-price_ratio >= threshold if prefix == "take_profit" and position < 0 else False)
            hit = hit or (-price_ratio <= -threshold if prefix == "stop_loss" and position < 0 else False)
            if hit:
                return True, f"Salida por {prefix.replace('_', ' ')} de {raw_value:.2f}%"
            return False, ""

        if rule_type == "bars":
            if raw_value <= 0:
                return False, ""
            bars_since_entry = sum(1 for candle in candles if int(candle["close_time"]) > self._entry_close_time)
            if bars_since_entry >= int(raw_value):
                return True, f"Salida por {prefix.replace('_', ' ')} tras {int(raw_value)} velas"
            return False, ""

        if rule_type == "parameter":
            reference_name = str(self._params.get(f"{prefix}_reference") or "").strip()
            raw_value = self._resolve_parameter_reference(reference_name)
            if raw_value <= 0:
                return False, ""
            if position > 0:
                take_profit_price = self._entry_price + raw_value
                stop_loss_price = self._entry_price - raw_value
            else:
                take_profit_price = self._entry_price - raw_value
                stop_loss_price = self._entry_price + raw_value
            if prefix == "take_profit":
                hit = close >= take_profit_price if position > 0 else close <= take_profit_price
            else:
                hit = close <= stop_loss_price if position > 0 else close >= stop_loss_price
            if hit:
                return True, f"Salida por {prefix.replace('_', ' ')} segun parametro {reference_name} ({raw_value:.4f})"
        return False, ""

    def _resolve_parameter_reference(self, reference_name: str) -> float:
        if not reference_name:
            return 0.0
        try:
            return float(self._params.get(reference_name, 0.0) or 0.0)
        except (TypeError, ValueError):
            return 0.0


def _custom_filters_allow_trading(close_time_ms: int, params: dict[str, Any]) -> bool:
    current_dt = datetime.fromtimestamp(close_time_ms / 1000, tz=UTC)
    current_date = current_dt.date()
    if bool(params.get("enable_weekday_filter", False)):
        allowed_weekdays = {int(value) for value in params.get("allowed_weekdays", [])}
        if allowed_weekdays and current_dt.weekday() not in allowed_weekdays:
            return False
    if bool(params.get("enable_date_range", False)):
        start_rule = _extract_custom_date_rule(params, prefix="start", mode_key="date_range_mode", legacy_key="start_date", default_mode="day")
        end_rule = _extract_custom_date_rule(params, prefix="end", mode_key="date_range_mode", legacy_key="end_date", default_mode="day")
        if _date_rule_has_value(start_rule) and _compare_current_date_to_rule(current_date, start_rule) < 0:
            return False
        if _date_rule_has_value(end_rule) and _compare_current_date_to_rule(current_date, end_rule) > 0:
            return False
    if bool(params.get("enable_calendar_dates", False)):
        allowed_calendar_dates = {str(value).strip() for value in params.get("allowed_calendar_dates", []) if str(value).strip()}
        if allowed_calendar_dates and current_dt.strftime("%m-%d") not in allowed_calendar_dates:
            return False
    return True


def _custom_entry_filters_allow_trading(close_time_ms: int, params: dict[str, Any], *, include_calendar_dates: bool = True) -> bool:
    current_dt = datetime.fromtimestamp(close_time_ms / 1000, tz=UTC)
    current_date = current_dt.date()
    if bool(params.get("enable_weekday_filter", False)):
        allowed_weekdays = {int(value) for value in params.get("allowed_weekdays", [])}
        if allowed_weekdays and current_dt.weekday() not in allowed_weekdays:
            return False
    if bool(params.get("enable_date_range", False)):
        start_rule = _extract_custom_date_rule(params, prefix="start", mode_key="date_range_mode", legacy_key="start_date", default_mode="day")
        if _date_rule_has_value(start_rule) and _compare_current_date_to_rule(current_date, start_rule) < 0:
            return False
    if include_calendar_dates and bool(params.get("enable_calendar_dates", False)):
        allowed_calendar_dates = {str(value).strip() for value in params.get("allowed_calendar_dates", []) if str(value).strip()}
        if allowed_calendar_dates and current_dt.strftime("%m-%d") not in allowed_calendar_dates:
            return False
    return True


def _seasonal_entry_triggered(candles: list[dict[str, Any]], params: dict[str, Any]) -> bool:
    if not candles:
        return False
    current_close_time = int(candles[-1]["close_time"])
    current_allowed = _custom_entry_filters_allow_trading(current_close_time, params, include_calendar_dates=False)
    if not current_allowed:
        return False
    if bool(params.get("enable_calendar_dates", False)):
        return _seasonal_calendar_date_triggered(candles, params)
    if len(candles) == 1:
        return True
    previous_close_time = int(candles[-2]["close_time"])
    previous_allowed = _custom_entry_filters_allow_trading(previous_close_time, params, include_calendar_dates=False)
    return not previous_allowed


def _seasonal_calendar_date_triggered(candles: list[dict[str, Any]], params: dict[str, Any]) -> bool:
    if not candles:
        return False
    current_date = datetime.fromtimestamp(int(candles[-1]["close_time"]) / 1000, tz=UTC).date()
    previous_date = datetime.fromtimestamp(int(candles[-2]["close_time"]) / 1000, tz=UTC).date() if len(candles) > 1 else None
    calendar_dates = [str(value).strip() for value in params.get("allowed_calendar_dates", []) if str(value).strip()]
    for raw_rule in calendar_dates:
        parsed = _parse_month_day_value(raw_rule)
        if parsed is None:
            continue
        month, day = parsed
        for candidate_year in (current_date.year - 1, current_date.year):
            target_date = _scheduled_calendar_date(candidate_year, month, day)
            if target_date is None:
                continue
            if previous_date is None:
                if current_date == target_date:
                    return True
                continue
            if previous_date < target_date <= current_date:
                return True
    return False


def _extract_custom_date_rule(
    params: dict[str, Any],
    *,
    prefix: str,
    mode_key: str | None = None,
    legacy_key: str | None = None,
    default_mode: str = "day",
) -> dict[str, Any]:
    rule_mode_key = mode_key or f"{prefix}_mode"
    rule_legacy_key = legacy_key or prefix
    mode = str(params.get(rule_mode_key) or "").strip().lower() or default_mode
    day = _coerce_date_part(params.get(f"{prefix}_day"))
    month = _coerce_date_part(params.get(f"{prefix}_month"))
    year = _coerce_date_part(params.get(f"{prefix}_year"))
    legacy_value = str(params.get(rule_legacy_key) or "").strip()

    if legacy_value and day is None and month is None and year is None:
        parsed = datetime.fromisoformat(legacy_value).date()
        mode = "full_date"
        day = parsed.day
        month = parsed.month
        year = parsed.year

    return {
        "mode": mode,
        "day": day,
        "month": month,
        "year": year,
    }


def _coerce_date_part(value: Any) -> int | None:
    if value in (None, ""):
        return None
    try:
        return int(value)
    except (TypeError, ValueError):
        return None


def _date_rule_has_value(rule: dict[str, Any]) -> bool:
    return rule.get("day") is not None


def _date_rule_has_month_day(rule: dict[str, Any]) -> bool:
    return rule.get("day") is not None and rule.get("month") is not None


def _rule_sort_key(rule: dict[str, Any]) -> tuple[int, ...] | None:
    if not _date_rule_has_value(rule):
        return None
    mode = str(rule.get("mode") or "day")
    if mode == "day":
        return (int(rule["day"]),)
    if mode == "day_month":
        return (int(rule["month"]), int(rule["day"]))
    return (int(rule["year"]), int(rule["month"]), int(rule["day"]))


def _current_date_sort_key(current_date: date, mode: str) -> tuple[int, ...]:
    if mode == "day":
        return (current_date.day,)
    if mode == "day_month":
        return (current_date.month, current_date.day)
    return (current_date.year, current_date.month, current_date.day)


def _compare_current_date_to_rule(current_date: date, rule: dict[str, Any]) -> int:
    rule_key = _rule_sort_key(rule)
    if rule_key is None:
        return 0
    current_key = _current_date_sort_key(current_date, str(rule.get("mode") or "day"))
    if current_key < rule_key:
        return -1
    if current_key > rule_key:
        return 1
    return 0


def _extract_custom_exit_window(params: dict[str, Any], prefix: str) -> tuple[dict[str, Any], dict[str, Any]]:
    start_rule = _extract_custom_date_rule(
        params,
        prefix=f"{prefix}_start",
        mode_key=f"{prefix}_window_mode",
        legacy_key=f"{prefix}_start_date",
        default_mode="day_month",
    )
    end_rule = _extract_custom_date_rule(
        params,
        prefix=f"{prefix}_end",
        mode_key=f"{prefix}_window_mode",
        legacy_key=f"{prefix}_end_date",
        default_mode="day_month",
    )
    legacy_rule = _extract_custom_date_rule(
        params,
        prefix=f"{prefix}_date",
        mode_key=f"{prefix}_date_mode",
        legacy_key=f"{prefix}_date",
        default_mode="day_month",
    )
    if not _date_rule_has_month_day(start_rule) and _date_rule_has_month_day(legacy_rule):
        start_rule = {"mode": "day_month", "day": legacy_rule["day"], "month": legacy_rule["month"], "year": None}
    if not _date_rule_has_month_day(end_rule) and _date_rule_has_month_day(legacy_rule):
        end_rule = {"mode": "day_month", "day": legacy_rule["day"], "month": legacy_rule["month"], "year": None}
    return start_rule, end_rule


def _matches_exit_date_window(previous_date: date | None, current_date: date, start_rule: dict[str, Any], end_rule: dict[str, Any]) -> bool:
    if not _date_rule_has_month_day(start_rule) or not _date_rule_has_month_day(end_rule):
        return False
    start_key = (int(start_rule["month"]), int(start_rule["day"]))
    end_key = (int(end_rule["month"]), int(end_rule["day"]))
    wraps_year = start_key > end_key

    for candidate_start_year in (current_date.year - 1, current_date.year):
        start_date = _scheduled_calendar_date(candidate_start_year, int(start_rule["month"]), int(start_rule["day"]))
        end_year = candidate_start_year + 1 if wraps_year else candidate_start_year
        end_date = _scheduled_calendar_date(end_year, int(end_rule["month"]), int(end_rule["day"]))
        if start_date is None or end_date is None:
            continue
        if previous_date is None and start_date <= current_date <= end_date:
            return True
        if previous_date is not None and previous_date < end_date and current_date >= start_date:
            return True
    return False


def _scheduled_calendar_date(year: int, month: int, day: int) -> date | None:
    try:
        return date(year, month, day)
    except ValueError:
        return None


def _parse_month_day_value(value: str) -> tuple[int, int] | None:
    parts = str(value).strip().split("-", 1)
    if len(parts) != 2:
        return None
    try:
        month = int(parts[0])
        day = int(parts[1])
    except ValueError:
        return None
    if month < 1 or month > 12 or day < 1 or day > 31:
        return None
    return month, day


def _format_date_window(start_rule: dict[str, Any], end_rule: dict[str, Any]) -> str:
    start_label = _format_date_rule(start_rule)
    end_label = _format_date_rule(end_rule)
    if not start_label or not end_label:
        return ""
    if start_label == end_label:
        return start_label
    return f"{start_label} a {end_label}"


def _format_date_rule(rule: dict[str, Any]) -> str:
    if not _date_rule_has_value(rule):
        return ""
    mode = str(rule.get("mode") or "day")
    if mode == "day":
        return f"dia {int(rule['day'])}"
    if mode == "day_month":
        return f"{int(rule['month']):02d}-{int(rule['day']):02d}"
    return f"{int(rule['year']):04d}-{int(rule['month']):02d}-{int(rule['day']):02d}"


def _format_custom_filter_names(checks: list[tuple[str, bool]]) -> str:
    return ", ".join(name for name, _ in checks) if checks else "sin filtros"


def build_strategy_engine(name: str, symbol: str, timeframe: str, params: dict[str, Any]) -> BaseStrategyEngine:
    engines = {
        "rsi_macd_ema": RsiMacdEmaEngine,
        "algoritm1_1d": Algoritm11dEngine,
        "bb_rsi_atr_volatility_adaptive_1d": BBRsiAtrVolatilityAdaptiveEngine,
        "support_resistance_rsi_macd_1d": SupportResistanceRsiMacdEngine,
        "first_candle_vwap_intraday": FirstCandleVwapIntradayEngine,
        "first_candle_ema_intraday": FirstCandleEmaIntradayEngine,
        "first_candle_atr_intraday": FirstCandleAtrIntradayEngine,
        "seasonal_strategy": CustomMultiIndicatorEngine,
        "custom_multi_indicator": CustomMultiIndicatorEngine,
    }
    try:
        engine_class = engines[name]
    except KeyError as exc:
        raise ValueError(f"Unsupported strategy engine: {name}") from exc
    return engine_class(symbol=symbol, timeframe=timeframe, params=params)
