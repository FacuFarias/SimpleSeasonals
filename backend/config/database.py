from __future__ import annotations

import os


def get_database_url() -> str:
    direct_url = (os.getenv("SIMPLESEASONAL_DATABASE_URL") or os.getenv("DATABASE_URL") or "").strip()
    if direct_url:
        return direct_url

    host = (os.getenv("POSTGRES_HOST") or "localhost").strip()
    port = (os.getenv("POSTGRES_PORT") or "5432").strip()
    database = (os.getenv("POSTGRES_DB") or "simpleseasonal").strip()
    user = (os.getenv("POSTGRES_USER") or "postgres").strip()
    password = os.getenv("POSTGRES_PASSWORD") or "postgres"
    sslmode = (os.getenv("POSTGRES_SSLMODE") or "prefer").strip()
    return f"postgresql://{user}:{password}@{host}:{port}/{database}?sslmode={sslmode}"


__all__ = ["get_database_url"]