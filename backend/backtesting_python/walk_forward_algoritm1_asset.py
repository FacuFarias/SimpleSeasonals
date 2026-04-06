from __future__ import annotations

import argparse
import csv
import itertools
import math
import statistics
import sys
from dataclasses import replace
from pathlib import Path

if __package__ is None or __package__ == "":
    sys.path.append(str(Path(__file__).resolve().parents[2]))

from backend.backtesting_python.backtester import BacktestResult, run_backtest
from backend.backtesting_python.data_loader import Candle, load_ohlcv_csv
from backend.backtesting_python.strategy_algoritm1_1d import Algoritm1Params
from backend.backtesting_python.train_test_algoritm1 import add_months, month_start, parse_timestamp


STANDARD_GRID: dict[str, list[int | float | bool]] = {
    "use_shorts": [False, True],
    "bb_length": [18, 20],
    "bb_mult": [1.8, 2.0],
    "rsi_long_floor": [48, 50],
    "rsi_short_ceiling": [48, 50],
    "atr_min_ratio": [0.0015, 0.0020],
    "ema_fast_length": [9, 10],
    "ema_slow_length": [21, 24],
    "macd_fast_length": [10, 12],
    "macd_slow_length": [26],
    "pullback_lookback": [5, 6],
}


DD10_GRID: dict[str, list[int | float | bool]] = {
    "use_shorts": [False, True],
    "bb_length": [18, 20],
    "bb_mult": [1.8, 2.0],
    "rsi_long_floor": [48, 50],
    "rsi_short_ceiling": [48, 50],
    "atr_min_ratio": [0.0015, 0.0020, 0.0025],
    "atr_stop_mult": [0.8, 1.0, 1.2, 1.4],
    "atr_target_mult": [1.2, 1.6, 2.0, 2.4],
    "ema_fast_length": [9, 10],
    "ema_slow_length": [21, 24],
    "macd_fast_length": [10, 12],
    "macd_slow_length": [26],
    "pullback_lookback": [4, 5, 6],
}


