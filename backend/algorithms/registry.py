from __future__ import annotations

from typing import Any

from backend.catalog import default_algorithms as _default_algorithms


def default_algorithms() -> list[dict[str, Any]]:
    return _default_algorithms()


__all__ = ["default_algorithms"]
