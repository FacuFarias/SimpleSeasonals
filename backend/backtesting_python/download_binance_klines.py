from __future__ import annotations

import argparse
import csv
import io
import sys
import zipfile
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path

import requests


if __package__ is None or __package__ == "":
    sys.path.append(str(Path(__file__).resolve().parents[2]))


BASE_URL = "https://data.binance.vision/data"
MARKET_PREFIX = {
    "spot": "spot",
    "futures-um": "futures/um",
    "futures-cm": "futures/cm",
}
DEFAULT_MARKET = "spot"


@dataclass(slots=True)
class DownloadConfig:
    symbol: str
    interval: str
    market: str
    start_month: str
    end_month: str
    output_path: Path
    keep_temp: bool
    temp_dir: Path


def main() -> None:
    parser = build_parser()
    args = parser.parse_args()

    config = build_download_config(
        symbol=args.symbol,
        interval=args.interval,
        market=args.market,
        start_month=args.start,
        end_month=args.end or None,
        output=Path(args.output),
        keep_temp=args.keep_temp,
        temp_dir=Path(args.temp_dir),
    )
    row_count = download_to_csv(config)
    print(f"Wrote {row_count} rows to {config.output_path}")


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="Download Binance kline ZIP files and build a normalized CSV")
    parser.add_argument("--symbol", required=True, help="Trading pair symbol, for example BTCUSDT")
    parser.add_argument("--interval", required=True, help="Kline interval, for example 1d, 4h, 1h")
    parser.add_argument("--market", choices=tuple(MARKET_PREFIX.keys()), default="spot", help="Market type")
    parser.add_argument("--start", required=True, help="Start month in format YYYY-MM")
    parser.add_argument("--end", default="", help="End month in format YYYY-MM, inclusive")
    parser.add_argument("--output", required=True, help="Output CSV path")
    parser.add_argument("--temp-dir", default="backend/backtesting_python/.tmp_binance", help="Temporary download directory")
    parser.add_argument("--keep-temp", action="store_true", help="Keep downloaded ZIP and extracted CSV files")
    return parser


def download_and_merge(config: DownloadConfig) -> list[dict[str, str | float]]:
    config.temp_dir.mkdir(parents=True, exist_ok=True)
    all_rows: list[dict[str, str | float]] = []

    for year, month in iterate_months(config.start_month, config.end_month):
        file_name = f"{config.symbol}-{config.interval}-{year:04d}-{month:02d}.zip"
        url = build_url(config.market, config.symbol, config.interval, file_name)
        print(f"Downloading {url}")
        response = requests.get(url, timeout=60)
        if response.status_code == 404:
            print(f"Skipping missing month: {year:04d}-{month:02d}")
            continue
        response.raise_for_status()

        zip_path = config.temp_dir / file_name
        zip_path.write_bytes(response.content)

        month_rows = extract_month_rows(zip_path)
        all_rows.extend(month_rows)

        if not config.keep_temp:
            zip_path.unlink(missing_ok=True)

    all_rows.sort(key=lambda row: row["timestamp"])
    return all_rows


def build_url(market: str, symbol: str, interval: str, file_name: str) -> str:
    prefix = MARKET_PREFIX[market]
    return f"{BASE_URL}/{prefix}/monthly/klines/{symbol}/{interval}/{file_name}"


def extract_month_rows(zip_path: Path) -> list[dict[str, str | float]]:
    rows: list[dict[str, str | float]] = []
    with zipfile.ZipFile(zip_path) as archive:
        names = archive.namelist()
        if not names:
            return rows
        with archive.open(names[0], "r") as handle:
            text_stream = io.TextIOWrapper(handle, encoding="utf-8")
            reader = csv.reader(text_stream)
            for raw_row in reader:
                if not raw_row:
                    continue
                open_time_raw = int(raw_row[0])
                timestamp = normalize_exchange_timestamp(open_time_raw)
                rows.append(
                    {
                        "timestamp": timestamp,
                        "open": float(raw_row[1]),
                        "high": float(raw_row[2]),
                        "low": float(raw_row[3]),
                        "close": float(raw_row[4]),
                        "volume": float(raw_row[5]),
                    }
                )
    return rows


def normalize_exchange_timestamp(raw_value: int) -> str:
    if raw_value > 10_000_000_000_000:
        seconds = raw_value / 1_000_000
    else:
        seconds = raw_value / 1_000
    return datetime.fromtimestamp(seconds, tz=timezone.utc).isoformat()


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
    market: str = DEFAULT_MARKET,
    start_month: str,
    end_month: str | None = None,
    output: Path,
    keep_temp: bool = False,
    temp_dir: Path | None = None,
) -> DownloadConfig:
    resolved_end_month = end_month or datetime.now(timezone.utc).strftime("%Y-%m")
    config = DownloadConfig(
        symbol=symbol.upper(),
        interval=interval.lower(),
        market=market,
        start_month=start_month,
        end_month=resolved_end_month,
        output_path=output,
        keep_temp=keep_temp,
        temp_dir=temp_dir or Path("backend/backtesting_python/.tmp_binance"),
    )
    validate_month(config.start_month)
    validate_month(config.end_month)
    if config.market not in MARKET_PREFIX:
        raise ValueError(f"Unsupported market: {config.market}")
    return config


def download_to_csv(config: DownloadConfig) -> int:
    rows = download_and_merge(config)
    write_output_csv(config.output_path, rows)
    return len(rows)


def iterate_months(start_month: str, end_month: str):
    start_year, start_value = parse_month(start_month)
    end_year, end_value = parse_month(end_month)
    if (start_year, start_value) > (end_year, end_value):
        raise ValueError("start month must be less than or equal to end month")

    year = start_year
    month = start_value
    while (year, month) <= (end_year, end_value):
        yield year, month
        month += 1
        if month == 13:
            month = 1
            year += 1


def validate_month(value: str) -> None:
    parse_month(value)


def parse_month(value: str) -> tuple[int, int]:
    try:
        year_str, month_str = value.split("-", maxsplit=1)
        year = int(year_str)
        month = int(month_str)
    except ValueError as exc:
        raise ValueError(f"Invalid month format: {value}. Expected YYYY-MM") from exc
    if month < 1 or month > 12:
        raise ValueError(f"Invalid month value: {value}")
    return year, month


if __name__ == "__main__":
    main()

