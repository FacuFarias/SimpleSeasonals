from __future__ import annotations

from datetime import datetime
import json
import re
from pathlib import Path
from typing import Any

import psycopg
from psycopg.rows import dict_row

from backend.algorithms.registry import default_algorithms


def connect(database_url: str) -> psycopg.Connection:
    return psycopg.connect(database_url, row_factory=dict_row)


def init_db(database_url: str) -> None:
    migration_dir = Path(__file__).resolve().parent / "migrations"
    with connect(database_url) as connection:
        connection.execute(
            """
            CREATE TABLE IF NOT EXISTS schema_migrations (
                version TEXT PRIMARY KEY,
                applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
            )
            """
        )
        applied_versions = {
            str(row["version"])
            for row in connection.execute("SELECT version FROM schema_migrations").fetchall()
        }
        for migration_path in sorted(migration_dir.glob("*.sql")):
            version = migration_path.name
            if version in applied_versions:
                continue
            connection.execute(migration_path.read_text(encoding="utf-8"))
            connection.execute("INSERT INTO schema_migrations (version) VALUES (%s)", (version,))

        connection.execute(
            """
            INSERT INTO telegram_settings (id, enabled, bot_token, chat_id)
            VALUES (1, FALSE, '', '')
            ON CONFLICT (id) DO NOTHING
            """
        )

        legacy_telegram = connection.execute("SELECT chat_id FROM telegram_settings WHERE id = 1").fetchone()
        legacy_chat_id = str((legacy_telegram or {}).get("chat_id") or "").strip()
        if legacy_chat_id:
            connection.execute(
                """
                INSERT INTO telegram_chats (name, chat_id, enabled)
                VALUES (%s, %s, TRUE)
                ON CONFLICT (chat_id) DO NOTHING
                """,
                ("Principal", legacy_chat_id),
            )

        for algorithm in default_algorithms():
            connection.execute(
                """
                INSERT INTO algorithms (
                    slug, name, description, symbol, timeframe, market, engine_name, history_limit, enabled, params_json, metrics_json, source_type, parent_slug
                )
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s::jsonb, %s::jsonb, 'default', NULL)
                ON CONFLICT (slug) DO UPDATE SET
                    name = EXCLUDED.name,
                    description = EXCLUDED.description,
                    symbol = EXCLUDED.symbol,
                    timeframe = EXCLUDED.timeframe,
                    market = EXCLUDED.market,
                    engine_name = EXCLUDED.engine_name,
                    history_limit = EXCLUDED.history_limit,
                    params_json = EXCLUDED.params_json,
                    metrics_json = EXCLUDED.metrics_json,
                    source_type = EXCLUDED.source_type,
                    updated_at = NOW()
                """,
                (
                    algorithm["slug"],
                    algorithm["name"],
                    algorithm["description"],
                    algorithm["symbol"],
                    algorithm["timeframe"],
                    algorithm["market"],
                    algorithm["engine_name"],
                    algorithm["history_limit"],
                    bool(algorithm["enabled"]),
                    json.dumps(algorithm["params"]),
                    json.dumps(algorithm.get("metrics", {})),
                ),
            )
            connection.execute(
                "INSERT INTO algorithm_runtime (algorithm_slug) VALUES (%s) ON CONFLICT (algorithm_slug) DO NOTHING",
                (algorithm["slug"],),
            )

        _ensure_seed_compound_strategy(connection)
        connection.commit()


def list_algorithms(database_url: str) -> list[dict[str, Any]]:
    with connect(database_url) as connection:
        rows = connection.execute(
            """
            SELECT a.*, r.last_action, r.entry_price, r.entry_close_time, r.last_checked_close_time, r.last_signal_close_time, r.last_error, r.updated_at AS runtime_updated_at
            FROM algorithms a
            LEFT JOIN algorithm_runtime r ON r.algorithm_slug = a.slug
            ORDER BY a.symbol, a.name
            """
        ).fetchall()
    return [_algorithm_row_to_dict(row) for row in rows]


def get_enabled_algorithms(database_url: str) -> list[dict[str, Any]]:
    with connect(database_url) as connection:
        rows = connection.execute(
            """
            SELECT a.*, r.last_action, r.entry_price, r.entry_close_time, r.last_checked_close_time, r.last_signal_close_time, r.last_error, r.updated_at AS runtime_updated_at
            FROM algorithms a
            LEFT JOIN algorithm_runtime r ON r.algorithm_slug = a.slug
            WHERE a.enabled = TRUE
            ORDER BY a.slug
            """
        ).fetchall()
    return [_algorithm_row_to_dict(row) for row in rows]


