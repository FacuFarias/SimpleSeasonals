from __future__ import annotations

import atexit
import csv
from datetime import datetime
from functools import lru_cache
import json
import logging
import os
from pathlib import Path

from flask import Flask, jsonify, request, session
from flask_cors import CORS

from backend import batches as batch_service
from backend.algorithms.backtesting import BBRsiAtrVolatilityAdaptiveParams, load_ohlcv_csv, run_adaptive_backtest
from backend.backtesting_service import BestPairSearchRunner, BacktestJobRunner, MAX_BACKTEST_COMBINATIONS, exclude_test_only_year_candles, find_best_exact_seasonal_pair, list_backtest_algorithms
from backend.config.database import get_database_url
from backend.backtesting_python.download_binance_klines import (
    MARKET_PREFIX,
    build_download_config as build_binance_download_config,
    download_to_csv as download_binance_to_csv,
)
from backend.backtesting_python.download_yahoo_ohlcv import (
    DEFAULT_INTRADAY_LOOKBACK_DAYS,
    MAX_INTRADAY_LOOKBACK,
    build_symbol_candidates,
    build_download_config,
    download_to_csv,
    normalize_interval,
)
from backend.integrations.billing import (
    BillingProviderConfigurationError,
    BillingProviderError,
    BillingProviderNotReadyError,
    build_stub_mercadopago_payload,
    create_checkout as create_provider_checkout,
    get_provider_catalog,
)
from backend.integrations.notifications import EmailNotifier, TelegramNotifier
from backend.persistence.database import (
    activate_user_billing_subscription,
    authenticate_user,
    capture_custom_algorithm_optimization,
    cancel_user_billing_subscription,
    create_email_recipient,
    create_billing_checkout_session,
    create_compound_strategy,
    create_custom_algorithm,
    create_telegram_chat,
    create_user,
    delete_backtest_job,
    delete_custom_algorithm,
    delete_email_recipient,
    delete_telegram_chat,
    get_active_billing_plan,
    get_backtest_job,
    get_email_settings,
    get_telegram_delivery_config,
    get_telegram_settings,
    get_user_billing_overview,
    get_user_by_id,
    get_user_by_slug,
    init_db,
    list_algorithms,
    list_backtest_jobs,
    list_compound_strategies,
    list_signals,
    list_users,
    record_billing_webhook_event,
    save_email_settings,
    save_telegram_settings,
    set_algorithm_compound_enabled,
    set_algorithm_enabled,
    update_compound_strategy,
    update_custom_algorithm,
    update_email_recipient,
    update_user,
    update_telegram_chat,
)
from backend.runtime import SignalRuntime


logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
LOGGER = logging.getLogger(__name__)

BACKEND_DIR = Path(__file__).resolve().parents[1]
PROJECT_ROOT = Path(__file__).resolve().parents[2]
DATABASE_URL = get_database_url()
STOCK_DATA_DIRECTORY = BACKEND_DIR / "data" / "stocks"
CRYPTO_DATA_DIRECTORY = BACKEND_DIR / "data" / "top20_1d"
BATCH_METADATA_PATH = BACKEND_DIR / "data" / "batch_metadata.json"
CHART_DATA_DIRECTORIES = [
    {
        "source": "stocks",
        "asset_class": "stock",
        "directory": STOCK_DATA_DIRECTORY,
    },
    {
        "source": "crypto",
        "asset_class": "crypto",
        "directory": CRYPTO_DATA_DIRECTORY,
    },
]

DEFAULT_NVDA_BACKTEST_PARAMS = {
    "use_longs": True,
    "use_shorts": False,
    "allow_counter_trend": False,
    "bb_length": 18,
    "bb_mult": 1.8,
    "rsi_length": 14,
    "atr_length": 14,
    "trend_ema_length": 50,
    "trend_slope_bars": 5,
    "atr_min_ratio": 0.0020,
    "atr_stop_mult": 1.8,
    "atr_target_mult": 2.6,
    "regime_lookback": 60,
    "volatility_floor": 0.70,
    "volatility_ceiling": 1.30,
    "low_vol_long_rsi": 46.0,
    "high_vol_long_rsi": 38.0,
    "low_vol_short_rsi": 54.0,
    "high_vol_short_rsi": 62.0,
    "entry_zone_fraction": 0.50,
    "entry_atr_padding": 0.80,
    "zone_touch_lookback": 3,
    "exit_rsi_long": 58.0,
    "exit_rsi_short": 42.0,
}

DEFAULT_YAHOO_SYMBOL_SUGGESTIONS = ["NVDA", "AAPL", "MSFT", "AMZN", "META", "GOOGL", "TSLA"]
YAHOO_INTERVAL_CHOICES = [
    {"id": "1d", "label": "1D"},
    {"id": "1h", "label": "1H"},
    {"id": "30m", "label": "30m"},
]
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

I18N_MESSAGES = {
    "invalid_credentials": {
        "es": "Credenciales inválidas",
        "en": "Invalid credentials",
        "pt-BR": "Credenciais inválidas",
    },
    "no_active_premium_plan": {
        "es": "No hay un plan premium activo configurado",
        "en": "There is no active premium plan configured",
        "pt-BR": "Não há um plano premium ativo configurado",
    },
    "billing_dev_disabled": {
        "es": "BILLING_DEV_MODE no está habilitado",
        "en": "BILLING_DEV_MODE is not enabled",
        "pt-BR": "BILLING_DEV_MODE não está habilitado",
    },
    "compound_strategy_not_found": {
        "es": "Estrategia compuesta no encontrada",
        "en": "Compound strategy not found",
        "pt-BR": "Estratégia composta não encontrada",
    },
    "algorithm_toggle_required": {
        "es": "El campo 'enabled' o 'compound_enabled' es obligatorio",
        "en": "Field 'enabled' or 'compound_enabled' is required",
        "pt-BR": "O campo 'enabled' ou 'compound_enabled' é obrigatório",
    },
    "algorithm_not_found": {
        "es": "Algoritmo no encontrado",
        "en": "Algorithm not found",
        "pt-BR": "Algoritmo não encontrado",
    },
}


def _normalize_request_locale(value: str | None) -> str:
    normalized = str(value or "").strip().lower()
    if normalized.startswith("pt"):
        return "pt-BR"
    if normalized.startswith("en"):
        return "en"
    return "es"


def get_request_locale() -> str:
    explicit_locale = request.headers.get("x-locale")
    if explicit_locale:
        return _normalize_request_locale(explicit_locale)
    accept_language = request.headers.get("accept-language") or ""
    primary = accept_language.split(",", 1)[0]
    return _normalize_request_locale(primary)


def tr(message_key: str) -> str:
    locale = get_request_locale()
    return I18N_MESSAGES.get(message_key, {}).get(locale) or I18N_MESSAGES.get(message_key, {}).get("es") or message_key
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
def list_chart_datasets() -> list[dict[str, str]]:
    metadata_store = read_batch_metadata_store()
    datasets: list[dict[str, str]] = []
    for spec in CHART_DATA_DIRECTORIES:
        directory = Path(spec["directory"])
        if not directory.exists():
            continue
        for csv_path in sorted(directory.glob("*.csv")):
            parts = csv_path.stem.split("_")
            if len(parts) < 3:
                continue
            stat = csv_path.stat()
            symbol = parts[0].upper()
            timeframe = parts[1].lower()
            market = "_".join(parts[2:]).lower()
            relative_path = to_relative_project_path(csv_path)
            metadata = metadata_store.get(relative_path, {})
            datasets.append(
                {
                    "id": f"{spec['source']}:{csv_path.stem}",
                    "label": f"{symbol} Â· {timeframe.upper()} Â· {market}",
                    "symbol": symbol,
                    "timeframe": timeframe,
                    "market": market,
                    "asset_class": str(spec["asset_class"]),
                    "tags": normalize_batch_tags(metadata.get("tags", [])),
                    "updated_at": datetime.fromtimestamp(stat.st_mtime).astimezone().isoformat(),
                }
            )
    datasets.sort(key=lambda item: (item["asset_class"], item["symbol"], item["timeframe"], item["market"]))
    return datasets


def resolve_chart_dataset(dataset_id: str) -> tuple[dict[str, str], Path] | None:
    for spec in CHART_DATA_DIRECTORIES:
        directory = Path(spec["directory"])
        if not directory.exists():
            continue
        for csv_path in directory.glob("*.csv"):
            current_id = f"{spec['source']}:{csv_path.stem}"
            if current_id != dataset_id:
                continue
            parts = csv_path.stem.split("_")
            if len(parts) < 3:
                return None
            stat = csv_path.stat()
            metadata = {
                "id": current_id,
                "label": f"{parts[0].upper()} Â· {parts[1].upper()} Â· {'_'.join(parts[2:]).lower()}",
                "symbol": parts[0].upper(),
                "timeframe": parts[1].lower(),
                "market": "_".join(parts[2:]).lower(),
                "asset_class": str(spec["asset_class"]),
                "updated_at": datetime.fromtimestamp(stat.st_mtime).astimezone().isoformat(),
            }
            return metadata, csv_path
    return None


@lru_cache(maxsize=32)
def load_chart_dataset_candles_cached(csv_path: str, modified_time_ns: int) -> tuple[dict[str, object], ...]:
    candles = load_ohlcv_csv(csv_path)
    return tuple(
        {
            "timestamp": candle.timestamp,
            "open": candle.open,
            "high": candle.high,
            "low": candle.low,
            "close": candle.close,
            "volume": candle.volume,
        }
        for candle in candles
    )


def load_chart_dataset(dataset_id: str) -> dict[str, object] | None:
    resolved = resolve_chart_dataset(dataset_id)
    if resolved is None:
        return None
    metadata, csv_path = resolved
    stat = csv_path.stat()
    candles = load_chart_dataset_candles_cached(str(csv_path), int(stat.st_mtime_ns))
    return {
        "dataset": metadata,
        "candles": [dict(candle) for candle in candles],
    }


def parse_iso_timestamp(value: str) -> datetime:
    normalized = value.strip()
    if normalized and "T" not in normalized and "+" not in normalized and not normalized.endswith("Z"):
        normalized = f"{normalized}T00:00:00+00:00"
    if "+" not in normalized and normalized.count(" ") >= 1:
        normalized = normalized.replace(" ", "+", 1)
    if normalized.endswith("Z"):
        normalized = normalized[:-1] + "+00:00"
    return datetime.fromisoformat(normalized)


