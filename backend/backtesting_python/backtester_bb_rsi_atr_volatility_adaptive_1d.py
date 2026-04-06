from __future__ import annotations

from dataclasses import dataclass

from backend.backtesting_python.data_loader import Candle
from backend.backtesting_python.strategy_bb_rsi_atr_volatility_adaptive_1d import (
    BBRsiAtrVolatilityAdaptiveParams,
    build_state,
    evaluate_signals,
    params_to_dict,
    warmup_bars,
)


@dataclass(slots=True)
class EquityPoint:
    timestamp: str
    equity: float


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
    params: BBRsiAtrVolatilityAdaptiveParams,
    initial_capital: float = 10_000.0,
    commission_pct: float = 0.04,
) -> BacktestResult:
    if len(candles) < warmup_bars(params) + 5:
        raise ValueError("Not enough candles for backtesting with current parameter set")

    state = build_state(candles, params)
    equity = initial_capital
    position = 0
    quantity = 0.0
    entry_price = 0.0
    entry_timestamp = ""
    entry_equity = 0.0
    trades: list[Trade] = []
    equity_curve: list[EquityPoint] = []
    peak_equity = equity
    max_drawdown_pct = 0.0

    for index in range(warmup_bars(params), len(candles)):
        candle = candles[index]
        previous_atr = state.atr_values[index - 1]

        if position != 0:
            stop_price, target_price = _build_risk_prices(entry_price, previous_atr, params, position)
            if position > 0:
                if candle.low <= stop_price:
                    equity, trade = _close_trade(entry_equity, position, quantity, entry_price, stop_price, entry_timestamp, candle.timestamp, commission_pct, "stop")
                    trades.append(trade)
                    position = 0
                    quantity = 0.0
                    entry_price = 0.0
                    entry_equity = 0.0
                    peak_equity = max(peak_equity, equity)
                    max_drawdown_pct = max(max_drawdown_pct, _drawdown_pct(peak_equity, equity))
                    equity_curve.append(EquityPoint(timestamp=candle.timestamp, equity=equity))
                    continue
                if candle.high >= target_price:
                    equity, trade = _close_trade(entry_equity, position, quantity, entry_price, target_price, entry_timestamp, candle.timestamp, commission_pct, "target")
                    trades.append(trade)
                    position = 0
                    quantity = 0.0
                    entry_price = 0.0
                    entry_equity = 0.0
                    peak_equity = max(peak_equity, equity)
                    max_drawdown_pct = max(max_drawdown_pct, _drawdown_pct(peak_equity, equity))
                    equity_curve.append(EquityPoint(timestamp=candle.timestamp, equity=equity))
                    continue
            else:
                if candle.high >= stop_price:
                    equity, trade = _close_trade(entry_equity, position, quantity, entry_price, stop_price, entry_timestamp, candle.timestamp, commission_pct, "stop")
                    trades.append(trade)
                    position = 0
                    quantity = 0.0
                    entry_price = 0.0
                    entry_equity = 0.0
                    peak_equity = max(peak_equity, equity)
                    max_drawdown_pct = max(max_drawdown_pct, _drawdown_pct(peak_equity, equity))
                    equity_curve.append(EquityPoint(timestamp=candle.timestamp, equity=equity))
                    continue
                if candle.low <= target_price:
                    equity, trade = _close_trade(entry_equity, position, quantity, entry_price, target_price, entry_timestamp, candle.timestamp, commission_pct, "target")
                    trades.append(trade)
                    position = 0
                    quantity = 0.0
                    entry_price = 0.0
                    entry_equity = 0.0
                    peak_equity = max(peak_equity, equity)
                    max_drawdown_pct = max(max_drawdown_pct, _drawdown_pct(peak_equity, equity))
                    equity_curve.append(EquityPoint(timestamp=candle.timestamp, equity=equity))
                    continue

        signals = evaluate_signals(candles, state, params, index, position)

        if position > 0 and signals["exit_long_signal"]:
            equity, trade = _close_trade(entry_equity, position, quantity, entry_price, candle.close, entry_timestamp, candle.timestamp, commission_pct, "signal")
            trades.append(trade)
            position = 0
            quantity = 0.0
            entry_price = 0.0
            entry_equity = 0.0
        elif position < 0 and signals["exit_short_signal"]:
            equity, trade = _close_trade(entry_equity, position, quantity, entry_price, candle.close, entry_timestamp, candle.timestamp, commission_pct, "signal")
            trades.append(trade)
            position = 0
            quantity = 0.0
            entry_price = 0.0
            entry_equity = 0.0

        if position == 0:
            if signals["long_signal"]:
                position = 1
                entry_price = candle.close
                entry_timestamp = candle.timestamp
                quantity = _position_size(equity, entry_price, commission_pct)
                entry_equity = equity - _entry_commission(quantity, entry_price, commission_pct)
                equity = entry_equity
            elif signals["short_signal"]:
                position = -1
                entry_price = candle.close
                entry_timestamp = candle.timestamp
                quantity = _position_size(equity, entry_price, commission_pct)
                entry_equity = equity - _entry_commission(quantity, entry_price, commission_pct)
                equity = entry_equity

        mark_to_market_equity = equity if position == 0 else _mark_to_market(entry_equity, position, quantity, entry_price, candle.close)
        peak_equity = max(peak_equity, mark_to_market_equity)
        max_drawdown_pct = max(max_drawdown_pct, _drawdown_pct(peak_equity, mark_to_market_equity))
        equity = mark_to_market_equity
        equity_curve.append(EquityPoint(timestamp=candle.timestamp, equity=equity))

    if position != 0:
        last_candle = candles[-1]
        equity, trade = _close_trade(entry_equity, position, quantity, entry_price, last_candle.close, entry_timestamp, last_candle.timestamp, commission_pct, "end_of_data")
        trades.append(trade)
        if equity_curve:
            equity_curve[-1] = EquityPoint(timestamp=last_candle.timestamp, equity=equity)
        else:
            equity_curve.append(EquityPoint(timestamp=last_candle.timestamp, equity=equity))

    winning_trades = sum(1 for trade in trades if trade.net_pnl > 0)
    losing_trades = sum(1 for trade in trades if trade.net_pnl < 0)
    gross_profit = sum(trade.net_pnl for trade in trades if trade.net_pnl > 0)
    gross_loss = abs(sum(trade.net_pnl for trade in trades if trade.net_pnl < 0))
    profit_factor = gross_profit / gross_loss if gross_loss > 0 else float("inf")
    final_equity = equity
    net_profit = final_equity - initial_capital
    total_trades = len(trades)
    win_rate_pct = 0.0 if total_trades == 0 else winning_trades / total_trades * 100
    avg_trade_pnl = 0.0 if total_trades == 0 else net_profit / total_trades
    return_over_drawdown = 0.0 if max_drawdown_pct == 0 else (net_profit / initial_capital * 100) / max_drawdown_pct

    return BacktestResult(
        parameters=params_to_dict(params),
        initial_capital=initial_capital,
        final_equity=final_equity,
        net_profit=net_profit,
        net_profit_pct=(net_profit / initial_capital) * 100,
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


def _build_risk_prices(entry_price: float, atr_value: float, params: BBRsiAtrVolatilityAdaptiveParams, position: int) -> tuple[float, float]:
    if position > 0:
        return entry_price - atr_value * params.atr_stop_mult, entry_price + atr_value * params.atr_target_mult
    return entry_price + atr_value * params.atr_stop_mult, entry_price - atr_value * params.atr_target_mult


def _position_size(cash: float, price: float, commission_pct: float) -> float:
    fee_multiplier = 1 + (commission_pct / 100)
    return cash / (price * fee_multiplier)


def _entry_commission(quantity: float, price: float, commission_pct: float) -> float:
    return quantity * price * (commission_pct / 100)


def _close_trade(entry_equity: float, position: int, quantity: float, entry_price: float, exit_price: float, entry_timestamp: str, exit_timestamp: str, commission_pct: float, reason: str) -> tuple[float, Trade]:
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


def _mark_to_market(entry_equity: float, position: int, quantity: float, entry_price: float, current_price: float) -> float:
    gross_pnl = (current_price - entry_price) * quantity if position > 0 else (entry_price - current_price) * quantity
    return entry_equity + gross_pnl


def _drawdown_pct(peak_equity: float, equity: float) -> float:
    if peak_equity <= 0:
        return 0.0
    return ((peak_equity - equity) / peak_equity) * 100