def set_algorithm_enabled(database_url: str, slug: str, enabled: bool) -> dict[str, Any] | None:
    with connect(database_url) as connection:
        current = connection.execute("SELECT source_type, symbol, timeframe, compound_enabled FROM algorithms WHERE slug = %s", (slug,)).fetchone()
        if current is None:
            return None
        if enabled and not bool(current.get("compound_enabled", True)):
            raise ValueError("La temporalidad debe estar habilitada para poder activar notificaciones")
        if enabled and str(current["source_type"] or "") == "custom_builder":
            if not str(current["symbol"] or "").strip() or not str(current["timeframe"] or "").strip():
                raise ValueError("La seasonal debe estar ligada a un activo y timeframe antes de activarse")
        cursor = connection.execute(
            "UPDATE algorithms SET enabled = %s, updated_at = NOW() WHERE slug = %s",
            (enabled, slug),
        )
        connection.commit()
        if cursor.rowcount == 0:
            return None
    for algorithm in list_algorithms(database_url):
        if algorithm["slug"] == slug:
            return algorithm
    return None


def set_algorithm_compound_enabled(database_url: str, slug: str, compound_enabled: bool) -> dict[str, Any] | None:
    with connect(database_url) as connection:
        current = connection.execute("SELECT enabled FROM algorithms WHERE slug = %s", (slug,)).fetchone()
        if current is None:
            return None
        next_enabled = bool(current["enabled"]) if compound_enabled else False
        cursor = connection.execute(
            "UPDATE algorithms SET compound_enabled = %s, enabled = %s, updated_at = NOW() WHERE slug = %s",
            (compound_enabled, next_enabled, slug),
        )
        connection.commit()
        if cursor.rowcount == 0:
            return None
    for algorithm in list_algorithms(database_url):
        if algorithm["slug"] == slug:
            return algorithm
    return None


def create_custom_algorithm(
    database_url: str,
    *,
    name: str,
    description: str,
    symbol: str,
    timeframe: str,
    market: str,
    engine_name: str,
    history_limit: int,
    params: dict[str, Any],
    metrics: dict[str, Any] | None = None,
) -> dict[str, Any]:
    timestamp_suffix = datetime.utcnow().strftime("%Y%m%d%H%M%S")
    slug_base = _slugify_name(name) or engine_name
    slug = f"{slug_base}-{timestamp_suffix}"
    with connect(database_url) as connection:
        connection.execute(
            """
            INSERT INTO algorithms (
                slug, name, description, symbol, timeframe, market, engine_name, history_limit, enabled, params_json, metrics_json, source_type, parent_slug
            )
            VALUES (%s, %s, %s, %s, %s, %s, %s, %s, FALSE, %s::jsonb, %s::jsonb, 'custom_builder', NULL)
            """,
            (slug, name, description, symbol, timeframe, market, engine_name, history_limit, json.dumps(params), json.dumps(metrics or {})),
        )
        connection.execute(
            "INSERT INTO algorithm_runtime (algorithm_slug) VALUES (%s) ON CONFLICT (algorithm_slug) DO NOTHING",
            (slug,),
        )
        connection.commit()
    for algorithm in list_algorithms(database_url):
        if algorithm["slug"] == slug:
            return algorithm
    raise ValueError("No se pudo crear la seasonal")


def update_custom_algorithm(
    database_url: str,
    *,
    slug: str,
    name: str,
    description: str,
    symbol: str,
    timeframe: str,
    market: str,
    history_limit: int,
    params: dict[str, Any],
    metrics: dict[str, Any] | None = None,
) -> dict[str, Any] | None:
    with connect(database_url) as connection:
        current = connection.execute("SELECT source_type FROM algorithms WHERE slug = %s", (slug,)).fetchone()
        if current is None:
            return None
        if str(current["source_type"] or "") != "custom_builder":
            raise ValueError("Solo las estrategias custom pueden editarse desde el builder")
        cursor = connection.execute(
            """
            UPDATE algorithms
            SET name = %s,
                description = %s,
                symbol = %s,
                timeframe = %s,
                market = %s,
                history_limit = %s,
                params_json = %s::jsonb,
                metrics_json = %s::jsonb,
                updated_at = NOW()
            WHERE slug = %s
            """,
            (name, description, symbol, timeframe, market, history_limit, json.dumps(params), json.dumps(metrics or {}), slug),
        )
        connection.commit()
        if cursor.rowcount == 0:
            return None
    for algorithm in list_algorithms(database_url):
        if algorithm["slug"] == slug:
            return algorithm
    return None


