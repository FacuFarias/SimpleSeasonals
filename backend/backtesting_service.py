from __future__ import annotations

import math
import threading
import uuid
from dataclasses import fields
from datetime import UTC, date, datetime
from itertools import product
from pathlib import Path
from typing import Any, Callable

from backend.algorithms.engine import (
    _custom_entry_filters_allow_trading,
    _extract_custom_exit_window,
    _matches_exit_date_window,
    _parse_month_day_value,
    _scheduled_calendar_date,
    build_strategy_engine,
)
from backend.algorithms.backtesting import (
    Algoritm1Params,
    BBRsiAtrVolatilityAdaptiveParams,
    Candle,
    FirstCandleAtrIntradayParams,
    FirstCandleEmaIntradayParams,
    FirstCandleColorIntradayParams,
    FirstCandleVwapIntradayParams,
    SupportResistanceRsiMacdParams,
    load_ohlcv_csv,
    run_adaptive_backtest,
    run_first_candle_atr_intraday_backtest,
    run_first_candle_ema_intraday_backtest,
    run_first_candle_color_intraday_backtest,
    run_first_candle_vwap_intraday_backtest,
    run_algoritm1_backtest,
    run_support_resistance_rsi_macd_backtest,
)
from backend.backtesting_python.backtester import BacktestResult, EquityPoint, Trade
from backend.persistence.database import (
    complete_backtest_job,
    create_algorithm_variant,
    create_backtest_job,
    find_best_completed_backtest_reference,
    get_backtest_job,
    list_algorithms,
    mark_backtest_job_failed,
    mark_backtest_job_started,
    mark_inflight_backtest_jobs_interrupted,
    update_backtest_job_progress,
)


MAX_BACKTEST_COMBINATIONS = 1024
TOP_RESULT_LIMIT = 10
DEFAULT_INITIAL_CAPITAL = 10_000.0
DEFAULT_COMMISSION_PCT = 0.04
BEST_PAIR_MIN_HOLD_DAYS = 15
BEST_PAIR_MAX_HOLD_DAYS = 180
BEST_PAIR_COARSE_STEP_DAYS = 5
BEST_PAIR_COARSE_PREFILTER_LIMIT = 24
BEST_PAIR_REFINE_RADIUS_DAYS = 4
BEST_PAIR_EXACT_EVAL_LIMIT = 180
TEMPORALITY_SCORE_MIN_TRADES = 8
TEMPORALITY_SCORE_PROFIT_WEIGHT = 0.45
TEMPORALITY_SCORE_PROFIT_FACTOR_WEIGHT = 0.35
TEMPORALITY_SCORE_DRAWDOWN_WEIGHT = 0.20
TEMPORALITY_SCORE_TRADE_BONUS_WEIGHT = 0.30
TEMPORALITY_SCORE_TRADE_BONUS_CAP = 40
TEMPORALITY_SCORE_DAY_PENALTY_WEIGHT = 0.12
TEMPORALITY_SCORE_STD_DEV_WEIGHT = 0.75
SEASONAL_TEST_ONLY_YEARS = {2026}


BACKTEST_ALGORITHMS: dict[str, dict[str, Any]] = {}


PARAMETER_OVERRIDES: dict[str, dict[str, dict[str, Any]]] = {
    "algoritm1_1d": {
        "bb_length": {"min": 10, "max": 40, "step": 1},
        "bb_mult": {"min": 1.0, "max": 3.0, "step": 0.1},
        "rsi_length": {"min": 7, "max": 30, "step": 1},
        "rsi_long_floor": {"min": 35, "max": 60, "step": 1},
        "rsi_short_ceiling": {"min": 40, "max": 65, "step": 1},
        "atr_length": {"min": 7, "max": 30, "step": 1},
        "atr_min_ratio": {"min": 0.0005, "max": 0.01, "step": 0.0005},
        "atr_stop_mult": {"min": 0.5, "max": 3.0, "step": 0.1},
        "atr_target_mult": {"min": 1.0, "max": 5.0, "step": 0.1},
        "ema_fast_length": {"min": 4, "max": 30, "step": 1},
        "ema_slow_length": {"min": 10, "max": 60, "step": 1},
        "macd_fast_length": {"min": 6, "max": 20, "step": 1},
        "macd_slow_length": {"min": 14, "max": 40, "step": 1},
        "macd_signal_length": {"min": 4, "max": 18, "step": 1},
        "pullback_lookback": {"min": 2, "max": 12, "step": 1},
    },
    "bb_rsi_atr_volatility_adaptive_1d": {
        "bb_length": {"min": 10, "max": 40, "step": 1},
        "bb_mult": {"min": 1.0, "max": 3.5, "step": 0.1},
        "rsi_length": {"min": 7, "max": 30, "step": 1},
        "atr_length": {"min": 7, "max": 30, "step": 1},
        "trend_ema_length": {"min": 10, "max": 120, "step": 1},
        "trend_slope_bars": {"min": 2, "max": 20, "step": 1},
        "atr_min_ratio": {"min": 0.0005, "max": 0.02, "step": 0.0005},
        "atr_stop_mult": {"min": 0.5, "max": 4.0, "step": 0.1},
        "atr_target_mult": {"min": 1.0, "max": 6.0, "step": 0.1},
        "regime_lookback": {"min": 15, "max": 120, "step": 1},
        "volatility_floor": {"min": 0.3, "max": 1.2, "step": 0.05},
        "volatility_ceiling": {"min": 0.8, "max": 2.2, "step": 0.05},
        "low_vol_long_rsi": {"min": 30, "max": 65, "step": 0.5},
        "high_vol_long_rsi": {"min": 20, "max": 60, "step": 0.5},
        "low_vol_short_rsi": {"min": 35, "max": 75, "step": 0.5},
        "high_vol_short_rsi": {"min": 40, "max": 80, "step": 0.5},
        "entry_zone_fraction": {"min": 0.2, "max": 0.95, "step": 0.05},
        "entry_atr_padding": {"min": 0.1, "max": 2.0, "step": 0.05},
        "zone_touch_lookback": {"min": 1, "max": 10, "step": 1},
        "exit_rsi_long": {"min": 45, "max": 80, "step": 0.5},
        "exit_rsi_short": {"min": 20, "max": 55, "step": 0.5},
    },
    "support_resistance_rsi_macd_1d": {
        "rsi_length": {"min": 7, "max": 30, "step": 1},
        "rsi_long_floor": {"min": 25, "max": 55, "step": 1},
        "rsi_short_ceiling": {"min": 45, "max": 75, "step": 1},
        "macd_fast_length": {"min": 5, "max": 20, "step": 1},
        "macd_slow_length": {"min": 15, "max": 40, "step": 1},
        "macd_signal_length": {"min": 4, "max": 18, "step": 1},
        "atr_length": {"min": 7, "max": 30, "step": 1},
        "atr_stop_mult": {"min": 0.8, "max": 4.0, "step": 0.1},
        "atr_target_mult": {"min": 1.0, "max": 6.0, "step": 0.1},
        "trend_ema_length": {"min": 20, "max": 120, "step": 1},
        "pivot_left_bars": {"min": 2, "max": 10, "step": 1},
        "pivot_right_bars": {"min": 2, "max": 10, "step": 1},
        "zone_lookback": {"min": 40, "max": 240, "step": 1},
        "zone_atr_width": {"min": 0.2, "max": 1.5, "step": 0.05},
        "zone_buffer_atr": {"min": 0.05, "max": 1.0, "step": 0.05},
        "min_zone_touches": {"min": 2, "max": 5, "step": 1},
        "min_reward_risk": {"min": 1.0, "max": 4.0, "step": 0.1},
        "exit_rsi_long": {"min": 50, "max": 80, "step": 0.5},
        "exit_rsi_short": {"min": 20, "max": 50, "step": 0.5},
    },
    "first_candle_ema_intraday": {
        "ema_length": {"min": 5, "max": 50, "step": 1},
    },
    "first_candle_atr_intraday": {
        "atr_length": {"min": 5, "max": 50, "step": 1},
        "min_first_candle_atr_ratio": {"min": 0.2, "max": 2.0, "step": 0.1},
        "atr_target_mult": {"min": 0.5, "max": 4.0, "step": 0.1},
    },
}


