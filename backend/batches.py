from __future__ import annotations

import csv
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
import fcntl
import json
import os
from pathlib import Path
from typing import Any

from backend.backtesting_python.download_binance_klines import (
    MARKET_PREFIX,
    build_download_config as build_binance_download_config,
    download_to_csv as download_binance_to_csv,
)
from backend.backtesting_python.download_yahoo_ohlcv import (
    DEFAULT_INTRADAY_LOOKBACK_DAYS,
    MAX_INTRADAY_LOOKBACK,
    build_download_config as build_yahoo_download_config,
    build_symbol_candidates,
    download_to_csv as download_yahoo_to_csv,
    normalize_interval,
)


BACKEND_DIR = Path(__file__).resolve().parent
PROJECT_ROOT = BACKEND_DIR.parent
STOCK_DATA_DIRECTORY = BACKEND_DIR / "data" / "stocks"
CRYPTO_DATA_DIRECTORY = BACKEND_DIR / "data" / "top20_1d"
BATCH_METADATA_PATH = BACKEND_DIR / "data" / "batch_metadata.json"
BATCH_AUTOMATION_LOCK_PATH = BACKEND_DIR / "data" / "batch_automation.lock"
AUTOMATION_SCHEDULE_TIME_UTC = "13:00"

DEFAULT_YAHOO_SYMBOL_SUGGESTIONS = ["NVDA", "AAPL", "MSFT", "AMZN", "META", "GOOGL", "TSLA"]
DEFAULT_BINANCE_SYMBOL_SUGGESTIONS = [
    "BTCUSDT",
    "ETHUSDT",
    "BNBUSDT",
    "SOLUSDT",
    "XRPUSDT",
    "ADAUSDT",
    "DOGEUSDT",
    "AVAXUSDT",
    "LINKUSDT",
    "DOTUSDT",
    "LTCUSDT",
    "TRXUSDT",
    "TONUSDT",
    "XLMUSDT",
    "HBARUSDT",
    "SUIUSDT",
    "NEARUSDT",
    "BCHUSDT",
    "XMRUSDT",
    "SHIBUSDT",
]

YAHOO_INTERVAL_CHOICES = [
    {"id": "1d", "label": "1D"},
    {"id": "1h", "label": "1H"},
    {"id": "30m", "label": "30m"},
]
BINANCE_INTERVAL_CHOICES = [
    {"id": "1d", "label": "1D"},
    {"id": "4h", "label": "4H"},
    {"id": "1h", "label": "1H"},
    {"id": "30m", "label": "30m"},
    {"id": "15m", "label": "15m"},
]
BINANCE_MARKET_CHOICES = [
    {"id": "spot", "label": "Spot"},
    {"id": "futures-um", "label": "Futures UM"},
    {"id": "futures-cm", "label": "Futures CM"},
]


@dataclass(slots=True)
class BatchAutomationLock:
    handle: Any
    path: Path

    def release(self) -> None:
        try:
            self.handle.truncate(0)
            self.handle.flush()
            os.fsync(self.handle.fileno())
        except OSError:
            pass
        try:
            fcntl.flock(self.handle.fileno(), fcntl.LOCK_UN)
        finally:
            self.handle.close()


def to_relative_project_path(path: Path) -> str:
    return path.resolve().relative_to(PROJECT_ROOT).as_posix()


def build_yahoo_output_path(symbol: str, interval_label: str) -> Path:
    return STOCK_DATA_DIRECTORY / f"{symbol.upper()}_{interval_label}_yahoo.csv"


def build_binance_output_path(symbol: str, interval_label: str, market: str) -> Path:
    return CRYPTO_DATA_DIRECTORY / f"{symbol.upper()}_{interval_label}_{market}.csv"


def parse_iso_timestamp(value: str) -> datetime:
    normalized = value.strip()
    if normalized and "T" not in normalized and "+" not in normalized and not normalized.endswith("Z"):
        normalized = f"{normalized}T00:00:00+00:00"
    if "+" not in normalized and normalized.count(" ") >= 1:
        normalized = normalized.replace(" ", "+", 1)
    if normalized.endswith("Z"):
        normalized = normalized[:-1] + "+00:00"
    return datetime.fromisoformat(normalized)