def main() -> None:
    parser = argparse.ArgumentParser(description="Walk-forward robustness test for Algoritm1 on a 1D crypto asset")
    parser.add_argument("--symbol", required=True, help="Asset symbol label, for example BTCUSDT or BNBUSDT")
    parser.add_argument("--data", required=True, help="Path to OHLCV CSV file")
    parser.add_argument("--test-months", type=int, default=6, help="Months per test window")
    parser.add_argument("--step-months", type=int, default=6, help="Months between consecutive test windows")
    parser.add_argument("--min-train-months", type=int, default=36, help="Minimum months required before first test window")
    parser.add_argument("--initial-capital", type=float, default=10_000.0, help="Initial capital for every backtest")
    parser.add_argument("--commission-pct", type=float, default=0.04, help="Commission percent per side")
    parser.add_argument("--min-test-trades", type=int, default=8, help="Minimum desirable trades per test window before score penalty")
    parser.add_argument("--grid-profile", choices=["standard", "dd10"], default="standard", help="Parameter grid profile")
    parser.add_argument("--max-avg-test-drawdown", type=float, default=0.0, help="If > 0, keep only sets whose average test drawdown is below this threshold")
    parser.add_argument("--details-output", default="", help="CSV path for per-window results")
    parser.add_argument("--summary-output", default="", help="CSV path for aggregated parameter results")
    parser.add_argument("--top", type=int, default=10, help="How many top parameter sets to print")
    args = parser.parse_args()

    symbol_slug = args.symbol.lower()
    details_output = args.details_output or f"backend/backtesting_python/walk_forward_{symbol_slug}_window_details.csv"
    summary_output = args.summary_output or f"backend/backtesting_python/walk_forward_{symbol_slug}_summary.csv"

    candles = load_ohlcv_csv(args.data)
    windows = build_windows(candles, args.test_months, args.step_months, args.min_train_months)
    if not windows:
        raise ValueError("No walk-forward windows were created with the current configuration")

    base_params = Algoritm1Params(
        use_longs=True,
        rsi_length=14,
        atr_length=14,
        atr_stop_mult=1.4,
        atr_target_mult=2.4,
        macd_signal_length=9,
    )

    grid = DD10_GRID if args.grid_profile == "dd10" else STANDARD_GRID
    param_sets = list(iter_param_sets(base_params, grid))
    detail_rows: list[dict[str, object]] = []
    summary_buckets: dict[tuple[tuple[str, object], ...], list[dict[str, object]]] = {}

    for window_index, window in enumerate(windows, start=1):
        print(
            f"{args.symbol} window {window_index}/{len(windows)}: "
            f"train<{window['test_start']} test={window['test_start']}..{window['test_end_exclusive']}"
        )
        for params in param_sets:
            train_result = run_backtest(
                window["train_candles"],
                params,
                initial_capital=args.initial_capital,
                commission_pct=args.commission_pct,
            )
            test_result = run_backtest(
                window["test_candles"],
                params,
                initial_capital=args.initial_capital,
                commission_pct=args.commission_pct,
            )
            train_score = score_result(train_result, min_trades=0)
            test_score = score_result(test_result, min_trades=args.min_test_trades)
            param_dict = train_result.parameters
            key = params_key(param_dict)

            detail_row = {
                "symbol": args.symbol,
                "window_index": window_index,
                "train_start": window["train_start"],
                "train_end": window["train_end"],
                "test_start": window["test_start"],
                "test_end": window["test_end"],
                "train_candles": len(window["train_candles"]),
                "test_candles": len(window["test_candles"]),
                "train_score": train_score,
                "test_score": test_score,
                "train_net_profit_pct": train_result.net_profit_pct,
                "train_max_drawdown_pct": train_result.max_drawdown_pct,
                "train_profit_factor": train_result.profit_factor,
                "train_total_trades": train_result.total_trades,
                "test_net_profit_pct": test_result.net_profit_pct,
                "test_max_drawdown_pct": test_result.max_drawdown_pct,
                "test_profit_factor": test_result.profit_factor,
                "test_total_trades": test_result.total_trades,
                "test_win_rate_pct": test_result.win_rate_pct,
                **param_dict,
            }
            detail_rows.append(detail_row)
            summary_buckets.setdefault(key, []).append(detail_row)

    summary_rows = build_summary_rows(args.symbol, summary_buckets)
    if args.max_avg_test_drawdown > 0:
        summary_rows = [
            row for row in summary_rows if float(row["avg_test_max_drawdown_pct"]) <= args.max_avg_test_drawdown
        ]
    summary_rows.sort(
        key=lambda row: (
            float(row["avg_test_score"]),
            float(row["positive_window_ratio"]),
            float(row["median_test_net_profit_pct"]),
            float(row["avg_test_profit_factor"]),
        ),
        reverse=True,
    )

    write_csv(Path(details_output), detail_rows)
    write_csv(Path(summary_output), summary_rows)

    print(f"Generated {len(detail_rows)} per-window rows across {len(windows)} windows")
    print(f"Generated {len(summary_rows)} aggregated parameter rows")
    print(f"Details CSV: {details_output}")
    print(f"Summary CSV: {summary_output}")
    for index, row in enumerate(summary_rows[: args.top], start=1):
        print(
            f"#{index} avg_test_score={row['avg_test_score']:.2f} "
            f"positive_window_ratio={row['positive_window_ratio']:.2f} "
            f"avg_test_net_profit_pct={row['avg_test_net_profit_pct']:.2f} "
            f"avg_test_drawdown_pct={row['avg_test_max_drawdown_pct']:.2f} "
            f"avg_test_profit_factor={row['avg_test_profit_factor']:.2f} "
            f"params={extract_param_dict(row, grid)}"
        )


def iter_param_sets(base_params: Algoritm1Params, grid: dict[str, list[int | float | bool]]) -> list[Algoritm1Params]:
    field_names = list(grid.keys())
    combinations = itertools.product(*(grid[name] for name in field_names))
    params_list: list[Algoritm1Params] = []
    for values in combinations:
        params_list.append(replace(base_params, **dict(zip(field_names, values, strict=True))))
    return params_list