def delete_custom_algorithm(database_url: str, slug: str) -> bool:
    with connect(database_url) as connection:
        current = connection.execute("SELECT source_type FROM algorithms WHERE slug = %s", (slug,)).fetchone()
        if current is None:
            return False
        if str(current["source_type"] or "") != "custom_builder":
            raise ValueError("Solo las estrategias custom pueden eliminarse desde el builder")
        connection.execute("DELETE FROM backtest_jobs WHERE algorithm_id = %s", (slug,))
        cursor = connection.execute("DELETE FROM algorithms WHERE slug = %s", (slug,))
        connection.commit()
        return cursor.rowcount > 0


def capture_custom_algorithm_optimization(
    database_url: str,
    *,
    slug: str,
    best_parameters: dict[str, Any],
    optimization_summary: dict[str, Any],
) -> dict[str, Any] | None:
    with connect(database_url) as connection:
        current = connection.execute(
            "SELECT params_json, metrics_json, source_type FROM algorithms WHERE slug = %s",
            (slug,),
        ).fetchone()
        if current is None:
            return None
        if str(current["source_type"] or "") != "custom_builder":
            raise ValueError("Solo las estrategias custom pueden capturar optimizaciones")
        params = dict(_decode_json_value(current["params_json"], {}))
        metrics = dict(_decode_json_value(current["metrics_json"], {}))
        params["best_parameters"] = dict(best_parameters)
        metrics["optimization"] = dict(optimization_summary)
        cursor = connection.execute(
            "UPDATE algorithms SET params_json = %s::jsonb, metrics_json = %s::jsonb, updated_at = NOW() WHERE slug = %s",
            (json.dumps(params), json.dumps(metrics), slug),
        )
        connection.commit()
        if cursor.rowcount == 0:
            return None
    for algorithm in list_algorithms(database_url):
        if algorithm["slug"] == slug:
            return algorithm
    return None


def create_algorithm_variant(
    database_url: str,
    *,
    source_job_id: str,
    slug: str,
    name: str,
    description: str,
    symbol: str,
    timeframe: str,
    market: str,
    engine_name: str,
    history_limit: int,
    params: dict[str, Any],
    metrics: dict[str, Any],
    parent_slug: str | None = None,
) -> dict[str, Any]:
    with connect(database_url) as connection:
        connection.execute(
            """
            INSERT INTO algorithms (
                slug, name, description, symbol, timeframe, market, engine_name, history_limit, enabled, params_json, metrics_json, source_type, parent_slug
            )
            VALUES (%s, %s, %s, %s, %s, %s, %s, %s, FALSE, %s::jsonb, %s::jsonb, 'backtest_variant', %s)
            """,
            (
                slug,
                name,
                description,
                symbol,
                timeframe,
                market,
                engine_name,
                history_limit,
                json.dumps(params),
                json.dumps(metrics),
                parent_slug,
            ),
        )
        connection.execute(
            "INSERT INTO algorithm_runtime (algorithm_slug) VALUES (%s) ON CONFLICT (algorithm_slug) DO NOTHING",
            (slug,),
        )
        connection.execute(
            "UPDATE backtest_jobs SET created_algorithm_slug = %s, updated_at = NOW() WHERE id = %s",
            (slug, source_job_id),
        )
        connection.commit()
    for algorithm in list_algorithms(database_url):
        if algorithm["slug"] == slug:
            return algorithm
    raise ValueError("No se pudo crear la variante de seasonal")


def create_backtest_job(database_url: str, *, job_id: str, algorithm_id: str, dataset: dict[str, Any], request_payload: dict[str, Any]) -> None:
    with connect(database_url) as connection:
        connection.execute(
            """
            INSERT INTO backtest_jobs (
                id, algorithm_id, dataset_id, symbol, timeframe, market, asset_class, status, request_json
            )
            VALUES (%s, %s, %s, %s, %s, %s, %s, 'pending', %s::jsonb)
            """,
            (
                job_id,
                algorithm_id,
                str(dataset.get("id") or ""),
                str(dataset.get("symbol") or ""),
                str(dataset.get("timeframe") or ""),
                str(dataset.get("market") or ""),
                str(dataset.get("asset_class") or ""),
                json.dumps(request_payload),
            ),
        )
        connection.commit()


def list_backtest_jobs(database_url: str, limit: int = 200, *, include_full_result: bool = False) -> list[dict[str, Any]]:
    with connect(database_url) as connection:
        rows = connection.execute("SELECT * FROM backtest_jobs ORDER BY created_at DESC, id DESC LIMIT %s", (limit,)).fetchall()
    return [_backtest_job_row_to_dict(row, include_full_result=include_full_result) for row in rows]


