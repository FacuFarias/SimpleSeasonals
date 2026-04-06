from __future__ import annotations

import argparse
import csv
import itertools
import sys
from dataclasses import replace
from pathlib import Path

if __package__ is None or __package__ == "":
    sys.path.append(str(Path(__file__).resolve().parents[2]))

from backend.backtesting_python.backtester import BacktestResult, run_backtest
from backend.backtesting_python.data_loader import load_ohlcv_csv
from backend.backtesting_python.strategy_algoritm1_1d import Algoritm1Params


DEFAULT_GRID: dict[str, list[int | float]] = {
    "bb_length": [18, 20],
    "bb_mult": [1.8, 2.0],
    "rsi_length": [14],
    "rsi_long_floor": [48, 50, 52],
    "rsi_short_ceiling": [48, 50, 52],
    "atr_length": [14],
    "atr_min_ratio": [0.0015, 0.0020, 0.0025],
    "atr_stop_mult": [1.4, 1.6],
    "atr_target_mult": [2.0, 2.4],
    "ema_fast_length": [8, 9, 10],
    "ema_slow_length": [21, 24],
    "macd_fast_length": [10, 12],
    "macd_slow_length": [24, 26],
    "macd_signal_length": [9],
    "pullback_lookback": [4, 5, 6],
}


def main() -> None:
    parser = argparse.ArgumentParser(description="Optimize Algoritm1_1d over a parameter grid")
    parser.add_argument("--data", required=True, help="Path to OHLCV CSV file")
    parser.add_argument("--top", type=int, default=10, help="Number of top results to print")
    parser.add_argument("--max-combinations", type=int, default=1000, help="Limit number of tested parameter combinations")
    parser.add_argument("--output", type=str, default="", help="Optional CSV path to write all optimization results")
    parser.add_argument("--initial-capital", type=float, default=10_000.0, help="Initial capital for backtest")
    parser.add_argument("--commission-pct", type=float, default=0.04, help="Commission percent per side")
    args = parser.parse_args()

    candles = load_ohlcv_csv(args.data)
    base_params = Algoritm1Params()
    results = optimize(candles, base_params, args.initial_capital, args.commission_pct, args.max_combinations)
    results.sort(key=lambda item: (item.return_over_drawdown, item.net_profit_pct, item.profit_factor), reverse=True)

    for index, result in enumerate(results[: args.top], start=1):
        print(
            f"#{index} net_profit_pct={result.net_profit_pct:.2f} drawdown={result.max_drawdown_pct:.2f} "
            f"profit_factor={result.profit_factor:.2f} trades={result.total_trades} params={result.parameters}"
        )

    if args.output:
        write_results_csv(Path(args.output), results)


def optimize(candles, base_params: Algoritm1Params, initial_capital: float, commission_pct: float, max_combinations: int) -> list[BacktestResult]:
    field_names = list(DEFAULT_GRID.keys())
    combinations = itertools.product(*(DEFAULT_GRID[name] for name in field_names))
    results: list[BacktestResult] = []

    for index, values in enumerate(combinations, start=1):
        if max_combinations and index > max_combinations:
            break
        params = replace(base_params, **dict(zip(field_names, values, strict=True)))
        results.append(run_backtest(candles, params, initial_capital=initial_capital, commission_pct=commission_pct))

    return results


def write_results_csv(file_path: Path, results: list[BacktestResult]) -> None:
    file_path.parent.mkdir(parents=True, exist_ok=True)
    with file_path.open("w", encoding="utf-8", newline="") as handle:
        writer = csv.DictWriter(
            handle,
            fieldnames=[
                "net_profit",
                "net_profit_pct",
                "final_equity",
                "max_drawdown_pct",
                "profit_factor",
                "total_trades",
                "win_rate_pct",
                "avg_trade_pnl",
                "return_over_drawdown",
                "use_longs",
                "use_shorts",
                *DEFAULT_GRID.keys(),
            ],
        )
        writer.writeheader()
        for result in results:
            row = {
                "net_profit": result.net_profit,
                "net_profit_pct": result.net_profit_pct,
                "final_equity": result.final_equity,
                "max_drawdown_pct": result.max_drawdown_pct,
                "profit_factor": result.profit_factor,
                "total_trades": result.total_trades,
                "win_rate_pct": result.win_rate_pct,
                "avg_trade_pnl": result.avg_trade_pnl,
                "return_over_drawdown": result.return_over_drawdown,
            }
            row.update(result.parameters)
            writer.writerow(row)


if __name__ == "__main__":
    main()

