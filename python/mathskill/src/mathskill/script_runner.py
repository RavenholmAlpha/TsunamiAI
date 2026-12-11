"""Controlled scientific Python script runner for numerical simulations, PDE/data analysis, and Matplotlib plotting.

Strictly separated from AST-only pure formula operations. Every execution is isolated in a
dedicated child process with explicit timeout, headless Matplotlib backend, scrubbed env,
artifact capture (PNG/SVG/CSV/JSON + optional SCI_PLOT_SPEC), and immutable provenance in runs/.
"""

from __future__ import annotations

import base64
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import subprocess
import sys
import uuid

from .core import MathSkillError, Project, atomic_json
from .runs import versions

MAX_SCRIPT_CHARS = 100_000
MAX_CAPTURE_BYTES = 128 * 1024
MAX_PREVIEW_IMAGE_BYTES = 2 * 1024 * 1024

# Minimal helper preamble injected only via env path, never modifying user script text
PREAMBLE_HELPER = """
import json as _sci_json, os as _sci_os
from pathlib import Path as _SciPath

SCI_ARTIFACT_DIR = _SciPath(_sci_os.environ["TSUNAMI_SCI_ARTIFACT_DIR"])
SCI_PROJECT_ROOT = _SciPath(_sci_os.environ["TSUNAMI_SCI_PROJECT_ROOT"])
_SCI_PLOT_SEQ = 0

def emit_plot_spec(spec: dict, name: str = "plot.sci-plot.json") -> str:
    \"\"\"Save an interactive ECharts SciPlotSpec JSON artifact for inline rendering.\"\"\"
    global _SCI_PLOT_SEQ
    _SCI_PLOT_SEQ += 1
    if name == "plot.sci-plot.json":
        filename = "plot.sci-plot.json" if _SCI_PLOT_SEQ == 1 else f"plot_{_SCI_PLOT_SEQ}.sci-plot.json"
    else:
        filename = name if name.endswith(".sci-plot.json") else f"{name}.sci-plot.json"
    target = SCI_ARTIFACT_DIR / filename
    target.write_text(_sci_json.dumps(spec, ensure_ascii=False, indent=2), encoding="utf-8")
    return str(target)

def save_figure(fig=None, name: str = "figure", dpi: int = 180) -> dict:
    \"\"\"Save both PNG and SVG publication figures into the run's artifact directory.\"\"\"
    import matplotlib.pyplot as _plt
    target_fig = fig if fig is not None else _plt.gcf()
    png = SCI_ARTIFACT_DIR / f"{name}.png"
    svg = SCI_ARTIFACT_DIR / f"{name}.svg"
    target_fig.savefig(png, format="png", dpi=dpi, bbox_inches="tight")
    target_fig.savefig(svg, format="svg", bbox_inches="tight")
    return {"png": str(png), "svg": str(svg)}
""".strip()


