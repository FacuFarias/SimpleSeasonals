from __future__ import annotations

from datetime import datetime
import hashlib
import hmac
import json
import re
import secrets
from pathlib import Path
from typing import Any

import psycopg
from psycopg.rows import dict_row

from backend.algorithms.registry import default_algorithms


DEFAULT_ADMIN_USER_SLUG = "admin"
PASSWORD_HASH_ITERATIONS = 390000
DEFAULT_BILLING_PLAN_CODE = "premium-monthly-usd"


def connect(database_url: str) -> psycopg.Connection:
    return psycopg.connect(database_url, row_factory=dict_row)


def _base_algorithm_select() -> str:
    return """
        SELECT a.*, r.last_action, r.entry_price, r.entry_close_time, r.last_checked_close_time, r.last_signal_close_time,
               r.last_error, r.updated_at AS runtime_updated_at,
               owner.id AS owner_id, owner.slug AS owner_slug, owner.name AS owner_name, owner.role AS owner_role,
               owner.is_active AS owner_is_active
        FROM algorithms a
        LEFT JOIN algorithm_runtime r ON r.algorithm_slug = a.slug
        LEFT JOIN app_users owner ON owner.id = a.owner_user_id
    """


def _ensure_default_admin_user(connection: psycopg.Connection) -> dict[str, Any]:
    connection.execute(
        """
        INSERT INTO app_users (slug, name, role, email, is_active)
        VALUES (%s, %s, 'admin', '', TRUE)
        ON CONFLICT (slug) DO UPDATE SET updated_at = NOW()
        """,
        (DEFAULT_ADMIN_USER_SLUG, "Administrador"),
    )
    admin = connection.execute(
        "SELECT * FROM app_users WHERE slug = %s",
        (DEFAULT_ADMIN_USER_SLUG,),
    ).fetchone()
    if admin is None:
        raise ValueError("No se pudo inicializar el usuario administrador")
    return dict(admin)


def _ensure_user_notification_settings(connection: psycopg.Connection, user_id: int) -> None:
    connection.execute(
        """
        INSERT INTO user_notification_settings (user_id)
        VALUES (%s)
        ON CONFLICT (user_id) DO NOTHING
        """,
        (user_id,),
    )


def _ensure_default_billing_plan(connection: psycopg.Connection) -> None:
    connection.execute(
        """
        INSERT INTO billing_plans (code, name, description, amount_cents, currency, interval_unit, interval_count, active, metadata_json)
        VALUES (%s, %s, %s, %s, %s, %s, %s, TRUE, %s::jsonb)
        ON CONFLICT (code) DO UPDATE SET
            name = EXCLUDED.name,
            description = EXCLUDED.description,
            amount_cents = EXCLUDED.amount_cents,
            currency = EXCLUDED.currency,
            interval_unit = EXCLUDED.interval_unit,
            interval_count = EXCLUDED.interval_count,
            active = TRUE,
            metadata_json = EXCLUDED.metadata_json,
            updated_at = NOW()
        """,
        (
            DEFAULT_BILLING_PLAN_CODE,
            "Premium mensual",
            "Acceso premium SimpleSeasonal con renovacion mensual.",
            100,
            "USD",
            "month",
            1,
            json.dumps({"tier": "premium", "provider_scope": ["paypal", "mercadopago"]}),
        ),
    )


def _validate_password(password: str) -> str:
    normalized = str(password or "")
    if len(normalized) < 8:
        raise ValueError("password debe tener al menos 8 caracteres")
    return normalized


def _hash_password(password: str) -> str:
    salt = secrets.token_hex(16)
    digest = hashlib.pbkdf2_hmac(
        "sha256",
        password.encode("utf-8"),
        salt.encode("utf-8"),
        PASSWORD_HASH_ITERATIONS,
    ).hex()
    return f"pbkdf2_sha256${PASSWORD_HASH_ITERATIONS}${salt}${digest}"


def _check_password(password_hash: str, password: str) -> bool:
    parts = str(password_hash or "").split("$", 3)
    if len(parts) != 4 or parts[0] != "pbkdf2_sha256":
        return False
    _, raw_iterations, salt, expected = parts
    try:
        iterations = int(raw_iterations)
    except ValueError:
        return False
    candidate = hashlib.pbkdf2_hmac(
        "sha256",
        password.encode("utf-8"),
        salt.encode("utf-8"),
        iterations,
    ).hex()
    return hmac.compare_digest(candidate, expected)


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

        admin_user = _ensure_default_admin_user(connection)
        _ensure_user_notification_settings(connection, int(admin_user["id"]))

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
        _ensure_default_billing_plan(connection)
        connection.commit()


def list_users(database_url: str) -> list[dict[str, Any]]:
    with connect(database_url) as connection:
        rows = connection.execute(
            """
            SELECT id, slug, name, role, email, account_tier, is_active, created_at, updated_at
            FROM app_users
            WHERE is_active = TRUE
            ORDER BY CASE WHEN role = 'admin' THEN 0 ELSE 1 END, LOWER(name), id
            """
        ).fetchall()
    return [_user_row_to_dict(row) for row in rows]


def get_active_billing_plan(database_url: str, *, plan_code: str = DEFAULT_BILLING_PLAN_CODE) -> dict[str, Any] | None:
    with connect(database_url) as connection:
        row = connection.execute(
            """
            SELECT id, code, name, description, amount_cents, currency, interval_unit, interval_count, active, metadata_json, created_at, updated_at
            FROM billing_plans
            WHERE code = %s AND active = TRUE
            LIMIT 1
            """,
            (str(plan_code or DEFAULT_BILLING_PLAN_CODE).strip() or DEFAULT_BILLING_PLAN_CODE,),
        ).fetchone()
    return _billing_plan_row_to_dict(row) if row is not None else None


def get_user_billing_overview(database_url: str, *, user_id: int, limit_payments: int = 8) -> dict[str, Any]:
    if user_id <= 0:
        raise ValueError("user_id invalido")
    with connect(database_url) as connection:
        user_row = connection.execute(
            """
            SELECT id, slug, name, role, email, account_tier, is_active, created_at, updated_at
            FROM app_users
            WHERE id = %s AND is_active = TRUE
            """,
            (user_id,),
        ).fetchone()
        if user_row is None:
            raise ValueError("Usuario no encontrado")
        plan_row = connection.execute(
            """
            SELECT id, code, name, description, amount_cents, currency, interval_unit, interval_count, active, metadata_json, created_at, updated_at
            FROM billing_plans
            WHERE code = %s
            LIMIT 1
            """,
            (DEFAULT_BILLING_PLAN_CODE,),
        ).fetchone()
        subscription_row = _get_open_subscription_row(connection, user_id=user_id)
        payment_rows = connection.execute(
            """
            SELECT id, subscription_id, user_id, provider, status, amount_cents, currency,
                   external_payment_id, external_invoice_id, provider_reference, failure_reason,
                   paid_at, metadata_json, created_at, updated_at
            FROM billing_payments
            WHERE user_id = %s
            ORDER BY created_at DESC, id DESC
            LIMIT %s
            """,
            (user_id, max(1, int(limit_payments))),
        ).fetchall()
    grants_premium = _subscription_grants_premium(subscription_row)
    return {
        "plan": _billing_plan_row_to_dict(plan_row) if plan_row is not None else None,
        "subscription": _billing_subscription_row_to_dict(subscription_row) if subscription_row is not None else None,
        "payments": [_billing_payment_row_to_dict(row) for row in payment_rows],
        "effective_tier": "premium" if grants_premium else _normalize_account_tier(user_row.get("account_tier") or "normal"),
        "legacy_account_tier": _normalize_account_tier(user_row.get("account_tier") or "normal"),
    }


