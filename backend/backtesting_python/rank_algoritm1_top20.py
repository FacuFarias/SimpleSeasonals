from __future__ import annotations

import argparse
import csv
import sys
from dataclasses import asdict
from pathlib import Path

if __package__ is None or __package__ == "":
    sys.path.append(str(Path(__file__).resolve().parents[2]))

from backend.backtesting_python.backtester import run_backtest
from backend.backtesting_python.data_loader import Candle, load_ohlcv_csv
from backend.backtesting_python.download_binance_klines import DownloadConfig, download_and_merge, write_output_csv
from backend.backtesting_python.strategy_algoritm1_1d import Algoritm1Params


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


FIXED_PARAMS = Algoritm1Params(
    use_longs=True,
    use_shorts=True,
    bb_length=18,
    bb_mult=1.8,
    rsi_length=14,
    rsi_long_floor=48,
    rsi_short_ceiling=48,
    atr_length=14,
    atr_min_ratio=0.0015,
    atr_stop_mult=1.4,
    atr_target_mult=2.4,
    ema_fast_length=10,
    ema_slow_length=24,
    macd_fast_length=10,
    macd_slow_length=26,
    macd_signal_length=9,
    pullback_lookback=5,
)


def main() -> None:
    parser = argparse.ArgumentParser(description="Run Algoritm1 fixed across top 20 crypto symbols and rank profitability")
    parser.add_argument("--start", default="2017-09", help="Start month in format YYYY-MM")
    parser.add_argument("--end", default="", help="End month in format YYYY-MM")
    parser.add_argument("--market", default="spot", choices=["spot", "futures-um", "futures-cm"], help="Binance market type")
    parser.add_argument("--interval", default="1d", help="Kline interval")
    parser.add_argument("--data-dir", default="backend/data/top20_1d", help="Directory for per-symbol CSV files")
    parser.add_argument("--output", default="backend/backtesting_python/ranking_algoritm1_top20.csv", help="Output ranking CSV")
    parser.add_argument("--commission-pct", type=float, default=0.04, help="Commission percent per side")
    parser.add_argument("--initial-capital", type=float, default=10_000.0, help="Initial capital per asset")
    parser.add_argument("--skip-download", action="store_true", help="Use existing CSV files instead of downloading again")
    args = parser.parse_args()

    data_dir = Path(args.data_dir)
    data_dir.mkdir(parents=True, exist_ok=True)
    ranking_rows: list[dict[str, object]] = []

    for symbol in TOP20_SYMBOLS:
        csv_path = data_dir / f"{symbol}_{args.interval}_{args.market.replace('-', '_')}.csv"
        if not args.skip_download or not csv_path.exists():
            print(f"Preparing data for {symbol}")
            config = DownloadConfig(
                symbol=symbol,
                interval=args.interval,
                market=args.market,
                start_month=args.start,
                end_month=args.end or __import__("datetime").datetime.utcnow().strftime("%Y-%m"),
                output_path=csv_path,
                keep_temp=False,
                temp_dir=Path("backend/backtesting_python/.tmp_binance") / symbol,
            )
            rows = download_and_merge(config)
            if not rows:
                print(f"Skipping {symbol}: no data downloaded")
                continue
            write_output_csv(csv_path, rows)

        candles = load_ohlcv_csv(csv_path)
        if len(candles) < 100:
            print(f"Skipping {symbol}: not enough candles")
            continue

        result = run_backtest(candles, FIXED_PARAMS, initial_capital=args.initial_capital, commission_pct=args.commission_pct)
        ranking_rows.append(
            {
                "symbol": symbol,
                "rows": len(candles),
                "start_timestamp": candles[0].timestamp,
                "end_timestamp": candles[-1].timestamp,
                "final_equity": result.final_equity,
                "net_profit": result.net_profit,
                "net_profit_pct": result.net_profit_pct,
                "max_drawdown_pct": result.max_drawdown_pct,
                "profit_factor": result.profit_factor,
                "total_trades": result.total_trades,
                "win_rate_pct": result.win_rate_pct,
                "avg_trade_pnl": result.avg_trade_pnl,
                "return_over_drawdown": result.return_over_drawdown,
            }
        )
        print(
            f"{symbol}: net_profit_pct={result.net_profit_pct:.2f} drawdown={result.max_drawdown_pct:.2f} "
            f"profit_factor={result.profit_factor:.2f} trades={result.total_trades}"
        )

    ranking_rows.sort(key=lambda row: (float(row["net_profit_pct"]), float(row["return_over_drawdown"]), float(row["profit_factor"])), reverse=True)
    write_ranking_csv(Path(args.output), ranking_rows)
    print(f"Wrote ranking for {len(ranking_rows)} symbols to {args.output}")
    print(f"Fixed parameters: {asdict(FIXED_PARAMS)}")


def write_ranking_csv(file_path: Path, rows: list[dict[str, object]]) -> None:
    file_path.parent.mkdir(parents=True, exist_ok=True)
    with file_path.open("w", encoding="utf-8", newline="") as handle:
        fieldnames = [
            "symbol",
            "rows",
            "start_timestamp",
            "end_timestamp",
            "final_equity",
            "net_profit",
            "net_profit_pct",
            "max_drawdown_pct",
            "profit_factor",
            "total_trades",
            "win_rate_pct",
            "avg_trade_pnl",
            "return_over_drawdown",
        ]
        writer = csv.DictWriter(handle, fieldnames=fieldnames)
        writer.writeheader()
        writer.writerows(rows)


if __name__ == "__main__":
    main()

