"""Isolated JSON-lines-free one-shot worker for compute.run_task."""

import json
import os
import sys

from .compute import MAX_TASK_BYTES, execute_task
from .core import without_nonfinite


def _apply_posix_memory_guard() -> None:
    """Apply optional soft virtual-memory guard on macOS/Linux when configured."""
    limit_mb_raw = os.environ.get("MATHSKILL_MAX_MEMORY_MB", "").strip()
    if not limit_mb_raw or os.name == "nt":
        return
    try:
        import resource

        limit_bytes = int(limit_mb_raw) * 1024 * 1024
        if limit_bytes >= 256 * 1024 * 1024 and hasattr(resource, "RLIMIT_AS"):
            soft, hard = resource.getrlimit(resource.RLIMIT_AS)
            target = min(limit_bytes, hard) if hard > 0 else limit_bytes
            resource.setrlimit(resource.RLIMIT_AS, (target, hard))
    except Exception:
        pass


def main():
    _apply_posix_memory_guard()
    try:
        raw = sys.stdin.read(MAX_TASK_BYTES + 1)
        if len(raw) > MAX_TASK_BYTES:
            raise ValueError("task is too large")
        result = execute_task(json.loads(raw))
    except Exception as exc:  # SymPy and mpmath also have errors of their own.
        name = type(exc).__name__
        result = {"status": "error", "error": {"type": name, "message": str(exc).strip() or f"SymPy has no method for this ({name})"}}
    try:
        print(json.dumps(result, allow_nan=False))
    except ValueError:
        result.setdefault("warnings", []).append("values that are undefined or too large are given as null")
        print(json.dumps(without_nonfinite(result)))


if __name__ == "__main__":
    main()