def filter_candles_by_range(candles: list, start: str, end: str) -> list:
    if not start and not end:
        return candles
    start_dt = parse_iso_timestamp(start) if start else None
    end_dt = parse_iso_timestamp(end) if end else None
    filtered = []
    for candle in candles:
        candle_dt = parse_iso_timestamp(candle.timestamp)
        if start_dt is not None and candle_dt < start_dt:
            continue
        if end_dt is not None and candle_dt > end_dt:
            continue
        filtered.append(candle)
    return filtered


def default_backtest_params_for_symbol(symbol: str) -> BBRsiAtrVolatilityAdaptiveParams:
    if symbol.upper() == "NVDA":
        return BBRsiAtrVolatilityAdaptiveParams(**DEFAULT_NVDA_BACKTEST_PARAMS)
    return BBRsiAtrVolatilityAdaptiveParams(use_longs=True, use_shorts=False)


def to_relative_project_path(path: Path) -> str:
    return path.resolve().relative_to(PROJECT_ROOT).as_posix()


def build_yahoo_output_path(symbol: str, interval_label: str) -> Path:
    return STOCK_DATA_DIRECTORY / f"{symbol.upper()}_{interval_label}_yahoo.csv"


def build_binance_output_path(symbol: str, interval_label: str, market: str) -> Path:
    return CRYPTO_DATA_DIRECTORY / f"{symbol.upper()}_{interval_label}_{market}.csv"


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


def filter_local_batches(
    rows: list[dict[str, object]],
    *,
    source: str = "",
    market: str = "",
    interval: str = "",
    tag: str = "",
) -> list[dict[str, object]]:
    normalized_source = str(source or "").strip().lower()
    normalized_market = str(market or "").strip().lower()
    normalized_interval = str(interval or "").strip().lower()
    normalized_tag = str(tag or "").strip().casefold()

    filtered: list[dict[str, object]] = []
    for row in rows:
        if normalized_source and str(row.get("source") or "").strip().lower() != normalized_source:
            continue
        if normalized_market and str(row.get("market") or "").strip().lower() != normalized_market:
            continue
        if normalized_interval and str(row.get("interval") or "").strip().lower() != normalized_interval:
            continue
        if normalized_tag:
            row_tags = row.get("tags") or []
            if not isinstance(row_tags, list) or not any(str(item or "").strip().casefold() == normalized_tag for item in row_tags):
                continue
        filtered.append(row)
    return filtered


def build_batch_filter_options(rows: list[dict[str, object]]) -> dict[str, list[str]]:
    sources = sorted({str(row.get("source") or "").strip() for row in rows if str(row.get("source") or "").strip()})
    markets = sorted({str(row.get("market") or "").strip() for row in rows if str(row.get("market") or "").strip()})
    intervals = sorted({str(row.get("interval") or "").strip() for row in rows if str(row.get("interval") or "").strip()})
    return {
        "sources": sources,
        "markets": markets,
        "intervals": intervals,
    }


def paginate_batch_rows(rows: list[dict[str, object]], page: int, page_size: int) -> tuple[list[dict[str, object]], int, int, int]:
    safe_page_size = max(1, min(page_size, 100))
    total_items = len(rows)
    total_pages = max(1, (total_items + safe_page_size - 1) // safe_page_size)
    safe_page = max(1, min(page, total_pages))
    start_index = (safe_page - 1) * safe_page_size
    end_index = start_index + safe_page_size
    return rows[start_index:end_index], safe_page, safe_page_size, total_pages


def build_local_batch_record(csv_path: Path, *, source: str, metadata_store: dict[str, dict[str, object]] | None = None) -> dict[str, object]:
    stem_parts = csv_path.stem.split("_")
    stat = csv_path.stat()
    time_range = read_csv_time_range(csv_path)
    relative_path = to_relative_project_path(csv_path)
    metadata = (metadata_store or {}).get(relative_path, {})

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
        "updated_at": datetime.fromtimestamp(stat.st_mtime).astimezone().isoformat(),
        "tags": normalize_batch_tags(metadata.get("tags", [])),
    }
    if time_range is not None:
        payload["dataset_start"], payload["dataset_end"] = time_range
    return payload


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
    if not tag:
        return ""
    return tag[:64]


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


def read_batch_metadata_payload() -> dict[str, object]:
    if not BATCH_METADATA_PATH.exists():
        return {"items": {}, "registry": []}
    try:
        with BATCH_METADATA_PATH.open("r", encoding="utf-8") as handle:
            payload = json.load(handle)
    except (OSError, json.JSONDecodeError):
        return {"items": {}, "registry": []}
    if not isinstance(payload, dict):
        return {"items": {}, "registry": []}

    if "items" in payload or "registry" in payload:
        items = payload.get("items", {})
        registry = payload.get("registry", [])
    else:
        items = payload
        registry = []
    return {"items": items, "registry": registry}


def read_batch_metadata_store() -> dict[str, dict[str, object]]:
    payload = read_batch_metadata_payload()
    items = payload.get("items", {})
    if not isinstance(items, dict):
        return {}

    normalized: dict[str, dict[str, object]] = {}
    for path_key, item in items.items():
        if not isinstance(path_key, str) or not isinstance(item, dict):
            continue
        normalized[path_key] = {"tags": normalize_batch_tags(item.get("tags", []))}
    return normalized


def read_batch_tag_registry() -> list[str]:
    payload = read_batch_metadata_payload()
    return normalize_batch_tag_registry(payload.get("registry", []))


def write_batch_metadata_store(store: dict[str, dict[str, object]], registry: list[str] | None = None) -> None:
    BATCH_METADATA_PATH.parent.mkdir(parents=True, exist_ok=True)
    serializable = {
        path_key: {"tags": normalize_batch_tags(item.get("tags", []))}
        for path_key, item in store.items()
        if normalize_batch_tags(item.get("tags", []))
    }
    next_registry = normalize_batch_tag_registry(read_batch_tag_registry() if registry is None else registry)
    with BATCH_METADATA_PATH.open("w", encoding="utf-8") as handle:
        json.dump({"items": serializable, "registry": next_registry}, handle, ensure_ascii=True, indent=2, sort_keys=True)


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


def update_batch_metadata(path: str, *, tags: list[str]) -> dict[str, object]:
    normalized_path = str(path or "").strip()
    if not normalized_path:
        raise ValueError("path es obligatorio")

    csv_path = PROJECT_ROOT / normalized_path
    if not csv_path.exists():
        raise ValueError("El batch indicado no existe en el workspace")

    store = read_batch_metadata_store()
    registry = read_batch_tag_registry()
    normalized_tags = normalize_batch_tags(tags)
    registry_lookup = {item.casefold(): item for item in registry}
    resolved_tags: list[str] = []
    for tag in normalized_tags:
        resolved = registry_lookup.get(tag.casefold())
        if resolved is None:
            raise ValueError(f"Tag no registrado: {tag}")
        resolved_tags.append(resolved)
    store[normalized_path] = {"tags": resolved_tags}
    write_batch_metadata_store(store, registry)

    source = "yahoo" if "_yahoo" in csv_path.stem else "binance"
    return build_local_batch_record(csv_path, source=source, metadata_store=store)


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


def current_month_label() -> str:
    return datetime.utcnow().strftime("%Y-%m")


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


def normalize_month_label(value: str) -> str:
    normalized = value.strip()
    datetime.strptime(normalized, "%Y-%m")
    return normalized


DATE_RULE_MODES = {"day", "day_month", "full_date"}


def normalize_date_rule_mode(value: Any, default: str = "day") -> str:
    mode = str(value or "").strip().lower()
    if not mode:
        return default
    if mode not in DATE_RULE_MODES:
        raise ValueError(f"Modo de fecha no soportado: {mode}")
    return mode


def normalize_optional_int(value: Any) -> int | None:
    if value in (None, ""):
        return None
    try:
        return int(value)
    except (TypeError, ValueError):
        raise ValueError("Los componentes de fecha deben ser enteros") from None


def normalize_date_rule(
    params: dict[str, Any],
    *,
    mode_key: str,
    day_key: str,
    month_key: str,
    year_key: str,
    legacy_key: str | None = None,
    default_mode: str = "day",
) -> dict[str, Any]:
    mode = normalize_date_rule_mode(params.get(mode_key), default=default_mode)
    day = normalize_optional_int(params.get(day_key))
    month = normalize_optional_int(params.get(month_key))
    year = normalize_optional_int(params.get(year_key))
    legacy_value = str(params.get(legacy_key) or "").strip() if legacy_key else ""

    if legacy_value and day is None and month is None and year is None:
        parsed = datetime.fromisoformat(legacy_value).date()
        mode = "full_date"
        day = parsed.day
        month = parsed.month
        year = parsed.year

    if mode == "day":
        if day is None:
            return {"mode": mode, "day": None, "month": None, "year": None, "iso": ""}
        if not 1 <= day <= 31:
            raise ValueError(f"{day_key} debe estar entre 1 y 31")
        return {"mode": mode, "day": day, "month": None, "year": None, "iso": ""}

    if mode == "day_month":
        if day is None and month is None:
            return {"mode": mode, "day": None, "month": None, "year": None, "iso": ""}
        if day is None or month is None:
            raise ValueError(f"{day_key} y {month_key} son obligatorios cuando el formato es dia y mes")
        datetime.strptime(f"{month:02d}-{day:02d}", "%m-%d")
        return {"mode": mode, "day": day, "month": month, "year": None, "iso": ""}

    if day is None and month is None and year is None:
        return {"mode": mode, "day": None, "month": None, "year": None, "iso": ""}
    if day is None or month is None or year is None:
        raise ValueError(f"{day_key}, {month_key} y {year_key} son obligatorios cuando el formato es fecha completa")
    exact_date = datetime(year=year, month=month, day=day).date()
    return {"mode": mode, "day": day, "month": month, "year": year, "iso": exact_date.isoformat()}


def date_rule_has_value(rule: dict[str, Any]) -> bool:
    return rule.get("day") is not None


def date_rule_has_month_day(rule: dict[str, Any]) -> bool:
    return rule.get("day") is not None and rule.get("month") is not None


def date_rule_sort_key(rule: dict[str, Any]) -> tuple[int, ...] | None:
    if not date_rule_has_value(rule):
        return None
    mode = str(rule.get("mode") or "day")
    if mode == "day":
        return (int(rule["day"]),)
    if mode == "day_month":
        return (int(rule["month"]), int(rule["day"]))
    return (int(rule["year"]), int(rule["month"]), int(rule["day"]))


