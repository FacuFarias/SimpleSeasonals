from __future__ import annotations

import argparse
import csv
import itertools
import sys
from dataclasses import replace
from pathlib import Path

if __package__ is None or __package__ == "":
    sys.path.append(str(Path(__file__).resolve().parents[2]))

from backend.backtesting_python.backtester_bb_rsi_atr_volatility_adaptive_1d import BacktestResult, run_backtest
from backend.backtesting_python.data_loader import load_ohlcv_csv
from backend.backtesting_python.download_binance_klines import extract_month_rows, write_output_csv
from backend.backtesting_python.strategy_bb_rsi_atr_volatility_adaptive_1d import BBRsiAtrVolatilityAdaptiveParams


TOP20_SYMBOLS = [
    "BTCUSDT",
    "ETHUSDT",
    "BNBUSDT",
    "XRPUSDT",
    "SOLUSDT",
    "TRXUSDT",
    "DOGEUSDT",
    "BCHUSDT",
    "ADAUSDT",
    "XMRUSDT",
    "LINKUSDT",
    "XLMUSDT",
    "LTCUSDT",
    "HBARUSDT",
    "AVAXUSDT",
    "SHIBUSDT",
    "SUIUSDT",
    "TONUSDT",
    "DOTUSDT",
    "NEARUSDT",
]


DEFAULT_GRID: dict[str, list[int | float | bool]] = {
    "allow_counter_trend": [False, True],
    "bb_length": [18, 20],
    "bb_mult": [1.8, 2.0],
    "atr_min_ratio": [0.0020, 0.0030],
    "atr_stop_mult": [1.4, 1.8],
    "atr_target_mult": [2.2, 2.6],
    "low_vol_long_rsi": [46.0, 50.0],
    "high_vol_long_rsi": [38.0, 42.0],
    "entry_zone_fraction": [0.50, 0.65],
}


def main() -> None:
    parser = argparse.ArgumentParser(description="Optimize BB RSI ATR Volatility Adaptive 1D across multiple crypto assets")
    parser.add_argument("--symbols", nargs="*", default=TOP20_SYMBOLS, help="Symbols to optimize")
    parser.add_argument("--data-dir", default="backend/data/top20_1d", help="Directory containing normalized OHLCV CSV files")
    parser.add_argument("--tmp-root", default="backend/backtesting_python/.tmp_binance", help="Root directory for raw Binance temp files")
    parser.add_argument("--tmp-cache-dir", default="backend/backtesting_python/generated_from_tmp", help="Cache directory for merged temp files")
    parser.add_argument("--interval", default="1d", help="Interval label used in normalized CSV file names")
    parser.add_argument("--market", default="spot", help="Market label used in normalized CSV file names")
    parser.add_argument("--top", type=int, default=3, help="How many top parameter sets to retain per asset")
    parser.add_argument("--output", default="backend/backtesting_python/best_bb_rsi_atr_volatility_adaptive_params_top20.csv", help="Output CSV for best result per asset")
    parser.add_argument("--details-output", default="backend/backtesting_python/bb_rsi_atr_volatility_adaptive_asset_results.csv", help="Output CSV for all tested results")
    parser.add_argument("--initial-capital", type=float, default=10_000.0, help="Initial capital per asset")
    parser.add_argument("--commission-pct", type=float, default=0.04, help="Commission percent per side")
    args = parser.parse_args()

    base_params = BBRsiAtrVolatilityAdaptiveParams(use_longs=True, use_shorts=False)
    param_sets = list(iter_param_sets(base_params, DEFAULT_GRID))
    detail_rows: list[dict[str, object]] = []
    best_rows: list[dict[str, object]] = []

    for symbol in args.symbols:
        data_path, source_label = resolve_data_path(
            symbol=symbol,
            interval=args.interval,
            market=args.market,
            data_dir=Path(args.data_dir),
            tmp_root=Path(args.tmp_root),
            tmp_cache_dir=Path(args.tmp_cache_dir),
        )
        candles = load_ohlcv_csv(data_path)
        results: list[BacktestResult] = []
        for params in param_sets:
            results.append(
                run_backtest(
                    candles,
                    params,
                    initial_capital=args.initial_capital,
                    commission_pct=args.commission_pct,
                )
            )

        ranked_rows = [build_result_row(symbol, source_label, result) for result in results]
        ranked_rows.sort(
            key=lambda row: (
                float(row["score"]),
                float(row["net_profit_pct"]),
                float(row["profit_factor_capped"]),
                float(row["return_over_drawdown"]),
            ),
            reverse=True,
        )

        detail_rows.extend(ranked_rows)
        best_rows.extend(ranked_rows[: args.top])
        best = ranked_rows[0]
        print(
            f"{symbol}: score={best['score']:.2f} net_profit_pct={best['net_profit_pct']:.2f} "
            f"drawdown={best['max_drawdown_pct']:.2f} profit_factor={best['profit_factor']:.2f} "
            f"trades={best['total_trades']} source={source_label}"
        )

    write_csv(Path(args.details_output), detail_rows)
    write_csv(Path(args.output), best_rows)
    print(f"Wrote detailed optimization results to {args.details_output}")
    print(f"Wrote top parameter rows to {args.output}")


