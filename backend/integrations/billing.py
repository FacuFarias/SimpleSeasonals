from __future__ import annotations

import base64
import json
import os
from datetime import datetime, timedelta, timezone
from typing import Any
from urllib import error, request


DEFAULT_PAYPAL_API_BASE_URL = "https://api-m.sandbox.paypal.com"


class BillingProviderError(Exception):
    pass


class BillingProviderConfigurationError(BillingProviderError):
    pass


class BillingProviderNotReadyError(BillingProviderError):
    pass


def get_provider_catalog() -> dict[str, dict[str, Any]]:
    public_base_url = str(os.environ.get("BILLING_PUBLIC_BASE_URL") or "").strip()
    paypal_missing = _missing_env(("PAYPAL_CLIENT_ID", "PAYPAL_CLIENT_SECRET", "PAYPAL_PLAN_ID", "BILLING_PUBLIC_BASE_URL"))
    mercadopago_missing = _missing_env(("MERCADOPAGO_ACCESS_TOKEN", "BILLING_PUBLIC_BASE_URL"))
    return {
        "paypal": {
            "id": "paypal",
            "label": "PayPal",
            "configured": not paypal_missing,
            "supports_checkout": not paypal_missing,
            "missing_env": paypal_missing,
            "public_base_url": public_base_url,
            "notes": ["Requiere un plan mensual ya creado en PayPal y expuesto como PAYPAL_PLAN_ID."],
        },
        "mercadopago": {
            "id": "mercadopago",
            "label": "Mercado Pago",
            "configured": not mercadopago_missing,
            "supports_checkout": False,
            "missing_env": mercadopago_missing,
            "public_base_url": public_base_url,
            "notes": [
                "La base server-side ya esta preparada.",
                "Falta completar la tokenizacion o el flujo con plan asociado desde frontend antes de abrir checkout real.",
            ],
        },
        "crypto": {
            "id": "crypto",
            "label": "Crypto",
            "configured": False,
            "supports_checkout": False,
            "missing_env": [],
            "public_base_url": public_base_url,
            "notes": ["Pendiente de fase 2. Recomendado: procesador externo antes que wallet propia."],
        },
    }


def create_checkout(provider: str, *, external_reference: str, plan: dict[str, Any], user: dict[str, Any]) -> dict[str, Any]:
    normalized_provider = str(provider or "").strip().lower()
    if normalized_provider == "paypal":
        return _create_paypal_checkout(external_reference=external_reference, plan=plan, user=user)
    if normalized_provider == "mercadopago":
        raise BillingProviderNotReadyError(
            "Mercado Pago requiere completar el paso de tokenizacion de pago o plan asociado antes de iniciar el checkout recurrente."
        )
    if normalized_provider == "crypto":
        raise BillingProviderNotReadyError("Crypto queda para una fase posterior sobre un procesador externo.")
    raise BillingProviderError("Proveedor de billing no soportado")


def _create_paypal_checkout(*, external_reference: str, plan: dict[str, Any], user: dict[str, Any]) -> dict[str, Any]:
    client_id = _env_required("PAYPAL_CLIENT_ID")
    client_secret = _env_required("PAYPAL_CLIENT_SECRET")
    plan_id = _env_required("PAYPAL_PLAN_ID")
    public_base_url = _env_required("BILLING_PUBLIC_BASE_URL").rstrip("/")
    api_base_url = str(os.environ.get("PAYPAL_API_BASE_URL") or DEFAULT_PAYPAL_API_BASE_URL).rstrip("/")
    app_name = str(os.environ.get("BILLING_BRAND_NAME") or "SimpleSeasonal").strip() or "SimpleSeasonal"
    token = _paypal_get_access_token(api_base_url=api_base_url, client_id=client_id, client_secret=client_secret)

    payload: dict[str, Any] = {
        "plan_id": plan_id,
        "custom_id": external_reference,
        "application_context": {
            "brand_name": app_name,
            "locale": "es-AR",
            "shipping_preference": "NO_SHIPPING",
            "user_action": "SUBSCRIBE_NOW",
            "return_url": f"{public_base_url}/suscripcion?provider=paypal&status=return",
            "cancel_url": f"{public_base_url}/suscripcion?provider=paypal&status=cancel",
        },
    }
    subscriber_email = str(user.get("email") or "").strip()
    if subscriber_email:
        payload["subscriber"] = {"email_address": subscriber_email}

    response = _json_request(
        f"{api_base_url}/v1/billing/subscriptions",
        method="POST",
        payload=payload,
        headers={
            "Authorization": f"Bearer {token}",
            "PayPal-Request-Id": external_reference,
        },
    )
    approve_url = ""
    for link in response.get("links", []):
        if str(link.get("rel") or "").lower() == "approve":
            approve_url = str(link.get("href") or "").strip()
            break
    if not approve_url:
        raise BillingProviderError("PayPal no devolvio un approve URL para continuar el checkout")
    return {
        "checkout_url": approve_url,
        "external_customer_id": subscriber_email,
        "external_subscription_id": str(response.get("id") or ""),
        "metadata": {
            "provider_status": response.get("status") or "APPROVAL_PENDING",
            "created_at": datetime.now(timezone.utc).isoformat(),
            "plan_interval": f"{plan.get('interval_count')} {plan.get('interval_unit')}",
            "sandbox": api_base_url.startswith("https://api-m.sandbox.paypal.com"),
        },
    }