def format_date_rule(rule: dict[str, Any]) -> str:
    if not date_rule_has_value(rule):
        return ""
    mode = str(rule.get("mode") or "day")
    if mode == "day":
        return f"dia {int(rule['day'])}"
    if mode == "day_month":
        return f"{int(rule['month']):02d}-{int(rule['day']):02d}"
    return str(rule.get("iso") or "")


def normalize_exit_window(params: dict[str, Any], prefix: str) -> tuple[dict[str, Any], dict[str, Any]]:
    start_rule = normalize_date_rule(
        params,
        mode_key=f"{prefix}_window_mode",
        day_key=f"{prefix}_start_day",
        month_key=f"{prefix}_start_month",
        year_key=f"{prefix}_start_year",
        legacy_key=f"{prefix}_start_date",
        default_mode="day_month",
    )
    end_rule = normalize_date_rule(
        params,
        mode_key=f"{prefix}_window_mode",
        day_key=f"{prefix}_end_day",
        month_key=f"{prefix}_end_month",
        year_key=f"{prefix}_end_year",
        legacy_key=f"{prefix}_end_date",
        default_mode="day_month",
    )
    legacy_rule = normalize_date_rule(
        params,
        mode_key=f"{prefix}_date_mode",
        day_key=f"{prefix}_date_day",
        month_key=f"{prefix}_date_month",
        year_key=f"{prefix}_date_year",
        legacy_key=f"{prefix}_date",
        default_mode="day_month",
    )
    if not date_rule_has_month_day(start_rule) and date_rule_has_month_day(legacy_rule):
        start_rule = {"mode": "day_month", "day": legacy_rule["day"], "month": legacy_rule["month"], "year": None, "iso": ""}
    if not date_rule_has_month_day(end_rule) and date_rule_has_month_day(legacy_rule):
        end_rule = {"mode": "day_month", "day": legacy_rule["day"], "month": legacy_rule["month"], "year": None, "iso": ""}
    return start_rule, end_rule


def format_date_window(start_rule: dict[str, Any], end_rule: dict[str, Any]) -> str:
    start_label = format_date_rule(start_rule)
    end_label = format_date_rule(end_rule)
    if not start_label or not end_label:
        return ""
    if start_label == end_label:
        return start_label
    return f"{start_label} a {end_label}"


def normalize_custom_algorithm_payload(payload: dict[str, Any]) -> dict[str, Any]:
    name = str(payload.get("name") or "").strip()
    if not name:
        raise ValueError("name es obligatorio")
    dataset_id = str(payload.get("dataset_id") or "").strip()
    if not dataset_id:
        raise ValueError("dataset_id es obligatorio")
    resolved_dataset = resolve_chart_dataset(dataset_id)
    if resolved_dataset is None:
        raise ValueError("El dataset seleccionado no existe")
    dataset, _csv_path = resolved_dataset
    params = payload.get("params") or {}
    if not isinstance(params, dict):
        raise ValueError("params debe ser un objeto")

    allowed_weekdays: list[int] = []
    for value in params.get("allowed_weekdays", []):
        try:
            weekday = int(value)
        except (TypeError, ValueError):
            continue
        if weekday in range(7):
            allowed_weekdays.append(weekday)

    parameter_modes_raw = params.get("parameter_modes") or {}
    parameter_modes: dict[str, str] = {}
    if isinstance(parameter_modes_raw, dict):
        for key, value in parameter_modes_raw.items():
            mode = str(value).strip().lower()
            if mode == "star":
                mode = "range"
            if mode in {"fixed", "range"}:
                parameter_modes[str(key)] = mode

    range_capable_parameters = {
        "take_profit_value",
        "stop_loss_value",
    }
    parameter_ranges_raw = params.get("parameter_ranges") or {}
    parameter_ranges: dict[str, dict[str, float]] = {}
    if isinstance(parameter_ranges_raw, dict):
        for key, value in parameter_ranges_raw.items():
            parameter_name = str(key)
            if parameter_name not in range_capable_parameters or not isinstance(value, dict):
                continue
            try:
                start = float(value.get("start"))
                end = float(value.get("end"))
                step = float(value.get("step"))
            except (TypeError, ValueError):
                continue
            if step <= 0 or end < start:
                continue
            parameter_ranges[parameter_name] = {
                "start": start,
                "end": end,
                "step": step,
            }

    date_range_mode = normalize_date_rule_mode(params.get("date_range_mode"), default="day")
    start_rule = normalize_date_rule(
        params,
        mode_key="date_range_mode",
        day_key="start_day",
        month_key="start_month",
        year_key="start_year",
        legacy_key="start_date",
        default_mode=date_range_mode,
    )
    end_rule = normalize_date_rule(
        params,
        mode_key="date_range_mode",
        day_key="end_day",
        month_key="end_month",
        year_key="end_year",
        legacy_key="end_date",
        default_mode=date_range_mode,
    )
    take_profit_start_rule, take_profit_end_rule = normalize_exit_window(params, "take_profit")
    stop_loss_start_rule, stop_loss_end_rule = normalize_exit_window(params, "stop_loss")
    weighted_average_enabled = bool(params.get("weighted_average_enabled", False))
    std_dev_score_enabled = bool(params.get("std_dev_score_enabled", False))
    try:
        weighted_average_intensity = float(params.get("weighted_average_intensity", 50) or 0)
    except (TypeError, ValueError):
        raise ValueError("weighted_average_intensity debe ser un numero entre 0 y 100")

    normalized_params = {
        "use_longs": bool(params.get("use_longs", True)),
        "use_shorts": bool(params.get("use_shorts", True)),
        "enable_rsi": False,
        "rsi_length": int(params.get("rsi_length", 14)),
        "rsi_long_threshold": float(params.get("rsi_long_threshold", 55.0)),
        "rsi_short_threshold": float(params.get("rsi_short_threshold", 45.0)),
        "enable_macd": False,
        "macd_fast_length": int(params.get("macd_fast_length", 12)),
        "macd_slow_length": int(params.get("macd_slow_length", 26)),
        "macd_signal_length": int(params.get("macd_signal_length", 9)),
        "enable_atr": False,
        "atr_length": int(params.get("atr_length", 14)),
        "atr_min_ratio": float(params.get("atr_min_ratio", 0.002)),
        "enable_vwap": False,
        "enable_weekday_filter": bool(params.get("enable_weekday_filter", False)),
        "allowed_weekdays": sorted(set(allowed_weekdays)),
        "enable_date_range": bool(params.get("enable_date_range", False)),
        "date_range_mode": date_range_mode,
        "start_day": start_rule["day"],
        "start_month": start_rule["month"],
        "start_year": start_rule["year"],
        "start_date": start_rule["iso"],
        "end_day": end_rule["day"],
        "end_month": end_rule["month"],
        "end_year": end_rule["year"],
        "end_date": end_rule["iso"],
        "enable_calendar_dates": bool(params.get("enable_calendar_dates", False)),
        "allowed_calendar_dates": [str(value).strip() for value in params.get("allowed_calendar_dates", []) if str(value).strip()],
        "take_profit_type": str(params.get("take_profit_type") or "none").strip().lower(),
        "take_profit_value": float(params.get("take_profit_value", 0.0) or 0.0),
        "take_profit_reference": str(params.get("take_profit_reference") or "").strip(),
        "take_profit_window_mode": "day_month",
        "take_profit_start_day": take_profit_start_rule["day"],
        "take_profit_start_month": take_profit_start_rule["month"],
        "take_profit_end_day": take_profit_end_rule["day"],
        "take_profit_end_month": take_profit_end_rule["month"],
        "stop_loss_type": str(params.get("stop_loss_type") or "none").strip().lower(),
        "stop_loss_value": float(params.get("stop_loss_value", 0.0) or 0.0),
        "stop_loss_reference": str(params.get("stop_loss_reference") or "").strip(),
        "stop_loss_window_mode": "day_month",
        "stop_loss_start_day": stop_loss_start_rule["day"],
        "stop_loss_start_month": stop_loss_start_rule["month"],
        "stop_loss_end_day": stop_loss_end_rule["day"],
        "stop_loss_end_month": stop_loss_end_rule["month"],
        "weighted_average_enabled": weighted_average_enabled,
        "weighted_average_intensity": weighted_average_intensity,
        "std_dev_score_enabled": std_dev_score_enabled,
        "dataset_id": dataset["id"],
        "parameter_modes": parameter_modes,
        "parameter_ranges": parameter_ranges,
    }

    if any(bool(params.get(flag, False)) for flag in ("enable_rsi", "enable_macd", "enable_atr", "enable_vwap")):
        raise ValueError("SimpleSeasonal solo admite filtros seasonals. RSI, MACD, ATR y VWAP ya no estan soportados")

    available_parameter_references: set[str] = set()
    has_seasonal_entry = any(normalized_params[key] for key in ("enable_weekday_filter", "enable_date_range", "enable_calendar_dates"))

    if not has_seasonal_entry:
        raise ValueError("Debes activar al menos un filtro seasonal: dias de la semana, rango de fechas o fechas recurrentes")
    if normalized_params["use_longs"] == normalized_params["use_shorts"]:
        raise ValueError("Una seasonal debe definir una sola direccion: long o short")
    if normalized_params["take_profit_type"] not in {"none", "parameter", "bars", "price_pct", "date"}:
        raise ValueError("take_profit_type no soportado")
    if normalized_params["stop_loss_type"] not in {"none", "parameter", "bars", "price_pct", "date"}:
        raise ValueError("stop_loss_type no soportado")
    if normalized_params["enable_weekday_filter"] and not normalized_params["allowed_weekdays"]:
        raise ValueError("Selecciona al menos un dia de la semana")
    if normalized_params["enable_date_range"]:
        if not date_rule_has_value(start_rule) and not date_rule_has_value(end_rule):
            raise ValueError("Debes indicar start_date o end_date cuando activas rango de fechas")
        if date_rule_has_value(start_rule) and date_rule_has_value(end_rule):
            start_key = date_rule_sort_key(start_rule)
            end_key = date_rule_sort_key(end_rule)
            if start_key and end_key and start_key > end_key:
                raise ValueError("start_date no puede ser mayor que end_date")
    if normalized_params["enable_calendar_dates"]:
        if not normalized_params["allowed_calendar_dates"]:
            raise ValueError("Debes indicar al menos una fecha recurrente MM-DD")
        for item in normalized_params["allowed_calendar_dates"]:
            datetime.strptime(item, "%m-%d")
    if normalized_params["weighted_average_intensity"] < 0 or normalized_params["weighted_average_intensity"] > 100:
        raise ValueError("weighted_average_intensity debe estar entre 0 y 100")
    for field_name in ("take_profit_value", "stop_loss_value"):
        paired_type = "take_profit_type" if field_name == "take_profit_value" else "stop_loss_type"
        if normalized_params[paired_type] not in {"none", "parameter", "date"} and normalized_params[field_name] <= 0:
            raise ValueError(f"{field_name} debe ser mayor que cero")
        if normalized_params[paired_type] == "bars" and int(normalized_params[field_name]) != normalized_params[field_name]:
            raise ValueError(f"{field_name} debe ser entero cuando el tipo es bars")
    if normalized_params["take_profit_type"] == "date":
        if not date_rule_has_month_day(take_profit_start_rule) or not date_rule_has_month_day(take_profit_end_rule):
            raise ValueError("take_profit debe definirse como una ventana MM-DD a MM-DD cuando take_profit_type es date")
    if normalized_params["stop_loss_type"] == "date":
        if not date_rule_has_month_day(stop_loss_start_rule) or not date_rule_has_month_day(stop_loss_end_rule):
            raise ValueError("stop_loss debe definirse como una ventana MM-DD a MM-DD cuando stop_loss_type es date")
    for prefix in ("take_profit", "stop_loss"):
        rule_type = normalized_params[f"{prefix}_type"]
        reference = normalized_params[f"{prefix}_reference"]
        if rule_type == "parameter":
            if not reference:
                raise ValueError(f"{prefix}_reference es obligatorio cuando {prefix}_type es parameter")
            if reference not in available_parameter_references:
                raise ValueError(f"{prefix}_reference no es valido para los indicadores activos")
    for parameter_name, mode in normalized_params["parameter_modes"].items():
        if mode != "range":
            continue
        if parameter_name not in range_capable_parameters:
            raise ValueError(f"{parameter_name} no soporta modo range")
        range_config = normalized_params["parameter_ranges"].get(parameter_name)
        if not range_config:
            raise ValueError(f"Debes indicar un rango para {parameter_name}")

    enabled_features = [
        label
        for key, label in (("enable_weekday_filter", "Dias de la semana"), ("enable_date_range", "Rango de fechas"), ("enable_calendar_dates", "Fechas recurrentes"))
        if normalized_params[key]
    ]
    exit_features = []
    if normalized_params["take_profit_type"] != "none":
        exit_features.append(
            f"TP {normalized_params['take_profit_type']}"
            + (f":{normalized_params['take_profit_reference']}" if normalized_params['take_profit_type'] == 'parameter' else "")
            + (f":{format_date_window(take_profit_start_rule, take_profit_end_rule)}" if normalized_params['take_profit_type'] == 'date' else "")
        )
    if normalized_params["stop_loss_type"] != "none":
        exit_features.append(
            f"SL {normalized_params['stop_loss_type']}"
            + (f":{normalized_params['stop_loss_reference']}" if normalized_params['stop_loss_type'] == 'parameter' else "")
            + (f":{format_date_window(stop_loss_start_rule, stop_loss_end_rule)}" if normalized_params['stop_loss_type'] == 'date' else "")
        )
    description = str(payload.get("description") or "").strip() or f"Seasonal con entrada por {' + '.join(enabled_features)} y salida {' + '.join(exit_features) if exit_features else 'sin TP/SL'} ."
    history_limit = 80
    return {
        "name": name,
        "description": description,
        "history_limit": history_limit,
        "params": normalized_params,
        "symbol": str(dataset["symbol"]),
        "timeframe": str(dataset["timeframe"]),
        "market": str(dataset["market"]),
        "metrics": {
            "source": "custom_builder",
            "features": enabled_features,
            "exit_features": exit_features,
            "template": False,
            "binding": {
                "dataset_id": str(dataset["id"]),
                "symbol": str(dataset["symbol"]),
                "timeframe": str(dataset["timeframe"]),
                "market": str(dataset["market"]),
                "asset_class": str(dataset["asset_class"]),
            },
        },
    }