def month_label_from_timestamp(value: str) -> str | None:
    candidate = str(value).strip()[:7]
    if len(candidate) != 7:
        return None
    try:
        return normalize_month_label(candidate)
    except ValueError:
        return None


def normalize_month_label(value: str) -> str:
    candidate = str(value or "").strip()
    year_text, month_text = candidate.split("-", maxsplit=1)
    year = int(year_text)
    month = int(month_text)
    if month < 1 or month > 12:
        raise ValueError("Mes invalido")
    return f"{year:04d}-{month:02d}"


def current_month_label(now: datetime | None = None) -> str:
    reference = now.astimezone(UTC) if now is not None else datetime.now(tz=UTC)
    return reference.strftime("%Y-%m")


def subtract_months(month_label: str, months_back: int) -> str:
    year_text, month_text = month_label.split("-", maxsplit=1)
    year = int(year_text)
    month = int(month_text)
    total_months = year * 12 + (month - 1) - months_back
    target_year = total_months // 12
    target_month = (total_months % 12) + 1
    return f"{target_year:04d}-{target_month:02d}"


def count_csv_rows(csv_path: Path) -> int:
    with csv_path.open("r", encoding="utf-8-sig", newline="") as handle:
        return max(sum(1 for _ in handle) - 1, 0)


def read_csv_time_range(csv_path: Path) -> tuple[str, str] | None:
    with csv_path.open("r", encoding="utf-8-sig", newline="") as handle:
        reader = csv.DictReader(handle)
        if not reader.fieldnames:
            return None
        time_column = next((name for name in reader.fieldnames if name and name.strip().lower() in {"timestamp", "date", "datetime", "time"}), None)
        if time_column is None:
            return None
        first_value = ""
        last_value = ""
        for row in reader:
            raw_value = str(row.get(time_column, "")).strip()
            if not raw_value:
                continue
            if not first_value:
                first_value = raw_value
            last_value = raw_value
        if not first_value or not last_value:
            return None
        return first_value, last_value


def normalize_batch_tags(values: object) -> list[str]:
    if not isinstance(values, list):
        return []
    unique_tags: list[str] = []
    seen: set[str] = set()
    for value in values:
        tag = str(value or "").strip()
        if not tag:
            continue
        tag_key = tag.casefold()
        if tag_key in seen:
            continue
        seen.add(tag_key)
        unique_tags.append(tag)
    return unique_tags[:24]


def normalize_batch_tag_name(value: object) -> str:
    tag = str(value or "").strip()
    return tag[:64] if tag else ""


def normalize_batch_tag_registry(values: object) -> list[str]:
    if not isinstance(values, list):
        return []
    unique_tags: list[str] = []
    seen: set[str] = set()
    for value in values:
        tag = normalize_batch_tag_name(value)
        if not tag:
            continue
        tag_key = tag.casefold()
        if tag_key in seen:
            continue
        seen.add(tag_key)
        unique_tags.append(tag)
    unique_tags.sort(key=str.casefold)
    return unique_tags[:500]


def normalize_automation_config(value: object) -> dict[str, object]:
    payload = value if isinstance(value, dict) else {}
    enabled = bool(payload.get("enabled", False))
    start_month = str(payload.get("start_month") or "").strip()
    if start_month:
        start_month = normalize_month_label(start_month)
    return {
        "enabled": enabled,
        "start_month": start_month,
    }


def normalize_automation_result(value: object) -> dict[str, object]:
    payload = value if isinstance(value, dict) else {}
    return {
        "status": str(payload.get("status") or "idle").strip() or "idle",
        "ran_at": str(payload.get("ran_at") or "").strip(),
        "error": str(payload.get("error") or "").strip(),
        "row_count": int(payload.get("row_count") or 0) if str(payload.get("row_count") or "").strip() else 0,
        "details": payload.get("details") if isinstance(payload.get("details"), dict) else {},
    }


def normalize_global_automation(value: object) -> dict[str, object]:
    payload = value if isinstance(value, dict) else {}
    return {
        "schedule_time_utc": str(payload.get("schedule_time_utc") or AUTOMATION_SCHEDULE_TIME_UTC),
        "last_run_started_at": str(payload.get("last_run_started_at") or "").strip(),
        "last_run_finished_at": str(payload.get("last_run_finished_at") or "").strip(),
        "last_run_status": str(payload.get("last_run_status") or "idle").strip() or "idle",
        "last_run_error": str(payload.get("last_run_error") or "").strip(),
        "last_run_summary": payload.get("last_run_summary") if isinstance(payload.get("last_run_summary"), dict) else {},
    }