PARAMETER_HELP: dict[str, dict[str, dict[str, str]]] = {
    "first_candle_color_intraday": {
        "use_longs": {
            "description": "Permite operar en largo cuando la primera vela del dia cierra verde.",
            "common": "Normalmente ON salvo que quieras estudiar solo la pata alcista o bajista por separado.",
        },
        "use_shorts": {
            "description": "Permite operar en corto cuando la primera vela del dia cierra roja.",
            "common": "Normalmente ON si quieres replicar la regla completa; OFF si solo quieres la version long-only.",
        },
    },
    "first_candle_vwap_intraday": {
        "use_longs": {
            "description": "Permite operar en largo cuando la primera vela del dia deja sesgo alcista y la segunda confirma por encima del VWAP.",
            "common": "Normalmente ON salvo que quieras estudiar solo la pata alcista.",
        },
        "use_shorts": {
            "description": "Permite operar en corto cuando la primera vela del dia deja sesgo bajista y la segunda confirma por debajo del VWAP.",
            "common": "Normalmente ON si quieres la version completa; OFF si prefieres evaluar solo long-only.",
        },
    },
    "first_candle_ema_intraday": {
        "use_longs": {
            "description": "Permite operar en largo cuando la primera vela del dia deja sesgo alcista y la segunda confirma por encima de la EMA.",
            "common": "Normalmente ON salvo que quieras estudiar solo la pata alcista.",
        },
        "use_shorts": {
            "description": "Permite operar en corto cuando la primera vela del dia deja sesgo bajista y la segunda confirma por debajo de la EMA.",
            "common": "Normalmente ON si quieres la version completa; OFF si prefieres evaluar solo long-only.",
        },
        "ema_length": {
            "description": "Periodo de la media exponencial usado como filtro de contexto y como salida por perdida de tendencia.",
            "common": "En intradia suele probarse entre 9 y 30; valores mas altos filtran mas pero reaccionan mas lento.",
        },
    },
    "first_candle_atr_intraday": {
        "use_longs": {
            "description": "Permite operar en largo cuando la primera vela del dia es alcista y supera los filtros de ATR y continuidad.",
            "common": "Normalmente ON salvo que quieras estudiar solo longs.",
        },
        "use_shorts": {
            "description": "Permite operar en corto cuando la primera vela del dia es bajista y supera los filtros de ATR y continuidad.",
            "common": "Normalmente ON salvo que quieras estudiar solo shorts.",
        },
        "atr_length": {
            "description": "Periodo del ATR usado para medir si la primera vela tiene un rango significativo.",
            "common": "En intradia suele probarse entre 10 y 20.",
        },
        "min_first_candle_atr_ratio": {
            "description": "Rango minimo exigido a la primera vela como proporcion del ATR.",
            "common": "Un valor de 0.5 a 1.0 suele filtrar aperturas debiles sin dejar solo casos extremos.",
        },
        "atr_target_mult": {
            "description": "Multiplicador del ATR usado para proyectar el take profit desde la entrada de la segunda vela.",
            "common": "Un rango de 1.0 a 2.0 suele ser un punto razonable de partida.",
        },
        "require_breakout": {
            "description": "Exige que la segunda vela rompa el maximo o minimo de la primera antes de habilitar la entrada.",
            "common": "Normalmente ON para pedir continuidad real y no solo color de vela.",
        },
    },
    "algoritm1_1d": {
        "bb_length": {
            "description": "Cantidad de velas usadas para calcular las Bollinger Bands base.",
            "common": "Suele moverse entre 10 y 40; valores bajos reaccionan mas rapido y valores altos suavizan la señal.",
        },
        "bb_mult": {
            "description": "Multiplicador de desviacion estandar de las bandas de Bollinger.",
            "common": "Lo habitual es entre 1.5 y 2.5. Un valor mayor exige recorridos mas amplios antes de disparar entradas/salidas.",
        },
        "rsi_length": {
            "description": "Periodo del RSI usado para confirmar momentum.",
            "common": "Normalmente entre 7 y 21. Menor periodo implica RSI mas sensible.",
        },
        "rsi_long_floor": {
            "description": "Piso minimo de RSI para validar entradas long.",
            "common": "Valores tipicos entre 40 y 55.",
        },
        "rsi_short_ceiling": {
            "description": "Techo maximo de RSI para validar entradas short.",
            "common": "Valores tipicos entre 45 y 60.",
        },
        "atr_length": {
            "description": "Periodo del ATR para medir volatilidad y riesgo.",
            "common": "Suele usarse entre 7 y 21.",
        },
        "atr_min_ratio": {
            "description": "Volatilidad minima relativa requerida para habilitar señales.",
            "common": "Suele probarse en valores bajos, por ejemplo 0.001 a 0.005.",
        },
        "atr_stop_mult": {
            "description": "Multiplicador del ATR usado para calcular el stop loss.",
            "common": "Rango tipico entre 1.0 y 3.0.",
        },
        "atr_target_mult": {
            "description": "Multiplicador del ATR usado para el take profit.",
            "common": "Rango tipico entre 1.5 y 4.0.",
        },
        "ema_fast_length": {
            "description": "EMA rapida para definir el sesgo de tendencia cercano.",
            "common": "Frecuente entre 5 y 20.",
        },
        "ema_slow_length": {
            "description": "EMA lenta para filtrar la direccion principal.",
            "common": "Frecuente entre 20 y 60.",
        },
        "macd_fast_length": {
            "description": "Periodo rapido del MACD.",
            "common": "Valores clasicos entre 8 y 15.",
        },
        "macd_slow_length": {
            "description": "Periodo lento del MACD.",
            "common": "Valores clasicos entre 20 y 35.",
        },
        "macd_signal_length": {
            "description": "Suavizado de la linea de señal del MACD.",
            "common": "Normalmente entre 5 y 12.",
        },
        "pullback_lookback": {
            "description": "Ventana para detectar retrocesos recientes antes de entrar.",
            "common": "Usual entre 2 y 8 velas.",
        },
        "use_longs": {
            "description": "Permite generar entradas en largo.",
            "common": "Normalmente ON salvo pruebas exclusivamente short.",
        },
        "use_shorts": {
            "description": "Permite generar entradas en corto.",
            "common": "Se activa solo cuando el activo y el mercado toleran bien cortos.",
        },
    },
    "bb_rsi_atr_volatility_adaptive_1d": {
        "allow_counter_trend": {
            "description": "Permite entradas aun cuando la pendiente de tendencia no acompaña.",
            "common": "Suele ir ON en activos laterales y OFF cuando quieres filtrar mas ruido.",
        },
        "trend_ema_length": {
            "description": "EMA usada para estimar la tendencia de fondo.",
            "common": "Habitual entre 20 y 100.",
        },
        "trend_slope_bars": {
            "description": "Numero de barras hacia atras para medir la pendiente de la tendencia.",
            "common": "Normalmente entre 3 y 12.",
        },
        "regime_lookback": {
            "description": "Ventana para comparar la volatilidad actual contra su baseline historico.",
            "common": "Tipicamente entre 20 y 90.",
        },
        "volatility_floor": {
            "description": "Piso del score de volatilidad adaptativa.",
            "common": "Se suele mantener por debajo de 1 para suavizar el score en entornos calmos.",
        },
        "volatility_ceiling": {
            "description": "Techo del score de volatilidad adaptativa.",
            "common": "Suele quedar entre 1.1 y 1.8 para evitar exagerar el ajuste.",
        },
        "entry_zone_fraction": {
            "description": "Fraccion de la banda usada para delimitar la zona de entrada.",
            "common": "Rango comun entre 0.3 y 0.8.",
        },
        "entry_atr_padding": {
            "description": "Colchon adicional en ATR al evaluar cercania a la zona de entrada.",
            "common": "Rango comun entre 0.2 y 1.2.",
        },
        "zone_touch_lookback": {
            "description": "Numero de velas para validar si hubo contacto reciente con la zona.",
            "common": "Tipicamente entre 1 y 5.",
        },
        "exit_rsi_long": {
            "description": "Umbral RSI de salida para posiciones long.",
            "common": "Suele ir entre 55 y 70.",
        },
        "exit_rsi_short": {
            "description": "Umbral RSI de salida para posiciones short.",
            "common": "Suele ir entre 30 y 45.",
        },
    },
    "support_resistance_rsi_macd_1d": {
        "pivot_left_bars": {
            "description": "Cantidad de barras a la izquierda para confirmar pivots de soporte y resistencia.",
            "common": "Valores bajos reaccionan antes; valores altos filtran mas ruido.",
        },
        "pivot_right_bars": {
            "description": "Cantidad de barras a la derecha para confirmar pivots sin mirar el futuro en exceso.",
            "common": "Suele emparejarse con pivot_left_bars entre 2 y 5.",
        },
        "zone_lookback": {
            "description": "Ventana historica usada para construir zonas dinamicas recientes.",
            "common": "Un rango entre 60 y 180 barras suele ser un buen punto de partida.",
        },
        "zone_atr_width": {
            "description": "Ancho de cada zona expresado como multiplicador del ATR actual.",
            "common": "Zonas demasiado estrechas fallan mucho; demasiado anchas pierden precision.",
        },
        "zone_buffer_atr": {
            "description": "Margen adicional para considerar que el precio esta suficientemente cerca de la zona.",
            "common": "Suele funcionar bien entre 0.1 y 0.4 ATR.",
        },
        "min_zone_touches": {
            "description": "Minimo de toques historicos requeridos para considerar una zona valida.",
            "common": "2 es flexible; 3 filtra mas y suele reducir operaciones.",
        },
        "min_reward_risk": {
            "description": "Relacion minima reward/risk estimada contra la zona opuesta antes de entrar.",
            "common": "Normalmente se exige al menos entre 1.3 y 2.0.",
        },
        "rsi_long_floor": {
            "description": "Nivel base desde el que el RSI debe empezar a recuperarse para validar rebotes alcistas.",
            "common": "Frecuente entre 35 y 50.",
        },
        "rsi_short_ceiling": {
            "description": "Nivel base desde el que el RSI debe empezar a caer para validar rechazos bajistas.",
            "common": "Frecuente entre 50 y 65.",
        },
        "exit_rsi_long": {
            "description": "Umbral RSI para forzar salida long cuando el momentum se agota.",
            "common": "Suele ir entre 58 y 70.",
        },
        "exit_rsi_short": {
            "description": "Umbral RSI para forzar salida short cuando el momentum bajista se agota.",
            "common": "Suele ir entre 30 y 42.",
        },
    },
}


def list_backtest_algorithms(database_url: str | None = None, *, user_id: int | None = None) -> list[dict[str, Any]]:
    algorithms = [build_algorithm_metadata(spec) for spec in BACKTEST_ALGORITHMS.values()]
    if database_url is not None:
        algorithms.extend(list_custom_backtest_algorithms(database_url, user_id=user_id))
    return algorithms


def list_custom_backtest_algorithms(database_url: str, *, user_id: int | None = None) -> list[dict[str, Any]]:
    rows = list_algorithms(database_url, user_id=user_id)
    custom_rows = [
        row
        for row in rows
        if str(row.get("source_type") or "") == "custom_builder" and str(row.get("engine_name") or "") in {"seasonal_strategy", "custom_multi_indicator"}
    ]
    return [build_custom_algorithm_metadata(row) for row in custom_rows]


def build_algorithm_metadata(spec: dict[str, Any]) -> dict[str, Any]:
    params_class = spec["params_class"]
    parameter_rows: list[dict[str, Any]] = []
    for field in fields(params_class):
        parameter_rows.append(build_parameter_definition(spec["id"], field.name, field.type, field.default))
    return {
        "id": spec["id"],
        "name": spec["name"],
        "description": spec["description"],
        "engine_name": spec["engine_name"],
        "history_limit": spec["history_limit"],
        "parameters": parameter_rows,
    }


def build_custom_algorithm_metadata(algorithm: dict[str, Any]) -> dict[str, Any]:
    params = dict(algorithm.get("params") or {})
    parameter_rows: list[dict[str, Any]] = []
    non_optimizable_names = {
        "best_parameters",
        "dataset_id",
        "parameter_modes",
        "parameter_ranges",
        "allowed_weekdays",
        "allowed_calendar_dates",
        "take_profit_reference",
        "stop_loss_reference",
        "take_profit_date_day",
        "take_profit_date_month",
        "take_profit_date_year",
        "take_profit_date_mode",
        "take_profit_date",
        "take_profit_window_mode",
        "stop_loss_date_day",
        "stop_loss_date_month",
        "stop_loss_date_year",
        "stop_loss_date_mode",
        "stop_loss_date",
        "stop_loss_window_mode",
        "enable_rsi",
        "enable_macd",
        "enable_atr",
        "enable_vwap",
        "enable_weekday_filter",
        "enable_date_range",
        "enable_calendar_dates",
    }
    for name, default in params.items():
        if name in non_optimizable_names:
            continue
        if name in {"rsi_length", "rsi_long_threshold", "rsi_short_threshold"} and not bool(params.get("enable_rsi")):
            continue
        if name in {"macd_fast_length", "macd_slow_length", "macd_signal_length"} and not bool(params.get("enable_macd")):
            continue
        if name in {"atr_length", "atr_min_ratio"} and not bool(params.get("enable_atr")):
            continue
        if name in {"start_day", "end_day"} and not bool(params.get("enable_date_range")):
            continue
        if name in {"start_month", "end_month"} and not (bool(params.get("enable_date_range")) and str(params.get("date_range_mode") or "").lower() in {"day_month", "full_date"}):
            continue
        if name in {"start_year", "end_year"} and not (bool(params.get("enable_date_range")) and str(params.get("date_range_mode") or "").lower() == "full_date"):
            continue
        if name in {"take_profit_start_day", "take_profit_start_month", "take_profit_end_day", "take_profit_end_month"} and str(params.get("take_profit_type") or "").lower() != "date":
            continue
        if name in {"stop_loss_start_day", "stop_loss_start_month", "stop_loss_end_day", "stop_loss_end_month"} and str(params.get("stop_loss_type") or "").lower() != "date":
            continue
        if name == "take_profit_value" and str(params.get("take_profit_type") or "").lower() not in {"bars", "price_pct"}:
            continue
        if name == "stop_loss_value" and str(params.get("stop_loss_type") or "").lower() not in {"bars", "price_pct"}:
            continue
        if isinstance(default, bool):
            parameter_rows.append(build_parameter_definition(str(algorithm["slug"]), name, bool, default))
            continue
        if isinstance(default, (int, float)) and not isinstance(default, bool):
            annotation = int if isinstance(default, int) else float
            parameter_rows.append(build_parameter_definition(str(algorithm["slug"]), name, annotation, default))
    parameter_rows.extend(build_synthetic_seasonal_parameter_definitions(algorithm, params))
    return {
        "id": str(algorithm["slug"]),
        "name": str(algorithm["name"]),
        "description": str(algorithm.get("description") or ""),
        "engine_name": str(algorithm.get("engine_name") or "seasonal_strategy"),
        "history_limit": int(algorithm.get("history_limit") or 80),
        "parameters": parameter_rows,
        "source_type": "custom_builder",
        "base_params": params,
        "template_slug": str(algorithm["slug"]),
    }