def month_label_from_timestamp(value: str) -> str | None:
    candidate = str(value).strip()[:7]
    if len(candidate) != 7:
        return None
    try:
        return normalize_month_label(candidate)
    except ValueError:
        return None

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
        payload["updated_at"] = datetime.fromtimestamp(stat.st_mtime).astimezone().isoformat()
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
        payload["updated_at"] = datetime.fromtimestamp(stat.st_mtime).astimezone().isoformat()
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
        config = build_download_config(
            symbol=candidate_symbol,
            interval=interval_label,
            output=output_path,
        )
        try:
            row_count = download_to_csv(config)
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


def run_chart_backtest(dataset_id: str, start: str, end: str) -> dict[str, object] | None:
    resolved = resolve_chart_dataset(dataset_id)
    if resolved is None:
        return None
    metadata, csv_path = resolved
    candles = load_ohlcv_csv(csv_path)
    candles = filter_candles_by_range(candles, start, end)
    params = default_backtest_params_for_symbol(metadata["symbol"])
    result = run_adaptive_backtest(candles, params)
    return {
        "dataset": metadata,
        "metrics": {
            "initial_capital": result.initial_capital,
            "final_equity": result.final_equity,
            "net_profit": result.net_profit,
            "net_profit_pct": result.net_profit_pct,
            "max_drawdown_pct": result.max_drawdown_pct,
            "total_trades": result.total_trades,
            "winning_trades": result.winning_trades,
            "losing_trades": result.losing_trades,
            "win_rate_pct": result.win_rate_pct,
            "profit_factor": result.profit_factor,
            "avg_trade_pnl": result.avg_trade_pnl,
            "return_over_drawdown": result.return_over_drawdown,
        },
        "parameters": result.parameters,
        "equity_curve": [
            {
                "timestamp": point.timestamp,
                "equity": point.equity,
            }
            for point in result.equity_curve
        ],
        "trades": [
            {
                "side": trade.side,
                "entry_timestamp": trade.entry_timestamp,
                "exit_timestamp": trade.exit_timestamp,
                "entry_price": trade.entry_price,
                "exit_price": trade.exit_price,
                "net_pnl": trade.net_pnl,
                "reason": trade.reason,
            }
            for trade in result.trades
        ],
    }


def load_env_file(env_path: Path) -> None:
    if not env_path.exists():
        return
    for raw_line in env_path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        os.environ.setdefault(key.strip(), value.strip())


def parse_env_bool(value: str | None) -> bool | None:
    if value is None:
        return None
    normalized = value.strip().lower()
    if normalized in {"1", "true", "yes", "on"}:
        return True
    if normalized in {"0", "false", "no", "off"}:
        return False
    return None


class AuthenticationError(Exception):
    pass


def get_request_user() -> dict[str, object]:
    current_user = get_user_by_id(DATABASE_URL, session.get("user_id"))
    if current_user is None:
        session.clear()
        raise AuthenticationError("Sesion no autenticada")
    return current_user


def require_admin_user(current_user: dict[str, object]) -> None:
    if str(current_user.get("role") or "") != "admin":
        raise PermissionError("Solo los administradores pueden acceder a esta funcionalidad")


def seed_alert_settings_from_env(database_url: str) -> None:
    admin_user = get_user_by_slug(database_url, "admin")
    if admin_user is None:
        return
    admin_user_id = int(admin_user["id"])
    current = get_telegram_delivery_config(database_url, user_id=admin_user_id)
    env_token = os.environ.get("TELEGRAM_BOT_TOKEN", "").strip()
    env_chat_id = os.environ.get("TELEGRAM_CHAT_ID", "").strip()
    env_chat_name = os.environ.get("TELEGRAM_CHAT_NAME", "").strip() or "Principal"
    env_enabled = parse_env_bool(os.environ.get("TELEGRAM_ENABLED"))

    next_token = env_token or current["bot_token"]
    next_enabled = bool(env_enabled) if env_enabled is not None else current["enabled"]

    if (
        next_token != current["bot_token"]
        or bool(next_enabled) != bool(current["enabled"])
    ):
        save_telegram_settings(
            database_url,
            user_id=admin_user_id,
            enabled=bool(next_enabled),
            bot_token=next_token,
        )
    if env_chat_id:
        create_telegram_chat(database_url, user_id=admin_user_id, name=env_chat_name, chat_id=env_chat_id, enabled=True)

    env_email_enabled = parse_env_bool(os.environ.get("EMAIL_ALERTS_ENABLED"))
    env_email_to = [item.strip() for item in str(os.environ.get("EMAIL_ALERTS_TO") or "").split(",") if item.strip()]
    env_subject_prefix = str(os.environ.get("EMAIL_SUBJECT_PREFIX") or "SimpleSeasonal").strip() or "SimpleSeasonal"
    current_email = get_email_settings(database_url, user_id=admin_user_id)
    next_email_enabled = bool(env_email_enabled) if env_email_enabled is not None else bool(current_email.get("enabled"))
    if next_email_enabled != bool(current_email.get("enabled")) or env_subject_prefix != str(current_email.get("subject_prefix") or ""):
        save_email_settings(database_url, user_id=admin_user_id, enabled=next_email_enabled, subject_prefix=env_subject_prefix)
    for email_address in env_email_to:
        create_email_recipient(database_url, user_id=admin_user_id, name=email_address, email=email_address, enabled=True)