def get_backtest_job(database_url: str, job_id: str) -> dict[str, Any] | None:
    with connect(database_url) as connection:
        row = connection.execute("SELECT * FROM backtest_jobs WHERE id = %s", (job_id,)).fetchone()
    return _backtest_job_row_to_dict(row, include_full_result=True) if row is not None else None


def delete_backtest_job(database_url: str, job_id: str) -> bool:
    with connect(database_url) as connection:
        current = connection.execute("SELECT status FROM backtest_jobs WHERE id = %s", (job_id,)).fetchone()
        if current is None:
            return False
        if str(current["status"]) not in {"completed", "failed"}:
            raise ValueError("Solo se pueden eliminar jobs completados o fallidos")
        cursor = connection.execute("DELETE FROM backtest_jobs WHERE id = %s", (job_id,))
        connection.commit()
    return cursor.rowcount > 0


def list_compound_strategies(database_url: str) -> list[dict[str, Any]]:
    with connect(database_url) as connection:
        rows = connection.execute(
            """
            SELECT s.id, s.slug, s.name, s.description, s.created_at, s.updated_at, i.algorithm_slug, i.position
            FROM compound_strategies s
            LEFT JOIN compound_strategy_items i ON i.strategy_id = s.id
            ORDER BY LOWER(s.name), s.id, i.position, i.id
            """
        ).fetchall()
    return _compound_strategies_rows_to_dicts(rows)


def create_compound_strategy(
    database_url: str,
    *,
    name: str,
    description: str,
    algorithm_slugs: list[str],
) -> dict[str, Any]:
    normalized_name = str(name or "").strip()
    if not normalized_name:
        raise ValueError("name es obligatorio")
    normalized_description = str(description or "").strip()
    normalized_slugs = _normalize_algorithm_slugs(algorithm_slugs)

    with connect(database_url) as connection:
        existing = connection.execute(
            "SELECT id FROM compound_strategies WHERE LOWER(name) = LOWER(%s)",
            (normalized_name,),
        ).fetchone()
        if existing is not None:
            raise ValueError("Ya existe una estrategia compuesta con ese nombre")

        _ensure_algorithms_exist(connection, normalized_slugs)
        slug = _create_unique_compound_strategy_slug(connection, normalized_name)
        row = connection.execute(
            """
            INSERT INTO compound_strategies (slug, name, description)
            VALUES (%s, %s, %s)
            RETURNING id
            """,
            (slug, normalized_name, normalized_description),
        ).fetchone()
        strategy_id = int(row["id"])
        _replace_compound_strategy_items(connection, strategy_id, normalized_slugs)
        connection.commit()

    for strategy in list_compound_strategies(database_url):
        if strategy["slug"] == slug:
            return strategy
    raise ValueError("No se pudo crear la estrategia compuesta")


def update_compound_strategy(
    database_url: str,
    *,
    slug: str,
    name: str,
    description: str,
    algorithm_slugs: list[str],
) -> dict[str, Any] | None:
    normalized_name = str(name or "").strip()
    if not normalized_name:
        raise ValueError("name es obligatorio")
    normalized_description = str(description or "").strip()
    normalized_slugs = _normalize_algorithm_slugs(algorithm_slugs)

    with connect(database_url) as connection:
        current = connection.execute(
            "SELECT id FROM compound_strategies WHERE slug = %s",
            (slug,),
        ).fetchone()
        if current is None:
            return None

        duplicated = connection.execute(
            "SELECT id FROM compound_strategies WHERE LOWER(name) = LOWER(%s) AND slug <> %s",
            (normalized_name, slug),
        ).fetchone()
        if duplicated is not None:
            raise ValueError("Ya existe una estrategia compuesta con ese nombre")

        _ensure_algorithms_exist(connection, normalized_slugs)
        strategy_id = int(current["id"])
        connection.execute(
            """
            UPDATE compound_strategies
            SET name = %s,
                description = %s,
                updated_at = NOW()
            WHERE slug = %s
            """,
            (normalized_name, normalized_description, slug),
        )
        _replace_compound_strategy_items(connection, strategy_id, normalized_slugs)
        connection.commit()

    for strategy in list_compound_strategies(database_url):
        if strategy["slug"] == slug:
            return strategy
    return None


def find_best_completed_backtest_reference(database_url: str, algorithm_id: str, dataset_id: str) -> dict[str, Any] | None:
    with connect(database_url) as connection:
        rows = connection.execute(
            """
            SELECT *
            FROM backtest_jobs
            WHERE algorithm_id = %s
              AND dataset_id = %s
              AND status = 'completed'
              AND result_json IS NOT NULL
            ORDER BY completed_at DESC NULLS LAST, updated_at DESC, id DESC
            """,
            (algorithm_id, dataset_id),
        ).fetchall()
    best_job: dict[str, Any] | None = None
    best_profit = float("-inf")
    for row in rows:
        job = _backtest_job_row_to_dict(row)
        best_result = (job.get("result") or {}).get("best_result") or {}
        metrics = best_result.get("test_metrics") or best_result.get("metrics") or {}
        profit = float(metrics.get("net_profit_pct") or 0.0)
        if profit > best_profit:
            best_profit = profit
            best_job = job
    return best_job