def build_synthetic_seasonal_parameter_definitions(algorithm: dict[str, Any], params: dict[str, Any]) -> list[dict[str, Any]]:
    definitions: list[dict[str, Any]] = []
    if not bool(params.get("enable_calendar_dates")):
        calendar_dates = []
    else:
        calendar_dates = [str(value).strip() for value in params.get("allowed_calendar_dates", []) if str(value).strip()]
    algorithm_id = str(algorithm["slug"])
    if len(calendar_dates) == 1:
        parsed = parse_month_day(calendar_dates[0])
        if parsed is not None:
            definitions.extend([
                build_parameter_definition(algorithm_id, "entry_month", int, parsed[0]),
                build_parameter_definition(algorithm_id, "entry_day", int, parsed[1]),
            ])

    if str(params.get("take_profit_type") or "").lower() == "date":
        tp_month = params.get("take_profit_start_month")
        tp_day = params.get("take_profit_start_day")
        if isinstance(tp_month, int) and isinstance(tp_day, int):
            definitions.extend([
                build_parameter_definition(algorithm_id, "take_profit_month", int, tp_month),
                build_parameter_definition(algorithm_id, "take_profit_day", int, tp_day),
            ])

    if str(params.get("stop_loss_type") or "").lower() == "date":
        sl_month = params.get("stop_loss_start_month")
        sl_day = params.get("stop_loss_start_day")
        if isinstance(sl_month, int) and isinstance(sl_day, int):
            definitions.extend([
                build_parameter_definition(algorithm_id, "stop_loss_month", int, sl_month),
                build_parameter_definition(algorithm_id, "stop_loss_day", int, sl_day),
            ])

    return definitions


def parse_month_day(value: str) -> tuple[int, int] | None:
    parts = str(value).strip().split("-", 1)
    if len(parts) != 2:
        return None
    try:
        month = int(parts[0])
        day = int(parts[1])
    except ValueError:
        return None
    if month < 1 or month > 12 or day < 1 or day > 31:
        return None
    return month, day


def resolve_algorithm_spec(database_url: str, algorithm_id: str) -> dict[str, Any]:
    if algorithm_id in BACKTEST_ALGORITHMS:
        return BACKTEST_ALGORITHMS[algorithm_id]
    for algorithm in list_custom_backtest_algorithms(database_url):
        if str(algorithm.get("id") or "") == algorithm_id:
            return algorithm
    raise ValueError("Algoritmo de backtesting no soportado")


def build_parameter_definition(algorithm_id: str, name: str, annotation: type[Any], default: Any) -> dict[str, Any]:
    parameter_type = infer_parameter_type(annotation, default)
    bounds = resolve_numeric_bounds(algorithm_id, name, parameter_type, default) if parameter_type != "bool" else {}
    help_text = build_parameter_help(algorithm_id, name, parameter_type, bounds)
    metadata = {
        "name": name,
        "label": humanize_parameter_name(name),
        "type": parameter_type,
        "default": default,
        "allow_range": parameter_type != "bool",
        "allow_reference": True,
        "help": help_text,
    }
    if parameter_type != "bool":
        metadata.update(bounds)
    return metadata


def infer_parameter_type(annotation: type[Any], default: Any) -> str:
    if annotation is bool or isinstance(default, bool):
        return "bool"
    if annotation is int or isinstance(default, int):
        return "int"
    return "float"


def humanize_parameter_name(name: str) -> str:
    return name.replace("_", " ").capitalize()