def create_billing_checkout_session(
    database_url: str,
    *,
    user_id: int,
    provider: str,
    external_reference: str,
    checkout_url: str,
    external_customer_id: str = "",
    external_subscription_id: str = "",
    metadata: dict[str, Any] | None = None,
    plan_code: str = DEFAULT_BILLING_PLAN_CODE,
) -> dict[str, Any]:
    if user_id <= 0:
        raise ValueError("user_id invalido")
    normalized_provider = _normalize_billing_provider(provider)
    normalized_plan_code = str(plan_code or DEFAULT_BILLING_PLAN_CODE).strip() or DEFAULT_BILLING_PLAN_CODE
    normalized_checkout_url = str(checkout_url or "").strip()
    normalized_external_reference = str(external_reference or "").strip() or f"sub-{user_id}-{secrets.token_hex(8)}"
    with connect(database_url) as connection:
        user_row = connection.execute(
            "SELECT id, slug, name, role, email, account_tier, is_active, created_at, updated_at FROM app_users WHERE id = %s AND is_active = TRUE",
            (user_id,),
        ).fetchone()
        if user_row is None:
            raise ValueError("Usuario no encontrado")
        if _get_open_subscription_row(connection, user_id=user_id) is not None:
            raise ValueError("Ya existe una suscripcion abierta para este usuario")
        plan_row = connection.execute(
            """
            SELECT id, code, name, description, amount_cents, currency, interval_unit, interval_count, active, metadata_json, created_at, updated_at
            FROM billing_plans
            WHERE code = %s AND active = TRUE
            LIMIT 1
            """,
            (normalized_plan_code,),
        ).fetchone()
        if plan_row is None:
            raise ValueError("Plan de billing no encontrado")
        subscription_insert = connection.execute(
            """
            INSERT INTO billing_subscriptions (
                user_id, plan_id, provider, status, external_reference, external_customer_id,
                external_subscription_id, checkout_url, metadata_json
            )
            VALUES (%s, %s, %s, 'pending', %s, %s, %s, %s, %s::jsonb)
            RETURNING id
            """,
            (
                user_id,
                int(plan_row["id"]),
                normalized_provider,
                normalized_external_reference,
                str(external_customer_id or "").strip(),
                str(external_subscription_id or "").strip(),
                normalized_checkout_url,
                json.dumps(metadata or {}),
            ),
        ).fetchone()
        subscription_id = int(subscription_insert["id"])
        payment_row = connection.execute(
            """
            INSERT INTO billing_payments (
                subscription_id, user_id, provider, status, amount_cents, currency, provider_reference, metadata_json
            )
            VALUES (%s, %s, %s, 'pending', %s, %s, %s, %s::jsonb)
            RETURNING id, subscription_id, user_id, provider, status, amount_cents, currency,
                      external_payment_id, external_invoice_id, provider_reference, failure_reason,
                      paid_at, metadata_json, created_at, updated_at
            """,
            (
                subscription_id,
                user_id,
                normalized_provider,
                int(plan_row["amount_cents"]),
                str(plan_row["currency"]),
                normalized_external_reference,
                json.dumps({"checkout_created": True, **(metadata or {})}),
            ),
        ).fetchone()
        connection.commit()
        subscription_row = _get_subscription_row_by_id(connection, subscription_id)
    return {
        "subscription": _billing_subscription_row_to_dict(subscription_row) if subscription_row is not None else None,
        "payment": _billing_payment_row_to_dict(payment_row) if payment_row is not None else None,
    }


def cancel_user_billing_subscription(database_url: str, *, user_id: int) -> dict[str, Any]:
    if user_id <= 0:
        raise ValueError("user_id invalido")
    with connect(database_url) as connection:
        current = _get_open_subscription_row(connection, user_id=user_id)
        if current is None:
            raise ValueError("No hay suscripcion abierta para cancelar")
        current_status = str(current.get("status") or "")
        next_status = "active" if current_status in {"active", "past_due"} else "canceled"
        cancel_at_period_end = current_status in {"active", "past_due"}
        connection.execute(
            """
            UPDATE billing_subscriptions
            SET status = %s,
                cancel_at_period_end = %s,
                canceled_at = CASE WHEN %s THEN canceled_at ELSE NOW() END,
                updated_at = NOW()
            WHERE id = %s
            """,
            (next_status, cancel_at_period_end, cancel_at_period_end, int(current["id"])),
        )
        if not cancel_at_period_end:
            _set_user_account_tier(connection, user_id=user_id, account_tier="normal")
        connection.commit()
        row = _get_subscription_row_by_id(connection, int(current["id"]))
    return _billing_subscription_row_to_dict(row) if row is not None else {}


def activate_user_billing_subscription(database_url: str, *, user_id: int, provider: str | None = None) -> dict[str, Any]:
    if user_id <= 0:
        raise ValueError("user_id invalido")
    normalized_provider = _normalize_billing_provider(provider) if provider else None
    with connect(database_url) as connection:
        query = """
            SELECT s.id
            FROM billing_subscriptions s
            WHERE s.user_id = %s AND s.status = 'pending'
        """
        params: list[Any] = [user_id]
        if normalized_provider is not None:
            query += " AND s.provider = %s"
            params.append(normalized_provider)
        query += " ORDER BY s.created_at DESC, s.id DESC LIMIT 1"
        pending = connection.execute(query, tuple(params)).fetchone()
        if pending is None:
            raise ValueError("No hay suscripcion pendiente para activar")
        subscription_row = _get_subscription_row_by_id(connection, int(pending["id"]))
        if subscription_row is None:
            raise ValueError("Suscripcion no encontrada")
        current_period_end_sql = _current_period_end_sql(subscription_row)
        connection.execute(
            f"""
            UPDATE billing_subscriptions
            SET status = 'active',
                started_at = COALESCE(started_at, NOW()),
                current_period_start = NOW(),
                current_period_end = {current_period_end_sql},
                cancel_at_period_end = FALSE,
                updated_at = NOW()
            WHERE id = %s
            """,
            (int(subscription_row["id"]),),
        )
        connection.execute(
            """
            UPDATE billing_payments
            SET status = 'paid',
                paid_at = NOW(),
                updated_at = NOW()
            WHERE subscription_id = %s AND status = 'pending'
            """,
            (int(subscription_row["id"]),),
        )
        _set_user_account_tier(connection, user_id=user_id, account_tier="premium")
        connection.commit()
        updated_row = _get_subscription_row_by_id(connection, int(subscription_row["id"]))
    return _billing_subscription_row_to_dict(updated_row) if updated_row is not None else {}


def record_billing_webhook_event(
    database_url: str,
    *,
    provider: str,
    event_type: str,
    external_event_id: str,
    signature: str,
    payload: dict[str, Any] | list[Any] | None,
    status: str = "received",
    error_text: str = "",
) -> dict[str, Any]:
    normalized_provider = _normalize_billing_provider(provider)
    normalized_status = _normalize_billing_webhook_status(status)
    normalized_event_type = str(event_type or "unknown").strip() or "unknown"
    normalized_event_id = str(external_event_id or "").strip() or f"{normalized_provider}-{secrets.token_hex(12)}"
    with connect(database_url) as connection:
        row = connection.execute(
            """
            INSERT INTO billing_webhook_events (provider, event_type, external_event_id, signature, status, payload_json, error_text, processed_at)
            VALUES (%s, %s, %s, %s, %s, %s::jsonb, %s, CASE WHEN %s IN ('processed', 'ignored', 'failed') THEN NOW() ELSE NULL END)
            ON CONFLICT (provider, external_event_id) DO UPDATE SET
                signature = EXCLUDED.signature,
                status = EXCLUDED.status,
                payload_json = EXCLUDED.payload_json,
                error_text = EXCLUDED.error_text,
                processed_at = CASE WHEN EXCLUDED.status IN ('processed', 'ignored', 'failed') THEN NOW() ELSE billing_webhook_events.processed_at END
            RETURNING id, provider, event_type, external_event_id, signature, status, payload_json, error_text, processed_at, created_at
            """,
            (
                normalized_provider,
                normalized_event_type,
                normalized_event_id,
                str(signature or "").strip(),
                normalized_status,
                json.dumps(payload or {}),
                str(error_text or "").strip(),
                normalized_status,
            ),
        ).fetchone()
        connection.commit()
    return _billing_webhook_row_to_dict(row) if row is not None else {}


