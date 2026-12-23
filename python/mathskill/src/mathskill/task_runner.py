"""Lightweight subprocess dispatcher for isolated mathematical computation tasks.

Kept separate from ``mathskill.compute`` so the long-lived sidecar process never
has to import NumPy, SciPy, or SymPy on a worker thread just to spawn
``mathskill.compute_worker`` (which also avoids Windows OpenBLAS DLL-loader
deadlocks when importing SciPy from a background thread).
"""

from __future__ import annotations

from collections.abc import Callable
import json
import math
import subprocess

from .workers import python_command, run_process

MAX_TASK_BYTES = 262_144


def run_task(task: dict, timeout: float = 30, should_stop: Callable[[], bool] = lambda: False) -> dict:
    """Execute arbitrary tasks in a subprocess, with a wall-clock deadline."""
    if not isinstance(timeout, (int, float)) or isinstance(timeout, bool) or not math.isfinite(timeout) or timeout <= 0:
        raise ValueError("timeout must be finite and positive")
    try:
        payload = json.dumps(task, allow_nan=False)
    except (TypeError, ValueError) as exc:
        return {"status": "error", "error": {"type": "ValueError", "message": str(exc)}}
    if len(payload) > MAX_TASK_BYTES:
        return {"status": "error", "error": {"type": "ValueError", "message": "task is too large"}}
    try:
        child = run_process(
            python_command("mathskill.compute_worker"),
            input=payload.encode("ascii"),
            timeout=timeout,
            should_stop=should_stop,
        )
    except subprocess.TimeoutExpired:
        return {"status": "error", "error": {"type": "TimeoutError", "message": "task timed out"}}
    try:
        return json.loads(child.stdout)
    except json.JSONDecodeError:
        last = (child.stderr or b"").decode("utf-8", "replace").strip().splitlines()[-1:]
        reason = "".join(f": {line[:300]}" for line in last)
        message = f"the computation ended without an answer (exit code {child.returncode}){reason}"
        return {"status": "error", "error": {"type": "WorkerError", "message": message}}
