from __future__ import annotations

from dataclasses import dataclass

from backend.algorithms.indicators import session_vwap
from backend.backtesting_python.data_loader import Candle
from backend.backtesting_python.strategy_first_candle_vwap_intraday import (
    FirstCandleVwapIntradayParams,
    candle_session_key,
    params_to_dict,
)


@dataclass(slots=True)
class Trade:
    side: str
    entry_timestamp: str
    exit_timestamp: str
    entry_price: float
    exit_price: float
    quantity: float
    gross_pnl: float
    net_pnl: float
    reason: str


@dataclass(slots=True)
class EquityPoint:
    timestamp: str
    equity: float


@dataclass(slots=True)
class BacktestResult:
    parameters: dict[str, int | float | bool]
    initial_capital: float
    final_equity: float
    net_profit: float
    net_profit_pct: float
    max_drawdown_pct: float
    total_trades: int
    winning_trades: int
    losing_trades: int
    win_rate_pct: float
    profit_factor: float
    avg_trade_pnl: float
    return_over_drawdown: float
    equity_curve: list[EquityPoint]
    trades: list[Trade]


def run_backtest(
    candles: list[Candle],
    params: FirstCandleVwapIntradayParams,
    initial_capital: float = 10_000.0,
    commission_pct: float = 0.04,
) -> BacktestResult:
    if len(candles) < 2:
        raise ValueError("Not enough candles for first candle VWAP intraday backtesting")

    session_keys = [candle_session_key(candle) for candle in candles]
    highs = [candle.high for candle in candles]
    lows = [candle.low for candle in candles]
    closes = [candle.close for candle in candles]
    volumes = [candle.volume for candle in candles]
    vwap_values = session_vwap(highs, lows, closes, volumes, session_keys)
    session_boundaries = build_session_boundaries(candles)
    equity = initial_capital
    position = 0
    quantity = 0.0
    entry_price = 0.0
    entry_timestamp = ""
    entry_equity = 0.0
    stop_price = 0.0
    entry_session = ""
    entry_index = -1
    trades: list[Trade] = []
    equity_curve: list[EquityPoint] = []
    peak_equity = equity
    max_drawdown_pct = 0.0

    for index, candle in enumerate(candles):
        session_key = session_keys[index]
        first_index, last_index = session_boundaries[session_key]
        first_candle = candles[first_index]
        first_open = first_candle.open
        first_close = first_candle.close
        bullish_bias = first_close > first_open
        bearish_bias = first_close < first_open
        latest_vwap = vwap_values[index]

        if position != 0 and index > entry_index:
            if position > 0 and candle.low <= stop_price:
                equity, trade = _close_trade(
                    entry_equity,
                    position,
                    quantity,
                    entry_price,
                    stop_price,
                    entry_timestamp,
                    candle.timestamp,
                    commission_pct,
                    "stop",
                )
                trades.append(trade)
                position = 0
                quantity = 0.0
                entry_price = 0.0
                entry_equity = 0.0
                stop_price = 0.0
                entry_session = ""
                entry_index = -1
                peak_equity = max(peak_equity, equity)
                max_drawdown_pct = max(max_drawdown_pct, _drawdown_pct(peak_equity, equity))
                equity_curve.append(EquityPoint(timestamp=candle.timestamp, equity=equity))
                continue
            if position < 0 and candle.high >= stop_price:
                equity, trade = _close_trade(
                    entry_equity,
                    position,
                    quantity,
                    entry_price,
                    stop_price,
                    entry_timestamp,
                    candle.timestamp,
                    commission_pct,
                    "stop",
                )
                trades.append(trade)
                position = 0
                quantity = 0.0
                entry_price = 0.0
                entry_equity = 0.0
                stop_price = 0.0
                entry_session = ""
                entry_index = -1
                peak_equity = max(peak_equity, equity)
                max_drawdown_pct = max(max_drawdown_pct, _drawdown_pct(peak_equity, equity))
                equity_curve.append(EquityPoint(timestamp=candle.timestamp, equity=equity))
                continue

        if position > 0 and index > entry_index and candle.close <= latest_vwap:
            equity, trade = _close_trade(
                entry_equity,
                position,
                quantity,
                entry_price,
                candle.close,
                entry_timestamp,
                candle.timestamp,
                commission_pct,
                "vwap_cross",
            )
            trades.append(trade)
            position = 0
            quantity = 0.0
            entry_price = 0.0
            entry_equity = 0.0
            stop_price = 0.0
            entry_session = ""
            entry_index = -1
        elif position < 0 and index > entry_index and candle.close >= latest_vwap:
            equity, trade = _close_trade(
                entry_equity,
                position,
                quantity,
                entry_price,
                candle.close,
                entry_timestamp,
                candle.timestamp,
                commission_pct,
                "vwap_cross",
            )
            trades.append(trade)
            position = 0
            quantity = 0.0
            entry_price = 0.0
            entry_equity = 0.0
            stop_price = 0.0
            entry_session = ""
            entry_index = -1

        if position != 0 and session_key == entry_session and index == last_index:
            equity, trade = _close_trade(
                entry_equity,
                position,
                quantity,
                entry_price,
                candle.close,
                entry_timestamp,
                candle.timestamp,
                commission_pct,
                "end_of_session",
            )
            trades.append(trade)
            position = 0
            quantity = 0.0
            entry_price = 0.0
            entry_equity = 0.0
            stop_price = 0.0
            entry_session = ""
            entry_index = -1

        is_second_candle = index == first_index + 1
        if position == 0 and is_second_candle and first_index + 1 <= last_index:
            if bullish_bias and params.use_longs and candle.close > latest_vwap:
                position = 1
                entry_price = candle.close
                entry_timestamp = candle.timestamp
                quantity = _position_size(equity, entry_price, commission_pct)
                entry_equity = equity - _entry_commission(quantity, entry_price, commission_pct)
                equity = entry_equity
                stop_price = first_candle.low
                entry_session = session_key
                entry_index = index
            elif bearish_bias and params.use_shorts and candle.close < latest_vwap:
                position = -1
                entry_price = candle.close
                entry_timestamp = candle.timestamp
                quantity = _position_size(equity, entry_price, commission_pct)
                entry_equity = equity - _entry_commission(quantity, entry_price, commission_pct)
                equity = entry_equity
                stop_price = first_candle.high
                entry_session = session_key
                entry_index = index

        mark_to_market_equity = equity if position == 0 else _mark_to_market(entry_equity, position, quantity, entry_price, candle.close)
        peak_equity = max(peak_equity, mark_to_market_equity)
        max_drawdown_pct = max(max_drawdown_pct, _drawdown_pct(peak_equity, mark_to_market_equity))
        equity = mark_to_market_equity
        equity_curve.append(EquityPoint(timestamp=candle.timestamp, equity=equity))

    if position != 0:
        last_candle = candles[-1]
        equity, trade = _close_trade(
            entry_equity,
            position,
            quantity,
            entry_price,
            last_candle.close,
            entry_timestamp,
            last_candle.timestamp,
            commission_pct,
            "end_of_data",
        )
        trades.append(trade)
        if equity_curve:
            equity_curve[-1] = EquityPoint(timestamp=last_candle.timestamp, equity=equity)
        else:
            equity_curve.append(EquityPoint(timestamp=last_candle.timestamp, equity=equity))

    gross_profit = sum(max(trade.net_pnl, 0.0) for trade in trades)
    gross_loss = abs(sum(min(trade.net_pnl, 0.0) for trade in trades))
    total_trades = len(trades)
    winning_trades = sum(1 for trade in trades if trade.net_pnl > 0)
    losing_trades = sum(1 for trade in trades if trade.net_pnl < 0)
    avg_trade_pnl = sum(trade.net_pnl for trade in trades) / total_trades if total_trades else 0.0
    net_profit = equity - initial_capital
    net_profit_pct = (net_profit / initial_capital) * 100 if initial_capital else 0.0
    profit_factor = gross_profit / gross_loss if gross_loss > 0 else (gross_profit if gross_profit > 0 else 0.0)
    win_rate_pct = (winning_trades / total_trades) * 100 if total_trades else 0.0
    return_over_drawdown = net_profit_pct / max_drawdown_pct if max_drawdown_pct > 0 else 0.0

    return BacktestResult(
        parameters=params_to_dict(params),
        initial_capital=initial_capital,
        final_equity=equity,
        net_profit=net_profit,
        net_profit_pct=net_profit_pct,
        max_drawdown_pct=max_drawdown_pct,
        total_trades=total_trades,
        winning_trades=winning_trades,
        losing_trades=losing_trades,
        win_rate_pct=win_rate_pct,
        profit_factor=profit_factor,
        avg_trade_pnl=avg_trade_pnl,
        return_over_drawdown=return_over_drawdown,
        equity_curve=equity_curve,
        trades=trades,
    )