def run_scientific_script(
    project: Project,
    *,
    code: str,
    title: str = "Scientific Python Experiment",
    source_blocks: list[str] | None = None,
    timeout: float = 60.0,
) -> dict:
    """Execute a scientific Python script in an isolated subprocess and save full run provenance."""
    from .knowledge import KnowledgeBase
    from .reviews import apply_reviews

    if not isinstance(code, str) or not code.strip():
        raise MathSkillError("code must be a non-empty Python script")
    if len(code) > MAX_SCRIPT_CHARS:
        raise MathSkillError(f"script exceeds {MAX_SCRIPT_CHARS} characters")
    if not isinstance(timeout, (int, float)) or timeout <= 0 or timeout > 600:
        raise MathSkillError("timeout must be in (0, 600] seconds")

    block_ids = source_blocks or []
    if not isinstance(block_ids, list) or len(block_ids) > 100 or not all(isinstance(b, str) for b in block_ids):
        raise MathSkillError("source_blocks must be a list of at most 100 block IDs")

    evidence = []
    if block_ids:
        kb = KnowledgeBase(project)
        with project.lock():
            for bid in block_ids:
                evidence.append(kb.get_block(bid))
            evidence = apply_reviews(project, evidence)

    run_id = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S") + "-" + uuid.uuid4().hex[:12]
    started = datetime.now(timezone.utc).isoformat()
    artifact_rel = f"runs/artifacts/{run_id}"
    artifact_dir = project.path(artifact_rel)
    artifact_dir.mkdir(parents=True, exist_ok=True)

    # Write helper module & user script inside isolated run artifact dir
    helper_path = artifact_dir / "_tsunami_sci_helpers.py"
    script_path = artifact_dir / "experiment.py"
    helper_path.write_text(PREAMBLE_HELPER + "\n", encoding="utf-8")
    wrapped_code = (
        "import sys as _ts_sys\n"
        f"_ts_sys.path.insert(0, {str(artifact_dir)!r})\n"
        "from _tsunami_sci_helpers import SCI_ARTIFACT_DIR, SCI_PROJECT_ROOT, emit_plot_spec, save_figure\n"
        "import matplotlib as _ts_mpl\n"
        "_ts_mpl.use('Agg', force=True)\n\n"
        + code
        + "\n"
    )
    script_path.write_text(wrapped_code, encoding="utf-8")

    # Scrubbed environment: offline-first, headless Matplotlib, UTF-8
    env = {
        k: v
        for k, v in os.environ.items()
        if not any(tok in k.upper() for tok in ("KEY", "TOKEN", "SECRET", "PASSWORD", "CREDENTIAL", "AUTH", "COOKIE"))
        and k.upper() not in {"PYTHONPATH", "PYTHONSTARTUP"}
    }
    env.update(
        {
            "PYTHONUTF8": "1",
            "PYTHONNOUSERSITE": "1",
            "MPLBACKEND": "Agg",
            "HF_HUB_OFFLINE": "1",
            "TRANSFORMERS_OFFLINE": "1",
            "TSUNAMI_SCI_ARTIFACT_DIR": str(artifact_dir),
            "TSUNAMI_SCI_PROJECT_ROOT": str(project.root),
        }
    )

    timed_out = False
    try:
        proc = subprocess.run(
            [sys.executable, str(script_path)],
            cwd=str(project.root),
            env=env,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=timeout,
            check=False,
        )
        exit_code = proc.returncode
        stdout = (proc.stdout or "")[:MAX_CAPTURE_BYTES]
        stderr = (proc.stderr or "")[:MAX_CAPTURE_BYTES]
    except subprocess.TimeoutExpired as exc:
        timed_out = True
        exit_code = -1
        stdout = (exc.stdout.decode("utf-8", errors="replace") if isinstance(exc.stdout, bytes) else (exc.stdout or ""))[:MAX_CAPTURE_BYTES]
        stderr = ((exc.stderr.decode("utf-8", errors="replace") if isinstance(exc.stderr, bytes) else (exc.stderr or "")) + f"\n[TimeoutError] script exceeded {timeout}s")[:MAX_CAPTURE_BYTES]

    # Collect generated artifacts
    captured_artifacts: list[dict] = []
    plot_specs: list[dict] = []
    image_previews: list[dict] = []
    for entry in sorted(artifact_dir.iterdir()):
        if entry.name in {"_tsunami_sci_helpers.py", "experiment.py"} or not entry.is_file():
            continue
        rel = entry.relative_to(project.root).as_posix()
        size = entry.stat().st_size
        suffix = entry.suffix.lower()
        captured_artifacts.append({"name": entry.name, "relative_path": rel, "bytes": size, "ext": suffix})
        if entry.name.endswith(".sci-plot.json") and size <= 2 * 1024 * 1024:
            try:
                spec = json.loads(entry.read_text(encoding="utf-8"))
                if isinstance(spec, dict) and isinstance(spec.get("series"), list):
                    plot_specs.append(spec)
            except Exception:
                pass
        elif suffix == ".png" and size <= MAX_PREVIEW_IMAGE_BYTES and len(image_previews) < 4:
            image_previews.append(
                {
                    "name": entry.name,
                    "relative_path": rel,
                    "mime_type": "image/png",
                    "base64": base64.b64encode(entry.read_bytes()).decode("ascii"),
                }
            )

    ok = (not timed_out) and exit_code == 0
    result = {
        "status": "success" if ok else "error",
        "operation": "run_scientific_script",
        "title": title,
        "exit_code": exit_code,
        "timed_out": timed_out,
        "stdout": stdout,
        "stderr": stderr,
        "artifacts": captured_artifacts,
        "plot_specs": plot_specs,
        "image_artifacts": [a["relative_path"] for a in captured_artifacts if a["ext"] in {".png", ".svg"}],
        "warnings": [
            "Numerical Python script output is computed_not_independently_validated; verify convergence, units, and boundary conditions."
        ],
    }
    record = {
        "schema_version": 1,
        "run_id": run_id,
        "started_at": started,
        "finished_at": datetime.now(timezone.utc).isoformat(),
        "task": {"operation": "run_scientific_script", "title": title, "code": code, "source_blocks": block_ids, "timeout": timeout},
        "result": result,
        "evidence": evidence,
        "environment": versions(),
        "scientific_status": "computed_not_independently_validated" if ok else "failed",
    }
    run_rel = f"runs/{run_id}.json"
    with project.lock():
        atomic_json(project.path(run_rel), record)

    return {
        **result,
        "image_previews": image_previews,
        "run_id": run_id,
        "run_path": run_rel,
        "scientific_status": record["scientific_status"],
    }