def build_stub_mercadopago_payload(*, external_reference: str, plan: dict[str, Any], user: dict[str, Any]) -> dict[str, Any]:
    amount = max(0, int(plan.get("amount_cents") or 0)) / 100
    start_date = datetime.now(timezone.utc) + timedelta(hours=1)
    end_date = start_date + timedelta(days=365)
    return {
        "back_url": f"{str(os.environ.get('BILLING_PUBLIC_BASE_URL') or '').rstrip('/')}/suscripcion?provider=mercadopago&status=return",
        "reason": str(plan.get("name") or "SimpleSeasonal Premium"),
        "external_reference": external_reference,
        "payer_email": str(user.get("email") or "").strip(),
        "auto_recurring": {
            "frequency": int(plan.get("interval_count") or 1),
            "frequency_type": f"{str(plan.get('interval_unit') or 'month').lower()}s",
            "start_date": start_date.isoformat(),
            "end_date": end_date.isoformat(),
            "transaction_amount": amount,
            "currency_id": str(plan.get("currency") or "USD"),
        },
        "status": "authorized",
    }


def _paypal_get_access_token(*, api_base_url: str, client_id: str, client_secret: str) -> str:
    raw_credentials = f"{client_id}:{client_secret}".encode("utf-8")
    basic_auth = base64.b64encode(raw_credentials).decode("ascii")
    body = b"grant_type=client_credentials"
    response = _raw_request(
        f"{api_base_url}/v1/oauth2/token",
        method="POST",
        body=body,
        headers={
            "Authorization": f"Basic {basic_auth}",
            "Content-Type": "application/x-www-form-urlencoded",
            "Accept": "application/json",
        },
    )
    token = str(response.get("access_token") or "").strip()
    if not token:
        raise BillingProviderError("PayPal no devolvio access token")
    return token


def _json_request(url: str, *, method: str, payload: dict[str, Any], headers: dict[str, str] | None = None) -> dict[str, Any]:
    body = json.dumps(payload).encode("utf-8")
    request_headers = {
        "Accept": "application/json",
        "Content-Type": "application/json",
        **(headers or {}),
    }
    return _raw_request(url, method=method, body=body, headers=request_headers)


def _raw_request(url: str, *, method: str, body: bytes, headers: dict[str, str]) -> dict[str, Any]:
    http_request = request.Request(url, data=body, headers=headers, method=method)
    try:
        with request.urlopen(http_request, timeout=30) as response:
            raw = response.read().decode("utf-8")
    except error.HTTPError as exc:
        details = exc.read().decode("utf-8", errors="replace")
        raise BillingProviderError(f"Fallo el request al proveedor: {details or exc.reason}") from exc
    except error.URLError as exc:
        raise BillingProviderError(f"No se pudo conectar con el proveedor: {exc.reason}") from exc
    try:
        return json.loads(raw or "{}")
    except json.JSONDecodeError as exc:
        raise BillingProviderError("El proveedor devolvio una respuesta invalida") from exc


def _env_required(name: str) -> str:
    value = str(os.environ.get(name) or "").strip()
    if not value:
        raise BillingProviderConfigurationError(f"Falta configurar {name}")
    return value


def _missing_env(names: tuple[str, ...]) -> list[str]:
    return [name for name in names if not str(os.environ.get(name) or "").strip()]