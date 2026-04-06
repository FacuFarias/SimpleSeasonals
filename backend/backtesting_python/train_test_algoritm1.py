from __future__ import annotations

import argparse
import csv
import sys
from dataclasses import replace
from datetime import datetime, timezone
from pathlib import Path

if __package__ is None or __package__ == "":
    sys.path.append(str(Path(__file__).resolve().parents[2]))

from backend.backtesting_python.backtester import BacktestResult, run_backtest
from backend.backtesting_python.data_loader import Candle, load_ohlcv_csv
from backend.backtesting_python.optimize_algoritm1 import DEFAULT_GRID, optimize
from backend.backtesting_python.strategy_algoritm1_1d import Algoritm1Params


def main() -> None:
    parser = argparse.ArgumentParser(description="Optimize Algoritm1 on train data and evaluate on the last N months")
    parser.add_argument("--data", required=True, help="Path to OHLCV CSV file")
    parser.add_argument("--test-months", type=int, default=6, help="Number of last calendar months reserved for test")
    parser.add_argument("--max-combinations", type=int, default=0, help="Limit tested parameter combinations. 0 means full grid")
    parser.add_argument("--initial-capital", type=float, default=10_000.0, help="Initial capital for both train and test backtests")
    parser.add_argument("--commission-pct", type=float, default=0.04, help="Commission percent per side")
    parser.add_argument("--output", default="", help="Optional CSV path to write ranked train results")
    args = parser.parse_args()

    candles = load_ohlcv_csv(args.data)
    train_candles, test_candles, split_timestamp = split_train_test(candles, args.test_months)

    base_params = Algoritm1Params()
    max_combinations = args.max_combinations if args.max_combinations > 0 else grid_size()
    train_results = optimize(train_candles, base_params, args.initial_capital, args.commission_pct, max_combinations)
    train_results.sort(key=lambda item: (item.return_over_drawdown, item.net_profit_pct, item.profit_factor), reverse=True)

    best_train = train_results[0]
    best_params = replace(base_params, **best_train.parameters)
    test_result = run_backtest(test_candles, best_params, initial_capital=args.initial_capital, commission_pct=args.commission_pct)

    print(f"Train candles: {len(train_candles)}")
    print(f"Test candles: {len(test_candles)}")
    print(f"Test window starts at: {split_timestamp}")
    print("Best train result:")
    print(summarize_result(best_train))
    print(f"Best train params: {best_train.parameters}")
    print("Test result with best train params:")
    print(summarize_result(test_result))

    if args.output:
        write_results_csv(Path(args.output), train_results)


def split_train_test(candles: list[Candle], test_months: int) -> tuple[list[Candle], list[Candle], str]:
    if test_months < 1:
        raise ValueError("test_months must be at least 1")
    if not candles:
        raise ValueError("No candles loaded")

    last_timestamp = parse_timestamp(candles[-1].timestamp)
    test_start = month_start(add_months(last_timestamp, -(test_months - 1)))

    train_candles = [candle for candle in candles if parse_timestamp(candle.timestamp) < test_start]
    test_candles = [candle for candle in candles if parse_timestamp(candle.timestamp) >= test_start]

    if not train_candles or not test_candles:
        raise ValueError("Train/test split produced an empty segment")

    return train_candles, test_candles, test_start.isoformat()


def parse_timestamp(value: str) -> datetime:
    text = value.strip()
    if text.endswith("Z"):
        text = text[:-1] + "+00:00"
    return datetime.fromisoformat(text)


def month_start(value: datetime) -> datetime:
    return value.replace(day=1, hour=0, minute=0, second=0, microsecond=0)


def add_months(value: datetime, delta_months: int) -> datetime:
    total_months = value.year * 12 + (value.month - 1) + delta_months
    year = total_months // 12
    month = total_months % 12 + 1
    return datetime(year, month, 1, tzinfo=value.tzinfo or timezone.utc)


def grid_size() -> int:
    total = 1
    for values in DEFAULT_GRID.values():
        total *= len(values)
    return total


def summarize_result(result: BacktestResult) -> str:
    return (
        f"net_profit_pct={result.net_profit_pct:.2f} "
        f"drawdown={result.max_drawdown_pct:.2f} "
        f"profit_factor={result.profit_factor:.2f} "
        f"trades={result.total_trades} "
        f"win_rate_pct={result.win_rate_pct:.2f} "
        f"return_over_drawdown={result.return_over_drawdown:.2f}"
    )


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