def mark_backtest_job_started(database_url: str, job_id: str) -> None:
    with connect(database_url) as connection:
        connection.execute(
            "UPDATE backtest_jobs SET status = 'running', started_at = COALESCE(started_at, NOW()), updated_at = NOW() WHERE id = %s",
            (job_id,),
        )
        connection.commit()


def update_backtest_job_progress(database_url: str, job_id: str, progress_pct: float, message: str) -> None:
    with connect(database_url) as connection:
        connection.execute(
            "UPDATE backtest_jobs SET progress_pct = %s, progress_message = %s, updated_at = NOW() WHERE id = %s",
            (progress_pct, message, job_id),
        )
        connection.commit()


def complete_backtest_job(database_url: str, job_id: str, result_payload: dict[str, Any]) -> None:
    with connect(database_url) as connection:
        connection.execute(
            """
            UPDATE backtest_jobs
            SET status = 'completed',
                progress_pct = 100,
                progress_message = 'Completado',
                result_json = %s::jsonb,
                error_text = NULL,
                completed_at = NOW(),
                updated_at = NOW()
            WHERE id = %s
            """,
            (json.dumps(result_payload), job_id),
        )
        connection.commit()


def mark_backtest_job_failed(database_url: str, job_id: str, error_text: str) -> None:
    with connect(database_url) as connection:
        connection.execute(
            "UPDATE backtest_jobs SET status = 'failed', progress_message = 'Fallido', error_text = %s, completed_at = NOW(), updated_at = NOW() WHERE id = %s",
            (error_text, job_id),
        )
        connection.commit()


def mark_inflight_backtest_jobs_interrupted(database_url: str) -> None:
    with connect(database_url) as connection:
        connection.execute(
            """
            UPDATE backtest_jobs
            SET status = 'failed',
                progress_message = 'Interrumpido por reinicio del backend',
                error_text = COALESCE(error_text, 'El backend se reinicio antes de completar el job.'),
                completed_at = NOW(),
                updated_at = NOW()
            WHERE status IN ('pending', 'running')
            """
        )
        connection.commit()


def get_telegram_settings(database_url: str) -> dict[str, Any]:
    with connect(database_url) as connection:
        row = connection.execute("SELECT * FROM telegram_settings WHERE id = 1").fetchone()
        chat_rows = connection.execute(
            "SELECT id, name, enabled, created_at, updated_at FROM telegram_chats ORDER BY LOWER(name), id"
        ).fetchall()
    if row is None:
        return {"enabled": False, "has_bot_token": False, "chats": []}
    return {
        "enabled": bool(row["enabled"]),
        "has_bot_token": bool(str(row["bot_token"] or "").strip()),
        "chats": [_telegram_chat_row_to_dict(chat_row) for chat_row in chat_rows],
        "updated_at": _serialize_datetime(row.get("updated_at")),
    }


def get_telegram_delivery_config(database_url: str) -> dict[str, Any]:
    with connect(database_url) as connection:
        row = connection.execute("SELECT * FROM telegram_settings WHERE id = 1").fetchone()
        chat_rows = connection.execute(
            "SELECT id, name, chat_id, enabled, created_at, updated_at FROM telegram_chats ORDER BY LOWER(name), id"
        ).fetchall()
    if row is None:
        return {"enabled": False, "bot_token": "", "chats": []}
    return {
        "enabled": bool(row["enabled"]),
        "bot_token": row["bot_token"] or "",
        "chats": [_telegram_chat_row_to_dict(chat_row, include_secret=True) for chat_row in chat_rows],
        "updated_at": _serialize_datetime(row.get("updated_at")),
    }


def save_telegram_settings(database_url: str, enabled: bool, bot_token: str | None = None) -> dict[str, Any]:
    with connect(database_url) as connection:
        current = connection.execute("SELECT * FROM telegram_settings WHERE id = 1").fetchone()
        next_token = bot_token if bot_token is not None else str((current or {}).get("bot_token") or "")
        connection.execute(
            """
            INSERT INTO telegram_settings (id, enabled, bot_token, chat_id, updated_at)
            VALUES (1, %s, %s, '', NOW())
            ON CONFLICT (id) DO UPDATE SET
                enabled = EXCLUDED.enabled,
                bot_token = EXCLUDED.bot_token,
                updated_at = NOW()
            """,
            (enabled, next_token),
        )
        connection.commit()
    return get_telegram_settings(database_url)