def build_session_boundaries(candles: list[Candle]) -> dict[str, tuple[int, int]]:
    boundaries: dict[str, tuple[int, int]] = {}
    for index, candle in enumerate(candles):
        session_key = candle_session_key(candle)
        first_index, _ = boundaries.get(session_key, (index, index))
        boundaries[session_key] = (first_index, index)
    return boundaries


def _position_size(cash: float, price: float, commission_pct: float) -> float:
    fee_multiplier = 1 + (commission_pct / 100)
    return cash / (price * fee_multiplier)


def _entry_commission(quantity: float, price: float, commission_pct: float) -> float:
    return quantity * price * (commission_pct / 100)


def _close_trade(
    entry_equity: float,
    position: int,
    quantity: float,
    entry_price: float,
    exit_price: float,
    entry_timestamp: str,
    exit_timestamp: str,
    commission_pct: float,
    reason: str,
) -> tuple[float, Trade]:
    gross_pnl = (exit_price - entry_price) * quantity if position > 0 else (entry_price - exit_price) * quantity
    exit_commission = quantity * exit_price * (commission_pct / 100)
    net_pnl = gross_pnl - exit_commission
    new_equity = entry_equity + net_pnl
    trade = Trade(
        side="long" if position > 0 else "short",
        entry_timestamp=entry_timestamp,
        exit_timestamp=exit_timestamp,
        entry_price=entry_price,
        exit_price=exit_price,
        quantity=quantity,
        gross_pnl=gross_pnl,
        net_pnl=net_pnl,
        reason=reason,
    )
    return new_equity, trade


def _mark_to_market(entry_equity: float, position: int, quantity: float, entry_price: float, close_price: float) -> float:
    unrealized = (close_price - entry_price) * quantity if position > 0 else (entry_price - close_price) * quantity
    return entry_equity + unrealized


def _drawdown_pct(peak_equity: float, current_equity: float) -> float:
    if peak_equity <= 0:
        return 0.0
    return max(0.0, ((peak_equity - current_equity) / peak_equity) * 100)