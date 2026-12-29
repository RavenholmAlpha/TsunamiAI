"""Controlled scientific Python script runner for numerical simulations, PDE/data analysis, and Matplotlib plotting.

Strictly separated from AST-only pure formula operations. Every execution is isolated in a
dedicated child process with explicit timeout, headless Matplotlib backend, scrubbed env,
artifact capture (PNG/SVG/CSV/JSON + optional SCI_PLOT_SPEC), and immutable provenance in runs/.
"""

from __future__ import annotations

import base64
from collections.abc import Callable
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import subprocess
import sys
import uuid

from . import figure_fonts
from .core import MathSkillError, Project, atomic_json, without_nonfinite
from .runs import SCIENTIFIC_STATUS, cited_evidence, versions
from .workers import OWN_PROCESS_GROUP, TaskCancelled, run_process

MAX_SCRIPT_CHARS = 100_000
MAX_CAPTURE_BYTES = 128 * 1024
MAX_PREVIEW_IMAGE_BYTES = 2 * 1024 * 1024
LEFT_BEHIND = {
    "stopped": "The script left a process running when it ended; that process was stopped, and what it had not written yet is lost.",
    "running": "The script left a process running that had detached itself; it goes on, and what it writes from now on is lost.",
}

# Minimal helper preamble injected only via env path, never modifying user script text
PREAMBLE_HELPER = """
import json as _sci_json, os as _sci_os, re as _sci_re
from pathlib import Path as _SciPath

SCI_ARTIFACT_DIR = _SciPath(_sci_os.environ["TSUNAMI_SCI_ARTIFACT_DIR"])
SCI_PROJECT_ROOT = _SciPath(_sci_os.environ["TSUNAMI_SCI_PROJECT_ROOT"])
_sci_os.chdir(SCI_PROJECT_ROOT)

_SCI_BASENAME_RE = _sci_re.compile(r"^[\\w.-]{1,80}$")
_SCI_RESERVED_NAMES = {"con", "prn", "aux", "nul", *(f"com{i}" for i in range(1, 10)), *(f"lpt{i}" for i in range(1, 10))}

def _sci_validate_name(raw: str, strip_suffix: str = "") -> str:
    \"\"\"Ensure artifact basename stays strictly inside SCI_ARTIFACT_DIR with no traversal or separators.\"\"\"
    if not isinstance(raw, str):
        raise ValueError("artifact name must be a string")
    if "/" in raw or "\\\\" in raw or ".." in raw or "\\x00" in raw:
        raise ValueError(f"Invalid artifact name {raw!r}: path separators and '..' are forbidden")
    cleaned = raw.removesuffix(strip_suffix) if strip_suffix else raw
    if (
        not cleaned
        or cleaned in {".", ".."}
        or cleaned.startswith(".")
        or cleaned.endswith(".")
        or not _SCI_BASENAME_RE.fullmatch(cleaned)
        or cleaned.split(".")[0].lower() in _SCI_RESERVED_NAMES
    ):
        raise ValueError(
            f"Invalid artifact name {raw!r}: must be a 1-80 character basename without path separators or '..'"
        )
    return cleaned

def _sci_safe_artifact_path(stem: str, suffix: str) -> _SciPath:
    root = SCI_ARTIFACT_DIR.resolve()
    target = (root / f"{stem}{suffix}").resolve()
    if target.parent != root:
        raise ValueError(f"Artifact path escapes run directory: {stem}{suffix}")
    return target

def _sci_unused(name: str, *suffixes: str) -> str:
    \"\"\"Return the name, with a number once this run has saved a figure under it: a later one must not replace it.\"\"\"
    number, unused = 1, name
    while any(_sci_safe_artifact_path(unused, suffix).exists() for suffix in suffixes):
        number += 1
        unused = f"{name}_{number}"
    return unused

def emit_plot_spec(spec: dict, name: str = "plot.sci-plot.json") -> str:
    \"\"\"Save an interactive ECharts SciPlotSpec JSON artifact for inline rendering.\"\"\"
    stem = _sci_validate_name(name, ".sci-plot.json")
    stem = _sci_unused(stem, ".sci-plot.json")
    target = _sci_safe_artifact_path(stem, ".sci-plot.json")
    # JSON has no NaN or infinity; a plot shows a gap where a value is null.
    spec = _sci_json.loads(_sci_json.dumps(spec), parse_constant=lambda _: None)
    target.write_text(_sci_json.dumps(spec, ensure_ascii=False, indent=2), encoding="utf-8")
    return str(target)

def save_figure(fig=None, name: str = "figure", dpi: int = 180) -> dict:
    \"\"\"Save both PNG and SVG publication figures into the run's artifact directory.\"\"\"
    import matplotlib.pyplot as _plt
    stem = _sci_validate_name(name)
    target_fig = fig if fig is not None else _plt.gcf()
    stem = _sci_unused(stem, ".png", ".svg")
    png = _sci_safe_artifact_path(stem, ".png")
    svg = _sci_safe_artifact_path(stem, ".svg")
    target_fig.savefig(png, format="png", dpi=dpi, bbox_inches="tight")
    target_fig.savefig(svg, format="svg", bbox_inches="tight")
    return {"png": str(png), "svg": str(svg)}
""".strip()