def create_telegram_chat(database_url: str, name: str, chat_id: str, enabled: bool = True) -> dict[str, Any]:
    with connect(database_url) as connection:
        connection.execute(
            """
            INSERT INTO telegram_chats (name, chat_id, enabled)
            VALUES (%s, %s, %s)
            ON CONFLICT (chat_id) DO UPDATE SET
                name = EXCLUDED.name,
                enabled = EXCLUDED.enabled,
                updated_at = NOW()
            """,
            (name, chat_id, enabled),
        )
        connection.commit()
        row = connection.execute(
            "SELECT id, name, enabled, created_at, updated_at FROM telegram_chats WHERE chat_id = %s",
            (chat_id,),
        ).fetchone()
    if row is None:
        raise ValueError("No se pudo crear el chat de Telegram")
    return _telegram_chat_row_to_dict(row)


def update_telegram_chat(database_url: str, chat_row_id: int, *, name: str | None = None, enabled: bool | None = None) -> dict[str, Any] | None:
    with connect(database_url) as connection:
        current = connection.execute("SELECT * FROM telegram_chats WHERE id = %s", (chat_row_id,)).fetchone()
        if current is None:
            return None
        connection.execute(
            "UPDATE telegram_chats SET name = %s, enabled = %s, updated_at = NOW() WHERE id = %s",
            (name.strip() if name is not None else current["name"], enabled if enabled is not None else bool(current["enabled"]), chat_row_id),
        )
        connection.commit()
        row = connection.execute(
            "SELECT id, name, enabled, created_at, updated_at FROM telegram_chats WHERE id = %s",
            (chat_row_id,),
        ).fetchone()
    return _telegram_chat_row_to_dict(row) if row is not None else None


def delete_telegram_chat(database_url: str, chat_row_id: int) -> bool:
    with connect(database_url) as connection:
        cursor = connection.execute("DELETE FROM telegram_chats WHERE id = %s", (chat_row_id,))
        connection.commit()
    return cursor.rowcount > 0


def insert_signal(database_url: str, algorithm_slug: str, symbol: str, timeframe: str, action: str, reason: str, price: float, close_time: int) -> None:
    with connect(database_url) as connection:
        connection.execute(
            "INSERT INTO signals (algorithm_slug, symbol, timeframe, action, reason, price, close_time) VALUES (%s, %s, %s, %s, %s, %s, %s)",
            (algorithm_slug, symbol, timeframe, action, reason, price, close_time),
        )
        connection.commit()


def list_signals(database_url: str, limit: int = 100) -> list[dict[str, Any]]:
    with connect(database_url) as connection:
        rows = connection.execute(
            "SELECT id, algorithm_slug, symbol, timeframe, action, reason, price, close_time, created_at FROM signals ORDER BY id DESC LIMIT %s",
            (limit,),
        ).fetchall()
    return [{**dict(row), "created_at": _serialize_datetime(row.get("created_at"))} for row in rows]


def update_runtime_state(
    database_url: str,
    algorithm_slug: str,
    *,
    last_action: str | None = None,
    entry_price: float | None = None,
    entry_close_time: int | None = None,
    last_checked_close_time: int | None = None,
    last_signal_close_time: int | None = None,
    last_error: str | None = None,
) -> None:
    with connect(database_url) as connection:
        current = connection.execute("SELECT * FROM algorithm_runtime WHERE algorithm_slug = %s", (algorithm_slug,)).fetchone()
        if current is None:
            connection.execute(
                "INSERT INTO algorithm_runtime (algorithm_slug) VALUES (%s) ON CONFLICT (algorithm_slug) DO NOTHING",
                (algorithm_slug,),
            )
            current = connection.execute("SELECT * FROM algorithm_runtime WHERE algorithm_slug = %s", (algorithm_slug,)).fetchone()
        connection.execute(
            """
            UPDATE algorithm_runtime
            SET last_action = %s,
                entry_price = %s,
                entry_close_time = %s,
                last_checked_close_time = %s,
                last_signal_close_time = %s,
                last_error = %s,
                updated_at = NOW()
            WHERE algorithm_slug = %s
            """,
            (
                last_action if last_action is not None else current["last_action"],
                entry_price if last_action is not None or entry_price is not None else current["entry_price"],
                entry_close_time if last_action is not None or entry_close_time is not None else current["entry_close_time"],
                last_checked_close_time if last_checked_close_time is not None else current["last_checked_close_time"],
                last_signal_close_time if last_signal_close_time is not None else current["last_signal_close_time"],
                last_error,
                algorithm_slug,
            ),
        )
        connection.commit()


