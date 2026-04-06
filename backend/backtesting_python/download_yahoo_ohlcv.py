from __future__ import annotations

import argparse
import csv
import sys
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from pathlib import Path

import yfinance as yf


if __package__ is None or __package__ == "":
    sys.path.append(str(Path(__file__).resolve().parents[2]))


DEFAULT_YEARS_BACK = 5
DEFAULT_INTERVAL = "1d"
DEFAULT_INTRADAY_LOOKBACK_DAYS = 58
DEFAULT_DAILY_MAX_START_DATE = datetime(1900, 1, 1, tzinfo=timezone.utc)
YAHOO_SYMBOL_SUFFIX_FALLBACKS = (".PA", ".AS", ".BR", ".DE", ".MC", ".MI", ".SW", ".L")
INTRADAY_INTERVAL_ALIASES = {
    "1h": "60m",
    "60m": "60m",
    "30m": "30m",
}
SUPPORTED_INTERVALS = {DEFAULT_INTERVAL, *INTRADAY_INTERVAL_ALIASES.keys()}
MAX_INTRADAY_LOOKBACK = timedelta(days=60)


@dataclass(slots=True)
class DownloadConfig:
    symbol: str
    start_date: datetime
    end_date: datetime
    output_path: Path
    auto_adjust: bool
    interval_label: str
    yf_interval: str


def main() -> None:
    parser = build_parser()
    args = parser.parse_args()

    config = build_download_config(
        symbol=args.symbol,
        interval=args.interval,
        start=parse_optional_date(args.start),
        end=parse_optional_date(args.end),
        years_back=args.years_back,
        output=Path(args.output) if args.output else None,
        auto_adjust=not args.raw_prices,
    )

    row_count = download_to_csv(config)
    print(f"Wrote {row_count} rows to {config.output_path}")


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="Download OHLCV candles from Yahoo Finance and build a normalized CSV")
    parser.add_argument("--symbol", default="NVDA", help="Ticker symbol, for example NVDA")
    parser.add_argument("--start", default="", help="Start date in format YYYY-MM-DD")
    parser.add_argument("--end", default="", help="End date in format YYYY-MM-DD, inclusive")
    parser.add_argument(
        "--interval",
        default=DEFAULT_INTERVAL,
        help="Candle interval: 1d, 30m or 1h",
    )
    parser.add_argument(
        "--years-back",
        type=int,
        default=DEFAULT_YEARS_BACK,
        help="How many years to go back when --start is not provided",
    )
    parser.add_argument("--output", default="", help="Output CSV path")
    parser.add_argument(
        "--raw-prices",
        action="store_true",
        help="Keep raw OHLC prices instead of Yahoo adjusted OHLC data",
    )
    return parser


def download_history(config: DownloadConfig) -> list[dict[str, str | float]]:
    raw_data = yf.download(
        config.symbol,
        start=config.start_date.strftime("%Y-%m-%d"),
        end=(config.end_date + timedelta(days=1)).strftime("%Y-%m-%d"),
        interval=config.yf_interval,
        auto_adjust=config.auto_adjust,
        progress=False,
        threads=False,
    )
    if raw_data.empty:
        raise ValueError(f"No Yahoo Finance data returned for {config.symbol}")

    if getattr(raw_data.columns, "nlevels", 1) > 1:
        raw_data.columns = raw_data.columns.get_level_values(0)

    rows: list[dict[str, str | float]] = []
    for timestamp_value, row in raw_data.iterrows():
        timestamp = normalize_timestamp(timestamp_value)
        rows.append(
            {
                "timestamp": timestamp,
                "open": float(row["Open"]),
                "high": float(row["High"]),
                "low": float(row["Low"]),
                "close": float(row["Close"]),
                "volume": float(row["Volume"]),
            }
        )

    rows.sort(key=lambda row: row["timestamp"])
    return rows


def normalize_timestamp(timestamp_value: object) -> str:
    if hasattr(timestamp_value, "to_pydatetime"):
        dt_value = timestamp_value.to_pydatetime()
    elif isinstance(timestamp_value, datetime):
        dt_value = timestamp_value
    else:
        dt_value = datetime.fromisoformat(str(timestamp_value))

    if dt_value.tzinfo is None:
        dt_value = dt_value.replace(tzinfo=timezone.utc)
    else:
        dt_value = dt_value.astimezone(timezone.utc)
    return dt_value.isoformat()