def iter_param_sets(
    base_params: BBRsiAtrVolatilityAdaptiveParams,
    grid: dict[str, list[int | float | bool]],
) -> list[BBRsiAtrVolatilityAdaptiveParams]:
    field_names = list(grid.keys())
    combinations = itertools.product(*(grid[name] for name in field_names))
    params_list: list[BBRsiAtrVolatilityAdaptiveParams] = []
    for values in combinations:
        params_list.append(replace(base_params, **dict(zip(field_names, values, strict=True))))
    return params_list


def resolve_data_path(
    symbol: str,
    interval: str,
    market: str,
    data_dir: Path,
    tmp_root: Path,
    tmp_cache_dir: Path,
) -> tuple[Path, str]:
    temp_asset_dir = tmp_root / symbol
    zip_files = sorted(temp_asset_dir.glob("*.zip"))
    if zip_files:
        merged_rows: list[dict[str, str | float]] = []
        for zip_file in zip_files:
            merged_rows.extend(extract_month_rows(zip_file))
        merged_rows.sort(key=lambda row: row["timestamp"])
        cache_path = tmp_cache_dir / f"{symbol}_{interval}_{market.replace('-', '_')}.csv"
        write_output_csv(cache_path, merged_rows)
        return cache_path, "tmp_binance"

    normalized_path = data_dir / f"{symbol}_{interval}_{market.replace('-', '_')}.csv"
    if normalized_path.exists():
        return normalized_path, "data_top20_1d"
    raise FileNotFoundError(f"No usable data found for {symbol} in {temp_asset_dir} or {normalized_path}")


def build_result_row(symbol: str, source_label: str, result: BacktestResult) -> dict[str, object]:
    row: dict[str, object] = {
        "symbol": symbol,
        "source": source_label,
        "score": score_result(result, min_trades=8),
        "net_profit": result.net_profit,
        "net_profit_pct": result.net_profit_pct,
        "final_equity": result.final_equity,
        "max_drawdown_pct": result.max_drawdown_pct,
        "profit_factor": result.profit_factor,
        "profit_factor_capped": capped_profit_factor(result.profit_factor),
        "total_trades": result.total_trades,
        "win_rate_pct": result.win_rate_pct,
        "avg_trade_pnl": result.avg_trade_pnl,
        "return_over_drawdown": result.return_over_drawdown,
    }
    row.update(result.parameters)
    return row


def score_result(result: BacktestResult, min_trades: int) -> float:
    score = 0.45 * result.net_profit_pct + 0.35 * capped_profit_factor(result.profit_factor) * 100 - 0.20 * result.max_drawdown_pct
    if result.net_profit_pct <= 0:
        score -= 15.0
    if result.profit_factor < 1.0:
        score -= 10.0
    if result.total_trades < min_trades:
        score -= (min_trades - result.total_trades) * 1.5
    return score


def capped_profit_factor(value: float) -> float:
    if value == float("inf"):
        return 3.0
    return min(value, 3.0)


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