def create_app() -> Flask:
    app = Flask(__name__)
    app.config["SECRET_KEY"] = os.environ.get("SIMPLESEASONAL_SECRET_KEY", "simple-seasonal-dev-secret")
    app.config["SESSION_COOKIE_HTTPONLY"] = True
    app.config["SESSION_COOKIE_SAMESITE"] = "Lax"
    CORS(app, supports_credentials=True)
    init_db(DATABASE_URL)
    seed_alert_settings_from_env(DATABASE_URL)

    runtime = SignalRuntime(DATABASE_URL)
    backtest_runner = BacktestJobRunner(DATABASE_URL)
    best_pair_runner = BestPairSearchRunner()
    should_start_runtime = os.environ.get("WERKZEUG_RUN_MAIN") == "true" or not app.debug
    if should_start_runtime:
        runtime.start()
        atexit.register(runtime.stop)
    app.config["runtime"] = runtime
    app.config["backtest_runner"] = backtest_runner
    app.config["best_pair_runner"] = best_pair_runner

    @app.errorhandler(AuthenticationError)
    def handle_authentication_error(exc: AuthenticationError) -> tuple:
        return jsonify({"error": str(exc)}), 401

    @app.get("/api/health")
    def health() -> tuple:
        return jsonify({"status": "ok"})

    @app.get("/api/auth/session")
    def auth_session() -> tuple:
        return jsonify({"current_user": get_request_user()})

    @app.post("/api/auth/login")
    def auth_login() -> tuple:
        payload = request.get_json(silent=True) or {}
        identifier = str(payload.get("identifier") or payload.get("slug") or "").strip()
        password = str(payload.get("password") or "")
        user = authenticate_user(DATABASE_URL, identifier=identifier, password=password)
        if user is None:
            return jsonify({"error": tr("invalid_credentials")}), 401
        session.clear()
        session["user_id"] = int(user["id"])
        session["user_slug"] = str(user["slug"])
        return jsonify({"current_user": user})

    @app.post("/api/auth/logout")
    def auth_logout() -> tuple:
        session.clear()
        return jsonify({"ok": True})

    @app.get("/api/users/context")
    def users_context() -> tuple:
        current_user = get_request_user()
        return jsonify({
            "current_user": current_user,
            "users": list_users(DATABASE_URL) if str(current_user.get("role") or "") == "admin" else [current_user],
        })

    @app.get("/api/billing/status")
    def billing_status() -> tuple:
        current_user = get_request_user()
        overview = get_user_billing_overview(DATABASE_URL, user_id=int(current_user["id"]))
        overview["providers"] = get_provider_catalog()
        overview["dev_mode"] = parse_env_bool(os.environ.get("BILLING_DEV_MODE")) is True
        return jsonify(overview)

    @app.post("/api/billing/checkout")
    def billing_checkout() -> tuple:
        current_user = get_request_user()
        payload = request.get_json(silent=True) or {}
        provider = str(payload.get("provider") or "").strip().lower()
        plan = get_active_billing_plan(DATABASE_URL)
        if plan is None:
            return jsonify({"error": tr("no_active_premium_plan")}), 500
        external_reference = f"draft-{current_user['id']}-{os.urandom(4).hex()}"
        try:
            provider_payload = create_provider_checkout(provider, external_reference=external_reference, plan=plan, user=current_user)
            checkout = create_billing_checkout_session(
                DATABASE_URL,
                user_id=int(current_user["id"]),
                provider=provider,
                external_reference=external_reference,
                checkout_url=str(provider_payload.get("checkout_url") or ""),
                external_customer_id=str(provider_payload.get("external_customer_id") or ""),
                external_subscription_id=str(provider_payload.get("external_subscription_id") or ""),
                metadata=dict(provider_payload.get("metadata") or {}),
            )
        except BillingProviderConfigurationError as exc:
            return jsonify({"error": str(exc)}), 400
        except BillingProviderNotReadyError as exc:
            if provider == "mercadopago":
                stub_payload = build_stub_mercadopago_payload(external_reference=external_reference, plan=plan, user=current_user)
                return jsonify({"error": str(exc), "provider_payload": stub_payload}), 501
            return jsonify({"error": str(exc)}), 501
        except BillingProviderError as exc:
            return jsonify({"error": str(exc)}), 502
        except ValueError as exc:
            return jsonify({"error": str(exc)}), 400
        return jsonify(checkout), 201

    @app.post("/api/billing/cancel")
    def billing_cancel() -> tuple:
        current_user = get_request_user()
        try:
            canceled = cancel_user_billing_subscription(DATABASE_URL, user_id=int(current_user["id"]))
        except ValueError as exc:
            return jsonify({"error": str(exc)}), 400
        return jsonify({"subscription": canceled})

    @app.post("/api/billing/dev/activate")
    def billing_dev_activate() -> tuple:
        current_user = get_request_user()
        if parse_env_bool(os.environ.get("BILLING_DEV_MODE")) is not True:
            return jsonify({"error": tr("billing_dev_disabled")}), 403
        payload = request.get_json(silent=True) or {}
        try:
            activated = activate_user_billing_subscription(
                DATABASE_URL,
                user_id=int(current_user["id"]),
                provider=str(payload.get("provider") or "").strip().lower() or None,
            )
        except ValueError as exc:
            return jsonify({"error": str(exc)}), 400
        return jsonify({"subscription": activated})

    @app.post("/api/billing/webhooks/<provider>")
    def billing_webhook(provider: str) -> tuple:
        raw_payload = request.get_json(silent=True)
        signature = str(request.headers.get("paypal-transmission-sig") or request.headers.get("x-signature") or "")
        event_type = str((raw_payload or {}).get("event_type") or (raw_payload or {}).get("type") or "unknown")
        external_event_id = str((raw_payload or {}).get("id") or request.headers.get("x-request-id") or "")
        try:
            event_row = record_billing_webhook_event(
                DATABASE_URL,
                provider=provider,
                event_type=event_type,
                external_event_id=external_event_id,
                signature=signature,
                payload=raw_payload if isinstance(raw_payload, (dict, list)) else {"raw": raw_payload},
                status="ignored",
                error_text="Webhook registrado. Falta procesador de eventos para este proveedor.",
            )
        except ValueError as exc:
            return jsonify({"error": str(exc)}), 400
        return jsonify({"ok": True, "event": event_row}), 202

    @app.post("/api/users")
    def create_user_endpoint() -> tuple:
        try:
            current_user = get_request_user()
            require_admin_user(current_user)
        except ValueError as exc:
            return jsonify({"error": str(exc)}), 404
        except PermissionError as exc:
            return jsonify({"error": str(exc)}), 403
        payload = request.get_json(silent=True) or {}
        try:
            created = create_user(
                DATABASE_URL,
                slug=str(payload.get("slug") or payload.get("name") or ""),
                name=str(payload.get("name") or ""),
                password=str(payload.get("password") or ""),
                role=str(payload.get("role") or "user"),
                email=str(payload.get("email") or ""),
                account_tier=str(payload.get("account_tier") or "normal"),
            )
        except ValueError as exc:
            return jsonify({"error": str(exc)}), 400
        return jsonify(created), 201

    @app.put("/api/users/<int:user_id>")
    def update_user_endpoint(user_id: int) -> tuple:
        try:
            current_user = get_request_user()
            require_admin_user(current_user)
        except ValueError as exc:
            return jsonify({"error": str(exc)}), 404
        except PermissionError as exc:
            return jsonify({"error": str(exc)}), 403
        payload = request.get_json(silent=True) or {}
        try:
            updated = update_user(
                DATABASE_URL,
                user_id=user_id,
                slug=str(payload.get("slug") or payload.get("name") or ""),
                name=str(payload.get("name") or ""),
                password=str(payload.get("password") or ""),
                role=str(payload.get("role") or "user"),
                email=str(payload.get("email") or ""),
                account_tier=str(payload.get("account_tier") or "normal"),
            )
        except ValueError as exc:
            status = 404 if str(exc) == "Usuario no encontrado" else 400
            return jsonify({"error": str(exc)}), status
        return jsonify(updated)

    @app.get("/api/algorithms")
    def algorithms() -> tuple:
        try:
            current_user = get_request_user()
        except ValueError as exc:
            return jsonify({"error": str(exc)}), 404
        return jsonify(list_algorithms(DATABASE_URL, user_id=int(current_user["id"])))

    @app.get("/api/compound-strategies")
    def compound_strategies() -> tuple:
        try:
            current_user = get_request_user()
        except ValueError as exc:
            return jsonify({"error": str(exc)}), 404
        return jsonify(list_compound_strategies(DATABASE_URL, owner_user_id=int(current_user["id"])))

    @app.post("/api/compound-strategies")
    def create_compound_strategy_endpoint() -> tuple:
        try:
            current_user = get_request_user()
        except ValueError as exc:
            return jsonify({"error": str(exc)}), 404
        payload = request.get_json(silent=True) or {}
        try:
            strategy = create_compound_strategy(
                DATABASE_URL,
                owner_user_id=int(current_user["id"]),
                name=str(payload.get("name") or ""),
                description=str(payload.get("description") or ""),
                algorithm_slugs=list(payload.get("algorithm_slugs") or []),
                overlap_rules=dict(payload.get("overlap_rules") or {}),
            )
        except ValueError as exc:
            return jsonify({"error": str(exc)}), 400
        return jsonify(strategy), 201

    @app.put("/api/compound-strategies/<slug>")
    def update_compound_strategy_endpoint(slug: str) -> tuple:
        try:
            current_user = get_request_user()
        except ValueError as exc:
            return jsonify({"error": str(exc)}), 404
        payload = request.get_json(silent=True) or {}
        try:
            strategy = update_compound_strategy(
                DATABASE_URL,
                owner_user_id=int(current_user["id"]),
                slug=slug,
                name=str(payload.get("name") or ""),
                description=str(payload.get("description") or ""),
                algorithm_slugs=list(payload.get("algorithm_slugs") or []),
                overlap_rules=dict(payload.get("overlap_rules") or {}),
            )
        except ValueError as exc:
            return jsonify({"error": str(exc)}), 400
        if strategy is None:
            return jsonify({"error": tr("compound_strategy_not_found")}), 404
        return jsonify(strategy)

    @app.patch("/api/algorithms/<slug>")
    def update_algorithm(slug: str) -> tuple:
        try:
            current_user = get_request_user()
        except ValueError as exc:
            return jsonify({"error": str(exc)}), 404
        payload = request.get_json(silent=True) or {}
        if "enabled" not in payload and "compound_enabled" not in payload:
            return jsonify({"error": tr("algorithm_toggle_required")}), 400
        try:
            algorithm = None
            if "compound_enabled" in payload:
                algorithm = set_algorithm_compound_enabled(DATABASE_URL, slug, bool(payload["compound_enabled"]), actor_user_id=int(current_user["id"]), actor_role=str(current_user["role"]))
            if "enabled" in payload:
                algorithm = set_algorithm_enabled(DATABASE_URL, slug, bool(payload["enabled"]), actor_user_id=int(current_user["id"]), actor_role=str(current_user["role"]))
        except ValueError as exc:
            return jsonify({"error": str(exc)}), 400
        if algorithm is None:
            return jsonify({"error": tr("algorithm_not_found")}), 404
        return jsonify(algorithm)

    @app.post("/api/algorithms/<slug>/optimization-capture")
    def capture_algorithm_optimization(slug: str) -> tuple:
        try:
            current_user = get_request_user()
        except ValueError as exc:
            return jsonify({"error": str(exc)}), 404
        payload = request.get_json(silent=True) or {}
        best_parameters = payload.get("best_parameters") or {}
        optimization_summary = payload.get("optimization_summary") or {}
        if not isinstance(best_parameters, dict) or not best_parameters:
            return jsonify({"error": "best_parameters es obligatorio"}), 400
        if not isinstance(optimization_summary, dict):
            return jsonify({"error": "optimization_summary debe ser un objeto"}), 400
        try:
            algorithm = capture_custom_algorithm_optimization(
                DATABASE_URL,
                actor_user_id=int(current_user["id"]),
                slug=slug,
                best_parameters=best_parameters,
                optimization_summary=optimization_summary,
            )
        except ValueError as exc:
            return jsonify({"error": str(exc)}), 400
        if algorithm is None:
            return jsonify({"error": "Algorithm not found"}), 404
        return jsonify(algorithm)

    @app.post("/api/algorithms/custom")
    def create_custom_algorithm_endpoint() -> tuple:
        try:
            current_user = get_request_user()
        except ValueError as exc:
            return jsonify({"error": str(exc)}), 404
        payload = request.get_json(silent=True) or {}
        try:
            normalized = normalize_custom_algorithm_payload(payload)
            algorithm = create_custom_algorithm(
                DATABASE_URL,
                owner_user_id=int(current_user["id"]),
                name=str(normalized["name"]),
                description=str(normalized["description"]),
                symbol=str(normalized["symbol"]),
                timeframe=str(normalized["timeframe"]),
                market=str(normalized["market"]),
                engine_name="seasonal_strategy",
                history_limit=int(normalized["history_limit"]),
                params=dict(normalized["params"]),
                metrics=dict(normalized["metrics"]),
            )
        except ValueError as exc:
            return jsonify({"error": str(exc)}), 400
        return jsonify(algorithm), 201

    @app.put("/api/algorithms/custom/<slug>")
    def update_custom_algorithm_endpoint(slug: str) -> tuple:
        try:
            current_user = get_request_user()
        except ValueError as exc:
            return jsonify({"error": str(exc)}), 404
        payload = request.get_json(silent=True) or {}
        try:
            normalized = normalize_custom_algorithm_payload(payload)
            algorithm = update_custom_algorithm(
                DATABASE_URL,
                actor_user_id=int(current_user["id"]),
                slug=slug,
                name=str(normalized["name"]),
                description=str(normalized["description"]),
                symbol=str(normalized["symbol"]),
                timeframe=str(normalized["timeframe"]),
                market=str(normalized["market"]),
                history_limit=int(normalized["history_limit"]),
                params=dict(normalized["params"]),
                metrics=dict(normalized["metrics"]),
            )
        except ValueError as exc:
            return jsonify({"error": str(exc)}), 400
        if algorithm is None:
            return jsonify({"error": "Algorithm not found"}), 404
        return jsonify(algorithm)

    @app.delete("/api/algorithms/custom/<slug>")
    def delete_custom_algorithm_endpoint(slug: str) -> tuple:
        try:
            current_user = get_request_user()
        except ValueError as exc:
            return jsonify({"error": str(exc)}), 404
        try:
            deleted = delete_custom_algorithm(DATABASE_URL, slug, actor_user_id=int(current_user["id"]))
        except ValueError as exc:
            return jsonify({"error": str(exc)}), 400
        if not deleted:
            return jsonify({"error": "Algorithm not found"}), 404
        return jsonify({"status": "deleted", "slug": slug})

    @app.post("/api/runtime/run-once")
    def run_once() -> tuple:
        try:
            require_admin_user(get_request_user())
        except ValueError as exc:
            return jsonify({"error": str(exc)}), 404
        except PermissionError as exc:
            return jsonify({"error": str(exc)}), 403
        runtime.run_once()
        return jsonify({"status": "executed"})

    @app.get("/api/settings/telegram")
    def telegram_settings() -> tuple:
        try:
            current_user = get_request_user()
        except ValueError as exc:
            return jsonify({"error": str(exc)}), 404
        return jsonify(get_telegram_settings(DATABASE_URL, user_id=int(current_user["id"])))

    @app.put("/api/settings/telegram")
    def update_telegram_settings() -> tuple:
        try:
            current_user = get_request_user()
        except ValueError as exc:
            return jsonify({"error": str(exc)}), 404
        payload = request.get_json(silent=True) or {}
        settings = save_telegram_settings(
            DATABASE_URL,
            user_id=int(current_user["id"]),
            enabled=bool(payload.get("enabled", False)),
            bot_token=(str(payload.get("bot_token")).strip() if "bot_token" in payload else None),
        )
        return jsonify(settings)

    @app.post("/api/settings/telegram/chats")
    def add_telegram_chat() -> tuple:
        try:
            current_user = get_request_user()
        except ValueError as exc:
            return jsonify({"error": str(exc)}), 404
        payload = request.get_json(silent=True) or {}
        name = str(payload.get("name", "")).strip()
        chat_id = str(payload.get("chat_id", "")).strip()
        enabled = bool(payload.get("enabled", True))
        if not name or not chat_id:
            return jsonify({"error": "Name y chat_id son obligatorios"}), 400
        try:
            chat = create_telegram_chat(DATABASE_URL, user_id=int(current_user["id"]), name=name, chat_id=chat_id, enabled=enabled)
        except Exception as exc:
            return jsonify({"error": str(exc)}), 400
        return jsonify(chat), 201

    @app.patch("/api/settings/telegram/chats/<int:chat_row_id>")
    def patch_telegram_chat(chat_row_id: int) -> tuple:
        try:
            current_user = get_request_user()
        except ValueError as exc:
            return jsonify({"error": str(exc)}), 404
        payload = request.get_json(silent=True) or {}
        chat = update_telegram_chat(
            DATABASE_URL,
            chat_row_id,
            user_id=int(current_user["id"]),
            name=(str(payload.get("name")).strip() if "name" in payload else None),
            enabled=(bool(payload["enabled"]) if "enabled" in payload else None),
        )
        if chat is None:
            return jsonify({"error": "Chat not found"}), 404
        return jsonify(chat)

    @app.delete("/api/settings/telegram/chats/<int:chat_row_id>")
    def remove_telegram_chat(chat_row_id: int) -> tuple:
        try:
            current_user = get_request_user()
        except ValueError as exc:
            return jsonify({"error": str(exc)}), 404
        deleted = delete_telegram_chat(DATABASE_URL, chat_row_id, user_id=int(current_user["id"]))
        if not deleted:
            return jsonify({"error": "Chat not found"}), 404
        return jsonify({"status": "deleted"})

    @app.post("/api/settings/telegram/ping")
    def ping_telegram() -> tuple:
        try:
            current_user = get_request_user()
        except ValueError as exc:
            return jsonify({"error": str(exc)}), 404
        current = get_telegram_delivery_config(DATABASE_URL, user_id=int(current_user["id"]))
        bot_token = str(current.get("bot_token") or "").strip()
        enabled_chats = [chat for chat in current.get("chats", []) if chat.get("enabled")]
        if not bot_token:
            return jsonify({"error": "No hay bot token configurado"}), 400
        if not enabled_chats:
            return jsonify({"error": "No hay chats habilitados para el ping"}), 400
        try:
            for chat in enabled_chats:
                notifier = TelegramNotifier(enabled=True, bot_token=bot_token, chat_id=str(chat["chat_id"]))
                notifier.send(f"SimpleSeasonal ping OK para {chat['name']}. Telegram esta configurado correctamente.")
        except Exception as exc:
            return jsonify({"error": str(exc)}), 502
        return jsonify({"status": "sent", "sent_to": [chat["name"] for chat in enabled_chats]})

    @app.get("/api/settings/email")
    def email_settings() -> tuple:
        try:
            current_user = get_request_user()
        except ValueError as exc:
            return jsonify({"error": str(exc)}), 404
        return jsonify(get_email_settings(DATABASE_URL, user_id=int(current_user["id"])))

    @app.put("/api/settings/email")
    def update_email_settings_endpoint() -> tuple:
        try:
            current_user = get_request_user()
        except ValueError as exc:
            return jsonify({"error": str(exc)}), 404
        payload = request.get_json(silent=True) or {}
        settings = save_email_settings(
            DATABASE_URL,
            user_id=int(current_user["id"]),
            enabled=bool(payload.get("enabled", False)),
            subject_prefix=(str(payload.get("subject_prefix")).strip() if "subject_prefix" in payload else None),
        )
        return jsonify(settings)

    @app.post("/api/settings/email/recipients")
    def add_email_recipient() -> tuple:
        try:
            current_user = get_request_user()
        except ValueError as exc:
            return jsonify({"error": str(exc)}), 404
        payload = request.get_json(silent=True) or {}
        try:
            recipient = create_email_recipient(
                DATABASE_URL,
                user_id=int(current_user["id"]),
                name=str(payload.get("name") or "").strip(),
                email=str(payload.get("email") or "").strip(),
                enabled=bool(payload.get("enabled", True)),
            )
        except ValueError as exc:
            return jsonify({"error": str(exc)}), 400
        return jsonify(recipient), 201

    @app.patch("/api/settings/email/recipients/<int:recipient_row_id>")
    def patch_email_recipient(recipient_row_id: int) -> tuple:
        try:
            current_user = get_request_user()
        except ValueError as exc:
            return jsonify({"error": str(exc)}), 404
        payload = request.get_json(silent=True) or {}
        recipient = update_email_recipient(
            DATABASE_URL,
            recipient_row_id,
            user_id=int(current_user["id"]),
            name=(str(payload.get("name")).strip() if "name" in payload else None),
            enabled=(bool(payload["enabled"]) if "enabled" in payload else None),
        )
        if recipient is None:
            return jsonify({"error": "Recipient not found"}), 404
        return jsonify(recipient)

    @app.delete("/api/settings/email/recipients/<int:recipient_row_id>")
    def remove_email_recipient(recipient_row_id: int) -> tuple:
        try:
            current_user = get_request_user()
        except ValueError as exc:
            return jsonify({"error": str(exc)}), 404
        deleted = delete_email_recipient(DATABASE_URL, recipient_row_id, user_id=int(current_user["id"]))
        if not deleted:
            return jsonify({"error": "Recipient not found"}), 404
        return jsonify({"status": "deleted"})

    @app.post("/api/settings/email/ping")
    def ping_email() -> tuple:
        try:
            current_user = get_request_user()
        except ValueError as exc:
            return jsonify({"error": str(exc)}), 404
        current = get_email_settings(DATABASE_URL, user_id=int(current_user["id"]))
        recipients = [str(item.get("email") or "").strip() for item in current.get("recipients", []) if item.get("enabled")]
        if not recipients:
            return jsonify({"error": "No hay destinatarios de email habilitados"}), 400
        subject_prefix = str(current.get("subject_prefix") or "SimpleSeasonal").strip() or "SimpleSeasonal"
        try:
            notifier = EmailNotifier(
                enabled=True,
                use_tls=parse_env_bool(os.environ.get("SMTP_USE_TLS")) is not False,
                use_ssl=bool(parse_env_bool(os.environ.get("SMTP_USE_SSL"))),
            )
            notifier.send(
                f"{subject_prefix} | Ping OK",
                "SimpleSeasonal ping OK. La configuracion de email esta operativa.",
                recipients,
            )
        except Exception as exc:
            return jsonify({"error": str(exc)}), 502
        return jsonify({"status": "sent", "sent_to": recipients})

    @app.get("/api/signals")
    def signals() -> tuple:
        try:
            current_user = get_request_user()
        except ValueError as exc:
            return jsonify({"error": str(exc)}), 404
        limit = int(request.args.get("limit", 100))
        return jsonify(list_signals(DATABASE_URL, limit=limit, owner_user_id=int(current_user["id"])))

    @app.get("/api/charts/catalog")
    def chart_catalog() -> tuple:
        return jsonify(list_chart_datasets())

    @app.get("/api/backtests/catalog")
    def backtest_catalog() -> tuple:
        try:
            current_user = get_request_user()
        except ValueError as exc:
            return jsonify({"error": str(exc)}), 404
        return jsonify(
            {
                "algorithms": list_backtest_algorithms(DATABASE_URL, user_id=int(current_user["id"])),
                "datasets": list_chart_datasets(),
                "tags": read_batch_tag_registry(),
                "max_combinations": MAX_BACKTEST_COMBINATIONS,
            }
        )

    @app.get("/api/batches/yahoo/catalog")
    def yahoo_batch_catalog() -> tuple:
        try:
            require_admin_user(get_request_user())
        except ValueError as exc:
            return jsonify({"error": str(exc)}), 404
        except PermissionError as exc:
            return jsonify({"error": str(exc)}), 403
        return jsonify(
            {
                "symbols": batch_service.collect_yahoo_symbol_suggestions(),
                "intervals": batch_service.YAHOO_INTERVAL_CHOICES,
                "intraday_limit_days": batch_service.MAX_INTRADAY_LOOKBACK.days,
                "recommended_intraday_days": batch_service.DEFAULT_INTRADAY_LOOKBACK_DAYS,
                "warning": "Yahoo Finance intradia no permite superar aproximadamente 60 dias. Para 30m y 1h la descarga automatica usa una ventana segura de 58 dias.",
            }
        )

    @app.get("/api/batches")
    def batches_index() -> tuple:
        try:
            require_admin_user(get_request_user())
        except ValueError as exc:
            return jsonify({"error": str(exc)}), 404
        except PermissionError as exc:
            return jsonify({"error": str(exc)}), 403
        source = str(request.args.get("source", "")).strip()
        market = str(request.args.get("market", "")).strip()
        interval = str(request.args.get("interval", "")).strip()
        tag = str(request.args.get("tag", "")).strip()
        try:
            page = int(request.args.get("page", 1))
        except (TypeError, ValueError):
            page = 1
        try:
            page_size = int(request.args.get("page_size", 15))
        except (TypeError, ValueError):
            page_size = 15

        all_rows = batch_service.list_local_batches()
        filtered_rows = filter_local_batches(all_rows, source=source, market=market, interval=interval, tag=tag)
        paged_rows, resolved_page, resolved_page_size, total_pages = paginate_batch_rows(filtered_rows, page, page_size)

        return jsonify(
            {
                "items": paged_rows,
            "tags": batch_service.read_batch_tag_registry(),
                "filter_options": build_batch_filter_options(all_rows),
            "automation": batch_service.get_automation_overview(),
                "page": resolved_page,
                "page_size": resolved_page_size,
                "total_items": len(filtered_rows),
                "total_pages": total_pages,
            }
        )

    @app.post("/api/batches/tags")
    def create_batches_tag() -> tuple:
        try:
            require_admin_user(get_request_user())
        except ValueError as exc:
            return jsonify({"error": str(exc)}), 404
        except PermissionError as exc:
            return jsonify({"error": str(exc)}), 403
        payload = request.get_json(silent=True) or {}
        name = str(payload.get("name", "")).strip()
        try:
            tags = batch_service.create_batch_tag(name)
        except ValueError as exc:
            return jsonify({"error": str(exc)}), 400
        return jsonify({"tags": tags}), 201

    @app.patch("/api/batches/metadata")
    def patch_batch_metadata() -> tuple:
        try:
            require_admin_user(get_request_user())
        except ValueError as exc:
            return jsonify({"error": str(exc)}), 404
        except PermissionError as exc:
            return jsonify({"error": str(exc)}), 403
        payload = request.get_json(silent=True) or {}
        path = str(payload.get("path", "")).strip()
        tags = payload.get("tags", [])
        try:
            item = batch_service.update_batch_metadata(path, tags=tags if isinstance(tags, list) else [])
        except ValueError as exc:
            return jsonify({"error": str(exc)}), 400
        return jsonify(item)

    @app.get("/api/batches/automation/status")
    def batches_automation_status() -> tuple:
        try:
            require_admin_user(get_request_user())
        except ValueError as exc:
            return jsonify({"error": str(exc)}), 404
        except PermissionError as exc:
            return jsonify({"error": str(exc)}), 403
        return jsonify(batch_service.get_automation_overview())

    @app.patch("/api/batches/automation/config")
    def patch_batch_automation_config() -> tuple:
        try:
            require_admin_user(get_request_user())
        except ValueError as exc:
            return jsonify({"error": str(exc)}), 404
        except PermissionError as exc:
            return jsonify({"error": str(exc)}), 403
        payload = request.get_json(silent=True) or {}
        path = str(payload.get("path", "")).strip()
        enabled = bool(payload.get("enabled", False))
        start_month = str(payload.get("start_month", "")).strip()
        try:
            item = batch_service.update_batch_automation(path, enabled=enabled, start_month=start_month)
        except ValueError as exc:
            return jsonify({"error": str(exc)}), 400
        return jsonify(item)

    @app.post("/api/batches/automation/run")
    def run_batches_automation() -> tuple:
        try:
            require_admin_user(get_request_user())
        except ValueError as exc:
            return jsonify({"error": str(exc)}), 404
        except PermissionError as exc:
            return jsonify({"error": str(exc)}), 403
        try:
            summary = batch_service.run_daily_batch_automation()
        except RuntimeError as exc:
            return jsonify({"error": str(exc)}), 409
        except Exception as exc:
            LOGGER.exception("Batch automation failed")
            return jsonify({"error": str(exc)}), 502
        return jsonify(summary), 201

    @app.get("/api/batches/yahoo/status")
    def yahoo_batch_status() -> tuple:
        try:
            require_admin_user(get_request_user())
        except ValueError as exc:
            return jsonify({"error": str(exc)}), 404
        except PermissionError as exc:
            return jsonify({"error": str(exc)}), 403
        symbol = str(request.args.get("symbol", "")).strip()
        interval = str(request.args.get("interval", "1d")).strip()
        try:
            payload = batch_service.build_yahoo_batch_status(symbol, interval)
        except ValueError as exc:
            return jsonify({"error": str(exc)}), 400
        return jsonify(payload)

    @app.post("/api/batches/yahoo/download")
    def yahoo_batch_download() -> tuple:
        try:
            require_admin_user(get_request_user())
        except ValueError as exc:
            return jsonify({"error": str(exc)}), 404
        except PermissionError as exc:
            return jsonify({"error": str(exc)}), 403
        payload = request.get_json(silent=True) or {}
        symbol = str(payload.get("symbol", "")).strip()
        interval = str(payload.get("interval", "1d")).strip()
        try:
            result = batch_service.download_yahoo_batch(symbol, interval)
        except ValueError as exc:
            return jsonify({"error": str(exc)}), 400
        except Exception as exc:
            LOGGER.exception("Yahoo download failed for %s %s", symbol, interval)
            return jsonify({"error": str(exc)}), 502
        return jsonify(result), 201

    @app.get("/api/batches/binance/catalog")
    def binance_batch_catalog() -> tuple:
        try:
            require_admin_user(get_request_user())
        except ValueError as exc:
            return jsonify({"error": str(exc)}), 404
        except PermissionError as exc:
            return jsonify({"error": str(exc)}), 403
        end_month = batch_service.current_month_label()
        start_month = batch_service.subtract_months(end_month, 11)
        return jsonify(
            {
                "symbols": batch_service.collect_binance_symbol_suggestions(),
                "intervals": batch_service.BINANCE_INTERVAL_CHOICES,
                "markets": batch_service.BINANCE_MARKET_CHOICES,
                "default_start_month": start_month,
                "default_end_month": end_month,
                "warning": "Binance descarga archivos mensuales por mercado e intervalo. Si eliges muchos meses, la descarga tardara mas y el CSV crecera bastante.",
            }
        )

    @app.get("/api/batches/binance/status")
    def binance_batch_status() -> tuple:
        try:
            require_admin_user(get_request_user())
        except ValueError as exc:
            return jsonify({"error": str(exc)}), 404
        except PermissionError as exc:
            return jsonify({"error": str(exc)}), 403
        symbol = str(request.args.get("symbol", "")).strip()
        interval = str(request.args.get("interval", "1d")).strip()
        market = str(request.args.get("market", "spot")).strip()
        start_month = str(request.args.get("start_month", "")).strip()
        end_month = str(request.args.get("end_month", "")).strip()
        try:
            payload = batch_service.build_binance_batch_status(symbol, interval, market, start_month, end_month)
        except ValueError as exc:
            return jsonify({"error": str(exc)}), 400
        return jsonify(payload)

    @app.post("/api/batches/binance/download")
    def binance_batch_download() -> tuple:
        try:
            require_admin_user(get_request_user())
        except ValueError as exc:
            return jsonify({"error": str(exc)}), 404
        except PermissionError as exc:
            return jsonify({"error": str(exc)}), 403
        payload = request.get_json(silent=True) or {}
        symbol = str(payload.get("symbol", "")).strip()
        interval = str(payload.get("interval", "1d")).strip()
        market = str(payload.get("market", "spot")).strip()
        start_month = str(payload.get("start_month", "")).strip()
        end_month = str(payload.get("end_month", "")).strip()
        try:
            result = batch_service.download_binance_batch(symbol, interval, market, start_month, end_month)
        except ValueError as exc:
            return jsonify({"error": str(exc)}), 400
        except Exception as exc:
            LOGGER.exception("Binance download failed for %s %s %s", symbol, interval, market)
            return jsonify({"error": str(exc)}), 502
        return jsonify(result), 201

    @app.get("/api/backtests/jobs")
    def backtest_jobs() -> tuple:
        try:
            current_user = get_request_user()
        except ValueError as exc:
            return jsonify({"error": str(exc)}), 404
        raw_limit = str(request.args.get("limit") or "").strip()
        raw_detail = str(request.args.get("detail") or request.args.get("include_result") or "").strip().lower()
        limit = 200
        if raw_limit:
            try:
                limit = max(1, min(1000, int(raw_limit)))
            except ValueError:
                return jsonify({"error": "limit invalido"}), 400
        include_full_result = raw_detail in {"1", "true", "full", "detail"}
        include_legacy_shared = str(current_user.get("role") or "") == "admin"
        return jsonify(
            list_backtest_jobs(
                DATABASE_URL,
                limit=limit,
                owner_user_id=int(current_user["id"]),
                include_full_result=include_full_result,
                include_legacy_shared=include_legacy_shared,
            )
        )

    @app.get("/api/backtests/jobs/<job_id>")
    def backtest_job_detail(job_id: str) -> tuple:
        try:
            current_user = get_request_user()
        except ValueError as exc:
            return jsonify({"error": str(exc)}), 404
        job = get_backtest_job(
            DATABASE_URL,
            job_id,
            owner_user_id=int(current_user["id"]),
            include_legacy_shared=str(current_user.get("role") or "") == "admin",
        )
        if job is None:
            return jsonify({"error": "Job no encontrado"}), 404
        return jsonify(job)

    @app.delete("/api/backtests/jobs/<job_id>")
    def delete_backtest_job_endpoint(job_id: str) -> tuple:
        try:
            current_user = get_request_user()
        except ValueError as exc:
            return jsonify({"error": str(exc)}), 404
        try:
            deleted = delete_backtest_job(
                DATABASE_URL,
                job_id,
                owner_user_id=int(current_user["id"]),
                include_legacy_shared=str(current_user.get("role") or "") == "admin",
            )
        except ValueError as exc:
            return jsonify({"error": str(exc)}), 400
        if not deleted:
            return jsonify({"error": "Job no encontrado"}), 404
        return jsonify({"status": "deleted", "job_id": job_id})

    @app.post("/api/backtests/jobs")
    def create_backtest_job_endpoint() -> tuple:
        try:
            current_user = get_request_user()
        except ValueError as exc:
            return jsonify({"error": str(exc)}), 404
        payload = request.get_json(silent=True) or {}
        algorithm_id = str(payload.get("algorithm_id", "")).strip()
        dataset_id = str(payload.get("dataset_id", "")).strip()
        if not algorithm_id:
            return jsonify({"error": "algorithm_id es obligatorio"}), 400
        if not dataset_id:
            return jsonify({"error": "dataset_id es obligatorio"}), 400
        resolved = resolve_chart_dataset(dataset_id)
        if resolved is None:
            return jsonify({"error": "Dataset no encontrado"}), 404
        dataset, csv_path = resolved
        linked_algorithm = next((item for item in list_algorithms(DATABASE_URL, user_id=int(current_user["id"])) if str(item.get("slug") or "") == algorithm_id), None)
        if linked_algorithm is not None and str(linked_algorithm.get("source_type") or "") == "custom_builder":
            linked_symbol = str(linked_algorithm.get("symbol") or "").strip().upper()
            linked_timeframe = str(linked_algorithm.get("timeframe") or "").strip().lower()
            linked_market = str(linked_algorithm.get("market") or "").strip().lower()
            if not linked_symbol or not linked_timeframe:
                params = dict(linked_algorithm.get("params") or {})
                metrics = dict(linked_algorithm.get("metrics") or {})
                params["dataset_id"] = str(dataset["id"])
                metrics["template"] = False
                metrics["binding"] = {
                    "dataset_id": str(dataset["id"]),
                    "symbol": str(dataset["symbol"]),
                    "timeframe": str(dataset["timeframe"]),
                    "market": str(dataset["market"]),
                    "asset_class": str(dataset["asset_class"]),
                }
                rebound = update_custom_algorithm(
                    DATABASE_URL,
                    actor_user_id=int(current_user["id"]),
                    slug=str(linked_algorithm["slug"]),
                    name=str(linked_algorithm["name"]),
                    description=str(linked_algorithm.get("description") or ""),
                    symbol=str(dataset["symbol"]),
                    timeframe=str(dataset["timeframe"]),
                    market=str(dataset["market"]),
                    history_limit=int(linked_algorithm.get("history_limit") or 80),
                    params=params,
                    metrics=metrics,
                )
                if rebound is not None:
                    linked_algorithm = rebound
                    linked_symbol = str(linked_algorithm.get("symbol") or "").strip().upper()
                    linked_timeframe = str(linked_algorithm.get("timeframe") or "").strip().lower()
                    linked_market = str(linked_algorithm.get("market") or "").strip().lower()
            if linked_symbol and linked_symbol != str(dataset.get("symbol") or "").strip().upper():
                return jsonify({"error": "La seasonal esta ligada a otro activo"}), 400
            if linked_timeframe and linked_timeframe != str(dataset.get("timeframe") or "").strip().lower():
                return jsonify({"error": "La seasonal esta ligada a otro timeframe"}), 400
            if linked_market and linked_market != str(dataset.get("market") or "").strip().lower():
                return jsonify({"error": "La seasonal esta ligada a otro mercado"}), 400
        try:
            job = backtest_runner.create_job(
                {
                    "algorithm_id": algorithm_id,
                    "dataset": dataset,
                    "csv_path": str(csv_path),
                    "parameters": payload.get("parameters") or {},
                    "train_test": payload.get("train_test") or {},
                },
                owner_user_id=int(current_user["id"]),
            )
        except ValueError as exc:
            return jsonify({"error": str(exc)}), 400
        return jsonify(job), 201

    @app.post("/api/backtests/jobs/<job_id>/promote")
    def promote_backtest_job(job_id: str) -> tuple:
        try:
            current_user = get_request_user()
        except ValueError as exc:
            return jsonify({"error": str(exc)}), 404
        payload = request.get_json(silent=True) or {}
        try:
            algorithm = backtest_runner.promote_job(job_id, owner_user_id=int(current_user["id"]), custom_name=str(payload.get("name", "")))
        except ValueError as exc:
            message = str(exc)
            status_code = 404 if "no encontrado" in message.lower() else 400
            return jsonify({"error": message}), status_code
        return jsonify(algorithm), 201

    @app.post("/api/backtests/best-pair")
    def resolve_best_pair_endpoint() -> tuple:
        payload = request.get_json(silent=True) or {}
        dataset_id = str(payload.get("dataset_id", "")).strip()
        if not dataset_id:
            return jsonify({"error": "dataset_id es obligatorio"}), 400
        resolved = resolve_chart_dataset(dataset_id)
        if resolved is None:
            return jsonify({"error": "Dataset no encontrado"}), 404

        _dataset, csv_path = resolved
        base_params = payload.get("base_params") or {}
        if not isinstance(base_params, dict):
            return jsonify({"error": "base_params debe ser un objeto"}), 400
        entry_quarter = payload.get("entry_quarter")
        if entry_quarter not in (None, ""):
            try:
                entry_quarter = int(entry_quarter)
            except (TypeError, ValueError):
                return jsonify({"error": "entry_quarter debe ser un entero entre 1 y 4"}), 400
            if entry_quarter < 1 or entry_quarter > 4:
                return jsonify({"error": "entry_quarter debe estar entre 1 y 4"}), 400
        else:
            entry_quarter = None

        range_start = str(payload.get("range_start", "")).strip()
        range_end = str(payload.get("range_end", "")).strip()
        try:
            candles = filter_candles_by_range(exclude_test_only_year_candles(load_ohlcv_csv(csv_path)), range_start, range_end)
            task = best_pair_runner.start_search(candles, base_params, entry_quarter=entry_quarter)
        except ValueError as exc:
            return jsonify({"error": str(exc)}), 400
        return jsonify(task), 202

    @app.get("/api/backtests/best-pair/<task_id>")
    def best_pair_task_status(task_id: str) -> tuple:
        task = best_pair_runner.get_task(task_id)
        if task is None:
            return jsonify({"error": "Busqueda de mejor par no encontrada"}), 404
        return jsonify(task)

    @app.get("/api/charts/ohlcv")
    def chart_ohlcv() -> tuple:
        dataset_id = str(request.args.get("dataset_id", "")).strip()
        if not dataset_id:
            return jsonify({"error": "dataset_id es obligatorio"}), 400
        payload = load_chart_dataset(dataset_id)
        if payload is None:
            return jsonify({"error": "Dataset no encontrado"}), 404
        return jsonify(payload)

    @app.get("/api/charts/backtest")
    def chart_backtest() -> tuple:
        dataset_id = str(request.args.get("dataset_id", "")).strip()
        if not dataset_id:
            return jsonify({"error": "dataset_id es obligatorio"}), 400
        range_start = str(request.args.get("range_start", "")).strip()
        range_end = str(request.args.get("range_end", "")).strip()
        try:
            payload = run_chart_backtest(dataset_id, range_start, range_end)
        except ValueError as exc:
            return jsonify({"error": str(exc)}), 400
        if payload is None:
            return jsonify({"error": "Dataset no encontrado"}), 404
        return jsonify(payload)

    return app


load_env_file(PROJECT_ROOT / ".env")
app = create_app()