def read_batch_metadata_payload() -> dict[str, object]:
    if not BATCH_METADATA_PATH.exists():
        return {
            "items": {},
            "registry": [],
            "automation": normalize_global_automation({}),
        }
    try:
        with BATCH_METADATA_PATH.open("r", encoding="utf-8") as handle:
            payload = json.load(handle)
    except (OSError, json.JSONDecodeError):
        return {
            "items": {},
            "registry": [],
            "automation": normalize_global_automation({}),
        }
    if not isinstance(payload, dict):
        return {
            "items": {},
            "registry": [],
            "automation": normalize_global_automation({}),
        }
    if "items" in payload or "registry" in payload or "automation" in payload:
        items = payload.get("items", {})
        registry = payload.get("registry", [])
        automation = payload.get("automation", {})
    else:
        items = payload
        registry = []
        automation = {}
    return {
        "items": items,
        "registry": registry,
        "automation": normalize_global_automation(automation),
    }


def read_batch_metadata_store() -> dict[str, dict[str, object]]:
    payload = read_batch_metadata_payload()
    items = payload.get("items", {})
    if not isinstance(items, dict):
        return {}
    normalized: dict[str, dict[str, object]] = {}
    for path_key, item in items.items():
        if not isinstance(path_key, str) or not isinstance(item, dict):
            continue
        normalized[path_key] = {
            "tags": normalize_batch_tags(item.get("tags", [])),
            "automation": normalize_automation_config(item.get("automation", {})),
            "last_result": normalize_automation_result(item.get("last_result", {})),
        }
    return normalized


def read_batch_tag_registry() -> list[str]:
    payload = read_batch_metadata_payload()
    return normalize_batch_tag_registry(payload.get("registry", []))


def read_global_automation_state() -> dict[str, object]:
    payload = read_batch_metadata_payload()
    return normalize_global_automation(payload.get("automation", {}))