def build_windows(
    candles: list[Candle],
    test_months: int,
    step_months: int,
    min_train_months: int,
) -> list[dict[str, object]]:
    if not candles:
        raise ValueError("No candles loaded")

    first_timestamp = month_start(parse_timestamp(candles[0].timestamp))
    last_timestamp = parse_timestamp(candles[-1].timestamp)
    last_month_start = month_start(last_timestamp)
    first_test_start = add_months(first_timestamp, min_train_months)
    last_test_start = add_months(last_month_start, -(test_months - 1))

    windows: list[dict[str, object]] = []
    current_test_start = first_test_start
    while current_test_start <= last_test_start:
        current_test_end_exclusive = add_months(current_test_start, test_months)
        train_candles = [candle for candle in candles if parse_timestamp(candle.timestamp) < current_test_start]
        test_candles = [
            candle
            for candle in candles
            if current_test_start <= parse_timestamp(candle.timestamp) < current_test_end_exclusive
        ]
        if train_candles and test_candles:
            windows.append(
                {
                    "train_start": train_candles[0].timestamp,
                    "train_end": train_candles[-1].timestamp,
                    "test_start": current_test_start.isoformat(),
                    "test_end": test_candles[-1].timestamp,
                    "test_end_exclusive": current_test_end_exclusive.isoformat(),
                    "train_candles": train_candles,
                    "test_candles": test_candles,
                }
            )
        current_test_start = add_months(current_test_start, step_months)

    return windows


def score_result(result: BacktestResult, min_trades: int) -> float:
    score = 0.45 * result.net_profit_pct + 0.35 * min(result.profit_factor, 3.0) * 100 - 0.20 * result.max_drawdown_pct
    if result.net_profit_pct <= 0:
        score -= 15.0
    if result.profit_factor < 1.0:
        score -= 10.0
    if min_trades > 0 and result.total_trades < min_trades:
        score -= (min_trades - result.total_trades) * 1.5
    return score


def params_key(params: dict[str, object]) -> tuple[tuple[str, object], ...]:
    return tuple(sorted(params.items()))


def build_summary_rows(symbol: str, summary_buckets: dict[tuple[tuple[str, object], ...], list[dict[str, object]]]) -> list[dict[str, object]]:
    rows: list[dict[str, object]] = []
    for key, bucket in summary_buckets.items():
        test_scores = [float(item["test_score"]) for item in bucket]
        test_profits = [float(item["test_net_profit_pct"]) for item in bucket]
        test_drawdowns = [float(item["test_max_drawdown_pct"]) for item in bucket]
        test_profit_factors = [capped_profit_factor(float(item["test_profit_factor"])) for item in bucket]
        test_trades = [int(item["test_total_trades"]) for item in bucket]
        positive_windows = sum(1 for value in test_profits if value > 0)
        row: dict[str, object] = {
            "symbol": symbol,
            "windows": len(bucket),
            "positive_windows": positive_windows,
            "positive_window_ratio": positive_windows / len(bucket),
            "avg_test_score": statistics.fmean(test_scores),
            "median_test_score": statistics.median(test_scores),
            "worst_test_score": min(test_scores),
            "avg_test_net_profit_pct": statistics.fmean(test_profits),
            "median_test_net_profit_pct": statistics.median(test_profits),
            "worst_test_net_profit_pct": min(test_profits),
            "avg_test_max_drawdown_pct": statistics.fmean(test_drawdowns),
            "avg_test_profit_factor": statistics.fmean(test_profit_factors),
            "avg_test_total_trades": statistics.fmean(test_trades),
        }
        for field_name, field_value in key:
            row[field_name] = field_value
        rows.append(row)
    return rows


def extract_param_dict(row: dict[str, object], grid: dict[str, list[int | float | bool]]) -> dict[str, object]:
    return {field_name: row[field_name] for field_name in grid.keys()}


def capped_profit_factor(value: float) -> float:
    if math.isinf(value):
        return 3.0
    return min(value, 3.0)


def write_csv(file_path: Path, rows: list[dict[str, object]]) -> None:
    file_path.parent.mkdir(parents=True, exist_ok=True)
    if not rows:
        file_path.write_text("", encoding="utf-8")
        return
    fieldnames = list(rows[0].keys())
    with file_path.open("w", encoding="utf-8", newline="") as handle:
        writer = csv.DictWriter(handle, fieldnames=fieldnames)
        writer.writeheader()
        writer.writerows(rows)


if __name__ == "__main__":
    main()