def resolve_numeric_bounds(algorithm_id: str, name: str, parameter_type: str, default: Any) -> dict[str, Any]:
    override = PARAMETER_OVERRIDES.get(algorithm_id, {}).get(name)
    if override is not None:
        return override
    if name in {"entry_day", "start_day", "end_day", "take_profit_start_day", "take_profit_end_day", "stop_loss_start_day", "stop_loss_end_day"}:
        return {"min": 1, "max": 31, "step": 1}
    if name in {"entry_month", "start_month", "end_month", "take_profit_start_month", "take_profit_end_month", "stop_loss_start_month", "stop_loss_end_month"}:
        return {"min": 1, "max": 12, "step": 1}
    if parameter_type == "int":
        minimum = max(1, int(default) // 2)
        maximum = max(minimum + 2, int(default) * 2)
        return {"min": minimum, "max": maximum, "step": 1}
    default_value = float(default)
    minimum = 0.0 if default_value >= 0 else default_value * 2
    maximum = max(default_value * 2, minimum + 1.0)
    step = 0.1 if abs(default_value) >= 0.1 else 0.01
    return {"min": round(minimum, 6), "max": round(maximum, 6), "step": step}


def build_parameter_help(algorithm_id: str, name: str, parameter_type: str, bounds: dict[str, Any]) -> dict[str, str]:
    specific = PARAMETER_HELP.get(algorithm_id, {}).get(name, {})
    if parameter_type == "bool":
        limit_text = "No tiene rango numerico; solo admite true o false."
    else:
        limit_text = f"Rango sugerido {bounds.get('min')} a {bounds.get('max')} con paso {bounds.get('step')}."
    return {
        "description": specific.get("description", f"Parametro {humanize_parameter_name(name)} del algoritmo."),
        "common": specific.get("common", limit_text),
        "limits": limit_text,
    }


def normalize_job_payload(payload: dict[str, Any]) -> dict[str, Any]:
    algorithm_id = str(payload.get("algorithm_id", "")).strip()
    database_url = str(payload.get("database_url") or "").strip()
    if not database_url:
        raise ValueError("database_url es obligatorio")
    spec = resolve_algorithm_spec(database_url, algorithm_id)
    dataset = payload.get("dataset") or {}
    csv_path = str(payload.get("csv_path", "")).strip()
    if not csv_path:
        raise ValueError("No se pudo resolver el dataset seleccionado")
    parameters = payload.get("parameters") or {}
    if not isinstance(parameters, dict) or not parameters:
        raise ValueError("Debes indicar al menos un parametro")
    train_test = payload.get("train_test") or {}
    train_enabled = bool(train_test.get("enabled", False))
    train_percent = int(train_test.get("train_percent", 70))
    if str(spec.get("engine_name") or "") in {"seasonal_strategy", "custom_multi_indicator"}:
        train_enabled = False
        train_percent = 70
    if train_enabled and (train_percent < 50 or train_percent > 95):
        raise ValueError("El porcentaje de entrenamiento debe estar entre 50 y 95")
    return {
        "algorithm_id": algorithm_id,
        "database_url": database_url,
        "dataset": dataset,
        "csv_path": csv_path,
        "parameters": parameters,
        "train_test": {
            "enabled": train_enabled,
            "train_percent": train_percent,
        },
    }


def build_parameter_space(
    database_url: str,
    algorithm_id: str,
    dataset_id: str,
    owner_user_id: int,
    parameter_modes: dict[str, Any],
) -> tuple[dict[str, Any], list[dict[str, Any]], dict[str, Any] | None]:
    spec = resolve_algorithm_spec(database_url, algorithm_id)
    metadata_source = build_algorithm_metadata(spec) if "params_class" in spec else spec
    metadata = {item["name"]: item for item in metadata_source["parameters"]}
    reference_job = find_best_completed_backtest_reference(database_url, algorithm_id, dataset_id, owner_user_id=owner_user_id)
    reference_parameters = ((reference_job or {}).get("result") or {}).get("best_result", {}).get("parameters") or {}
    values_by_name: dict[str, list[Any]] = {}
    requested_summary: dict[str, Any] = {}
    total_combinations = 1
    for name, definition in metadata.items():
        payload = parameter_modes.get(name)
        if payload is None:
            values, requested_summary[name] = parse_parameter_values(definition, {"mode": "best"}, reference_parameters.get(name))
        else:
            values, requested_summary[name] = parse_parameter_values(definition, payload, reference_parameters.get(name))
        total_combinations *= len(values)
        if total_combinations > MAX_BACKTEST_COMBINATIONS:
            raise ValueError(
                f"La combinacion total de escenarios supera el limite de {MAX_BACKTEST_COMBINATIONS}. Reduce rangos o deja mas parametros fijos."
            )
        values_by_name[name] = values

    combinations: list[dict[str, Any]] = []
    ordered_names = list(values_by_name.keys())
    for combination in product(*(values_by_name[name] for name in ordered_names)):
        combinations.append(dict(zip(ordered_names, combination, strict=True)))
    return requested_summary, combinations, reference_job


def parse_parameter_values(definition: dict[str, Any], payload: dict[str, Any], reference_value: Any | None) -> tuple[list[Any], dict[str, Any]]:
    parameter_type = definition["type"]
    mode = str(payload.get("mode", "fixed")).strip().lower() or "fixed"
    if mode in {"best", "star", "reference"}:
        resolved_value = reference_value if reference_value is not None else definition["default"]
        value = coerce_parameter_value(parameter_type, resolved_value)
        return [value], {
            "mode": "best",
            "value": value,
            "resolved_from_reference": reference_value is not None,
        }
    if parameter_type == "bool":
        value = coerce_parameter_value(parameter_type, payload.get("value", definition["default"]))
        return [value], {"mode": "fixed", "value": value}
    if mode == "range":
        start = coerce_parameter_value(parameter_type, payload.get("start", definition["default"]))
        end = coerce_parameter_value(parameter_type, payload.get("end", definition["default"]))
        step = coerce_parameter_value(parameter_type, payload.get("step", definition.get("step", 1)))
        values = build_numeric_range(parameter_type, start, end, step)
        return values, {"mode": "range", "start": start, "end": end, "step": step}
    value = coerce_parameter_value(parameter_type, payload.get("value", definition["default"]))
    return [value], {"mode": "fixed", "value": value}


def coerce_parameter_value(parameter_type: str, value: Any) -> Any:
    if parameter_type == "bool":
        return bool(value)
    if parameter_type == "int":
        return int(value)
    return float(value)


def build_numeric_range(parameter_type: str, start: Any, end: Any, step: Any) -> list[Any]:
    if step == 0:
        raise ValueError("El paso del rango no puede ser 0")
    if start > end:
        raise ValueError("El inicio del rango no puede ser mayor que el final")
    values: list[Any] = []
    if parameter_type == "int":
        current = int(start)
        end_value = int(end)
        step_value = int(step)
        if step_value <= 0:
            raise ValueError("El paso entero del rango debe ser positivo")
        while current <= end_value:
            values.append(current)
            current += step_value
        return values
    current = float(start)
    end_value = float(end)
    step_value = float(step)
    if step_value <= 0:
        raise ValueError("El paso decimal del rango debe ser positivo")
    while current <= end_value + (step_value / 10):
        values.append(round(current, 8))
        current += step_value
    return values


def split_train_test_by_percentage(candles: list[Candle], train_percent: int) -> tuple[list[Candle], list[Candle], str]:
    if len(candles) < 20:
        raise ValueError("No hay suficientes velas para dividir entrenamiento y testing")
    split_index = max(1, min(len(candles) - 1, int(len(candles) * (train_percent / 100))))
    train_candles = candles[:split_index]
    test_candles = candles[split_index:]
    if not train_candles or not test_candles:
        raise ValueError("El porcentaje elegido deja vacio el conjunto de entrenamiento o testing")
    return train_candles, test_candles, test_candles[0].timestamp


def run_algorithm_backtest(algorithm_id: str, candles: list[Candle], params_dict: dict[str, Any]) -> dict[str, Any]:
    raise NotImplementedError


def run_algorithm_backtest_for_spec(spec: dict[str, Any], candles: list[Candle], params_dict: dict[str, Any]) -> dict[str, Any]:
    if "params_class" in spec:
        params = spec["params_class"](**params_dict)
        result = spec["runner"](candles, params, initial_capital=DEFAULT_INITIAL_CAPITAL, commission_pct=DEFAULT_COMMISSION_PCT)
        return serialize_backtest_result(result, candles)
    merged_params = {**dict(spec.get("base_params") or {}), **params_dict}
    resolved_params = apply_custom_parameter_aliases(merged_params)
    result = run_custom_strategy_backtest(candles, resolved_params, str(spec.get("engine_name") or "seasonal_strategy"), int(spec.get("history_limit") or 80))
    serialized = serialize_backtest_result(result, candles)
    if str(spec.get("engine_name") or "") == "seasonal_strategy":
        serialized["metrics"] = _build_temporality_metrics_from_result(result, resolved_params)
    return serialized


def apply_custom_parameter_aliases(params: dict[str, Any]) -> dict[str, Any]:
    resolved = dict(params)
    entry_month = resolved.pop("entry_month", None)
    entry_day = resolved.pop("entry_day", None)
    if entry_month is not None and entry_day is not None:
        resolved["enable_calendar_dates"] = True
        resolved["allowed_calendar_dates"] = [f"{int(entry_month):02d}-{int(entry_day):02d}"]
    take_profit_month = resolved.pop("take_profit_month", None)
    take_profit_day = resolved.pop("take_profit_day", None)
    if take_profit_month is not None and take_profit_day is not None:
        resolved["take_profit_type"] = "date"
        resolved["take_profit_start_month"] = int(take_profit_month)
        resolved["take_profit_start_day"] = int(take_profit_day)
        resolved["take_profit_end_month"] = int(take_profit_month)
        resolved["take_profit_end_day"] = int(take_profit_day)
    stop_loss_month = resolved.pop("stop_loss_month", None)
    stop_loss_day = resolved.pop("stop_loss_day", None)
    if stop_loss_month is not None and stop_loss_day is not None:
        resolved["stop_loss_type"] = "date"
        resolved["stop_loss_start_month"] = int(stop_loss_month)
        resolved["stop_loss_start_day"] = int(stop_loss_day)
        resolved["stop_loss_end_month"] = int(stop_loss_month)
        resolved["stop_loss_end_day"] = int(stop_loss_day)
    return resolved


def run_custom_strategy_backtest(candles: list[Candle], params: dict[str, Any], engine_name: str, history_limit: int) -> BacktestResult:
    effective_history_limit = history_limit
    if engine_name in {"custom_multi_indicator", "seasonal_strategy"} and not any(
        bool(params.get(flag, False)) for flag in ("enable_rsi", "enable_macd", "enable_atr", "enable_vwap")
    ):
        effective_history_limit = 2

    if len(candles) < max(effective_history_limit, 5):
        raise ValueError("Not enough candles for backtesting with current parameter set")

    def position_size(cash: float, price: float, commission_pct: float) -> float:
        fee_multiplier = 1 + (commission_pct / 100)
        return cash / (price * fee_multiplier)

    def entry_commission(quantity: float, price: float, commission_pct: float) -> float:
        return quantity * price * (commission_pct / 100)

    def close_trade(
        current_entry_equity: float,
        current_position: int,
        current_quantity: float,
        current_entry_price: float,
        exit_price: float,
        current_entry_timestamp: str,
        exit_timestamp: str,
        commission_pct: float,
        reason: str,
    ) -> tuple[float, Trade]:
        gross_pnl = (exit_price - current_entry_price) * current_quantity if current_position > 0 else (current_entry_price - exit_price) * current_quantity
        exit_commission_value = current_quantity * exit_price * (commission_pct / 100)
        net_pnl = gross_pnl - exit_commission_value
        new_equity = current_entry_equity + net_pnl
        trade = Trade(
            side="long" if current_position > 0 else "short",
            entry_timestamp=current_entry_timestamp,
            exit_timestamp=exit_timestamp,
            entry_price=current_entry_price,
            exit_price=exit_price,
            quantity=current_quantity,
            gross_pnl=gross_pnl,
            net_pnl=net_pnl,
            reason=reason,
        )
        return new_equity, trade

    def mark_to_market(current_entry_equity: float, current_position: int, current_quantity: float, current_entry_price: float, close_price: float) -> float:
        unrealized = (close_price - current_entry_price) * current_quantity if current_position > 0 else (current_entry_price - close_price) * current_quantity
        return current_entry_equity + unrealized

    def drawdown_pct(peak_equity: float, current_equity: float) -> float:
        if peak_equity <= 0:
            return 0.0
        return max(0.0, ((peak_equity - current_equity) / peak_equity) * 100)

    runtime_candles = [_to_runtime_candle(candle) for candle in candles]
    engine = build_strategy_engine(engine_name, symbol="BACKTEST", timeframe="custom", params=params)

    equity = DEFAULT_INITIAL_CAPITAL
    position = 0
    quantity = 0.0
    entry_price = 0.0
    entry_timestamp = ""
    entry_close_time = 0
    entry_equity = 0.0
    trades: list[Trade] = []
    equity_curve: list[EquityPoint] = []
    peak_equity = equity
    max_drawdown_pct = 0.0

    for index in range(max(effective_history_limit, 1), len(candles)):
        candle = candles[index]
        close_time = int(runtime_candles[index]["close_time"])
        action = "long" if position > 0 else "short" if position < 0 else "flat"
        engine.set_runtime_state(action, entry_price if position != 0 else None, entry_close_time if position != 0 else None)
        signal = engine.evaluate(runtime_candles[: index + 1])

        if signal is not None and signal.action != action:
            if position != 0:
                equity, trade = close_trade(
                    entry_equity,
                    position,
                    quantity,
                    entry_price,
                    candle.close,
                    entry_timestamp,
                    candle.timestamp,
                    DEFAULT_COMMISSION_PCT,
                    signal.reason or "signal",
                )
                trades.append(trade)
                position = 0
                quantity = 0.0
                entry_price = 0.0
                entry_timestamp = ""
                entry_close_time = 0
                entry_equity = 0.0

            if signal.action in {"long", "short"}:
                position = 1 if signal.action == "long" else -1
                entry_price = candle.close
                entry_timestamp = candle.timestamp
                entry_close_time = close_time
                quantity = position_size(equity, entry_price, DEFAULT_COMMISSION_PCT)
                entry_equity = equity - entry_commission(quantity, entry_price, DEFAULT_COMMISSION_PCT)
                equity = entry_equity

        mark_to_market_equity = equity if position == 0 else mark_to_market(entry_equity, position, quantity, entry_price, candle.close)
        peak_equity = max(peak_equity, mark_to_market_equity)
        max_drawdown_pct = max(max_drawdown_pct, drawdown_pct(peak_equity, mark_to_market_equity))
        equity = mark_to_market_equity
        equity_curve.append(EquityPoint(timestamp=candle.timestamp, equity=equity))

    if position != 0:
        last_candle = candles[-1]
        equity, trade = close_trade(entry_equity, position, quantity, entry_price, last_candle.close, entry_timestamp, last_candle.timestamp, DEFAULT_COMMISSION_PCT, "end_of_data")
        trades.append(trade)
        if equity_curve:
            equity_curve[-1] = EquityPoint(timestamp=last_candle.timestamp, equity=equity)
        else:
            equity_curve.append(EquityPoint(timestamp=last_candle.timestamp, equity=equity))

    winning_trades = sum(1 for trade in trades if trade.net_pnl > 0)
    losing_trades = sum(1 for trade in trades if trade.net_pnl < 0)
    gross_profit = sum(trade.net_pnl for trade in trades if trade.net_pnl > 0)
    gross_loss = abs(sum(trade.net_pnl for trade in trades if trade.net_pnl < 0))
    profit_factor = gross_profit / gross_loss if gross_loss > 0 else float("inf")
    final_equity = equity
    net_profit = final_equity - DEFAULT_INITIAL_CAPITAL
    total_trades = len(trades)
    win_rate_pct = 0.0 if total_trades == 0 else winning_trades / total_trades * 100
    avg_trade_pnl = 0.0 if total_trades == 0 else net_profit / total_trades
    return_over_drawdown = 0.0 if max_drawdown_pct == 0 else (net_profit / DEFAULT_INITIAL_CAPITAL * 100) / max_drawdown_pct

    return BacktestResult(
        parameters=dict(params),
        initial_capital=DEFAULT_INITIAL_CAPITAL,
        final_equity=final_equity,
        net_profit=net_profit,
        net_profit_pct=(net_profit / DEFAULT_INITIAL_CAPITAL) * 100,
        max_drawdown_pct=max_drawdown_pct,
        total_trades=total_trades,
        winning_trades=winning_trades,
        losing_trades=losing_trades,
        win_rate_pct=win_rate_pct,
        profit_factor=profit_factor,
        avg_trade_pnl=avg_trade_pnl,
        return_over_drawdown=return_over_drawdown,
        equity_curve=equity_curve,
        trades=trades,
    )


def _to_runtime_candle(candle: Candle) -> dict[str, Any]:
    close_time = _timestamp_to_ms(candle.timestamp)
    return {
        "open": candle.open,
        "high": candle.high,
        "low": candle.low,
        "close": candle.close,
        "volume": candle.volume,
        "close_time": close_time,
    }


def _timestamp_to_ms(value: str) -> int:
    normalized = str(value).strip().replace("Z", "+00:00")
    return int(datetime.fromisoformat(normalized).timestamp() * 1000)


def _position_size(cash: float, price: float, commission_pct: float) -> float:
    fee_multiplier = 1 + (commission_pct / 100)
    return cash / (price * fee_multiplier)


def _entry_commission(quantity: float, price: float, commission_pct: float) -> float:
    return quantity * price * (commission_pct / 100)


def _close_trade(
    entry_equity: float,
    position: int,
    quantity: float,
    entry_price: float,
    exit_price: float,
    entry_timestamp: str,
    exit_timestamp: str,
    commission_pct: float,
    reason: str,
) -> tuple[float, Trade]:
    gross_pnl = (exit_price - entry_price) * quantity if position > 0 else (entry_price - exit_price) * quantity
    exit_commission = quantity * exit_price * (commission_pct / 100)
    net_pnl = gross_pnl - exit_commission
    new_equity = entry_equity + net_pnl
    trade = Trade(
        side="long" if position > 0 else "short",
        entry_timestamp=entry_timestamp,
        exit_timestamp=exit_timestamp,
        entry_price=entry_price,
        exit_price=exit_price,
        quantity=quantity,
        gross_pnl=gross_pnl,
        net_pnl=net_pnl,
        reason=reason,
    )
    return new_equity, trade


def _mark_to_market(entry_equity: float, position: int, quantity: float, entry_price: float, close_price: float) -> float:
    unrealized = (close_price - entry_price) * quantity if position > 0 else (entry_price - close_price) * quantity
    return entry_equity + unrealized


def _drawdown_pct(peak_equity: float, current_equity: float) -> float:
    if peak_equity <= 0:
        return 0.0
    return max(0.0, ((peak_equity - current_equity) / peak_equity) * 100)


def find_best_exact_seasonal_pair(
    candles: list[Candle],
    base_params: dict[str, Any],
    progress_callback: Callable[[float, str], None] | None = None,
    entry_quarter: int | None = None,
) -> dict[str, Any]:
    if not candles:
        raise ValueError("No hay velas disponibles para evaluar el mejor par")
    if any(bool(base_params.get(flag, False)) for flag in ("enable_rsi", "enable_macd", "enable_atr", "enable_vwap")):
        raise ValueError("Mejor par solo admite seasonals puras, igual que el builder actual")

    _report_best_pair_progress(progress_callback, 2.0, "Construyendo calendario seasonal")
    calendar_days = _build_best_pair_calendar_days()
    heuristic_returns = _build_best_pair_heuristic_returns(candles, calendar_days)
    heuristic_prefix = _build_best_pair_prefix_sums(heuristic_returns)

    coarse_candidates = _build_best_pair_coarse_candidates(calendar_days, heuristic_prefix, progress_callback, entry_quarter=entry_quarter)
    refined_candidates = _build_best_pair_refined_candidates(coarse_candidates, calendar_days, heuristic_prefix, progress_callback, entry_quarter=entry_quarter)
    if not refined_candidates:
        raise ValueError("No se pudo resolver un mejor par valido para el tramo visible")

    runtime_candles = [_to_runtime_candle(candle) for candle in candles]
    best_rank: tuple[float, float, float] | None = None
    best_period: dict[str, dict[str, int]] | None = None
    best_params: dict[str, Any] | None = None
    total_exact = len(refined_candidates)

    for index, candidate in enumerate(refined_candidates, start=1):
        entry_month, entry_day = candidate["entry"]
        exit_month, exit_day = candidate["exit"]
        candidate_params = apply_custom_parameter_aliases(
            {
                **dict(base_params),
                "entry_month": entry_month,
                "entry_day": entry_day,
                "take_profit_month": exit_month,
                "take_profit_day": exit_day,
            }
        )
        candidate_params["take_profit_type"] = "date"

        metrics = _run_exact_seasonal_metrics(candles, candidate_params, runtime_candles=runtime_candles)
        rank = rank_best_pair_metrics(metrics)
        if best_rank is None or rank > best_rank:
            best_rank = rank
            best_period = {
                "start": {"month": entry_month, "day": entry_day},
                "end": {"month": exit_month, "day": exit_day},
            }
            best_params = candidate_params
        _report_best_pair_progress(progress_callback, 38.0 + (56.0 * index / max(total_exact, 1)), f"Evaluando candidatos exactos {index}/{total_exact}")

    if best_period is None or best_params is None:
        raise ValueError("No se pudo resolver un mejor par valido para el tramo visible")

    _report_best_pair_progress(progress_callback, 96.0, "Generando visualizacion final")
    final_result = _run_exact_seasonal_backtest(candles, best_params, include_visualization=True, runtime_candles=runtime_candles)
    serialized = serialize_backtest_result(final_result, candles)
    serialized["metrics"] = _build_temporality_metrics_from_result(final_result, best_params)
    _report_best_pair_progress(progress_callback, 100.0, "Mejor par resuelto")
    return {
        "period": best_period,
        "parameters": {
            "entry_month": best_period["start"]["month"],
            "entry_day": best_period["start"]["day"],
            "take_profit_month": best_period["end"]["month"],
            "take_profit_day": best_period["end"]["day"],
        },
        "metrics": serialized["metrics"],
        "visualization": build_visualization_payload(candles, serialized),
    }


def _run_exact_seasonal_metrics(candles: list[Candle], params: dict[str, Any], *, runtime_candles: list[dict[str, Any]] | None = None) -> dict[str, Any]:
    result = _run_exact_seasonal_backtest(candles, params, include_visualization=False, runtime_candles=runtime_candles)
    return _build_temporality_metrics_from_result(result, params)


def _build_temporality_metrics_from_result(result: BacktestResult, params: dict[str, Any]) -> dict[str, Any]:
    annualized_profit_pct = _compute_exact_annualized_profit_pct(result.trades, params)
    standard_deviation_pct = _compute_trade_return_std_dev_pct(result.trades, params)
    period_day_count = _resolve_exact_seasonal_span_days(params)
    metrics = {
        "initial_capital": sanitize_number(result.initial_capital),
        "final_equity": sanitize_number(result.final_equity),
        "net_profit": sanitize_number(result.net_profit),
        "net_profit_pct": sanitize_number(result.net_profit_pct),
        "annualized_profit_pct": sanitize_number(annualized_profit_pct),
        "max_drawdown_pct": sanitize_number(result.max_drawdown_pct),
        "total_trades": int(result.total_trades),
        "winning_trades": int(result.winning_trades),
        "losing_trades": int(result.losing_trades),
        "win_rate_pct": sanitize_number(result.win_rate_pct),
        "profit_factor": sanitize_number(result.profit_factor),
        "standard_deviation_pct": sanitize_number(standard_deviation_pct),
        "std_dev_score_enabled": bool(params.get("std_dev_score_enabled", False)),
        "avg_trade_pnl": sanitize_number(result.avg_trade_pnl),
        "return_over_drawdown": sanitize_number(result.return_over_drawdown),
        "period_day_count": period_day_count,
    }
    metrics["score"] = sanitize_number(compute_temporality_score(metrics))
    return metrics


def compute_temporality_score(metrics: dict[str, Any], *, min_trades: int = TEMPORALITY_SCORE_MIN_TRADES) -> float:
    annualized_profit_pct = _coerce_score_number(metrics.get("annualized_profit_pct"), default=math.nan)
    net_profit_pct = _coerce_score_number(metrics.get("net_profit_pct"))
    profit_basis = annualized_profit_pct if math.isfinite(annualized_profit_pct) else net_profit_pct
    max_drawdown_pct = max(_coerce_score_number(metrics.get("max_drawdown_pct")), 0.0)
    profit_factor = _coerce_score_number(metrics.get("profit_factor"), allow_infinite=True)
    standard_deviation_pct = max(_coerce_score_number(metrics.get("standard_deviation_pct")), 0.0)
    std_dev_score_enabled = bool(metrics.get("std_dev_score_enabled", False))
    total_trades = max(int(metrics.get("total_trades") or 0), 0)
    period_day_count = max(int(metrics.get("period_day_count") or 0), 0)

    score = (
        TEMPORALITY_SCORE_PROFIT_WEIGHT * profit_basis
        + TEMPORALITY_SCORE_PROFIT_FACTOR_WEIGHT * capped_profit_factor(profit_factor) * 100
        - TEMPORALITY_SCORE_DRAWDOWN_WEIGHT * max_drawdown_pct
        + TEMPORALITY_SCORE_TRADE_BONUS_WEIGHT * min(total_trades, TEMPORALITY_SCORE_TRADE_BONUS_CAP)
        - TEMPORALITY_SCORE_DAY_PENALTY_WEIGHT * period_day_count
    )
    if net_profit_pct <= 0:
        score -= 15.0
    if profit_factor < 1.0:
        score -= 10.0
    if std_dev_score_enabled:
        score -= TEMPORALITY_SCORE_STD_DEV_WEIGHT * standard_deviation_pct
    if min_trades > 0 and total_trades < min_trades:
        score -= (min_trades - total_trades) * 1.5
    return round(score, 8)


def capped_profit_factor(value: Any) -> float:
    numeric = _coerce_score_number(value, allow_infinite=True)
    if math.isinf(numeric):
        return 3.0
    return min(numeric, 3.0)


def _coerce_score_number(value: Any, *, default: float = 0.0, allow_infinite: bool = False) -> float:
    if value is None:
        return default
    try:
        numeric = float(value)
    except (TypeError, ValueError):
        return default
    if math.isinf(numeric):
        return numeric if allow_infinite else default
    if not math.isfinite(numeric):
        return default
    return numeric


def _resolve_weighted_average_intensity(params: dict[str, Any]) -> float:
    try:
        numeric = float(params.get("weighted_average_intensity", 0) or 0)
    except (TypeError, ValueError):
        return 0.0
    return max(0.0, min(100.0, numeric))


def _resolve_trade_calendar_year(trade: Trade) -> int | None:
    for raw_value in (trade.exit_timestamp, trade.entry_timestamp):
        normalized = str(raw_value or "").strip().replace("Z", "+00:00")
        if not normalized:
            continue
        try:
            return datetime.fromisoformat(normalized).year
        except ValueError:
            continue
    return None


def _build_recency_weight_map(years: list[int], intensity_pct: float) -> dict[int, float]:
    if len(years) <= 1 or intensity_pct <= 0:
        return {year: 1.0 for year in years}

    ordered_years = sorted(years)
    recent_years = ordered_years[-min(5, len(ordered_years)) :]
    older_years = ordered_years[: max(0, len(ordered_years) - len(recent_years))]
    alpha = intensity_pct / 100.0
    uniform_share = 1.0 / len(ordered_years)
    recent_pattern = [float(2 ** index) for index, _year in enumerate(recent_years)]
    recent_pattern_total = sum(recent_pattern)
    aggressive_recent_share = 0.9 if older_years else 1.0
    aggressive_older_share = max(0.0, 1.0 - aggressive_recent_share)
    aggressive_share_by_year: dict[int, float] = {}

    for year in older_years:
        aggressive_share_by_year[year] = aggressive_older_share / max(len(older_years), 1)
    for index, year in enumerate(recent_years):
        aggressive_share_by_year[year] = (recent_pattern[index] / recent_pattern_total) * aggressive_recent_share

    return {
        year: (((1.0 - alpha) * uniform_share) + (alpha * aggressive_share_by_year.get(year, 0.0))) * len(ordered_years)
        for year in ordered_years
    }


def _compute_exact_annualized_profit_pct(trades: list[Trade], params: dict[str, Any]) -> float | None:
    if not trades:
        return None
    span_days = _resolve_exact_seasonal_span_days(params)
    if span_days is None or span_days <= 0:
        return None

    weighted_returns: list[tuple[float, int | None]] = []
    for trade in trades:
        trade_return_pct = compute_trade_return_pct(trade)
        if trade_return_pct is not None and math.isfinite(trade_return_pct):
            weighted_returns.append((trade_return_pct, _resolve_trade_calendar_year(trade)))
    if not weighted_returns:
        return None

    weighted_average_enabled = bool(params.get("weighted_average_enabled", False))
    weighted_average_intensity = _resolve_weighted_average_intensity(params)
    if weighted_average_enabled and weighted_average_intensity > 0:
        years = sorted({year for _trade_return_pct, year in weighted_returns if year is not None})
        weights_by_year = _build_recency_weight_map(years, weighted_average_intensity)
        weighted_total = 0.0
        total_weight = 0.0
        for trade_return_pct, year in weighted_returns:
            weight = weights_by_year.get(year, 1.0)
            weighted_total += trade_return_pct * weight
            total_weight += weight
        average_return_pct = weighted_total / total_weight if total_weight > 0 else 0.0
    else:
        average_return_pct = sum(trade_return_pct for trade_return_pct, _year in weighted_returns) / len(weighted_returns)

    period_return = average_return_pct / 100.0
    if period_return <= -1:
        return -100.0
    return (math.pow(1 + period_return, 365 / span_days) - 1) * 100.0


def _compute_trade_return_std_dev_pct(trades: list[Trade], params: dict[str, Any]) -> float | None:
    weighted_returns: list[tuple[float, int | None]] = []
    for trade in trades:
        trade_return_pct = compute_trade_return_pct(trade)
        if trade_return_pct is not None and math.isfinite(trade_return_pct):
            weighted_returns.append((trade_return_pct, _resolve_trade_calendar_year(trade)))
    if not weighted_returns:
        return None
    if len(weighted_returns) == 1:
        return 0.0

    weighted_average_enabled = bool(params.get("weighted_average_enabled", False))
    weighted_average_intensity = _resolve_weighted_average_intensity(params)
    if weighted_average_enabled and weighted_average_intensity > 0:
        years = sorted({year for _trade_return_pct, year in weighted_returns if year is not None})
        weights_by_year = _build_recency_weight_map(years, weighted_average_intensity)
    else:
        weights_by_year = {}

    weighted_total = 0.0
    total_weight = 0.0
    for trade_return_pct, year in weighted_returns:
        weight = weights_by_year.get(year, 1.0)
        weighted_total += trade_return_pct * weight
        total_weight += weight
    if total_weight <= 0:
        return None

    average_return = weighted_total / total_weight
    variance = sum((weights_by_year.get(year, 1.0)) * math.pow(value - average_return, 2) for value, year in weighted_returns) / total_weight
    return math.sqrt(max(variance, 0.0))


def _resolve_exact_seasonal_span_days(params: dict[str, Any]) -> int | None:
    calendar_dates = [str(value).strip() for value in params.get("allowed_calendar_dates", []) if str(value).strip()]
    if not calendar_dates:
        return None
    start = _parse_month_day_value(calendar_dates[0])
    if start is None:
        return None

    if str(params.get("take_profit_type") or "").lower() == "date":
        end_month = params.get("take_profit_start_month")
        end_day = params.get("take_profit_start_day")
        if end_month is None or end_day is None:
            return None
        end = (int(end_month), int(end_day))
    elif str(params.get("stop_loss_type") or "").lower() == "date":
        end_month = params.get("stop_loss_start_month")
        end_day = params.get("stop_loss_start_day")
        if end_month is None or end_day is None:
            return None
        end = (int(end_month), int(end_day))
    else:
        return None

    start_date = date(2023, start[0], start[1])
    end_year = 2023
    if (end[0], end[1]) < (start[0], start[1]):
        end_year = 2024
    end_date = date(end_year, end[0], end[1])
    return (end_date - start_date).days + 1


def rank_best_pair_metrics(metrics: dict[str, Any]) -> tuple[float, float, float]:
    return (
        float(metrics.get("score") or 0.0),
        float(metrics.get("annualized_profit_pct") or 0.0),
        float(metrics.get("profit_factor") or 0.0),
    )


def _run_exact_seasonal_backtest(candles: list[Candle], params: dict[str, Any], *, include_visualization: bool, runtime_candles: list[dict[str, Any]] | None = None) -> BacktestResult:
    runtime_candles = runtime_candles or [_to_runtime_candle(candle) for candle in candles]
    if len(runtime_candles) < 2:
        raise ValueError("Not enough candles for backtesting with current parameter set")

    use_longs = bool(params.get("use_longs", True))
    use_shorts = bool(params.get("use_shorts", False))
    if use_longs == use_shorts:
        raise ValueError("La seasonal debe definir una sola direccion")

    equity = DEFAULT_INITIAL_CAPITAL
    peak_equity = equity
    max_drawdown_pct = 0.0
    position = 0
    quantity = 0.0
    entry_price = 0.0
    entry_timestamp = ""
    entry_close_time = 0
    entry_equity = 0.0
    entry_index = -1
    trades: list[Trade] = []
    equity_curve: list[EquityPoint] = []

    start_index = 1
    if include_visualization and candles:
        equity_curve.append(EquityPoint(timestamp=candles[0].timestamp, equity=equity))

    for index in range(start_index, len(candles)):
        candle = candles[index]
        runtime_candle = runtime_candles[index]
        previous_runtime_candle = runtime_candles[index - 1] if index > 0 else None
        close = float(candle.close)
        close_time = int(runtime_candle["close_time"])

        if position != 0:
            take_profit_hit, take_profit_reason = _check_exact_exit_rule(
                params,
                prefix="take_profit",
                position=position,
                entry_price=entry_price,
                entry_close_time=entry_close_time,
                entry_index=entry_index,
                current_index=index,
                current_close=close,
                previous_runtime_candle=previous_runtime_candle,
                current_runtime_candle=runtime_candle,
            )
            stop_loss_hit, stop_loss_reason = _check_exact_exit_rule(
                params,
                prefix="stop_loss",
                position=position,
                entry_price=entry_price,
                entry_close_time=entry_close_time,
                entry_index=entry_index,
                current_index=index,
                current_close=close,
                previous_runtime_candle=previous_runtime_candle,
                current_runtime_candle=runtime_candle,
            )

            if take_profit_hit or stop_loss_hit:
                equity, trade = _close_trade(
                    entry_equity,
                    position,
                    quantity,
                    entry_price,
                    close,
                    entry_timestamp,
                    candle.timestamp,
                    DEFAULT_COMMISSION_PCT,
                    take_profit_reason if take_profit_hit else stop_loss_reason,
                )
                trades.append(trade)
                position = 0
                quantity = 0.0
                entry_price = 0.0
                entry_timestamp = ""
                entry_close_time = 0
                entry_equity = 0.0
                entry_index = -1

        if position == 0 and _exact_seasonal_entry_triggered(previous_runtime_candle, runtime_candle, params):
            position = 1 if use_longs else -1
            entry_price = close
            entry_timestamp = candle.timestamp
            entry_close_time = close_time
            entry_index = index
            quantity = _position_size(equity, entry_price, DEFAULT_COMMISSION_PCT)
            entry_equity = equity - _entry_commission(quantity, entry_price, DEFAULT_COMMISSION_PCT)
            equity = entry_equity

        mark_equity = equity if position == 0 else _mark_to_market(entry_equity, position, quantity, entry_price, close)
        peak_equity = max(peak_equity, mark_equity)
        max_drawdown_pct = max(max_drawdown_pct, _drawdown_pct(peak_equity, mark_equity))
        equity = mark_equity
        if include_visualization:
            equity_curve.append(EquityPoint(timestamp=candle.timestamp, equity=equity))

    if position != 0:
        last_candle = candles[-1]
        equity, trade = _close_trade(
            entry_equity,
            position,
            quantity,
            entry_price,
            float(last_candle.close),
            entry_timestamp,
            last_candle.timestamp,
            DEFAULT_COMMISSION_PCT,
            "end_of_data",
        )
        trades.append(trade)
        if include_visualization:
            if equity_curve:
                equity_curve[-1] = EquityPoint(timestamp=last_candle.timestamp, equity=equity)
            else:
                equity_curve.append(EquityPoint(timestamp=last_candle.timestamp, equity=equity))

    winning_trades = sum(1 for trade in trades if trade.net_pnl > 0)
    losing_trades = sum(1 for trade in trades if trade.net_pnl < 0)
    gross_profit = sum(trade.net_pnl for trade in trades if trade.net_pnl > 0)
    gross_loss = abs(sum(trade.net_pnl for trade in trades if trade.net_pnl < 0))
    profit_factor = gross_profit / gross_loss if gross_loss > 0 else float("inf")
    final_equity = equity
    net_profit = final_equity - DEFAULT_INITIAL_CAPITAL
    total_trades = len(trades)
    win_rate_pct = 0.0 if total_trades == 0 else winning_trades / total_trades * 100
    avg_trade_pnl = 0.0 if total_trades == 0 else net_profit / total_trades
    return_over_drawdown = 0.0 if max_drawdown_pct == 0 else (net_profit / DEFAULT_INITIAL_CAPITAL * 100) / max_drawdown_pct

    return BacktestResult(
        parameters=dict(params),
        initial_capital=DEFAULT_INITIAL_CAPITAL,
        final_equity=final_equity,
        net_profit=net_profit,
        net_profit_pct=(net_profit / DEFAULT_INITIAL_CAPITAL) * 100,
        max_drawdown_pct=max_drawdown_pct,
        total_trades=total_trades,
        winning_trades=winning_trades,
        losing_trades=losing_trades,
        win_rate_pct=win_rate_pct,
        profit_factor=profit_factor,
        avg_trade_pnl=avg_trade_pnl,
        return_over_drawdown=return_over_drawdown,
        equity_curve=equity_curve,
        trades=trades,
    )


def _exact_seasonal_entry_triggered(previous_candle: dict[str, Any] | None, current_candle: dict[str, Any], params: dict[str, Any]) -> bool:
    current_close_time = int(current_candle["close_time"])
    if not _custom_entry_filters_allow_trading(current_close_time, params, include_calendar_dates=False):
        return False
    current_date = datetime.fromtimestamp(current_close_time / 1000, tz=UTC).date()
    previous_date = datetime.fromtimestamp(int(previous_candle["close_time"]) / 1000, tz=UTC).date() if previous_candle is not None else None
    calendar_dates = [str(value).strip() for value in params.get("allowed_calendar_dates", []) if str(value).strip()]
    for raw_rule in calendar_dates:
        parsed = _parse_month_day_value(raw_rule)
        if parsed is None:
            continue
        month, day = parsed
        for candidate_year in (current_date.year - 1, current_date.year):
            target_date = _scheduled_calendar_date(candidate_year, month, day)
            if target_date is None:
                continue
            if previous_date is None:
                if current_date == target_date:
                    return True
                continue
            if previous_date < target_date <= current_date:
                return True
    return False


def _check_exact_exit_rule(
    params: dict[str, Any],
    *,
    prefix: str,
    position: int,
    entry_price: float,
    entry_close_time: int,
    entry_index: int,
    current_index: int,
    current_close: float,
    previous_runtime_candle: dict[str, Any] | None,
    current_runtime_candle: dict[str, Any],
) -> tuple[bool, str]:
    rule_type = str(params.get(f"{prefix}_type") or "none").lower()
    if rule_type == "none" or position == 0:
        return False, ""

    if rule_type == "date":
        current_date = datetime.fromtimestamp(int(current_runtime_candle["close_time"]) / 1000, tz=UTC).date()
        previous_date = datetime.fromtimestamp(int(previous_runtime_candle["close_time"]) / 1000, tz=UTC).date() if previous_runtime_candle else None
        start_rule, end_rule = _extract_custom_exit_window(params, prefix)
        if _matches_exit_date_window(previous_date, current_date, start_rule, end_rule):
            return True, f"Salida por {prefix.replace('_', ' ')} en ventana {_format_exact_date_window(start_rule, end_rule)}"
        return False, ""

    raw_value = float(params.get(f"{prefix}_value", 0.0) or 0.0)
    if rule_type == "bars":
        if raw_value <= 0:
            return False, ""
        bars_since_entry = current_index - entry_index
        if bars_since_entry >= int(raw_value):
            return True, f"Salida por {prefix.replace('_', ' ')} tras {int(raw_value)} velas"
        return False, ""

    if rule_type == "price_pct":
        if raw_value <= 0 or entry_price <= 0:
            return False, ""
        price_ratio = (current_close - entry_price) / entry_price
        threshold = raw_value / 100.0
        if prefix == "take_profit":
            hit = price_ratio >= threshold if position > 0 else -price_ratio >= threshold
        else:
            hit = price_ratio <= -threshold if position > 0 else -price_ratio <= -threshold
        if hit:
            return True, f"Salida por {prefix.replace('_', ' ')} de {raw_value:.2f}%"
        return False, ""

    if rule_type == "parameter":
        return False, ""

    return False, ""


def _parse_month_day_from_timestamp(value: str) -> tuple[int, int] | None:
    normalized = str(value).strip().replace("Z", "+00:00")
    try:
        parsed = datetime.fromisoformat(normalized)
    except ValueError:
        return None
    return parsed.month, parsed.day


def _format_exact_date_window(start_rule: dict[str, Any], end_rule: dict[str, Any]) -> str:
    start_label = _format_exact_month_day(start_rule)
    end_label = _format_exact_month_day(end_rule)
    if not start_label or not end_label:
        return ""
    if start_label == end_label:
        return start_label
    return f"{start_label} a {end_label}"


def _format_exact_month_day(rule: dict[str, Any]) -> str:
    month = rule.get("month")
    day = rule.get("day")
    if month is None or day is None:
        return ""
    return f"{int(month):02d}-{int(day):02d}"


def _build_best_pair_calendar_days() -> list[tuple[int, int]]:
    days: list[tuple[int, int]] = []
    for month in range(1, 13):
        next_month = date(2025, 1, 1) if month == 12 else date(2024, month + 1, 1)
        month_last_day = (next_month - date.resolution).day
        for day_value in range(1, month_last_day + 1):
            if month == 2 and day_value == 29:
                continue
            days.append((month, day_value))
    return days


def _build_best_pair_heuristic_returns(candles: list[Candle], calendar_days: list[tuple[int, int]]) -> list[float]:
    values_by_day: dict[tuple[int, int], list[float]] = {day: [] for day in calendar_days}
    candles_by_year: dict[int, list[Candle]] = {}
    for candle in candles:
        parsed = _parse_timestamp(candle.timestamp)
        candles_by_year.setdefault(parsed.year, []).append(candle)
    for rows in candles_by_year.values():
        ordered = sorted(rows, key=lambda candle: candle.timestamp)
        for index in range(1, len(ordered)):
            previous = ordered[index - 1]
            current = ordered[index]
            if previous.close <= 0:
                continue
            current_date = _parse_timestamp(current.timestamp)
            key = (current_date.month, current_date.day)
            if key not in values_by_day:
                continue
            daily_return = current.close / previous.close - 1
            if math.isfinite(daily_return):
                values_by_day[key].append(daily_return)
    return [sum(values_by_day[day]) / len(values_by_day[day]) if values_by_day[day] else 0.0 for day in calendar_days]


def _build_best_pair_prefix_sums(returns_by_day: list[float]) -> list[float]:
    doubled = returns_by_day + returns_by_day
    prefix = [0.0]
    for value in doubled:
        prefix.append(prefix[-1] + value)
    return prefix


def _build_best_pair_coarse_candidates(
    calendar_days: list[tuple[int, int]],
    heuristic_prefix: list[float],
    progress_callback: Callable[[float, str], None] | None,
    *,
    entry_quarter: int | None = None,
) -> list[dict[str, Any]]:
    coarse_candidates: list[dict[str, Any]] = []
    entry_indices = [
        index
        for index in range(0, len(calendar_days), BEST_PAIR_COARSE_STEP_DAYS)
        if _best_pair_entry_allowed(calendar_days[index][0], entry_quarter)
    ]
    hold_values = list(range(BEST_PAIR_MIN_HOLD_DAYS, BEST_PAIR_MAX_HOLD_DAYS + 1, BEST_PAIR_COARSE_STEP_DAYS))
    total = max(len(entry_indices) * len(hold_values), 1)
    processed = 0

    for entry_index in entry_indices:
        for hold_days in hold_values:
            exit_index = (entry_index + hold_days) % len(calendar_days)
            score = _score_best_pair_heuristic(entry_index, hold_days, heuristic_prefix)
            coarse_candidates.append(
                {
                    "entry_index": entry_index,
                    "exit_index": exit_index,
                    "hold_days": hold_days,
                    "score": score,
                    "entry": {"month": calendar_days[entry_index][0], "day": calendar_days[entry_index][1]},
                    "exit": {"month": calendar_days[exit_index][0], "day": calendar_days[exit_index][1]},
                }
            )
            processed += 1
            if processed % 120 == 0 or processed == total:
                _report_best_pair_progress(progress_callback, 6.0 + (20.0 * processed / total), f"Prefiltrando pares gruesos {processed}/{total}")

    coarse_candidates.sort(key=lambda item: item["score"], reverse=True)
    return coarse_candidates[:BEST_PAIR_COARSE_PREFILTER_LIMIT]


def _build_best_pair_refined_candidates(
    coarse_candidates: list[dict[str, Any]],
    calendar_days: list[tuple[int, int]],
    heuristic_prefix: list[float],
    progress_callback: Callable[[float, str], None] | None,
    *,
    entry_quarter: int | None = None,
) -> list[dict[str, Any]]:
    candidate_map: dict[tuple[int, int], dict[str, Any]] = {}
    total = max(len(coarse_candidates), 1)
    for candidate_index, candidate in enumerate(coarse_candidates, start=1):
        for entry_delta in range(-BEST_PAIR_REFINE_RADIUS_DAYS, BEST_PAIR_REFINE_RADIUS_DAYS + 1):
            refined_entry_index = (candidate["entry_index"] + entry_delta) % len(calendar_days)
            if not _best_pair_entry_allowed(calendar_days[refined_entry_index][0], entry_quarter):
                continue
            for hold_delta in range(-BEST_PAIR_REFINE_RADIUS_DAYS, BEST_PAIR_REFINE_RADIUS_DAYS + 1):
                refined_hold_days = candidate["hold_days"] + hold_delta
                if refined_hold_days < BEST_PAIR_MIN_HOLD_DAYS or refined_hold_days > BEST_PAIR_MAX_HOLD_DAYS:
                    continue
                refined_exit_index = (refined_entry_index + refined_hold_days) % len(calendar_days)
                candidate_key = (refined_entry_index, refined_hold_days)
                candidate_map[candidate_key] = {
                    "entry_index": refined_entry_index,
                    "exit_index": refined_exit_index,
                    "hold_days": refined_hold_days,
                    "score": _score_best_pair_heuristic(refined_entry_index, refined_hold_days, heuristic_prefix),
                    "entry": calendar_days[refined_entry_index],
                    "exit": calendar_days[refined_exit_index],
                }
        _report_best_pair_progress(progress_callback, 28.0 + (8.0 * candidate_index / total), f"Refinando vecindades {candidate_index}/{total}")

    ranked = sorted(candidate_map.values(), key=lambda item: item["score"], reverse=True)
    return ranked[:BEST_PAIR_EXACT_EVAL_LIMIT]


def _score_best_pair_heuristic(entry_index: int, hold_days: int, heuristic_prefix: list[float]) -> float:
    start = entry_index + 1
    end = entry_index + hold_days
    return heuristic_prefix[end + 1] - heuristic_prefix[start]


def _parse_timestamp(value: str) -> datetime:
    return datetime.fromisoformat(str(value).strip().replace("Z", "+00:00"))


def _report_best_pair_progress(progress_callback: Callable[[float, str], None] | None, progress_pct: float, message: str) -> None:
    if progress_callback is None:
        return
    progress_callback(max(0.0, min(100.0, progress_pct)), message)


def _best_pair_entry_allowed(month: int, entry_quarter: int | None) -> bool:
        if entry_quarter is None:
            return True
        if entry_quarter == 1:
            return month in {1, 2, 3}
        if entry_quarter == 2:
            return month in {4, 5, 6}
        if entry_quarter == 3:
            return month in {7, 8, 9}
        if entry_quarter == 4:
            return month in {10, 11, 12}
        return True


class BestPairSearchRunner:
    def __init__(self) -> None:
        self._tasks: dict[str, dict[str, Any]] = {}
        self._lock = threading.Lock()

    def start_search(self, candles: list[Candle], base_params: dict[str, Any], entry_quarter: int | None = None) -> dict[str, Any]:
        task_id = uuid.uuid4().hex
        task = {
            "id": task_id,
            "status": "pending",
            "progress_pct": 0.0,
            "message": "Preparando busqueda",
            "result": None,
            "error": "",
        }
        with self._lock:
            self._tasks[task_id] = task

        thread = threading.Thread(target=self._run_search, args=(task_id, list(candles), dict(base_params), entry_quarter), name=f"best-pair-{task_id}", daemon=True)
        thread.start()
        return dict(task)

    def get_task(self, task_id: str) -> dict[str, Any] | None:
        with self._lock:
            task = self._tasks.get(task_id)
            return dict(task) if task is not None else None

    def _update_task(self, task_id: str, **updates: Any) -> None:
        with self._lock:
            if task_id not in self._tasks:
                return
            self._tasks[task_id] = {**self._tasks[task_id], **updates}

    def _run_search(self, task_id: str, candles: list[Candle], base_params: dict[str, Any], entry_quarter: int | None) -> None:
        self._update_task(task_id, status="running", progress_pct=1.0, message="Iniciando busqueda")

        def progress(progress_pct: float, message: str) -> None:
            self._update_task(task_id, status="running", progress_pct=progress_pct, message=message)

        try:
            result = find_best_exact_seasonal_pair(candles, base_params, progress_callback=progress, entry_quarter=entry_quarter)
            self._update_task(task_id, status="completed", progress_pct=100.0, message="Mejor par resuelto", result=result)
        except Exception as exc:
            self._update_task(task_id, status="failed", error=str(exc), message=str(exc))


def serialize_backtest_result(result: Any, candles: list[Candle]) -> dict[str, Any]:
    return {
        "parameters": dict(result.parameters),
        "metrics": {
            "initial_capital": sanitize_number(result.initial_capital),
            "final_equity": sanitize_number(result.final_equity),
            "net_profit": sanitize_number(result.net_profit),
            "net_profit_pct": sanitize_number(result.net_profit_pct),
            "max_drawdown_pct": sanitize_number(result.max_drawdown_pct),
            "total_trades": int(result.total_trades),
            "winning_trades": int(result.winning_trades),
            "losing_trades": int(result.losing_trades),
            "win_rate_pct": sanitize_number(result.win_rate_pct),
            "profit_factor": sanitize_number(result.profit_factor),
            "avg_trade_pnl": sanitize_number(result.avg_trade_pnl),
            "return_over_drawdown": sanitize_number(result.return_over_drawdown),
        },
        "equity_curve": [
            {
                "timestamp": point.timestamp,
                "equity": sanitize_number(point.equity),
            }
            for point in getattr(result, "equity_curve", [])
        ],
        "trades": [
            {
                "side": trade.side,
                "entry_timestamp": trade.entry_timestamp,
                "exit_timestamp": trade.exit_timestamp,
                "entry_price": sanitize_number(trade.entry_price),
                "exit_price": sanitize_number(trade.exit_price),
                "net_pnl": sanitize_number(trade.net_pnl),
                "return_pct": sanitize_number(compute_trade_return_pct(trade)),
                "reason": trade.reason,
            }
            for trade in getattr(result, "trades", [])
        ],
        "candles": [
            {
                "timestamp": candle.timestamp,
                "open": sanitize_number(candle.open),
                "high": sanitize_number(candle.high),
                "low": sanitize_number(candle.low),
                "close": sanitize_number(candle.close),
                "volume": sanitize_number(candle.volume),
            }
            for candle in candles
        ],
    }


def sanitize_number(value: Any) -> float | None:
    if value is None:
        return None
    number = float(value)
    if not math.isfinite(number):
        return None
    return round(number, 8)


def exclude_test_only_year_candles(candles: list[Candle], excluded_years: set[int] | None = None) -> list[Candle]:
    blocked_years = excluded_years or SEASONAL_TEST_ONLY_YEARS
    filtered: list[Candle] = []
    for candle in candles:
        try:
            candle_year = datetime.fromisoformat(str(candle.timestamp).strip().replace("Z", "+00:00")).year
        except ValueError:
            filtered.append(candle)
            continue
        if candle_year in blocked_years:
            continue
        filtered.append(candle)
    return filtered


def compute_trade_return_pct(trade: Trade) -> float | None:
    quantity = float(getattr(trade, "quantity", 0.0) or 0.0)
    entry_price = float(getattr(trade, "entry_price", 0.0) or 0.0)
    net_pnl = float(getattr(trade, "net_pnl", 0.0) or 0.0)
    notional = quantity * entry_price
    if notional <= 0:
        return None
    return (net_pnl / notional) * 100.0


def rank_backtest_result(result: dict[str, Any]) -> tuple[float, float, float]:
    metrics = result["metrics"]
    return (
        float(metrics.get("return_over_drawdown") or 0.0),
        float(metrics.get("net_profit_pct") or 0.0),
        float(metrics.get("profit_factor") or 0.0),
    )


class BacktestJobRunner:
    def __init__(self, database_url: str) -> None:
        self._database_url = database_url
        self._threads: dict[str, threading.Thread] = {}
        self._lock = threading.Lock()
        mark_inflight_backtest_jobs_interrupted(database_url)

    def create_job(self, payload: dict[str, Any], *, owner_user_id: int) -> dict[str, Any]:
        normalized = normalize_job_payload({**payload, "database_url": self._database_url})
        requested_parameters, combinations, reference_job = build_parameter_space(
            self._database_url,
            normalized["algorithm_id"],
            str(normalized["dataset"].get("id") or ""),
            owner_user_id,
            normalized["parameters"],
        )
        job_id = uuid.uuid4().hex
        request_payload = {
            **normalized,
            "parameters": requested_parameters,
            "combination_count": len(combinations),
            "best_reference_job_id": (reference_job or {}).get("id"),
        }
        create_backtest_job(
            self._database_url,
            job_id=job_id,
            owner_user_id=owner_user_id,
            algorithm_id=normalized["algorithm_id"],
            dataset=normalized["dataset"],
            request_payload=request_payload,
        )
        thread = threading.Thread(target=self._run_job, args=(job_id, owner_user_id, combinations), name=f"backtest-job-{job_id}", daemon=True)
        with self._lock:
            self._threads[job_id] = thread
        thread.start()
        job = get_backtest_job(self._database_url, job_id, owner_user_id=owner_user_id)
        if job is None:
            raise ValueError("No se pudo crear el job de backtesting")
        return job

    def promote_job(self, job_id: str, *, owner_user_id: int, custom_name: str = "") -> dict[str, Any]:
        job = get_backtest_job(self._database_url, job_id, owner_user_id=owner_user_id)
        if job is None:
            raise ValueError("Job no encontrado")
        if job["status"] != "completed":
            raise ValueError("Solo puedes guardar un backtest completado")
        if job.get("created_algorithm_slug"):
            existing = get_backtest_job(self._database_url, job_id, owner_user_id=owner_user_id)
            if existing is not None and existing.get("created_algorithm_slug"):
                slug = str(existing["created_algorithm_slug"])
                raise ValueError(f"Este job ya fue guardado como variante: {slug}")
        dataset = job["dataset"]
        if dataset.get("asset_class") != "crypto":
            raise ValueError("Solo los datasets crypto pueden promocionarse al runtime de alertas actual")
        result = job.get("result") or {}
        best_result = result.get("best_result") or {}
        parameters = best_result.get("parameters")
        if not parameters:
            raise ValueError("El job no tiene parametros finales para guardar")
        algorithm_spec = resolve_algorithm_spec(self._database_url, str(job["algorithm_id"]))
        timestamp_suffix = datetime.now(UTC).strftime("%Y%m%d%H%M%S")
        symbol = str(dataset["symbol"])
        default_name = f"{algorithm_spec['name']} {symbol} Backtest {timestamp_suffix}"
        algorithm = create_algorithm_variant(
            self._database_url,
            source_job_id=job_id,
            owner_user_id=owner_user_id,
            slug=f"{job['algorithm_id']}-{symbol.lower()}-bt-{timestamp_suffix}",
            name=(custom_name.strip() or default_name),
            description=f"Variante creada desde backtesting sobre {symbol} {dataset['timeframe']}.",
            symbol=symbol,
            timeframe=str(dataset["timeframe"]),
            market=str(dataset["market"]),
            engine_name=str(algorithm_spec["engine_name"]),
            history_limit=int(algorithm_spec["history_limit"]),
            params=dict(parameters),
            metrics=build_promoted_metrics(job),
            parent_slug=str(job["algorithm_id"]),
        )
        return algorithm

    def _run_job(self, job_id: str, owner_user_id: int, combinations: list[dict[str, Any]]) -> None:
        try:
            job = get_backtest_job(self._database_url, job_id, owner_user_id=owner_user_id)
            if job is None:
                return
            request_payload = job["request"]
            algorithm_id = str(job["algorithm_id"])
            algorithm_spec = resolve_algorithm_spec(self._database_url, algorithm_id)
            csv_path = str(request_payload["csv_path"])
            mark_backtest_job_started(self._database_url, job_id)
            update_backtest_job_progress(self._database_url, job_id, 1.0, "Cargando dataset")
            candles = exclude_test_only_year_candles(load_ohlcv_csv(csv_path))
            if not candles:
                raise ValueError("El dataset seleccionado no contiene velas")
            train_test = request_payload["train_test"]
            train_candles = candles
            test_candles: list[Candle] = []
            split_timestamp = ""
            if train_test["enabled"]:
                train_candles, test_candles, split_timestamp = split_train_test_by_percentage(candles, int(train_test["train_percent"]))

            ranked_results: list[dict[str, Any]] = []
            best_train_result: dict[str, Any] | None = None
            total = len(combinations)
            for index, params_dict in enumerate(combinations, start=1):
                progress = 5.0 + (75.0 * (index - 1) / max(total, 1))
                update_backtest_job_progress(
                    self._database_url,
                    job_id,
                    progress,
                    f"Evaluando combinacion {index} de {total}",
                )
                result = run_algorithm_backtest_for_spec(algorithm_spec, train_candles, params_dict)
                ranked_results.append(result)
                ranked_results.sort(key=rank_backtest_result, reverse=True)
                ranked_results = ranked_results[:TOP_RESULT_LIMIT]
                if best_train_result is None or rank_backtest_result(result) > rank_backtest_result(best_train_result):
                    best_train_result = result

            if best_train_result is None:
                raise ValueError("No se pudo calcular ningun resultado de backtesting")

            update_backtest_job_progress(self._database_url, job_id, 82.0, "Consolidando ranking de resultados")

            final_payload: dict[str, Any] = {
                "algorithm": build_algorithm_metadata(algorithm_spec) if "params_class" in algorithm_spec else algorithm_spec,
                "dataset": job["dataset"],
                "combination_count": total,
                "top_results": ranked_results,
                "train_test": {
                    "enabled": bool(train_test["enabled"]),
                    "train_percent": int(train_test["train_percent"]),
                    "split_timestamp": split_timestamp,
                },
            }

            if train_test["enabled"]:
                update_backtest_job_progress(self._database_url, job_id, 84.0, "Evaluando el mejor set sobre testing")
                best_test_result = run_algorithm_backtest_for_spec(algorithm_spec, test_candles, dict(best_train_result["parameters"]))
                final_payload["best_result"] = {
                    "parameters": dict(best_train_result["parameters"]),
                    "train_metrics": dict(best_train_result["metrics"]),
                    "test_metrics": dict(best_test_result["metrics"]),
                    "train_visualization": build_visualization_payload(train_candles, best_train_result),
                    "test_visualization": build_visualization_payload(test_candles, best_test_result),
                    "selection_basis": "train_return_over_drawdown",
                }
            else:
                final_payload["best_result"] = {
                    "parameters": dict(best_train_result["parameters"]),
                    "metrics": dict(best_train_result["metrics"]),
                    "visualization": build_visualization_payload(candles, best_train_result),
                    "selection_basis": "full_history_return_over_drawdown",
                }

            update_backtest_job_progress(self._database_url, job_id, 96.0, "Guardando resultado final")
            complete_backtest_job(self._database_url, job_id, result_payload=final_payload)
        except Exception as exc:
            mark_backtest_job_failed(self._database_url, job_id, str(exc))
        finally:
            with self._lock:
                self._threads.pop(job_id, None)


def build_promoted_metrics(job: dict[str, Any]) -> dict[str, Any]:
    result = job.get("result") or {}
    best_result = result.get("best_result") or {}
    if result.get("train_test", {}).get("enabled"):
        metrics = dict(best_result.get("test_metrics") or {})
        metrics["train_metrics"] = dict(best_result.get("train_metrics") or {})
        metrics["source"] = f"backtest_job:{job['id']}"
        metrics["selection_basis"] = best_result.get("selection_basis")
        return metrics
    metrics = dict(best_result.get("metrics") or {})
    metrics["source"] = f"backtest_job:{job['id']}"
    metrics["selection_basis"] = best_result.get("selection_basis")
    return metrics


def build_visualization_payload(candles: list[Candle], result: dict[str, Any]) -> dict[str, Any]:
    return {
        "candles": list(result.get("candles") or [
            {
                "timestamp": candle.timestamp,
                "open": sanitize_number(candle.open),
                "high": sanitize_number(candle.high),
                "low": sanitize_number(candle.low),
                "close": sanitize_number(candle.close),
                "volume": sanitize_number(candle.volume),
            }
            for candle in candles
        ]),
        "equity_curve": list(result.get("equity_curve") or []),
        "trades": list(result.get("trades") or []),
    }