def _atomic_write_json(path: Path, payload: dict[str, object]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = path.with_suffix(f"{path.suffix}.tmp")
    with tmp_path.open("w", encoding="utf-8") as handle:
        json.dump(payload, handle, ensure_ascii=True, indent=2, sort_keys=True)
        handle.flush()
        os.fsync(handle.fileno())
    tmp_path.replace(path)


def write_batch_metadata_store(
    store: dict[str, dict[str, object]],
    registry: list[str] | None = None,
    automation: dict[str, object] | None = None,
) -> None:
    serializable: dict[str, dict[str, object]] = {}
    for path_key, item in store.items():
        tags = normalize_batch_tags(item.get("tags", []))
        automation_config = normalize_automation_config(item.get("automation", {}))
        last_result = normalize_automation_result(item.get("last_result", {}))
        if not tags and not automation_config.get("enabled") and last_result.get("status") == "idle" and not last_result.get("ran_at") and not last_result.get("error"):
            continue
        serializable[path_key] = {
            "tags": tags,
            "automation": automation_config,
            "last_result": last_result,
        }
    next_registry = normalize_batch_tag_registry(read_batch_tag_registry() if registry is None else registry)
    next_automation = normalize_global_automation(read_global_automation_state() if automation is None else automation)
    _atomic_write_json(
        BATCH_METADATA_PATH,
        {
            "items": serializable,
            "registry": next_registry,
            "automation": next_automation,
        },
    )


def create_batch_tag(name: str) -> list[str]:
    normalized_name = normalize_batch_tag_name(name)
    if not normalized_name:
        raise ValueError("name es obligatorio")
    registry = read_batch_tag_registry()
    if normalized_name.casefold() in {item.casefold() for item in registry}:
        return registry
    next_registry = normalize_batch_tag_registry([*registry, normalized_name])
    write_batch_metadata_store(read_batch_metadata_store(), next_registry)
    return next_registry


def build_batch_descriptor(relative_path: str) -> dict[str, str]:
    csv_path = PROJECT_ROOT / relative_path
    stem_parts = csv_path.stem.split("_")
    if relative_path.startswith("backend/data/stocks/") and len(stem_parts) >= 3:
        return {
            "source": "yahoo",
            "symbol": "_".join(stem_parts[:-2]).upper(),
            "interval": stem_parts[-2].lower(),
            "market": "",
            "path": relative_path,
        }
    if relative_path.startswith("backend/data/top20_1d/") and len(stem_parts) >= 3:
        return {
            "source": "binance",
            "symbol": "_".join(stem_parts[:-2]).upper(),
            "interval": stem_parts[-2].lower(),
            "market": stem_parts[-1].lower(),
            "path": relative_path,
        }
    raise ValueError("El batch indicado no tiene un formato soportado")


def build_local_batch_record(csv_path: Path, *, source: str, metadata_store: dict[str, dict[str, object]] | None = None) -> dict[str, object]:
    stem_parts = csv_path.stem.split("_")
    stat = csv_path.stat()
    time_range = read_csv_time_range(csv_path)
    relative_path = to_relative_project_path(csv_path)
    metadata = (metadata_store or {}).get(relative_path, {})
    automation = normalize_automation_config(metadata.get("automation", {}))
    last_result = normalize_automation_result(metadata.get("last_result", {}))

    if source == "yahoo" and len(stem_parts) >= 3:
        interval = stem_parts[-2]
        symbol = "_".join(stem_parts[:-2]).upper()
        market = ""
        source_label = "Yahoo Finance"
    elif source == "binance" and len(stem_parts) >= 3:
        market = stem_parts[-1]
        interval = stem_parts[-2]
        symbol = "_".join(stem_parts[:-2]).upper()
        source_label = "Binance"
    else:
        symbol = csv_path.stem.upper()
        interval = ""
        market = ""
        source_label = source.title()

    payload: dict[str, object] = {
        "symbol": symbol,
        "interval": interval,
        "market": market,
        "source": source,
        "source_label": source_label,
        "path": relative_path,
        "row_count": count_csv_rows(csv_path),
        "file_size_bytes": stat.st_size,
        "updated_at": datetime.fromtimestamp(stat.st_mtime, tz=UTC).astimezone().isoformat(),
        "tags": normalize_batch_tags(metadata.get("tags", [])),
        "automation_enabled": bool(automation.get("enabled")),
        "automation_config": automation,
        "automation_last_result": last_result,
        "automation_last_status": last_result.get("status") or "idle",
        "automation_last_run_at": last_result.get("ran_at") or "",
        "automation_last_error": last_result.get("error") or "",
    }
    if time_range is not None:
        payload["dataset_start"], payload["dataset_end"] = time_range
    if source == "binance":
        if payload.get("dataset_start"):
            payload["dataset_start_month"] = month_label_from_timestamp(str(payload["dataset_start"])) or ""
        if payload.get("dataset_end"):
            payload["dataset_end_month"] = month_label_from_timestamp(str(payload["dataset_end"])) or ""
    return payload


def list_local_batches() -> list[dict[str, object]]:
    metadata_store = read_batch_metadata_store()
    rows: list[dict[str, object]] = []
    if STOCK_DATA_DIRECTORY.exists():
        for csv_path in STOCK_DATA_DIRECTORY.glob("*.csv"):
            rows.append(build_local_batch_record(csv_path, source="yahoo", metadata_store=metadata_store))
    if CRYPTO_DATA_DIRECTORY.exists():
        for csv_path in CRYPTO_DATA_DIRECTORY.glob("*.csv"):
            rows.append(build_local_batch_record(csv_path, source="binance", metadata_store=metadata_store))
    rows.sort(key=lambda item: str(item.get("updated_at") or ""), reverse=True)
    return rows


def collect_yahoo_symbol_suggestions() -> list[str]:
    symbols = {symbol.upper() for symbol in DEFAULT_YAHOO_SYMBOL_SUGGESTIONS}
    if STOCK_DATA_DIRECTORY.exists():
        for csv_path in STOCK_DATA_DIRECTORY.glob("*.csv"):
            parts = csv_path.stem.split("_")
            if parts:
                symbols.add(parts[0].upper())
    return sorted(symbols)


def collect_binance_symbol_suggestions() -> list[str]:
    symbols = {symbol.upper() for symbol in DEFAULT_BINANCE_SYMBOL_SUGGESTIONS}
    if CRYPTO_DATA_DIRECTORY.exists():
        for csv_path in CRYPTO_DATA_DIRECTORY.glob("*.csv"):
            parts = csv_path.stem.split("_")
            if parts:
                symbols.add(parts[0].upper())
    return sorted(symbols)


def build_yahoo_batch_status(symbol: str, interval: str) -> dict[str, object]:
    normalized_symbol = symbol.strip().upper()
    if not normalized_symbol:
        raise ValueError("symbol es obligatorio")
    interval_label, _ = normalize_interval(interval)
    resolved_symbol = normalized_symbol
    csv_path = build_yahoo_output_path(resolved_symbol, interval_label)
    if not csv_path.exists():
        for candidate_symbol in build_symbol_candidates(normalized_symbol):
            candidate_path = build_yahoo_output_path(candidate_symbol, interval_label)
            if candidate_path.exists():
                resolved_symbol = candidate_symbol
                csv_path = candidate_path
                break
    exists = csv_path.exists()
    payload: dict[str, object] = {
        "symbol": resolved_symbol,
        "requested_symbol": normalized_symbol,
        "resolved_symbol": resolved_symbol,
        "symbol_was_resolved": resolved_symbol != normalized_symbol,
        "interval": interval_label,
        "source": "yahoo",
        "exists": exists,
        "path": to_relative_project_path(csv_path),
        "intraday_limit_days": MAX_INTRADAY_LOOKBACK.days,
        "recommended_intraday_days": DEFAULT_INTRADAY_LOOKBACK_DAYS,
        "warning": "Yahoo Finance intradia no permite superar aproximadamente 60 dias. Para 30m y 1h la descarga usa una ventana segura de 58 dias.",
    }
    if exists:
        stat = csv_path.stat()
        payload["row_count"] = count_csv_rows(csv_path)
        payload["file_size_bytes"] = stat.st_size
        payload["updated_at"] = datetime.fromtimestamp(stat.st_mtime, tz=UTC).astimezone().isoformat()
        time_range = read_csv_time_range(csv_path)
        if time_range is not None:
            payload["dataset_start"], payload["dataset_end"] = time_range
    return payload


def build_binance_batch_status(symbol: str, interval: str, market: str, start_month: str = "", end_month: str = "") -> dict[str, object]:
    normalized_symbol = symbol.strip().upper()
    normalized_interval = interval.strip().lower()
    normalized_market = market.strip().lower()
    normalized_start_month = start_month.strip()
    normalized_end_month = end_month.strip()
    if not normalized_symbol:
        raise ValueError("symbol es obligatorio")
    if normalized_market not in MARKET_PREFIX:
        raise ValueError("market no soportado")
    if normalized_start_month:
        normalized_start_month = normalize_month_label(normalized_start_month)
    if normalized_end_month:
        normalized_end_month = normalize_month_label(normalized_end_month)
    if normalized_start_month and normalized_end_month and normalized_start_month > normalized_end_month:
        raise ValueError("start_month no puede ser mayor que end_month")
    csv_path = build_binance_output_path(normalized_symbol, normalized_interval, normalized_market)
    exists = csv_path.exists()
    payload: dict[str, object] = {
        "symbol": normalized_symbol,
        "interval": normalized_interval,
        "market": normalized_market,
        "source": "binance",
        "exists": exists,
        "path": to_relative_project_path(csv_path),
        "warning": "Binance descarga historico mensual consolidado. Cuanto mayor sea el rango de meses, mayor sera el tiempo y el tamaño del CSV.",
    }
    if normalized_start_month and normalized_end_month:
        payload["requested_start_month"] = normalized_start_month
        payload["requested_end_month"] = normalized_end_month
        payload["covers_requested_range"] = False
    if exists:
        stat = csv_path.stat()
        payload["row_count"] = count_csv_rows(csv_path)
        payload["file_size_bytes"] = stat.st_size
        payload["updated_at"] = datetime.fromtimestamp(stat.st_mtime, tz=UTC).astimezone().isoformat()
        time_range = read_csv_time_range(csv_path)
        if time_range is not None:
            payload["dataset_start"], payload["dataset_end"] = time_range
            dataset_start_month = month_label_from_timestamp(payload["dataset_start"])
            dataset_end_month = month_label_from_timestamp(payload["dataset_end"])
            if dataset_start_month is not None:
                payload["dataset_start_month"] = dataset_start_month
            if dataset_end_month is not None:
                payload["dataset_end_month"] = dataset_end_month
            if normalized_start_month and normalized_end_month and dataset_start_month and dataset_end_month:
                payload["covers_requested_range"] = dataset_start_month <= normalized_start_month and dataset_end_month >= normalized_end_month
    return payload


def download_yahoo_batch(symbol: str, interval: str) -> dict[str, object]:
    normalized_symbol = symbol.strip().upper()
    if not normalized_symbol:
        raise ValueError("symbol es obligatorio")
    interval_label, _ = normalize_interval(interval)
    last_error: Exception | None = None
    for candidate_symbol in build_symbol_candidates(normalized_symbol):
        output_path = build_yahoo_output_path(candidate_symbol, interval_label)
        config = build_yahoo_download_config(symbol=candidate_symbol, interval=interval_label, output=output_path)
        try:
            row_count = download_yahoo_to_csv(config)
        except ValueError as exc:
            last_error = exc
            continue
        payload = build_yahoo_batch_status(candidate_symbol, interval_label)
        payload["downloaded"] = True
        payload["row_count"] = row_count
        payload["download_start"] = config.start_date.isoformat()
        payload["download_end"] = config.end_date.isoformat()
        payload["requested_symbol"] = normalized_symbol
        payload["resolved_symbol"] = candidate_symbol
        payload["symbol_was_resolved"] = candidate_symbol != normalized_symbol
        return payload
    if "." not in normalized_symbol:
        fallback_symbols = [candidate for candidate in build_symbol_candidates(normalized_symbol) if candidate != normalized_symbol]
        if fallback_symbols:
            raise ValueError(
                f"No Yahoo Finance data returned for {normalized_symbol}. Tickers alternativos sugeridos: {', '.join(fallback_symbols[:4])}"
            )
    if last_error is not None:
        raise last_error
    raise ValueError(f"No Yahoo Finance data returned for {normalized_symbol}")


def download_binance_batch(symbol: str, interval: str, market: str, start_month: str, end_month: str) -> dict[str, object]:
    normalized_symbol = symbol.strip().upper()
    normalized_interval = interval.strip().lower()
    normalized_market = market.strip().lower()
    if not normalized_symbol:
        raise ValueError("symbol es obligatorio")
    output_path = build_binance_output_path(normalized_symbol, normalized_interval, normalized_market)
    config = build_binance_download_config(
        symbol=normalized_symbol,
        interval=normalized_interval,
        market=normalized_market,
        start_month=start_month,
        end_month=end_month,
        output=output_path,
    )
    row_count = download_binance_to_csv(config)
    payload = build_binance_batch_status(normalized_symbol, normalized_interval, normalized_market, start_month, end_month)
    payload["downloaded"] = True
    payload["row_count"] = row_count
    payload["download_start_month"] = config.start_month
    payload["download_end_month"] = config.end_month
    return payload


def update_batch_metadata(path: str, *, tags: list[str] | None = None) -> dict[str, object]:
    normalized_path = str(path or "").strip()
    if not normalized_path:
        raise ValueError("path es obligatorio")
    csv_path = PROJECT_ROOT / normalized_path
    if not csv_path.exists():
        raise ValueError("El batch indicado no existe en el workspace")
    store = read_batch_metadata_store()
    registry = read_batch_tag_registry()
    current = store.get(normalized_path, {})
    normalized_tags = normalize_batch_tags(tags if tags is not None else current.get("tags", []))
    registry_lookup = {item.casefold(): item for item in registry}
    resolved_tags: list[str] = []
    for tag in normalized_tags:
        resolved = registry_lookup.get(tag.casefold())
        if resolved is None:
            raise ValueError(f"Tag no registrado: {tag}")
        resolved_tags.append(resolved)
    store[normalized_path] = {
        "tags": resolved_tags,
        "automation": normalize_automation_config(current.get("automation", {})),
        "last_result": normalize_automation_result(current.get("last_result", {})),
    }
    write_batch_metadata_store(store, registry)
    descriptor = build_batch_descriptor(normalized_path)
    return build_local_batch_record(csv_path, source=descriptor["source"], metadata_store=store)


def update_batch_automation(path: str, *, enabled: bool, start_month: str = "") -> dict[str, object]:
    normalized_path = str(path or "").strip()
    if not normalized_path:
        raise ValueError("path es obligatorio")
    csv_path = PROJECT_ROOT / normalized_path
    if not csv_path.exists():
        raise ValueError("El batch indicado no existe en el workspace")
    descriptor = build_batch_descriptor(normalized_path)
    resolved_start_month = start_month.strip()
    if descriptor["source"] != "binance":
        resolved_start_month = ""
    elif resolved_start_month:
        resolved_start_month = normalize_month_label(resolved_start_month)
    store = read_batch_metadata_store()
    current = store.get(normalized_path, {})
    store[normalized_path] = {
        "tags": normalize_batch_tags(current.get("tags", [])),
        "automation": {
            "enabled": bool(enabled),
            "start_month": resolved_start_month,
        },
        "last_result": normalize_automation_result(current.get("last_result", {})),
    }
    write_batch_metadata_store(store)
    return build_local_batch_record(csv_path, source=descriptor["source"], metadata_store=store)


def update_global_automation_state(**changes: object) -> dict[str, object]:
    store = read_batch_metadata_store()
    registry = read_batch_tag_registry()
    current = read_global_automation_state()
    next_payload = {**current, **changes}
    normalized = normalize_global_automation(next_payload)
    write_batch_metadata_store(store, registry, normalized)
    return normalized


def update_batch_last_result(path: str, *, status: str, ran_at: str, error: str = "", row_count: int = 0, details: dict[str, object] | None = None) -> None:
    store = read_batch_metadata_store()
    current = store.get(path, {})
    store[path] = {
        "tags": normalize_batch_tags(current.get("tags", [])),
        "automation": normalize_automation_config(current.get("automation", {})),
        "last_result": {
            "status": status,
            "ran_at": ran_at,
            "error": error,
            "row_count": row_count,
            "details": details or {},
        },
    }
    write_batch_metadata_store(store)


def get_next_run_at_iso(now: datetime | None = None) -> str:
    reference = now.astimezone(UTC) if now is not None else datetime.now(tz=UTC)
    hour_text, minute_text = AUTOMATION_SCHEDULE_TIME_UTC.split(":", maxsplit=1)
    candidate = reference.replace(hour=int(hour_text), minute=int(minute_text), second=0, microsecond=0)
    if candidate <= reference:
        candidate = candidate + timedelta(days=1)
    return candidate.isoformat()


def get_automation_overview() -> dict[str, object]:
    state = read_global_automation_state()
    running = read_running_automation_lock()
    rows = list_local_batches()
    enabled_rows = [row for row in rows if row.get("automation_enabled")]
    last_success_count = sum(1 for row in enabled_rows if row.get("automation_last_status") == "success")
    last_error_count = sum(1 for row in enabled_rows if row.get("automation_last_status") == "error")
    return {
        "schedule_time_utc": state.get("schedule_time_utc") or AUTOMATION_SCHEDULE_TIME_UTC,
        "next_run_at": get_next_run_at_iso(),
        "running": bool(running.get("running")),
        "running_details": running,
        "last_run_started_at": state.get("last_run_started_at") or "",
        "last_run_finished_at": state.get("last_run_finished_at") or "",
        "last_run_status": state.get("last_run_status") or "idle",
        "last_run_error": state.get("last_run_error") or "",
        "last_run_summary": state.get("last_run_summary") or {},
        "enabled_batches": len(enabled_rows),
        "last_success_count": last_success_count,
        "last_error_count": last_error_count,
    }


def acquire_automation_lock() -> BatchAutomationLock:
    BATCH_AUTOMATION_LOCK_PATH.parent.mkdir(parents=True, exist_ok=True)
    handle = BATCH_AUTOMATION_LOCK_PATH.open("a+", encoding="utf-8")
    try:
        fcntl.flock(handle.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError as exc:
        handle.seek(0)
        details = handle.read().strip()
        handle.close()
        raise RuntimeError(details or "Ya hay una corrida de automatizacion en progreso") from exc
    payload = {
        "pid": os.getpid(),
        "started_at": datetime.now(tz=UTC).isoformat(),
    }
    handle.seek(0)
    handle.truncate(0)
    handle.write(json.dumps(payload, ensure_ascii=True))
    handle.flush()
    os.fsync(handle.fileno())
    return BatchAutomationLock(handle=handle, path=BATCH_AUTOMATION_LOCK_PATH)


def read_running_automation_lock() -> dict[str, object]:
    if not BATCH_AUTOMATION_LOCK_PATH.exists():
        return {"running": False}
    try:
        content = BATCH_AUTOMATION_LOCK_PATH.read_text(encoding="utf-8").strip()
    except OSError:
        return {"running": False}
    if not content:
        return {"running": False}
    try:
        payload = json.loads(content)
    except json.JSONDecodeError:
        return {"running": True, "details": content}
    if not isinstance(payload, dict):
        return {"running": True, "details": content}
    return {
        "running": True,
        "pid": payload.get("pid"),
        "started_at": payload.get("started_at") or "",
    }


def infer_binance_start_month(row: dict[str, object]) -> str:
    automation_config = row.get("automation_config") if isinstance(row.get("automation_config"), dict) else {}
    configured_start_month = str(automation_config.get("start_month") or "").strip()
    if configured_start_month:
        return normalize_month_label(configured_start_month)
    dataset_start_month = str(row.get("dataset_start_month") or "").strip()
    if dataset_start_month:
        return normalize_month_label(dataset_start_month)
    dataset_start = str(row.get("dataset_start") or "").strip()
    if dataset_start:
        derived = month_label_from_timestamp(dataset_start)
        if derived:
            return derived
    return subtract_months(current_month_label(), 11)


def refresh_batch_record(row: dict[str, object], *, now: datetime | None = None) -> dict[str, object]:
    source = str(row.get("source") or "").strip().lower()
    symbol = str(row.get("symbol") or "").strip().upper()
    interval = str(row.get("interval") or "").strip().lower()
    if source == "yahoo":
        return download_yahoo_batch(symbol, interval)
    if source == "binance":
        market = str(row.get("market") or "spot").strip().lower() or "spot"
        start_month = infer_binance_start_month(row)
        end_month = current_month_label(now)
        return download_binance_batch(symbol, interval, market, start_month, end_month)
    raise ValueError("Solo se soportan batches de Yahoo y Binance")


def run_daily_batch_automation() -> dict[str, object]:
    lock = acquire_automation_lock()
    started_at = datetime.now(tz=UTC).isoformat()
    update_global_automation_state(
        last_run_started_at=started_at,
        last_run_finished_at="",
        last_run_status="running",
        last_run_error="",
        last_run_summary={},
    )
    try:
        rows = list_local_batches()
        enabled_rows = [row for row in rows if row.get("automation_enabled")]
        results: list[dict[str, object]] = []
        success_count = 0
        error_count = 0
        skipped_count = 0
        run_time = datetime.now(tz=UTC).isoformat()
        for row in enabled_rows:
            path = str(row.get("path") or "").strip()
            try:
                result = refresh_batch_record(row)
                row_count = int(result.get("row_count") or 0)
                update_batch_last_result(path, status="success", ran_at=run_time, row_count=row_count, details=result)
                success_count += 1
                results.append(
                    {
                        "path": path,
                        "symbol": row.get("symbol"),
                        "source": row.get("source"),
                        "status": "success",
                        "row_count": row_count,
                    }
                )
            except Exception as exc:
                error_count += 1
                update_batch_last_result(path, status="error", ran_at=run_time, error=str(exc))
                results.append(
                    {
                        "path": path,
                        "symbol": row.get("symbol"),
                        "source": row.get("source"),
                        "status": "error",
                        "error": str(exc),
                    }
                )
        if not enabled_rows:
            skipped_count = len(rows)
        finished_at = datetime.now(tz=UTC).isoformat()
        summary = {
            "started_at": started_at,
            "finished_at": finished_at,
            "total_batches": len(rows),
            "enabled_batches": len(enabled_rows),
            "success_count": success_count,
            "error_count": error_count,
            "skipped_count": skipped_count,
            "results": results,
        }
        update_global_automation_state(
            last_run_started_at=started_at,
            last_run_finished_at=finished_at,
            last_run_status="error" if error_count else "success",
            last_run_error="" if not error_count else f"{error_count} batch(es) con error",
            last_run_summary=summary,
        )
        return summary
    except Exception as exc:
        finished_at = datetime.now(tz=UTC).isoformat()
        update_global_automation_state(
            last_run_started_at=started_at,
            last_run_finished_at=finished_at,
            last_run_status="error",
            last_run_error=str(exc),
            last_run_summary={},
        )
        raise
    finally:
        lock.release()