def _algorithm_row_to_dict(row: dict[str, Any]) -> dict[str, Any]:
    return {
        "slug": row["slug"],
        "name": row["name"],
        "description": row["description"],
        "symbol": row["symbol"],
        "timeframe": row["timeframe"],
        "market": row["market"],
        "engine_name": row["engine_name"],
        "history_limit": int(row["history_limit"]),
        "enabled": bool(row["enabled"]),
        "compound_enabled": bool(row.get("compound_enabled", True)),
        "params": _decode_json_value(row["params_json"], {}),
        "metrics": _decode_json_value(row.get("metrics_json"), {}),
        "source_type": row["source_type"] or "default",
        "parent_slug": row["parent_slug"],
        "last_action": row.get("last_action") or "flat",
        "entry_price": row.get("entry_price"),
        "entry_close_time": row.get("entry_close_time"),
        "last_checked_close_time": row.get("last_checked_close_time"),
        "last_signal_close_time": row.get("last_signal_close_time"),
        "last_error": row.get("last_error"),
        "runtime_updated_at": _serialize_datetime(row.get("runtime_updated_at")),
        "updated_at": _serialize_datetime(row.get("updated_at")),
    }


def _compound_strategies_rows_to_dicts(rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    by_id: dict[int, dict[str, Any]] = {}

    for row in rows:
        strategy_id = int(row["id"])
        strategy = by_id.get(strategy_id)
        if strategy is None:
            strategy = {
                "id": strategy_id,
                "slug": row["slug"],
                "name": row["name"],
                "description": row.get("description") or "",
                "algorithm_slugs": [],
                "created_at": _serialize_datetime(row.get("created_at")),
                "updated_at": _serialize_datetime(row.get("updated_at")),
            }
            by_id[strategy_id] = strategy

        algorithm_slug = str(row.get("algorithm_slug") or "").strip()
        if algorithm_slug:
            strategy["algorithm_slugs"].append(algorithm_slug)

    return list(by_id.values())


def _normalize_algorithm_slugs(values: list[str] | tuple[str, ...] | None) -> list[str]:
    normalized: list[str] = []
    seen: set[str] = set()

    for value in values or []:
        slug = str(value or "").strip()
        if not slug or slug in seen:
            continue
        seen.add(slug)
        normalized.append(slug)

    return normalized


def _ensure_algorithms_exist(connection: psycopg.Connection, algorithm_slugs: list[str]) -> None:
    if not algorithm_slugs:
        return
    rows = connection.execute(
        "SELECT slug FROM algorithms WHERE slug = ANY(%s)",
        (algorithm_slugs,),
    ).fetchall()
    existing = {str(row["slug"]) for row in rows}
    missing = [slug for slug in algorithm_slugs if slug not in existing]
    if missing:
        raise ValueError(f"Temporalidades inexistentes: {', '.join(missing)}")


def _create_unique_compound_strategy_slug(connection: psycopg.Connection, name: str) -> str:
    base_slug = _slugify_name(name) or "compound-strategy"
    candidate = base_slug
    suffix = 2

    while connection.execute("SELECT 1 FROM compound_strategies WHERE slug = %s", (candidate,)).fetchone() is not None:
        candidate = f"{base_slug}-{suffix}"
        suffix += 1

    return candidate


def _replace_compound_strategy_items(connection: psycopg.Connection, strategy_id: int, algorithm_slugs: list[str]) -> None:
    connection.execute("DELETE FROM compound_strategy_items WHERE strategy_id = %s", (strategy_id,))
    for position, algorithm_slug in enumerate(algorithm_slugs):
        connection.execute(
            """
            INSERT INTO compound_strategy_items (strategy_id, algorithm_slug, position)
            VALUES (%s, %s, %s)
            """,
            (strategy_id, algorithm_slug, position),
        )


def _ensure_seed_compound_strategy(connection: psycopg.Connection) -> None:
    existing = connection.execute(
        "SELECT id FROM compound_strategies WHERE slug = %s OR LOWER(name) = LOWER(%s)",
        ("estrategia-compuesta-1", "Estrategia Compuesta 1"),
    ).fetchone()
    if existing is not None:
        return

    rows = connection.execute(
        """
        SELECT slug, symbol, market, source_type, engine_name
        FROM algorithms
        WHERE engine_name = 'seasonal_strategy'
        ORDER BY source_type DESC, symbol, market, name, slug
        """
    ).fetchall()

    by_asset: dict[str, list[str]] = {}
    fallback: list[str] = []
    for row in rows:
        slug = str(row.get("slug") or "").strip()
        if not slug:
            continue
        fallback.append(slug)
        asset_key = f"{str(row.get('symbol') or '').strip()}::{str(row.get('market') or '').strip()}"
        by_asset.setdefault(asset_key, []).append(slug)

    selected_slugs: list[str] = []
    if by_asset:
        grouped = sorted(by_asset.values(), key=lambda items: (-len(items), items[0]))
        selected_slugs = grouped[0][:4]
    if not selected_slugs:
        selected_slugs = fallback[:4]

    row = connection.execute(
        """
        INSERT INTO compound_strategies (slug, name, description)
        VALUES (%s, %s, %s)
        RETURNING id
        """,
        ("estrategia-compuesta-1", "Estrategia Compuesta 1", "Seed inicial de estrategia compuesta"),
    ).fetchone()
    _replace_compound_strategy_items(connection, int(row["id"]), selected_slugs)


def _slugify_name(value: str) -> str:
    normalized = re.sub(r"[^a-z0-9]+", "-", value.strip().lower())
    return normalized.strip("-")


def _telegram_chat_row_to_dict(row: dict[str, Any], include_secret: bool = False) -> dict[str, Any]:
    data = {
        "id": row["id"],
        "name": row["name"],
        "enabled": bool(row["enabled"]),
        "created_at": _serialize_datetime(row.get("created_at")),
        "updated_at": _serialize_datetime(row.get("updated_at")),
    }
    if include_secret:
        data["chat_id"] = row["chat_id"]
    return data


def _backtest_job_row_to_dict(row: dict[str, Any], *, include_full_result: bool = True) -> dict[str, Any]:
    dataset = {
        "id": row["dataset_id"],
        "symbol": row["symbol"],
        "timeframe": row["timeframe"],
        "market": row["market"],
        "asset_class": row["asset_class"],
    }
    request_payload = _decode_json_value(row.get("request_json"), {}) if include_full_result else {}
    result_payload = _decode_json_value(row.get("result_json"), None)
    return {
        "id": row["id"],
        "algorithm_id": row["algorithm_id"],
        "dataset": dataset,
        "status": row["status"],
        "request": request_payload,
        "progress_pct": float(row.get("progress_pct") or 0),
        "progress_message": row.get("progress_message") or "",
        "result": result_payload if include_full_result else _build_backtest_result_summary(result_payload),
        "error": row.get("error_text"),
        "created_algorithm_slug": row.get("created_algorithm_slug"),
        "created_at": _serialize_datetime(row.get("created_at")),
        "started_at": _serialize_datetime(row.get("started_at")),
        "completed_at": _serialize_datetime(row.get("completed_at")),
        "updated_at": _serialize_datetime(row.get("updated_at")),
    }


def _build_backtest_result_summary(result: Any) -> dict[str, Any] | None:
    if not isinstance(result, dict):
        return None

    best_result = result.get("best_result")
    if not isinstance(best_result, dict):
        return None

    summary_best_result = {
        "parameters": dict(best_result.get("parameters") or {}),
        "metrics": dict(best_result.get("metrics") or {}),
        "train_metrics": dict(best_result.get("train_metrics") or {}),
        "test_metrics": dict(best_result.get("test_metrics") or {}),
    }

    for key in ("visualization", "train_visualization", "test_visualization"):
        summary_visualization = _summarize_backtest_visualization(best_result.get(key))
        if summary_visualization is not None:
            summary_best_result[key] = summary_visualization

    return {"best_result": summary_best_result}


def _summarize_backtest_visualization(visualization: Any) -> dict[str, Any] | None:
    if not isinstance(visualization, dict):
        return None

    trades = visualization.get("trades")
    if not isinstance(trades, list) or not trades:
        return None

    return {
        "trades": [_summarize_backtest_trade(trade) for trade in trades if isinstance(trade, dict)],
    }


def _summarize_backtest_trade(trade: dict[str, Any]) -> dict[str, Any]:
    return {
        "entry_timestamp": trade.get("entry_timestamp"),
        "exit_timestamp": trade.get("exit_timestamp"),
        "return_pct": trade.get("return_pct"),
        "net_pnl": trade.get("net_pnl"),
    }


def _decode_json_value(value: Any, fallback: Any) -> Any:
    if value is None:
        return fallback
    if isinstance(value, (dict, list)):
        return value
    if isinstance(value, str):
        return json.loads(value)
    return value


def _serialize_datetime(value: Any) -> str | None:
    if value is None:
        return None
    if isinstance(value, datetime):
        return value.isoformat()
    return str(value)