def get_user_by_id(database_url: str, user_id: int | None) -> dict[str, Any] | None:
    if user_id is None:
        return None
    with connect(database_url) as connection:
        row = connection.execute(
            """
            SELECT id, slug, name, role, email, account_tier, is_active, created_at, updated_at
            FROM app_users
            WHERE id = %s AND is_active = TRUE
            """,
            (user_id,),
        ).fetchone()
    return _user_row_to_dict(row) if row is not None else None


def get_user_by_slug(database_url: str, user_slug: str | None) -> dict[str, Any] | None:
    with connect(database_url) as connection:
        normalized_slug = str(user_slug or "").strip() or DEFAULT_ADMIN_USER_SLUG
        row = connection.execute(
            """
            SELECT id, slug, name, role, email, account_tier, is_active, created_at, updated_at
            FROM app_users
            WHERE slug = %s AND is_active = TRUE
            """,
            (normalized_slug,),
        ).fetchone()
    return _user_row_to_dict(row) if row is not None else None


def create_user(
    database_url: str,
    *,
    slug: str,
    name: str,
    password: str,
    role: str = "user",
    email: str = "",
    account_tier: str = "normal",
) -> dict[str, Any]:
    normalized_slug = _slugify_name(slug)
    normalized_name = str(name or "").strip()
    normalized_role = str(role or "user").strip().lower() or "user"
    normalized_email = str(email or "").strip()
    normalized_account_tier = _normalize_account_tier(account_tier)
    password_hash = _hash_password(_validate_password(password))
    if not normalized_slug:
        raise ValueError("slug es obligatorio")
    if not normalized_name:
        raise ValueError("name es obligatorio")
    if normalized_role not in {"admin", "user"}:
        raise ValueError("role no soportado")
    with connect(database_url) as connection:
        existing = connection.execute("SELECT id FROM app_users WHERE slug = %s", (normalized_slug,)).fetchone()
        if existing is not None:
            raise ValueError("Ya existe un usuario con ese slug")
        row = connection.execute(
            """
            INSERT INTO app_users (slug, name, role, email, account_tier, password_hash, is_active)
            VALUES (%s, %s, %s, %s, %s, %s, TRUE)
            RETURNING id, slug, name, role, email, account_tier, is_active, created_at, updated_at
            """,
            (normalized_slug, normalized_name, normalized_role, normalized_email, normalized_account_tier, password_hash),
        ).fetchone()
        _ensure_user_notification_settings(connection, int(row["id"]))
        connection.commit()
    return _user_row_to_dict(row)


def update_user(
    database_url: str,
    *,
    user_id: int,
    slug: str,
    name: str,
    role: str = "user",
    email: str = "",
    account_tier: str = "normal",
    password: str = "",
) -> dict[str, Any]:
    normalized_slug = _slugify_name(slug)
    normalized_name = str(name or "").strip()
    normalized_role = str(role or "user").strip().lower() or "user"
    normalized_email = str(email or "").strip()
    normalized_account_tier = _normalize_account_tier(account_tier)
    normalized_password = str(password or "")
    if user_id <= 0:
        raise ValueError("user_id invalido")
    if not normalized_slug:
        raise ValueError("slug es obligatorio")
    if not normalized_name:
        raise ValueError("name es obligatorio")
    if normalized_role not in {"admin", "user"}:
        raise ValueError("role no soportado")

    with connect(database_url) as connection:
        existing = connection.execute("SELECT id FROM app_users WHERE slug = %s AND id <> %s", (normalized_slug, user_id)).fetchone()
        if existing is not None:
            raise ValueError("Ya existe un usuario con ese slug")
        if normalized_password:
            password_hash = _hash_password(_validate_password(normalized_password))
            row = connection.execute(
                """
                UPDATE app_users
                SET slug = %s,
                    name = %s,
                    role = %s,
                    email = %s,
                    account_tier = %s,
                    password_hash = %s,
                    updated_at = NOW()
                WHERE id = %s
                RETURNING id, slug, name, role, email, account_tier, is_active, created_at, updated_at
                """,
                (normalized_slug, normalized_name, normalized_role, normalized_email, normalized_account_tier, password_hash, user_id),
            ).fetchone()
        else:
            row = connection.execute(
                """
                UPDATE app_users
                SET slug = %s,
                    name = %s,
                    role = %s,
                    email = %s,
                    account_tier = %s,
                    updated_at = NOW()
                WHERE id = %s
                RETURNING id, slug, name, role, email, account_tier, is_active, created_at, updated_at
                """,
                (normalized_slug, normalized_name, normalized_role, normalized_email, normalized_account_tier, user_id),
            ).fetchone()
        connection.commit()
    if row is None:
        raise ValueError("Usuario no encontrado")
    return _user_row_to_dict(row)


def authenticate_user(database_url: str, *, identifier: str, password: str) -> dict[str, Any] | None:
    normalized_identifier = str(identifier or "").strip().lower()
    normalized_password = str(password or "")
    if not normalized_identifier or not normalized_password:
        return None
    with connect(database_url) as connection:
        row = connection.execute(
            """
                        SELECT id, slug, name, role, email, account_tier, is_active, created_at, updated_at, password_hash
            FROM app_users
            WHERE is_active = TRUE
              AND (LOWER(slug) = %s OR LOWER(email) = %s)
            LIMIT 1
            """,
            (normalized_identifier, normalized_identifier),
        ).fetchone()
        if row is None:
            return None
        password_hash = str(row.get("password_hash") or "")
        if not password_hash or not _check_password(password_hash, normalized_password):
            return None
        connection.execute(
            "UPDATE app_users SET last_login_at = NOW(), updated_at = NOW() WHERE id = %s",
            (int(row["id"]),),
        )
        connection.commit()
    return _user_row_to_dict(row)


def set_user_password(database_url: str, *, user_slug: str, password: str) -> dict[str, Any]:
    normalized_slug = _slugify_name(user_slug)
    if not normalized_slug:
        raise ValueError("user_slug es obligatorio")
    password_hash = _hash_password(_validate_password(password))
    with connect(database_url) as connection:
        row = connection.execute(
            """
            UPDATE app_users
            SET password_hash = %s,
                updated_at = NOW()
            WHERE slug = %s
            RETURNING id, slug, name, role, email, account_tier, is_active, created_at, updated_at
            """,
            (password_hash, normalized_slug),
        ).fetchone()
        connection.commit()
    if row is None:
        raise ValueError("Usuario no encontrado")
    return _user_row_to_dict(row)


def list_algorithms(database_url: str, *, user_id: int | None = None) -> list[dict[str, Any]]:
    query = _base_algorithm_select()
    parameters: tuple[Any, ...] = ()
    if user_id is not None:
        query += " WHERE a.owner_user_id IS NULL OR a.owner_user_id = %s"
        parameters = (user_id,)
    query += " ORDER BY a.symbol, a.name"
    with connect(database_url) as connection:
        rows = connection.execute(query, parameters).fetchall()
    return [_algorithm_row_to_dict(row) for row in rows]


