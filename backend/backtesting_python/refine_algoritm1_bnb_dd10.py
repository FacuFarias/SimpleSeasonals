from __future__ import annotations

import argparse
import csv
import itertools
import statistics
import sys
from pathlib import Path

if __package__ is None or __package__ == "":
    sys.path.append(str(Path(__file__).resolve().parents[2]))

from backend.backtesting_python.backtester import BacktestResult, run_backtest
from backend.backtesting_python.data_loader import load_ohlcv_csv
from backend.backtesting_python.strategy_algoritm1_1d import Algoritm1Params
from backend.backtesting_python.train_test_algoritm1 import add_months, month_start, parse_timestamp


def main() -> None:
    parser = argparse.ArgumentParser(description="Refine BNB walk-forward search to find sets under 10% average drawdown")
    parser.add_argument("--data", default="backend/data/top20_1d/BNBUSDT_1d_spot.csv")
    parser.add_argument("--max-avg-drawdown", type=float, default=10.0)
    parser.add_argument("--output", default="backend/backtesting_python/refine_bnb_dd10_summary.csv")
    parser.add_argument("--top", type=int, default=10)
    args = parser.parse_args()

    candles = load_ohlcv_csv(args.data)
    windows = build_test_windows(candles, min_train_months=36, test_months=6, step_months=6)

    rows: list[dict[str, object]] = []
    for values in itertools.product(
        [False, True],
        [48, 50],
        [48, 50],
        [0.0015, 0.0020, 0.0025],
        [0.8, 1.0, 1.2, 1.4],
        [1.2, 1.6, 2.0, 2.4],
        [4, 5, 6],
    ):
        use_shorts, rsi_long_floor, rsi_short_ceiling, atr_min_ratio, atr_stop_mult, atr_target_mult, pullback_lookback = values
        params = Algoritm1Params(
            use_longs=True,
            use_shorts=use_shorts,
            bb_length=18,
            bb_mult=2.0,
            rsi_length=14,
            rsi_long_floor=rsi_long_floor,
            rsi_short_ceiling=rsi_short_ceiling,
            atr_length=14,
            atr_min_ratio=atr_min_ratio,
            atr_stop_mult=atr_stop_mult,
            atr_target_mult=atr_target_mult,
            ema_fast_length=10,
            ema_slow_length=24,
            macd_fast_length=10,
            macd_slow_length=26,
            macd_signal_length=9,
            pullback_lookback=pullback_lookback,
        )
        test_results = [run_backtest(window, params, initial_capital=10_000.0, commission_pct=0.04) for window in windows]
        avg_drawdown = statistics.fmean(result.max_drawdown_pct for result in test_results)
        if avg_drawdown > args.max_avg_drawdown:
            continue
        rows.append(build_summary_row(test_results, params))

    rows.sort(
        key=lambda row: (
            float(row["avg_test_score"]),
            float(row["positive_window_ratio"]),
            float(row["avg_test_net_profit_pct"]),
            float(row["avg_test_profit_factor"]),
        ),
        reverse=True,
    )
    write_csv(Path(args.output), rows)
    print(f"Valid rows under drawdown cap: {len(rows)}")
    for row in rows[: args.top]:
        print(row)


def build_test_windows(candles, min_train_months: int, test_months: int, step_months: int) -> list[list]:
    first_timestamp = month_start(parse_timestamp(candles[0].timestamp))
    last_timestamp = parse_timestamp(candles[-1].timestamp)
    last_month_start = month_start(last_timestamp)
    first_test_start = add_months(first_timestamp, min_train_months)
    last_test_start = add_months(last_month_start, -(test_months - 1))
    windows: list[list] = []
    current_test_start = first_test_start
    while current_test_start <= last_test_start:
        current_test_end_exclusive = add_months(current_test_start, test_months)
        test_candles = [
            candle
            for candle in candles
            if current_test_start <= parse_timestamp(candle.timestamp) < current_test_end_exclusive
        ]
        if test_candles:
            windows.append(test_candles)
        current_test_start = add_months(current_test_start, step_months)
    return windows


def score_result(result: BacktestResult) -> float:
    score = 0.45 * result.net_profit_pct + 0.35 * min(result.profit_factor, 3.0) * 100 - 0.20 * result.max_drawdown_pct
    if result.net_profit_pct <= 0:
        score -= 15.0
    if result.profit_factor < 1.0:
        score -= 10.0
    if result.total_trades < 8:
        score -= (8 - result.total_trades) * 1.5
    return score


def build_summary_row(test_results: list[BacktestResult], params: Algoritm1Params) -> dict[str, object]:
    return {
        "positive_window_ratio": sum(1 for result in test_results if result.net_profit_pct > 0) / len(test_results),
        "avg_test_score": statistics.fmean(score_result(result) for result in test_results),
        "avg_test_net_profit_pct": statistics.fmean(result.net_profit_pct for result in test_results),
        "avg_test_max_drawdown_pct": statistics.fmean(result.max_drawdown_pct for result in test_results),
        "avg_test_profit_factor": statistics.fmean(min(result.profit_factor, 3.0) for result in test_results),
        "avg_test_total_trades": statistics.fmean(result.total_trades for result in test_results),
        "use_longs": params.use_longs,
        "use_shorts": params.use_shorts,
        "bb_length": params.bb_length,
        "bb_mult": params.bb_mult,
        "rsi_length": params.rsi_length,
        "rsi_long_floor": params.rsi_long_floor,
        "rsi_short_ceiling": params.rsi_short_ceiling,
        "atr_length": params.atr_length,
        "atr_min_ratio": params.atr_min_ratio,
        "atr_stop_mult": params.atr_stop_mult,
        "atr_target_mult": params.atr_target_mult,
        "ema_fast_length": params.ema_fast_length,
        "ema_slow_length": params.ema_slow_length,
        "macd_fast_length": params.macd_fast_length,
        "macd_slow_length": params.macd_slow_length,
        "macd_signal_length": params.macd_signal_length,
        "pullback_lookback": params.pullback_lookback,
    }


def write_csv(file_path: Path, rows: list[dict[str, object]]) -> None:
    file_path.parent.mkdir(parents=True, exist_ok=True)
    if not rows:
        file_path.write_text("", encoding="utf-8")
        return
    with file_path.open("w", encoding="utf-8", newline="") as handle:
        writer = csv.DictWriter(handle, fieldnames=list(rows[0].keys()))
        writer.writeheader()
        writer.writerows(rows)


if __name__ == "__main__":
    main()

