"""Portable provenance records for bounded calculations, plots, and run inspection."""

from __future__ import annotations

import base64
from datetime import datetime, timezone
from importlib.metadata import PackageNotFoundError, version
import platform
import uuid

from .core import MathSkillError, atomic_json, read_json, validate_id


def versions():
    values = {"python": platform.python_version(), "platform": platform.platform()}
    for name in ("mathskill", "lancedb", "pyarrow", "sympy", "scipy", "numpy", "matplotlib", "pypdf"):
        try:
            values[name] = version(name)
        except PackageNotFoundError:
            values[name] = "unavailable"
    return values


def compute_record(project, task, timeout=30):
    from .compute import run_task
    from .knowledge import KnowledgeBase
    from .plotting import render_matplotlib_figure
    from .reviews import apply_reviews

    run_id = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S") + "-" + uuid.uuid4().hex[:12]
    started = datetime.now(timezone.utc).isoformat()
    evidence = []
    preview_png_b64: str | None = None
    image_artifacts: list[str] = []
    try:
        if not isinstance(task, dict):
            raise MathSkillError("Task must be a JSON object")
        block_ids = task.get("source_blocks", [])
        if not isinstance(block_ids, list) or len(block_ids) > 100 or not all(isinstance(b, str) for b in block_ids):
            raise MathSkillError("source_blocks must be a list of at most 100 block IDs")
        kb = KnowledgeBase(project)
        with project.lock():
            for block_id in block_ids:
                evidence.append(kb.get_block(block_id))
            evidence = apply_reviews(project, evidence)
        result = run_task(task, timeout=timeout)
    except (ValueError, OSError, KeyError) as exc:
        result = {"status": "error", "error": {"type": type(exc).__name__, "message": str(exc)}}

    # Persist publication-grade PNG/SVG figures for plot-producing runs while keeping runs/*.json compact
    inner = result.get("result") if isinstance(result, dict) else None
    if result.get("status") == "success" and isinstance(inner, dict):
        if "preview_png_base64" in inner:
            preview_png_b64 = inner.pop("preview_png_base64", None)
            svg_text = inner.pop("preview_svg", None)
            if preview_png_b64:
                png_rel = f"runs/plots/{run_id}.png"
                png_path = project.path(png_rel)
                png_path.parent.mkdir(parents=True, exist_ok=True)
                png_path.write_bytes(base64.b64decode(preview_png_b64))
                image_artifacts.append(png_rel)
            if svg_text:
                svg_rel = f"runs/plots/{run_id}.svg"
                svg_path = project.path(svg_rel)
                svg_path.parent.mkdir(parents=True, exist_ok=True)
                svg_path.write_text(svg_text, encoding="utf-8")
                image_artifacts.append(svg_rel)
        elif isinstance(inner.get("plot_spec"), dict) and task.get("save_figure", False):
            png_rel = f"runs/plots/{run_id}.png"
            svg_rel = f"runs/plots/{run_id}.svg"
            preview_png_b64, _ = render_matplotlib_figure(
                inner["plot_spec"],
                png_path=project.path(png_rel),
                svg_path=project.path(svg_rel),
            )
            image_artifacts.extend([png_rel, svg_rel])
        if image_artifacts:
            inner["image_artifacts"] = image_artifacts
        if isinstance(inner.get("plot_spec"), dict):
            meta = inner["plot_spec"].setdefault("metadata", {})
            meta["runId"] = run_id
            if task.get("source_blocks"):
                meta["sourceBlocks"] = list(task["source_blocks"])

    record = {
        "schema_version": 1,
        "run_id": run_id,
        "started_at": started,
        "finished_at": datetime.now(timezone.utc).isoformat(),
        "task": task,
        "result": result,
        "evidence": evidence,
        "environment": versions(),
        "scientific_status": "computed_not_independently_validated" if result.get("status") == "success" else "failed",
    }
    relative = f"runs/{run_id}.json"
    with project.lock():
        atomic_json(project.path(relative), record)
    response = {
        **result,
        "run_id": run_id,
        "run_path": relative,
        "scientific_status": record["scientific_status"],
    }
    if preview_png_b64:
        response["preview_png_base64"] = preview_png_b64
    if image_artifacts:
        response["image_artifacts"] = image_artifacts
    return response


def list_runs(project, limit: int = 50) -> list[dict]:
    """List saved calculation/script run summaries ordered newest-first."""
    runs_dir = project.path("runs")
    if not runs_dir.is_dir():
        return []
    files = sorted(runs_dir.glob("*.json"), key=lambda p: p.name, reverse=True)[: max(1, min(limit, 200))]
    summaries: list[dict] = []
    for path in files:
        try:
            rec = read_json(project.path(path.relative_to(project.root)))
        except Exception:
            continue
        task = rec.get("task") or {}
        res = rec.get("result") or {}
        inner = res.get("result") if isinstance(res.get("result"), dict) else res
        summaries.append(
            {
                "run_id": rec.get("run_id", path.stem),
                "run_path": f"runs/{path.name}",
                "started_at": rec.get("started_at", ""),
                "finished_at": rec.get("finished_at", ""),
                "operation": task.get("operation", res.get("operation", "unknown")),
                "domain": task.get("domain", res.get("domain", "real")),
                "status": res.get("status", "unknown"),
                "scientific_status": rec.get("scientific_status", "unknown"),
                "task_id": task.get("task_id"),
                "result_latex": inner.get("result_latex") if isinstance(inner, dict) else None,
                "expression": inner.get("expression") if isinstance(inner, dict) else None,
                "warnings": res.get("warnings", []),
                "source_blocks": task.get("source_blocks", []),
                "has_plot": bool(
                    isinstance(inner, dict)
                    and (inner.get("plot_spec") or inner.get("plot_specs") or inner.get("image_artifacts"))
                ),
                "image_artifacts": (inner.get("image_artifacts") if isinstance(inner, dict) else None) or [],
            }
        )
    return summaries


def read_run(project, run_id: str) -> dict:
    """Read a full saved run provenance record by run_id."""
    validate_id(run_id)
    path = project.path(f"runs/{run_id}.json", must_exist=True)
    return read_json(path)