def get_enabled_algorithms(database_url: str) -> list[dict[str, Any]]:
    with connect(database_url) as connection:
        rows = connection.execute(
            _base_algorithm_select() + " WHERE a.enabled = TRUE ORDER BY a.slug"
        ).fetchall()
    return [_algorithm_row_to_dict(row) for row in rows]


def set_algorithm_enabled(database_url: str, slug: str, enabled: bool, *, actor_user_id: int, actor_role: str) -> dict[str, Any] | None:
    with connect(database_url) as connection:
        current = connection.execute(
            "SELECT source_type, symbol, timeframe, compound_enabled, owner_user_id FROM algorithms WHERE slug = %s",
            (slug,),
        ).fetchone()
        if current is None:
            return None
        owner_user_id = current.get("owner_user_id")
        if owner_user_id is None and actor_role != "admin":
            raise ValueError("Solo los administradores pueden modificar temporalidades compartidas")
        if owner_user_id is not None and int(owner_user_id) != actor_user_id:
            raise ValueError("Solo el usuario dueno puede modificar esta temporalidad")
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
    for algorithm in list_algorithms(database_url, user_id=actor_user_id):
        if algorithm["slug"] == slug:
            return algorithm
    return None


def set_algorithm_compound_enabled(database_url: str, slug: str, compound_enabled: bool, *, actor_user_id: int, actor_role: str) -> dict[str, Any] | None:
    with connect(database_url) as connection:
        current = connection.execute("SELECT enabled, owner_user_id FROM algorithms WHERE slug = %s", (slug,)).fetchone()
        if current is None:
            return None
        owner_user_id = current.get("owner_user_id")
        if owner_user_id is None and actor_role != "admin":
            raise ValueError("Solo los administradores pueden modificar temporalidades compartidas")
        if owner_user_id is not None and int(owner_user_id) != actor_user_id:
            raise ValueError("Solo el usuario dueno puede modificar esta temporalidad")
        next_enabled = bool(current["enabled"]) if compound_enabled else False
        cursor = connection.execute(
            "UPDATE algorithms SET compound_enabled = %s, enabled = %s, updated_at = NOW() WHERE slug = %s",
            (compound_enabled, next_enabled, slug),
        )
        connection.commit()
        if cursor.rowcount == 0:
            return None
    for algorithm in list_algorithms(database_url, user_id=actor_user_id):
        if algorithm["slug"] == slug:
            return algorithm
    return None