def write_output_csv(output_path: Path, rows: list[dict[str, str | float]]) -> None:
    output_path.parent.mkdir(parents=True, exist_ok=True)
    with output_path.open("w", encoding="utf-8", newline="") as handle:
        writer = csv.DictWriter(handle, fieldnames=["timestamp", "open", "high", "low", "close", "volume"])
        writer.writeheader()
        writer.writerows(rows)


def build_download_config(
    *,
    symbol: str,
    interval: str,
    start: datetime | None = None,
    end: datetime | None = None,
    years_back: int = DEFAULT_YEARS_BACK,
    output: Path | None = None,
    auto_adjust: bool = True,
) -> DownloadConfig:
    end_date = end or datetime.now(timezone.utc)
    interval_label, yf_interval = normalize_interval(interval)
    start_date = start or default_start_date_for_interval(end_date, interval_label, years_back)
    if start_date >= end_date:
        raise ValueError("start date must be earlier than end date")

    validate_request_window(start_date, end_date, interval_label)
    output_path = output or Path(f"backend/data/stocks/{symbol.upper()}_{interval_label}_yahoo.csv")
    return DownloadConfig(
        symbol=symbol.upper(),
        start_date=start_date,
        end_date=end_date,
        output_path=output_path,
        auto_adjust=auto_adjust,
        interval_label=interval_label,
        yf_interval=yf_interval,
    )


def default_start_date_for_interval(end_date: datetime, interval_label: str, years_back: int) -> datetime:
    if interval_label == DEFAULT_INTERVAL:
        return DEFAULT_DAILY_MAX_START_DATE
    return end_date - timedelta(days=DEFAULT_INTRADAY_LOOKBACK_DAYS)


def download_to_csv(config: DownloadConfig) -> int:
    rows = download_history(config)
    write_output_csv(config.output_path, rows)
    return len(rows)


def parse_optional_date(value: str) -> datetime | None:
    if not value:
        return None
    return parse_date(value)


def build_symbol_candidates(symbol: str) -> list[str]:
    normalized_symbol = symbol.strip().upper()
    if not normalized_symbol:
        return []
    if "." in normalized_symbol:
        return [normalized_symbol]
    return [normalized_symbol, *(f"{normalized_symbol}{suffix}" for suffix in YAHOO_SYMBOL_SUFFIX_FALLBACKS)]


def normalize_interval(value: str) -> tuple[str, str]:
    normalized_value = value.strip().lower()
    if normalized_value == DEFAULT_INTERVAL:
        return DEFAULT_INTERVAL, DEFAULT_INTERVAL
    if normalized_value in INTRADAY_INTERVAL_ALIASES:
        return normalized_value, INTRADAY_INTERVAL_ALIASES[normalized_value]

    supported_values = ", ".join(sorted(SUPPORTED_INTERVALS))
    raise ValueError(f"Unsupported interval: {value}. Supported values: {supported_values}")


def validate_request_window(start_date: datetime, end_date: datetime, interval_label: str) -> None:
    if interval_label == DEFAULT_INTERVAL:
        return

    requested_window = (end_date + timedelta(days=1)) - start_date
    if requested_window > MAX_INTRADAY_LOOKBACK:
        raise ValueError(
            f"Yahoo Finance intraday interval {interval_label} is limited to approximately 60 days. "
            f"Requested window: {requested_window.days} days"
        )


def parse_date(value: str) -> datetime:
    try:
        return datetime.strptime(value, "%Y-%m-%d").replace(tzinfo=timezone.utc)
    except ValueError as exc:
        raise ValueError(f"Invalid date format: {value}. Expected YYYY-MM-DD") from exc


def subtract_years(base_date: datetime, years_back: int) -> datetime:
    if years_back < 1:
        raise ValueError("years-back must be at least 1")
    try:
        return base_date.replace(year=base_date.year - years_back)
    except ValueError:
        return base_date.replace(month=2, day=28, year=base_date.year - years_back)


if __name__ == "__main__":
    main()

