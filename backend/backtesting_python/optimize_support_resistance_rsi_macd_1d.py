from __future__ import annotations

import argparse
import csv
import json
import sys
from itertools import product
from pathlib import Path

if __package__ is None or __package__ == "":
    sys.path.append(str(Path(__file__).resolve().parents[2]))

from backend.backtesting_python.backtester_support_resistance_rsi_macd_1d import run_backtest
from backend.backtesting_python.data_loader import load_ohlcv_csv
from backend.backtesting_python.strategy_support_resistance_rsi_macd_1d import SupportResistanceRsiMacdParams


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="Optimize support/resistance RSI MACD strategy for BTCUSDT 1d")
    parser.add_argument("--data", default="backend/data/top20_1d/BTCUSDT_1d_spot.csv", help="Path to OHLCV CSV file")
    parser.add_argument(
        "--output",
        default="backend/data/analysis/support_resistance_btcusdt_1d_profit_grid.csv",
        help="CSV output path for all tested combinations",
    )
    return parser


def main() -> None:
    parser = build_parser()
    args = parser.parse_args()

    candles = load_ohlcv_csv(args.data)
    output_path = Path(args.output)
    output_path.parent.mkdir(parents=True, exist_ok=True)

    base_params = {
        "use_longs": True,
        "use_shorts": False,
        "rsi_length": 14,
        "rsi_short_ceiling": 55.0,
        "macd_fast_length": 12,
        "macd_slow_length": 26,
        "macd_signal_length": 9,
        "atr_length": 14,
        "trend_ema_length": 50,
        "pivot_left_bars": 2,
        "pivot_right_bars": 2,
        "zone_lookback": 120,
        "zone_atr_width": 0.8,
        "min_zone_touches": 1,
        "exit_rsi_long": 62.0,
        "exit_rsi_short": 38.0,
    }
    parameter_grid = {
        "rsi_long_floor": [35.0, 40.0, 45.0],
        "atr_stop_mult": [1.0, 1.4, 1.8],
        "atr_target_mult": [1.6, 2.4, 3.2],
        "zone_buffer_atr": [0.25, 0.5, 0.75],
        "min_reward_risk": [0.8, 1.2, 1.6],
    }

    ordered_names = list(parameter_grid.keys())
    results: list[dict[str, float | int | None]] = []
    for combination in product(*(parameter_grid[name] for name in ordered_names)):
        current_params = dict(base_params)
        current_params.update(dict(zip(ordered_names, combination, strict=True)))
        result = run_backtest(candles, SupportResistanceRsiMacdParams(**current_params))
        results.append(
            {
                **{name: current_params[name] for name in ordered_names},
                "final_equity": round(result.final_equity, 8),
                "net_profit": round(result.net_profit, 8),
                "net_profit_pct": round(result.net_profit_pct, 8),
                "max_drawdown_pct": round(result.max_drawdown_pct, 8),
                "profit_factor": None if result.profit_factor == float("inf") else round(result.profit_factor, 8),
                "return_over_drawdown": round(result.return_over_drawdown, 8),
                "total_trades": int(result.total_trades),
                "win_rate_pct": round(result.win_rate_pct, 8),
            }
        )

    results.sort(
        key=lambda row: (
            float(row["net_profit_pct"]),
            float(row["profit_factor"] or 0.0),
            -float(row["max_drawdown_pct"]),
        ),
        reverse=True,
    )

    with output_path.open("w", encoding="utf-8", newline="") as handle:
        writer = csv.DictWriter(handle, fieldnames=list(results[0].keys()))
        writer.writeheader()
        writer.writerows(results)

    summary = {
        "dataset": args.data,
        "tested_combinations": len(results),
        "combinations_with_trades": sum(1 for row in results if int(row["total_trades"]) > 0),
        "best_by_profit": results[0],
        "top_10": results[:10],
        "output_csv": str(output_path),
    }
    print(json.dumps(summary, ensure_ascii=True, indent=2))


if __name__ == "__main__":
    main()