def _captured_text(output: bytes) -> str:
    return output.decode("utf-8", errors="replace").replace("\r\n", "\n")


def run_scientific_script(
    project: Project,
    *,
    code: str,
    title: str = "Scientific Python Experiment",
    source_blocks: list[str] | None = None,
    timeout: float = 60.0,
    libraries=None,
    should_stop: Callable[[], bool] = lambda: False,
) -> dict:
    """Execute a scientific Python script in an isolated subprocess and save full run provenance.

    The libraries are where source_blocks are looked up (see cited_evidence).
    """
    from .knowledge import KnowledgeBase

    if not isinstance(code, str) or not code.strip():
        raise MathSkillError("code must be a non-empty Python script")
    if len(code) > MAX_SCRIPT_CHARS:
        raise MathSkillError(f"script exceeds {MAX_SCRIPT_CHARS} characters")
    if not isinstance(timeout, (int, float)) or timeout <= 0 or timeout > 600:
        raise MathSkillError("timeout must be in (0, 600] seconds")

    block_ids = source_blocks or []
    if not isinstance(block_ids, list):
        raise MathSkillError("source_blocks must be a list of at most 100 block IDs")
    evidence = cited_evidence(libraries or [("project", KnowledgeBase(project))], block_ids)

    run_id = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S") + "-" + uuid.uuid4().hex[:12]
    started = datetime.now(timezone.utc).isoformat()
    artifact_rel = f"runs/artifacts/{run_id}"
    artifact_dir = project.path(artifact_rel)
    artifact_dir.mkdir(parents=True, exist_ok=True)

    # Write helper module, untouched user script, and bootstrap runner inside isolated run artifact dir.
    # Running user code through exec(compile(..., dont_inherit=True)) preserves line 1 for `from __future__ import ...`.
    helper_path = artifact_dir / "_tsunami_sci_helpers.py"
    bootstrap_path = artifact_dir / "_tsunami_sci_bootstrap.py"
    script_path = artifact_dir / "experiment.py"
    helpers = PREAMBLE_HELPER + "\n"
    if "plot" in code:  # also in "matplotlib"; others need not wait while Matplotlib makes its first list of fonts
        helpers += "\n\n" + Path(figure_fonts.__file__).read_text(encoding="utf-8") + "\n\nuse_chinese_fonts()\n"
    helper_path.write_text(helpers, encoding="utf-8")
    script_path.write_text(code if code.endswith("\n") else code + "\n", encoding="utf-8")
    bootstrap_code = (
        f"{OWN_PROCESS_GROUP}; import sys as _ts_sys, types as _ts_types\n"
        "for _ts_stream in (_ts_sys.stdout, _ts_sys.stderr):\n"
        "    if hasattr(_ts_stream, 'reconfigure'):\n"
        "        _ts_stream.reconfigure(newline='\\n')\n"
        f"_ts_sys.path.insert(0, {str(artifact_dir)!r})\n"
        "from _tsunami_sci_helpers import SCI_ARTIFACT_DIR, SCI_PROJECT_ROOT, emit_plot_spec, save_figure\n"
        "import matplotlib as _ts_mpl\n"
        "_ts_mpl.use('Agg', force=True)\n"
        f"_ts_script = {str(script_path)!r}\n"
        "with open(_ts_script, encoding='utf-8') as _ts_fh:\n"
        "    _ts_user_code = _ts_fh.read()\n"
        "_ts_main = _ts_types.ModuleType('__main__')\n"
        "_ts_main.__dict__.update({\n"
        "    '__file__': _ts_script,\n"
        "    '__builtins__': __builtins__,\n"
        "    'SCI_ARTIFACT_DIR': SCI_ARTIFACT_DIR,\n"
        "    'SCI_PROJECT_ROOT': SCI_PROJECT_ROOT,\n"
        "    'emit_plot_spec': emit_plot_spec,\n"
        "    'save_figure': save_figure,\n"
        "})\n"
        "_ts_sys.modules['__main__'] = _ts_main\n"
        "_ts_sys.argv = [_ts_script]\n"
        "exec(compile(_ts_user_code, _ts_script, 'exec', dont_inherit=True), _ts_main.__dict__)\n"
    )
    bootstrap_path.write_text(bootstrap_code, encoding="utf-8")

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

    timed_out = cancelled = False
    left = None
    exit_code = -1
    output = errors = b""
    ending = ""
    try:
        finished = run_process(
            [sys.executable, str(bootstrap_path)],
            timeout=timeout,
            should_stop=should_stop,
            max_output=MAX_CAPTURE_BYTES,
            env=env,
        )
        exit_code, output, errors = finished.returncode, finished.stdout, finished.stderr
        left = finished.left
    except subprocess.TimeoutExpired as exc:
        timed_out = True
        output, errors = exc.output, exc.stderr
        ending = f"\n[TimeoutError] script exceeded {timeout}s"
    except TaskCancelled:
        cancelled = True
        ending = "\n[Cancelled] script was cancelled before it ended"
    stdout = _captured_text(output)
    stderr = _captured_text(errors) + ending

    # Collect generated artifacts
    captured_artifacts: list[dict] = []
    plot_specs: list[dict] = []
    image_previews: list[dict] = []
    for entry in sorted(artifact_dir.iterdir()):
        if entry.name in {"_tsunami_sci_helpers.py", "_tsunami_sci_bootstrap.py", "experiment.py"} or not entry.is_file():
            continue
        rel = entry.relative_to(project.root).as_posix()
        size = entry.stat().st_size
        suffix = entry.suffix.lower()
        captured_artifacts.append({"name": entry.name, "relative_path": rel, "bytes": size, "ext": suffix})
        if entry.name.endswith(".sci-plot.json") and size <= 2 * 1024 * 1024:
            try:
                spec = without_nonfinite(json.loads(entry.read_text(encoding="utf-8")))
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

    result = {
        "status": "cancelled" if cancelled else "success" if exit_code == 0 else "error",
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
            "Numerical Python script output is computed_not_independently_validated; verify convergence, units, and boundary conditions.",
            *([LEFT_BEHIND[left]] if left else []),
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
        "scientific_status": SCIENTIFIC_STATUS.get(result["status"], "failed"),
    }
    run_rel = f"runs/{run_id}.json"
    atomic_json(project.path(run_rel), record)

    return {
        **result,
        "image_previews": image_previews,
        "run_id": run_id,
        "run_path": run_rel,
        "scientific_status": record["scientific_status"],
    }