def create_custom_algorithm(
    database_url: str,
    *,
    owner_user_id: int,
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
                slug, owner_user_id, name, description, symbol, timeframe, market, engine_name, history_limit, enabled, params_json, metrics_json, source_type, parent_slug
            )
            VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, FALSE, %s::jsonb, %s::jsonb, 'custom_builder', NULL)
            """,
            (slug, owner_user_id, name, description, symbol, timeframe, market, engine_name, history_limit, json.dumps(params), json.dumps(metrics or {})),
        )
        connection.execute(
            "INSERT INTO algorithm_runtime (algorithm_slug) VALUES (%s) ON CONFLICT (algorithm_slug) DO NOTHING",
            (slug,),
        )
        connection.commit()
    for algorithm in list_algorithms(database_url, user_id=owner_user_id):
        if algorithm["slug"] == slug:
            return algorithm
    raise ValueError("No se pudo crear la seasonal")


def update_custom_algorithm(
    database_url: str,
    *,
    actor_user_id: int,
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
        current = connection.execute("SELECT source_type, owner_user_id FROM algorithms WHERE slug = %s", (slug,)).fetchone()
        if current is None:
            return None
        if str(current["source_type"] or "") != "custom_builder":
            raise ValueError("Solo las estrategias custom pueden editarse desde el builder")
        owner_user_id = current.get("owner_user_id")
        if owner_user_id is None or int(owner_user_id) != actor_user_id:
            raise ValueError("Solo el usuario dueno puede editar esta estrategia")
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
    for algorithm in list_algorithms(database_url, user_id=actor_user_id):
        if algorithm["slug"] == slug:
            return algorithm
    return None


def delete_custom_algorithm(database_url: str, slug: str, *, actor_user_id: int) -> bool:
    with connect(database_url) as connection:
        current = connection.execute("SELECT source_type, owner_user_id FROM algorithms WHERE slug = %s", (slug,)).fetchone()
        if current is None:
            return False
        if str(current["source_type"] or "") != "custom_builder":
            raise ValueError("Solo las estrategias custom pueden eliminarse desde el builder")
        owner_user_id = current.get("owner_user_id")
        if owner_user_id is None or int(owner_user_id) != actor_user_id:
            raise ValueError("Solo el usuario dueno puede eliminar esta estrategia")
        connection.execute("DELETE FROM backtest_jobs WHERE algorithm_id = %s", (slug,))
        cursor = connection.execute("DELETE FROM algorithms WHERE slug = %s", (slug,))
        connection.commit()
        return cursor.rowcount > 0


def capture_custom_algorithm_optimization(
    database_url: str,
    *,
    actor_user_id: int,
    slug: str,
    best_parameters: dict[str, Any],
    optimization_summary: dict[str, Any],
) -> dict[str, Any] | None:
    with connect(database_url) as connection:
        current = connection.execute(
            "SELECT params_json, metrics_json, source_type, owner_user_id FROM algorithms WHERE slug = %s",
            (slug,),
        ).fetchone()
        if current is None:
            return None
        if str(current["source_type"] or "") != "custom_builder":
            raise ValueError("Solo las estrategias custom pueden capturar optimizaciones")
        owner_user_id = current.get("owner_user_id")
        if owner_user_id is None or int(owner_user_id) != actor_user_id:
            raise ValueError("Solo el usuario dueno puede actualizar esta estrategia")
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
    for algorithm in list_algorithms(database_url, user_id=actor_user_id):
        if algorithm["slug"] == slug:
            return algorithm
    return None


def create_algorithm_variant(
    database_url: str,
    *,
    source_job_id: str,
    owner_user_id: int,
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
                slug, owner_user_id, name, description, symbol, timeframe, market, engine_name, history_limit, enabled, params_json, metrics_json, source_type, parent_slug
            )
            VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, FALSE, %s::jsonb, %s::jsonb, 'backtest_variant', %s)
            """,
            (
                slug,
                owner_user_id,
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
    for algorithm in list_algorithms(database_url, user_id=owner_user_id):
        if algorithm["slug"] == slug:
            return algorithm
    raise ValueError("No se pudo crear la variante de seasonal")


def create_backtest_job(database_url: str, *, job_id: str, owner_user_id: int, algorithm_id: str, dataset: dict[str, Any], request_payload: dict[str, Any]) -> None:
    with connect(database_url) as connection:
        connection.execute(
            """
            INSERT INTO backtest_jobs (
                id, owner_user_id, algorithm_id, dataset_id, symbol, timeframe, market, asset_class, status, request_json
            )
            VALUES (%s, %s, %s, %s, %s, %s, %s, %s, 'pending', %s::jsonb)
            """,
            (
                job_id,
                owner_user_id,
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


def list_backtest_jobs(
    database_url: str,
    limit: int = 200,
    *,
    owner_user_id: int,
    include_full_result: bool = False,
    include_legacy_shared: bool = False,
) -> list[dict[str, Any]]:
    with connect(database_url) as connection:
        rows = connection.execute(
            """
            SELECT *
            FROM backtest_jobs
            WHERE owner_user_id = %s
               OR (%s = TRUE AND owner_user_id IS NULL)
            ORDER BY created_at DESC, id DESC
            LIMIT %s
            """,
            (owner_user_id, include_legacy_shared, limit),
        ).fetchall()
    return [_backtest_job_row_to_dict(row, include_full_result=include_full_result) for row in rows]


def get_backtest_job(database_url: str, job_id: str, *, owner_user_id: int, include_legacy_shared: bool = False) -> dict[str, Any] | None:
    with connect(database_url) as connection:
        row = connection.execute(
            """
            SELECT *
            FROM backtest_jobs
            WHERE id = %s
              AND (
                owner_user_id = %s
                OR (%s = TRUE AND owner_user_id IS NULL)
              )
            """,
            (job_id, owner_user_id, include_legacy_shared),
        ).fetchone()
    return _backtest_job_row_to_dict(row, include_full_result=True) if row is not None else None


def delete_backtest_job(database_url: str, job_id: str, *, owner_user_id: int, include_legacy_shared: bool = False) -> bool:
    with connect(database_url) as connection:
        current = connection.execute(
            """
            SELECT status
            FROM backtest_jobs
            WHERE id = %s
              AND (
                owner_user_id = %s
                OR (%s = TRUE AND owner_user_id IS NULL)
              )
            """,
            (job_id, owner_user_id, include_legacy_shared),
        ).fetchone()
        if current is None:
            return False
        if str(current["status"]) not in {"completed", "failed"}:
            raise ValueError("Solo se pueden eliminar jobs completados o fallidos")
        cursor = connection.execute(
            """
            DELETE FROM backtest_jobs
            WHERE id = %s
              AND (
                owner_user_id = %s
                OR (%s = TRUE AND owner_user_id IS NULL)
              )
            """,
            (job_id, owner_user_id, include_legacy_shared),
        )
        connection.commit()
    return cursor.rowcount > 0


def list_compound_strategies(database_url: str, *, owner_user_id: int) -> list[dict[str, Any]]:
    with connect(database_url) as connection:
        rows = connection.execute(
            """
            SELECT s.id, s.slug, s.name, s.description, s.overlap_rules_json, s.created_at, s.updated_at,
                   s.owner_user_id, owner.slug AS owner_slug, owner.name AS owner_name,
                   i.algorithm_slug, i.position
            FROM compound_strategies s
            LEFT JOIN app_users owner ON owner.id = s.owner_user_id
            LEFT JOIN compound_strategy_items i ON i.strategy_id = s.id
            WHERE s.owner_user_id = %s OR s.owner_user_id IS NULL
            ORDER BY LOWER(s.name), s.id, i.position, i.id
            """,
            (owner_user_id,),
        ).fetchall()
    return _compound_strategies_rows_to_dicts(rows)


def create_compound_strategy(
    database_url: str,
    *,
    owner_user_id: int,
    name: str,
    description: str,
    algorithm_slugs: list[str],
    overlap_rules: dict[str, str] | None = None,
) -> dict[str, Any]:
    normalized_name = str(name or "").strip()
    if not normalized_name:
        raise ValueError("name es obligatorio")
    normalized_description = str(description or "").strip()
    normalized_slugs = _normalize_algorithm_slugs(algorithm_slugs)
    normalized_overlap_rules = _normalize_overlap_rules(overlap_rules)

    with connect(database_url) as connection:
        existing = connection.execute(
            "SELECT id FROM compound_strategies WHERE LOWER(name) = LOWER(%s) AND COALESCE(owner_user_id, 0) = %s",
            (normalized_name, owner_user_id),
        ).fetchone()
        if existing is not None:
            raise ValueError("Ya existe una estrategia compuesta con ese nombre")

        _ensure_algorithms_accessible(connection, normalized_slugs, owner_user_id=owner_user_id)
        slug = _create_unique_compound_strategy_slug(connection, normalized_name)
        row = connection.execute(
            """
            INSERT INTO compound_strategies (slug, owner_user_id, name, description, overlap_rules_json)
            VALUES (%s, %s, %s, %s, %s::jsonb)
            RETURNING id
            """,
            (slug, owner_user_id, normalized_name, normalized_description, json.dumps(normalized_overlap_rules)),
        ).fetchone()
        strategy_id = int(row["id"])
        _replace_compound_strategy_items(connection, strategy_id, normalized_slugs)
        connection.commit()

    for strategy in list_compound_strategies(database_url, owner_user_id=owner_user_id):
        if strategy["slug"] == slug:
            return strategy
    raise ValueError("No se pudo crear la estrategia compuesta")


def update_compound_strategy(
    database_url: str,
    *,
    owner_user_id: int,
    slug: str,
    name: str,
    description: str,
    algorithm_slugs: list[str],
    overlap_rules: dict[str, str] | None = None,
) -> dict[str, Any] | None:
    normalized_name = str(name or "").strip()
    if not normalized_name:
        raise ValueError("name es obligatorio")
    normalized_description = str(description or "").strip()
    normalized_slugs = _normalize_algorithm_slugs(algorithm_slugs)
    normalized_overlap_rules = _normalize_overlap_rules(overlap_rules)

    with connect(database_url) as connection:
        current = connection.execute(
            "SELECT id, owner_user_id FROM compound_strategies WHERE slug = %s",
            (slug,),
        ).fetchone()
        if current is None:
            return None
        current_owner_id = current.get("owner_user_id")
        if current_owner_id is None or int(current_owner_id) != owner_user_id:
            raise ValueError("Solo el usuario dueno puede editar esta estrategia compuesta")

        duplicated = connection.execute(
            "SELECT id FROM compound_strategies WHERE LOWER(name) = LOWER(%s) AND slug <> %s AND COALESCE(owner_user_id, 0) = %s",
            (normalized_name, slug, owner_user_id),
        ).fetchone()
        if duplicated is not None:
            raise ValueError("Ya existe una estrategia compuesta con ese nombre")

        _ensure_algorithms_accessible(connection, normalized_slugs, owner_user_id=owner_user_id)
        strategy_id = int(current["id"])
        connection.execute(
            """
            UPDATE compound_strategies
            SET name = %s,
                description = %s,
                overlap_rules_json = %s::jsonb,
                updated_at = NOW()
            WHERE slug = %s
            """,
            (normalized_name, normalized_description, json.dumps(normalized_overlap_rules), slug),
        )
        _replace_compound_strategy_items(connection, strategy_id, normalized_slugs)
        connection.commit()

    for strategy in list_compound_strategies(database_url, owner_user_id=owner_user_id):
        if strategy["slug"] == slug:
            return strategy
    return None


def find_best_completed_backtest_reference(database_url: str, algorithm_id: str, dataset_id: str, *, owner_user_id: int) -> dict[str, Any] | None:
    with connect(database_url) as connection:
        rows = connection.execute(
            """
            SELECT *
            FROM backtest_jobs
            WHERE algorithm_id = %s
              AND dataset_id = %s
              AND owner_user_id = %s
              AND status = 'completed'
              AND result_json IS NOT NULL
            ORDER BY completed_at DESC NULLS LAST, updated_at DESC, id DESC
            """,
            (algorithm_id, dataset_id, owner_user_id),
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


def get_telegram_settings(database_url: str, *, user_id: int) -> dict[str, Any]:
    with connect(database_url) as connection:
        _ensure_user_notification_settings(connection, user_id)
        row = connection.execute("SELECT * FROM user_notification_settings WHERE user_id = %s", (user_id,)).fetchone()
        chat_rows = connection.execute(
            "SELECT id, name, enabled, created_at, updated_at FROM user_telegram_chats WHERE user_id = %s ORDER BY LOWER(name), id",
            (user_id,),
        ).fetchall()
    if row is None:
        return {"enabled": False, "has_bot_token": False, "chats": []}
    return {
        "enabled": bool(row["telegram_enabled"]),
        "has_bot_token": bool(str(row["telegram_bot_token"] or "").strip()),
        "chats": [_telegram_chat_row_to_dict(chat_row) for chat_row in chat_rows],
        "updated_at": _serialize_datetime(row.get("updated_at")),
    }


def get_telegram_delivery_config(database_url: str, *, user_id: int) -> dict[str, Any]:
    with connect(database_url) as connection:
        _ensure_user_notification_settings(connection, user_id)
        row = connection.execute("SELECT * FROM user_notification_settings WHERE user_id = %s", (user_id,)).fetchone()
        chat_rows = connection.execute(
            "SELECT id, name, chat_id, enabled, created_at, updated_at FROM user_telegram_chats WHERE user_id = %s ORDER BY LOWER(name), id",
            (user_id,),
        ).fetchall()
    if row is None:
        return {"enabled": False, "bot_token": "", "chats": []}
    return {
        "enabled": bool(row["telegram_enabled"]),
        "bot_token": row["telegram_bot_token"] or "",
        "chats": [_telegram_chat_row_to_dict(chat_row, include_secret=True) for chat_row in chat_rows],
        "updated_at": _serialize_datetime(row.get("updated_at")),
    }


def save_telegram_settings(database_url: str, *, user_id: int, enabled: bool, bot_token: str | None = None) -> dict[str, Any]:
    with connect(database_url) as connection:
        _ensure_user_notification_settings(connection, user_id)
        current = connection.execute("SELECT * FROM user_notification_settings WHERE user_id = %s", (user_id,)).fetchone()
        next_token = bot_token if bot_token is not None else str((current or {}).get("telegram_bot_token") or "")
        connection.execute(
            """
            INSERT INTO user_notification_settings (user_id, telegram_enabled, telegram_bot_token, updated_at)
            VALUES (%s, %s, %s, NOW())
            ON CONFLICT (user_id) DO UPDATE SET
                telegram_enabled = EXCLUDED.telegram_enabled,
                telegram_bot_token = EXCLUDED.telegram_bot_token,
                updated_at = NOW()
            """,
            (user_id, enabled, next_token),
        )
        connection.commit()
    return get_telegram_settings(database_url, user_id=user_id)


def create_telegram_chat(database_url: str, *, user_id: int, name: str, chat_id: str, enabled: bool = True) -> dict[str, Any]:
    with connect(database_url) as connection:
        connection.execute(
            """
            INSERT INTO user_telegram_chats (user_id, name, chat_id, enabled)
            VALUES (%s, %s, %s, %s)
            ON CONFLICT (user_id, chat_id) DO UPDATE SET
                name = EXCLUDED.name,
                enabled = EXCLUDED.enabled,
                updated_at = NOW()
            """,
            (user_id, name, chat_id, enabled),
        )
        connection.commit()
        row = connection.execute(
            "SELECT id, name, enabled, created_at, updated_at FROM user_telegram_chats WHERE user_id = %s AND chat_id = %s",
            (user_id, chat_id),
        ).fetchone()
    if row is None:
        raise ValueError("No se pudo crear el chat de Telegram")
    return _telegram_chat_row_to_dict(row)


def update_telegram_chat(database_url: str, chat_row_id: int, *, user_id: int, name: str | None = None, enabled: bool | None = None) -> dict[str, Any] | None:
    with connect(database_url) as connection:
        current = connection.execute("SELECT * FROM user_telegram_chats WHERE id = %s AND user_id = %s", (chat_row_id, user_id)).fetchone()
        if current is None:
            return None
        connection.execute(
            "UPDATE user_telegram_chats SET name = %s, enabled = %s, updated_at = NOW() WHERE id = %s AND user_id = %s",
            (name.strip() if name is not None else current["name"], enabled if enabled is not None else bool(current["enabled"]), chat_row_id, user_id),
        )
        connection.commit()
        row = connection.execute(
            "SELECT id, name, enabled, created_at, updated_at FROM user_telegram_chats WHERE id = %s AND user_id = %s",
            (chat_row_id, user_id),
        ).fetchone()
    return _telegram_chat_row_to_dict(row) if row is not None else None


def delete_telegram_chat(database_url: str, chat_row_id: int, *, user_id: int) -> bool:
    with connect(database_url) as connection:
        cursor = connection.execute("DELETE FROM user_telegram_chats WHERE id = %s AND user_id = %s", (chat_row_id, user_id))
        connection.commit()
    return cursor.rowcount > 0


def get_email_settings(database_url: str, *, user_id: int) -> dict[str, Any]:
    with connect(database_url) as connection:
        _ensure_user_notification_settings(connection, user_id)
        row = connection.execute("SELECT * FROM user_notification_settings WHERE user_id = %s", (user_id,)).fetchone()
        recipient_rows = connection.execute(
            "SELECT id, name, email, enabled, created_at, updated_at FROM user_email_recipients WHERE user_id = %s ORDER BY LOWER(name), id",
            (user_id,),
        ).fetchall()
    if row is None:
        return {"enabled": False, "recipients": [], "subject_prefix": "SimpleSeasonal"}
    return {
        "enabled": bool(row["email_enabled"]),
        "subject_prefix": str(row.get("email_subject_prefix") or "SimpleSeasonal"),
        "recipients": [_email_recipient_row_to_dict(item, include_secret=True) for item in recipient_rows],
        "updated_at": _serialize_datetime(row.get("updated_at")),
    }


def save_email_settings(database_url: str, *, user_id: int, enabled: bool, subject_prefix: str | None = None) -> dict[str, Any]:
    with connect(database_url) as connection:
        _ensure_user_notification_settings(connection, user_id)
        current = connection.execute("SELECT * FROM user_notification_settings WHERE user_id = %s", (user_id,)).fetchone()
        next_subject_prefix = subject_prefix if subject_prefix is not None else str((current or {}).get("email_subject_prefix") or "SimpleSeasonal")
        connection.execute(
            """
            INSERT INTO user_notification_settings (user_id, email_enabled, email_subject_prefix, updated_at)
            VALUES (%s, %s, %s, NOW())
            ON CONFLICT (user_id) DO UPDATE SET
                email_enabled = EXCLUDED.email_enabled,
                email_subject_prefix = EXCLUDED.email_subject_prefix,
                updated_at = NOW()
            """,
            (user_id, enabled, next_subject_prefix.strip() or "SimpleSeasonal"),
        )
        connection.commit()
    return get_email_settings(database_url, user_id=user_id)


def create_email_recipient(database_url: str, *, user_id: int, name: str, email: str, enabled: bool = True) -> dict[str, Any]:
    normalized_email = str(email or "").strip().lower()
    if not normalized_email or "@" not in normalized_email:
        raise ValueError("email es obligatorio")
    normalized_name = str(name or "").strip() or normalized_email
    with connect(database_url) as connection:
        connection.execute(
            """
            INSERT INTO user_email_recipients (user_id, name, email, enabled)
            VALUES (%s, %s, %s, %s)
            ON CONFLICT (user_id, email) DO UPDATE SET
                name = EXCLUDED.name,
                enabled = EXCLUDED.enabled,
                updated_at = NOW()
            """,
            (user_id, normalized_name, normalized_email, enabled),
        )
        connection.commit()
        row = connection.execute(
            "SELECT id, name, email, enabled, created_at, updated_at FROM user_email_recipients WHERE user_id = %s AND email = %s",
            (user_id, normalized_email),
        ).fetchone()
    if row is None:
        raise ValueError("No se pudo crear el destinatario de email")
    return _email_recipient_row_to_dict(row, include_secret=True)


def update_email_recipient(database_url: str, recipient_row_id: int, *, user_id: int, name: str | None = None, enabled: bool | None = None) -> dict[str, Any] | None:
    with connect(database_url) as connection:
        current = connection.execute(
            "SELECT * FROM user_email_recipients WHERE id = %s AND user_id = %s",
            (recipient_row_id, user_id),
        ).fetchone()
        if current is None:
            return None
        connection.execute(
            "UPDATE user_email_recipients SET name = %s, enabled = %s, updated_at = NOW() WHERE id = %s AND user_id = %s",
            (name.strip() if name is not None else current["name"], enabled if enabled is not None else bool(current["enabled"]), recipient_row_id, user_id),
        )
        connection.commit()
        row = connection.execute(
            "SELECT id, name, email, enabled, created_at, updated_at FROM user_email_recipients WHERE id = %s AND user_id = %s",
            (recipient_row_id, user_id),
        ).fetchone()
    return _email_recipient_row_to_dict(row, include_secret=True) if row is not None else None


def delete_email_recipient(database_url: str, recipient_row_id: int, *, user_id: int) -> bool:
    with connect(database_url) as connection:
        cursor = connection.execute("DELETE FROM user_email_recipients WHERE id = %s AND user_id = %s", (recipient_row_id, user_id))
        connection.commit()
    return cursor.rowcount > 0


def get_alert_delivery_configs(database_url: str, *, owner_user_id: int | None) -> list[dict[str, Any]]:
    with connect(database_url) as connection:
        if owner_user_id is None:
            user_rows = connection.execute(
                "SELECT id, slug, name, role, email, account_tier, is_active, created_at, updated_at FROM app_users WHERE is_active = TRUE AND role = 'admin' ORDER BY id"
            ).fetchall()
        else:
            user_rows = connection.execute(
                "SELECT id, slug, name, role, email, account_tier, is_active, created_at, updated_at FROM app_users WHERE id = %s AND is_active = TRUE",
                (owner_user_id,),
            ).fetchall()
        payloads: list[dict[str, Any]] = []
        for user_row in user_rows:
            user_id = int(user_row["id"])
            _ensure_user_notification_settings(connection, user_id)
            settings_row = connection.execute("SELECT * FROM user_notification_settings WHERE user_id = %s", (user_id,)).fetchone()
            telegram_rows = connection.execute(
                "SELECT id, name, chat_id, enabled, created_at, updated_at FROM user_telegram_chats WHERE user_id = %s ORDER BY LOWER(name), id",
                (user_id,),
            ).fetchall()
            email_rows = connection.execute(
                "SELECT id, name, email, enabled, created_at, updated_at FROM user_email_recipients WHERE user_id = %s ORDER BY LOWER(name), id",
                (user_id,),
            ).fetchall()
            payloads.append(
                {
                    "user": _user_row_to_dict(user_row),
                    "telegram": {
                        "enabled": bool((settings_row or {}).get("telegram_enabled", False)),
                        "bot_token": str((settings_row or {}).get("telegram_bot_token") or ""),
                        "chats": [_telegram_chat_row_to_dict(item, include_secret=True) for item in telegram_rows],
                    },
                    "email": {
                        "enabled": bool((settings_row or {}).get("email_enabled", False)),
                        "subject_prefix": str((settings_row or {}).get("email_subject_prefix") or "SimpleSeasonal"),
                        "recipients": [_email_recipient_row_to_dict(item, include_secret=True) for item in email_rows],
                    },
                }
            )
    return payloads


def insert_signal(database_url: str, algorithm_slug: str, symbol: str, timeframe: str, action: str, reason: str, price: float, close_time: int, *, owner_user_id: int | None) -> None:
    with connect(database_url) as connection:
        connection.execute(
            "INSERT INTO signals (owner_user_id, algorithm_slug, symbol, timeframe, action, reason, price, close_time) VALUES (%s, %s, %s, %s, %s, %s, %s, %s)",
            (owner_user_id, algorithm_slug, symbol, timeframe, action, reason, price, close_time),
        )
        connection.commit()


def list_signals(database_url: str, limit: int = 100, *, owner_user_id: int) -> list[dict[str, Any]]:
    with connect(database_url) as connection:
        rows = connection.execute(
            "SELECT id, owner_user_id, algorithm_slug, symbol, timeframe, action, reason, price, close_time, created_at FROM signals WHERE owner_user_id = %s ORDER BY id DESC LIMIT %s",
            (owner_user_id, limit),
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
        "id": row["slug"],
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
        "owner_user_id": row.get("owner_user_id"),
        "owner": (
            {
                "id": row.get("owner_id"),
                "slug": row.get("owner_slug"),
                "name": row.get("owner_name"),
                "role": row.get("owner_role"),
                "is_active": bool(row.get("owner_is_active", False)),
            }
            if row.get("owner_id") is not None
            else None
        ),
        "is_shared": row.get("owner_user_id") is None,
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
                "overlap_rules": _decode_json_value(row.get("overlap_rules_json"), {}),
                "algorithm_slugs": [],
                "owner_user_id": row.get("owner_user_id"),
                "owner": (
                    {
                        "slug": row.get("owner_slug"),
                        "name": row.get("owner_name"),
                    }
                    if row.get("owner_slug")
                    else None
                ),
                "is_shared": row.get("owner_user_id") is None,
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


def _normalize_overlap_rules(values: dict[str, Any] | None) -> dict[str, str]:
    if not isinstance(values, dict):
        return {}

    normalized: dict[str, str] = {}
    for key, value in values.items():
        pair_id = str(key or "").strip()
        resolution = str(value or "").strip()
        if not pair_id or not resolution:
            continue
        normalized[pair_id] = resolution
    return normalized


def _ensure_algorithms_accessible(connection: psycopg.Connection, algorithm_slugs: list[str], *, owner_user_id: int) -> None:
    if not algorithm_slugs:
        return
    rows = connection.execute(
        "SELECT slug FROM algorithms WHERE slug = ANY(%s) AND (owner_user_id IS NULL OR owner_user_id = %s)",
        (algorithm_slugs, owner_user_id),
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
    admin_user = _ensure_default_admin_user(connection)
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
        INSERT INTO compound_strategies (slug, owner_user_id, name, description)
        VALUES (%s, %s, %s, %s)
        RETURNING id
        """,
        ("estrategia-compuesta-1", int(admin_user["id"]), "Estrategia Compuesta 1", "Seed inicial de estrategia compuesta"),
    ).fetchone()
    _replace_compound_strategy_items(connection, int(row["id"]), selected_slugs)


def _slugify_name(value: str) -> str:
    normalized = re.sub(r"[^a-z0-9]+", "-", value.strip().lower())
    return normalized.strip("-")


def _get_open_subscription_row(connection: psycopg.Connection, *, user_id: int) -> dict[str, Any] | None:
    return connection.execute(
        """
        SELECT s.id, s.user_id, s.plan_id, s.provider, s.status, s.external_reference,
               s.external_customer_id, s.external_subscription_id, s.checkout_url,
               s.cancel_at_period_end, s.started_at, s.current_period_start,
               s.current_period_end, s.canceled_at, s.metadata_json, s.created_at,
               s.updated_at, p.code AS plan_code, p.name AS plan_name, p.description AS plan_description,
               p.amount_cents AS plan_amount_cents, p.currency AS plan_currency,
               p.interval_unit AS plan_interval_unit, p.interval_count AS plan_interval_count
        FROM billing_subscriptions s
        JOIN billing_plans p ON p.id = s.plan_id
        WHERE s.user_id = %s
          AND s.status IN ('draft', 'pending', 'active', 'past_due')
        ORDER BY CASE s.status
            WHEN 'active' THEN 0
            WHEN 'past_due' THEN 1
            WHEN 'pending' THEN 2
            WHEN 'draft' THEN 3
            ELSE 4
        END, s.created_at DESC, s.id DESC
        LIMIT 1
        """,
        (user_id,),
    ).fetchone()


def _get_subscription_row_by_id(connection: psycopg.Connection, subscription_id: int) -> dict[str, Any] | None:
    return connection.execute(
        """
        SELECT s.id, s.user_id, s.plan_id, s.provider, s.status, s.external_reference,
               s.external_customer_id, s.external_subscription_id, s.checkout_url,
               s.cancel_at_period_end, s.started_at, s.current_period_start,
               s.current_period_end, s.canceled_at, s.metadata_json, s.created_at,
               s.updated_at, p.code AS plan_code, p.name AS plan_name, p.description AS plan_description,
               p.amount_cents AS plan_amount_cents, p.currency AS plan_currency,
               p.interval_unit AS plan_interval_unit, p.interval_count AS plan_interval_count
        FROM billing_subscriptions s
        JOIN billing_plans p ON p.id = s.plan_id
        WHERE s.id = %s
        LIMIT 1
        """,
        (subscription_id,),
    ).fetchone()


def _billing_plan_row_to_dict(row: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": int(row["id"]),
        "code": str(row["code"]),
        "name": str(row["name"]),
        "description": str(row.get("description") or ""),
        "amount_cents": int(row.get("amount_cents") or 0),
        "currency": str(row.get("currency") or "USD"),
        "interval_unit": str(row.get("interval_unit") or "month"),
        "interval_count": int(row.get("interval_count") or 1),
        "active": bool(row.get("active", False)),
        "metadata": _decode_json_value(row.get("metadata_json"), {}),
        "created_at": _serialize_datetime(row.get("created_at")),
        "updated_at": _serialize_datetime(row.get("updated_at")),
    }


def _billing_subscription_row_to_dict(row: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": int(row["id"]),
        "user_id": int(row["user_id"]),
        "plan_id": int(row["plan_id"]),
        "provider": str(row.get("provider") or ""),
        "status": str(row.get("status") or "pending"),
        "external_reference": str(row.get("external_reference") or ""),
        "external_customer_id": str(row.get("external_customer_id") or ""),
        "external_subscription_id": str(row.get("external_subscription_id") or ""),
        "checkout_url": str(row.get("checkout_url") or ""),
        "cancel_at_period_end": bool(row.get("cancel_at_period_end", False)),
        "started_at": _serialize_datetime(row.get("started_at")),
        "current_period_start": _serialize_datetime(row.get("current_period_start")),
        "current_period_end": _serialize_datetime(row.get("current_period_end")),
        "canceled_at": _serialize_datetime(row.get("canceled_at")),
        "metadata": _decode_json_value(row.get("metadata_json"), {}),
        "created_at": _serialize_datetime(row.get("created_at")),
        "updated_at": _serialize_datetime(row.get("updated_at")),
        "plan": {
            "code": str(row.get("plan_code") or DEFAULT_BILLING_PLAN_CODE),
            "name": str(row.get("plan_name") or "Premium mensual"),
            "description": str(row.get("plan_description") or ""),
            "amount_cents": int(row.get("plan_amount_cents") or 0),
            "currency": str(row.get("plan_currency") or "USD"),
            "interval_unit": str(row.get("plan_interval_unit") or "month"),
            "interval_count": int(row.get("plan_interval_count") or 1),
        },
        "grants_premium": _subscription_grants_premium(row),
    }


def _billing_payment_row_to_dict(row: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": int(row["id"]),
        "subscription_id": int(row["subscription_id"]),
        "user_id": int(row["user_id"]),
        "provider": str(row.get("provider") or ""),
        "status": str(row.get("status") or "pending"),
        "amount_cents": int(row.get("amount_cents") or 0),
        "currency": str(row.get("currency") or "USD"),
        "external_payment_id": str(row.get("external_payment_id") or ""),
        "external_invoice_id": str(row.get("external_invoice_id") or ""),
        "provider_reference": str(row.get("provider_reference") or ""),
        "failure_reason": str(row.get("failure_reason") or ""),
        "paid_at": _serialize_datetime(row.get("paid_at")),
        "metadata": _decode_json_value(row.get("metadata_json"), {}),
        "created_at": _serialize_datetime(row.get("created_at")),
        "updated_at": _serialize_datetime(row.get("updated_at")),
    }


def _billing_webhook_row_to_dict(row: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": int(row["id"]),
        "provider": str(row.get("provider") or ""),
        "event_type": str(row.get("event_type") or "unknown"),
        "external_event_id": str(row.get("external_event_id") or ""),
        "signature": str(row.get("signature") or ""),
        "status": str(row.get("status") or "received"),
        "payload": _decode_json_value(row.get("payload_json"), {}),
        "error_text": str(row.get("error_text") or ""),
        "processed_at": _serialize_datetime(row.get("processed_at")),
        "created_at": _serialize_datetime(row.get("created_at")),
    }


def _subscription_grants_premium(row: dict[str, Any] | None) -> bool:
    if row is None:
        return False
    status = str(row.get("status") or "").strip().lower()
    if status not in {"active", "past_due"}:
        return False
    current_period_end = row.get("current_period_end")
    if current_period_end is None:
        return status == "active"
    if isinstance(current_period_end, datetime):
        current_time = datetime.now(current_period_end.tzinfo) if current_period_end.tzinfo else datetime.utcnow()
        return current_period_end >= current_time
    return True


def _current_period_end_sql(subscription_row: dict[str, Any]) -> str:
    interval_count = max(1, int(subscription_row.get("plan_interval_count") or 1))
    interval_unit = str(subscription_row.get("plan_interval_unit") or "month").strip().lower()
    if interval_unit == "day":
        return f"NOW() + INTERVAL '{interval_count} day'"
    if interval_unit == "week":
        return f"NOW() + INTERVAL '{interval_count} week'"
    if interval_unit == "year":
        return f"NOW() + INTERVAL '{interval_count} year'"
    return f"NOW() + INTERVAL '{interval_count} month'"


def _set_user_account_tier(connection: psycopg.Connection, *, user_id: int, account_tier: str) -> None:
    connection.execute(
        "UPDATE app_users SET account_tier = %s, updated_at = NOW() WHERE id = %s",
        (_normalize_account_tier(account_tier), user_id),
    )


def _user_row_to_dict(row: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": int(row["id"]),
        "slug": str(row["slug"]),
        "name": str(row["name"]),
        "role": str(row["role"]),
        "email": str(row.get("email") or ""),
        "account_tier": _normalize_account_tier(row.get("account_tier") or "normal"),
        "is_active": bool(row.get("is_active", False)),
        "created_at": _serialize_datetime(row.get("created_at")),
        "updated_at": _serialize_datetime(row.get("updated_at")),
    }


def _normalize_account_tier(value: object) -> str:
    normalized = str(value or "normal").strip().lower() or "normal"
    if normalized not in {"normal", "premium"}:
        raise ValueError("account_tier no soportado")
    return normalized


def _normalize_billing_provider(value: object) -> str:
    normalized = str(value or "").strip().lower()
    if normalized not in {"paypal", "mercadopago", "crypto"}:
        raise ValueError("provider de billing no soportado")
    return normalized


def _normalize_billing_webhook_status(value: object) -> str:
    normalized = str(value or "received").strip().lower() or "received"
    if normalized not in {"received", "processed", "ignored", "failed"}:
        raise ValueError("status de webhook no soportado")
    return normalized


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


def _email_recipient_row_to_dict(row: dict[str, Any], include_secret: bool = False) -> dict[str, Any]:
    data = {
        "id": row["id"],
        "name": row["name"],
        "enabled": bool(row["enabled"]),
        "created_at": _serialize_datetime(row.get("created_at")),
        "updated_at": _serialize_datetime(row.get("updated_at")),
    }
    if include_secret:
        data["email"] = row["email"]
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