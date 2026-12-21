"""Regression tests for TSUNAMI Sci Python kernel upgrades, bug fixes, plotting, vector DB, and Sidecar RPC."""

from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

from matplotlib.font_manager import fontManager
import pytest

from mathskill.compute import execute_task, run_task
from mathskill.core import Project
from mathskill.figure_fonts import CHINESE_FONTS
from mathskill.knowledge import KnowledgeBase
from mathskill.plotting import render_matplotlib_figure
from mathskill.runs import compute_record, list_runs, read_run
from mathskill.script_runner import run_scientific_script
from mathskill.sections import extract_conventions, infer_doc_role


def test_bugfix_infer_doc_role_textbook_reachable():
    role = infer_doc_role("auto", "literature", "Quantum Electrodynamics Textbook", [{"text": "Chapter 1 Introduction"}], 25, total_pages=320)
    assert role == "textbook"
    rev = infer_doc_role("auto", "literature", "Review of Strong-Field QED", [{"text": "Overview and scope of this review"}], 18, total_pages=90)
    assert rev == "review"


def test_bugfix_compact_east_coast_metric_extracted():
    conv = extract_conventions(
        {"document_id": "doc1"},
        [{"block_id": "b1", "text": "Throughout this paper we use the metric signature (-+++) and natural units hbar=c=1."}],
    )
    assert conv["metric_signature"] == "(-, +, +, +)"
    assert conv["natural_units"] is True


def test_bugfix_large_task_between_20kb_and_60kb_succeeds_in_worker():
    # Previously rejected by compute_worker.py hardcoded 20,000 byte limit while compute.py allowed 40,000
    task = {
        "operation": "simplify",
        "symbols": {"x": {"real": True}},
        "expression": "x + x",
        "context": {"note": "A" * 25_000},
    }
    res = run_task(task, timeout=20)
    assert res["status"] == "success"
    assert res["result"]["expression"] == "2*x"
    assert res["result"]["result_latex"] == "2 x"


def test_solve_equation_symbolic_and_numeric():
    sym_res = execute_task(
        {
            "operation": "solve_equation",
            "mode": "symbolic",
            "symbols": {"x": {"real": True}, "a": {"positive": True}},
            "equation": "x**2 - a**2 = 0",
            "variable": "x",
        }
    )
    assert sym_res["status"] == "success"
    assert sym_res["result"]["solution_count"] == 2
    assert sym_res["result"]["result_latex"]

    num_res = execute_task(
        {
            "operation": "solve_equation",
            "mode": "numeric",
            "symbols": {"x": {"real": True}},
            "equation": "cos(x) - x = 0",
            "variable": "x",
            "bracket": [0.0, 1.5],
        }
    )
    assert num_res["status"] == "success"
    assert num_res["result"]["solution"]["x"] == pytest.approx(0.7390851332, rel=1e-7)
    assert num_res["result"]["max_residual"] < 1e-9


def test_series_expand_and_dimensional_check():
    ser = execute_task(
        {
            "operation": "series_expand",
            "symbols": {"x": {"real": True}},
            "expression": "sin(x)/x",
            "variable": "x",
            "point": "0",
            "order": 6,
        }
    )
    assert ser["status"] == "success"
    assert "x**2/6" in ser["result"]["without_order"]
    assert ser["result"]["result_latex"]

    dim_ok = execute_task(
        {
            "operation": "dimensional_check",
            "unit_system": "natural",
            "symbol_dimensions": {"sigma": "cross_section", "s": "E^2", "M": "1"},
            "left": "sigma",
            "right": "M**2 / s",
        }
    )
    assert dim_ok["status"] == "success"
    assert dim_ok["result"]["homogeneous"] is True

    dim_bad = execute_task(
        {
            "operation": "dimensional_check",
            "unit_system": "si",
            "symbol_dimensions": {"E": "energy", "m": "M", "v": "velocity"},
            "left": "E",
            "right": "m * v",
        }
    )
    assert dim_bad["result"]["homogeneous"] is False


def test_ode_solve_symbolic_and_numeric_with_plot_spec():
    sym_ode = execute_task(
        {
            "operation": "ode_solve",
            "mode": "symbolic",
            "symbols": {"t": {"real": True}, "k": {"positive": True}},
            "independent_variable": "t",
            "function_name": "y",
            "equation": "y1 + k*y = 0",
            "ics": {"y(0)": "1"},
        }
    )
    assert sym_ode["status"] == "success"
    assert "exp(-k*t)" in sym_ode["result"]["solutions"][0]

    num_ode = execute_task(
        {
            "operation": "ode_solve",
            "mode": "numeric",
            "symbols": {"t": {"real": True}, "x": {"real": True}, "v": {"real": True}},
            "independent_variable": "t",
            "states": ["x", "v"],
            "rhs": ["v", "-x"],
            "initial_state": [1.0, 0.0],
            "t_span": [0.0, 3.141592653589793],
            "n_points": 60,
        }
    )
    assert num_ode["status"] == "success"
    assert num_ode["result"]["final_state"]["x"] == pytest.approx(-1.0, abs=1e-4)
    assert num_ode["result"]["convergence_max_diff"] < 1e-5
    assert num_ode["result"]["plot_spec"]["chartType"] == "line"
    assert len(num_ode["result"]["plot_spec"]["series"]) == 2


def test_param_sweep_1d_and_2d_with_matplotlib_artifact(tmp_path):
    project = Project.init(tmp_path / "sci-proj")
    rec = compute_record(
        project,
        {
            "operation": "param_sweep",
            "title": "Bessel J0 and J1",
            "symbols": {"x": {"real": True}},
            "variable": "x",
            "range": [0.0, 10.0],
            "n_points": 80,
            "expressions": [
                {"name": "J_0(x)", "expression": "besselj(0, x)"},
                {"name": "J_1(x)", "expression": "besselj(1, x)"},
            ],
            "render_image": True,
        },
        timeout=30,
    )
    assert rec["status"] == "success"
    assert rec["result"]["plot_spec"]["chartType"] == "line"
    assert len(rec["result"]["plot_spec"]["series"]) == 2
    assert len(rec["image_artifacts"]) == 2
    assert (project.root / rec["image_artifacts"][0]).is_file()
    assert rec["preview_png_base64"]

    runs = list_runs(project)
    assert len(runs) == 1
    assert runs[0]["has_plot"] is True
    detail = read_run(project, rec["run_id"])
    assert detail["run_id"] == rec["run_id"]

    sweep2d = execute_task(
        {
            "operation": "param_sweep",
            "symbols": {"x": {"real": True}, "y": {"real": True}},
            "variable": "x",
            "y_variable": "y",
            "range": [-1.0, 1.0],
            "y_range": [-1.0, 1.0],
            "nx": 8,
            "ny": 8,
            "expression": "exp(-(x**2 + y**2))",
        }
    )
    assert sweep2d["status"] == "success"
    assert sweep2d["result"]["plot_spec"]["chartType"] == "heatmap"


def test_controlled_scientific_script_runner_captures_plots(tmp_path):
    project = Project.init(tmp_path / "script-proj")
    code = """
import numpy as np
import matplotlib.pyplot as plt

x = np.linspace(0, 2 * np.pi, 50)
y = np.sin(x)
emit_plot_spec({
    "title": "Sine Wave",
    "chartType": "line",
    "xAxis": {"label": "x"},
    "yAxis": {"label": "sin(x)"},
    "series": [{"name": "sin(x)", "type": "line", "data": [[float(a), float(b)] for a, b in zip(x, y)]}],
})
plt.figure()
plt.plot(x, y)
save_figure(name="sine_fig")
print("INTEGRAL_CHECK", float(np.trapezoid(y, x)))
"""
    res = run_scientific_script(project, code=code, title="Sine verification", timeout=30)
    assert res["status"] == "success"
    assert res["scientific_status"] == "computed_not_independently_validated"
    assert "INTEGRAL_CHECK" in res["stdout"]
    assert len(res["plot_specs"]) == 1
    assert len(res["image_previews"]) == 1
    assert any(p.endswith("sine_fig.png") for p in res["image_artifacts"])


def test_parquet_vectors_fast_manifest_and_external_radar(tmp_path):
    project = Project.init(tmp_path / "vec-proj")
    kb = KnowledgeBase(project)
    src = project.root / "note.md"
    src.write_text("# Spectral Methods\n\nChebyshev spectral collocation converges exponentially.\n", encoding="utf-8")
    kb.ingest(src, "spec-v1")
    bid = kb.search("Chebyshev")[0]["block_id"]
    profile = {
        "profile_id": "p-cos",
        "provider": "manual",
        "model": "unit",
        "revision": "1",
        "dimension": 3,
        "dtype": "float32",
        "metric": "cosine",
        "normalization": "l2",
        "document_prefix": "",
        "query_prefix": "",
        "preprocessing_version": "1",
    }
    kb.add_vectors(profile, [{"block_id": bid, "vector": [1.0, 0.0, 0.0]}])
    assert (project.root / "catalog/vectors/p-cos.parquet").is_file()
    assert (project.root / "catalog/.manifest-state.json").is_file()
    assert kb._fast_manifest_matches() is True
    # Incremental update via merge_insert preserves row count
    kb.add_vectors(profile, [{"block_id": bid, "vector": [0.0, 1.0, 0.0]}])
    assert kb.vector_search([0.0, 1.0, 0.0], "p-cos")[0]["distance"] == pytest.approx(0.0, abs=1e-5)

    # External authorized literature directory scan via L0 radar
    ext_dir = tmp_path / "external_papers"
    ext_dir.mkdir()
    (ext_dir / "fluid.md").write_text("# Navier-Stokes Boundary Layer\n\nFinite element Galerkin discretization.\n", encoding="utf-8")
    scan = kb.radar_scan(ext_dir, batch_id="ext", allowed_external_roots=[ext_dir])
    assert scan["scanned_files"] == 1
    assert scan["snapshots_copied"] == 0
    assert kb.list_radar("ext")[0]["relative_source_path"].startswith("ext:")


def test_persistent_sidecar_jsonl_rpc(tmp_path):
    proj_dir = tmp_path / "sidecar-proj"
    proc = subprocess.Popen(
        [sys.executable, "-m", "mathskill.sidecar"],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        encoding="utf-8",
    )
    try:
        ready = json.loads(proc.stdout.readline())
        assert ready["event"] == "ready"

        def rpc(req_id, method, params=None):
            proc.stdin.write(json.dumps({"id": req_id, "method": method, "params": params or {}}) + "\n")
            proc.stdin.flush()
            while "event" in (frame := json.loads(proc.stdout.readline())):
                pass  # the kernel reports the processes it starts
            return frame

        r1 = rpc("1", "init", {"project_root": str(proj_dir)})
        assert r1["ok"] is True
        r2 = rpc(
            "2",
            "compute",
            {
                "project_root": str(proj_dir),
                "task": {
                    "operation": "differentiate",
                    "symbols": {"x": {"real": True}},
                    "expression": "sin(x**2)",
                    "variable": "x",
                },
            },
        )
        assert r2["ok"] is True
        assert r2["result"]["result"]["expression"] == "2*x*cos(x**2)"
        assert r2["result"]["result"]["result_latex"]

        r3 = rpc("3", "runs_list", {"project_root": str(proj_dir)})
        assert r3["ok"] is True
        assert len(r3["result"]["runs"]) == 1

        r4 = rpc("4", "shutdown")
        assert r4["ok"] is True
        proc.wait(timeout=5)
    finally:
        if proc.poll() is None:
            proc.kill()


def test_qmc_integrate_4d_reproducible_and_convergence_plot():
    # Integral of exp(-(x1^2 + x2^2 + x3^2 + x4^2)) over [0, 1]^4
    # Exact = (sqrt(pi)/2 * erf(1))^4 ≈ 0.3125165...
    import math
    exact = (math.sqrt(math.pi) / 2.0 * math.erf(1.0)) ** 4
    task = {
        "operation": "qmc_integrate",
        "symbols": {
            "x1": {"real": True},
            "x2": {"real": True},
            "x3": {"real": True},
            "x4": {"real": True},
        },
        "variables": ["x1", "x2", "x3", "x4"],
        "bounds": [[0.0, 1.0], [0.0, 1.0], [0.0, 1.0], [0.0, 1.0]],
        "expression": "exp(-(x1**2 + x2**2 + x3**2 + x4**2))",
        "method": "sobol",
        "seed": 123,
        "n_samples": 1024,
        "n_replicates": 6,
    }
    res1 = execute_task(task)
    res2 = execute_task(task)
    assert res1["status"] == "success"
    val = res1["result"]["value"]
    assert abs(val - exact) < 2e-3
    assert res1["result"]["value"] == pytest.approx(res2["result"]["value"], rel=0, abs=1e-12)
    spec = res1["result"]["plot_spec"]
    assert len(spec["series"][0]["errorBars"]) >= 3
    assert len(spec["series"][0]["confidenceBand"]) >= 3


def test_external_taxonomy_pack_and_forbidden_tier_rejection(tmp_path):
    from mathskill.cards import classify_text_taxonomy
    from mathskill.taxonomy import parse_taxonomy_pack
    from mathskill.core import MathSkillError

    proj = Project.init(tmp_path / "tax-proj")
    tax_dir = proj.root / "catalog" / "taxonomy"
    tax_dir.mkdir(parents=True, exist_ok=True)
    (tax_dir / "biophysics.json").write_text(
        json.dumps(
            {
                "context_domains": {"computational_neuroscience": ["hodgkin-huxley", "spiking neuron"]},
                "math_branches": {"92_mathematical_biology": ["cable equation", "hodgkin-huxley"]},
                "techniques": [
                    {
                        "name": "bifurcation_continuation",
                        "phrases": ["hopf bifurcation", "hodgkin-huxley"],
                        "mathematical_form": "Nonlinear conductance-based ODE system",
                        "core_obstacle": "Multiple excitable timescales and limit-cycle onset",
                        "transformation_effect": "Locates bifurcation thresholds and stable oscillation branches",
                    }
                ],
            }
        ),
        encoding="utf-8",
    )
    tax = classify_text_taxonomy(
        "We analyze the Hodgkin-Huxley spiking neuron near a Hopf bifurcation.",
        project_root=proj.root,
    )
    assert "computational_neuroscience" in tax["context_domains"]
    assert "92_mathematical_biology" in tax["math_branches"]
    assert "bifurcation_continuation" in tax["techniques"]

    with pytest.raises(MathSkillError):
        parse_taxonomy_pack({"tier": 1, "context_domains": {"x": ["y"]}})


def test_pdf_extractor_hook_enforces_unreviewed_status(tmp_path):
    from mathskill.ingestion import extract
    from mathskill.pdf_extractors import PdfExtractionResult, register_pdf_extractor

    fake_pdf = tmp_path / "paper.pdf"
    fake_pdf.write_bytes(b"%PDF-1.4\n%stub\n")
    register_pdf_extractor(
        "unit_vlm_mock",
        lambda _p: PdfExtractionResult(
            pages=[(1, "Equation (1): E = mc^2"), (2, "Derivation continues.")],
            extractor_name="unit_vlm_mock",
            extractor_version="0.1-test",
        ),
    )
    chunks = extract(
        fake_pdf,
        "doc_mock",
        {"file_id": "f1", "sha256": "a" * 64, "relative_path": "sources/doc_mock/paper.pdf"},
        "literature",
        pdf_extractor="unit_vlm_mock",
    )
    assert len(chunks) == 2
    assert all(c["transcription_status"] == "unreviewed" for c in chunks)
    assert chunks[0]["extractor_name"] == "unit_vlm_mock"
    assert chunks[1]["page_index_1based"] == 2


def test_sidecar_async_job_and_source_file_read(tmp_path):
    import time as _time
    from mathskill.sidecar import handle_rpc

    proj_dir = tmp_path / "async-proj"
    handle_rpc("init", {"project_root": str(proj_dir)})
    tex = proj_dir / "note.tex"
    tex.write_text("\\section{Test}\n$E=mc^2$\n", encoding="utf-8")
    handle_rpc(
        "ingest",
        {"project_root": str(proj_dir), "source": str(tex), "document_id": "note1"},
    )
    docs = handle_rpc("documents", {"project_root": str(proj_dir)})["documents"]
    rel_src = docs[0]["files"][0]["relative_path"]
    file_res = handle_rpc("read_source_file", {"project_root": str(proj_dir), "relative_path": rel_src})
    assert "E=mc^2" in file_res["text"]

    submitted = handle_rpc(
        "job_submit",
        {
            "project_root": str(proj_dir),
            "kind": "compute",
            "task": {
                "operation": "solve_equation",
                "symbols": {"x": {"real": True}},
                "equation": "x**2 - 16 = 0",
                "variable": "x",
            },
        },
    )
    job_id = submitted["job_id"]
    final_status = None
    for _ in range(80):
        st = handle_rpc("job_status", {"project_root": str(proj_dir), "job_id": job_id})
        if st["status"] in {"succeeded", "failed", "cancelled"}:
            final_status = st
            break
        _time.sleep(0.05)
    assert final_status is not None
    assert final_status["status"] == "succeeded"
    assert final_status["result"]["status"] == "success"



def test_script_whose_plot_has_undefined_points_succeeds_and_is_archived(tmp_path):
    project = Project.init(tmp_path)
    code = (
        "data = [[0, float('nan')], [1, 2.0], [2, float('inf')]]\n"
        "path = emit_plot_spec({'title': 'f', 'series': [{'name': 'f', 'data': data}]})\n"
        "print(open(path).read())\n"
        "(SCI_ARTIFACT_DIR / 'own.sci-plot.json').write_text('{\"series\": [{\"data\": [[0, NaN], [1, 1e999]]}]}')\n"
    )

    result = run_scientific_script(project, code=code, timeout=60)

    assert result["status"] == "success"
    own, emitted = result["plot_specs"]
    assert emitted["series"][0]["data"] == [[0, None], [1, 2.0], [2, None]]
    assert own["series"][0]["data"] == [[0, None], [1, None]]
    assert "NaN" not in result["stdout"] and "Infinity" not in result["stdout"]
    assert read_run(project, result["run_id"])["result"]["plot_specs"] == result["plot_specs"]


def test_every_figure_and_plot_of_a_script_is_kept(tmp_path):
    code = """
import matplotlib.pyplot as plt
for value in (1, 2):
    fig, ax = plt.subplots()
    ax.plot([0, value])
    print(save_figure(fig)["png"])
    emit_plot_spec({"title": f"plot {value}", "series": [{"name": "a", "data": [[0, value]]}]})
    emit_plot_spec({"title": f"spectrum {value}", "series": [{"name": "a", "data": [[0, value]]}]}, "spectrum")
"""
    result = run_scientific_script(Project.init(tmp_path), code=code, timeout=60)

    assert result["status"] == "success", result["stderr"]
    assert sorted(spec["title"] for spec in result["plot_specs"]) == ["plot 1", "plot 2", "spectrum 1", "spectrum 2"]
    images = sorted(Path(path).name for path in result["image_artifacts"])
    assert images == ["figure.png", "figure.svg", "figure_2.png", "figure_2.svg"]
    assert [Path(line).name for line in result["stdout"].split()] == ["figure.png", "figure_2.png"]
    first, second = (tmp_path / path for path in result["image_artifacts"] if path.endswith(".png"))
    assert first.read_bytes() != second.read_bytes()


def test_calculation_that_overflows_gives_what_is_finite():
    """The mean of the points is too large for a float."""
    result = run_task(
        {
            "operation": "param_sweep",
            "symbols": {"x": {"real": True}},
            "variable": "x",
            "range": [700, 709.7],
            "expression": "exp(x)",
        }
    )

    assert result["status"] == "success", result
    statistics = result["result"]["statistics"]["exp(x)"]
    assert statistics["mean"] is None and statistics["max"] > 1e307
    assert any("null" in warning for warning in result["warnings"])


# --- Chinese text in figures ---------------------------------------------------

LABELS = ["{}的概率", "{}光子 $\\chi_e^2$"]  # mathtext draws the second one with fonts of its own

needs_chinese_font = pytest.mark.skipif(
    not {font.name for font in fontManager.ttflist}.intersection(CHINESE_FONTS),
    reason="no font with Chinese characters is installed",
)


@needs_chinese_font
@pytest.mark.parametrize("label", LABELS)
def test_chinese_text_of_a_plot_is_not_drawn_as_boxes(label, caplog, recwarn):
    def drawn(word: str) -> str:
        axis = {"label": label.format(word)}
        series = [{"name": label.format(word), "data": [[0, -1], [1, 1]]}] * 2
        return render_matplotlib_figure({"title": label.format(word), "xAxis": axis, "series": series})[0]

    assert drawn("偏振") != drawn("辐射")
    assert not caplog.records and not recwarn.list


@needs_chinese_font
def test_chinese_text_in_figures_of_a_script(tmp_path):
    code = f"""
import matplotlib.pyplot as plt
plt.rcParams["font.sans-serif"] = ["SimHei"]  # what many examples do, whether it is installed or not
for number, label in enumerate({LABELS!r}):
    for word in ("偏振", "辐射"):
        fig, ax = plt.subplots()
        ax.set(title=label.format(word), xlabel="角度 α−β (m⁻¹)", ylabel="$-1$")
        save_figure(fig, f"{{word}}{{number}}")
        fig.savefig(SCI_ARTIFACT_DIR / f"{{word}}{{number}}.pdf")
"""
    result = run_scientific_script(Project.init(tmp_path), code=code)

    assert (result["status"], result["stderr"]) == ("success", "")
    folder = tmp_path / "runs/artifacts" / result["run_id"]
    for number in range(len(LABELS)):
        assert (folder / f"偏振{number}.png").read_bytes() != (folder / f"辐射{number}.png").read_bytes()


@needs_chinese_font
@pytest.mark.parametrize(
    "setting",
    [
        "plt.rcParams['font.family'] = 'serif'",
        "plt.rcParams['font.family'] = 'sans-serif'",
        "plt.rcParams.update({'font.family': 'STIXGeneral', 'mathtext.fontset': 'stix'})",
        "plt.rcParams['font.family'] = ['Times New Roman', 'serif']",
        "plt.style.use('seaborn-v0_8-whitegrid')",
        "plt.style.use('classic')",
        "plt.rcdefaults()",
        "import matplotlib; matplotlib.rc('font', family='serif', size=12)",
    ],
)
def test_chinese_text_in_figures_of_a_script_that_chooses_its_fonts(setting, tmp_path):
    code = f"""
import matplotlib.pyplot as plt
{setting}
for number, label in enumerate({LABELS!r}):
    for word in ("偏振", "辐射"):
        with plt.rc_context({{"font.size": 9}}):
            fig, ax = plt.subplots()
            ax.plot([0, 1], label=label.format(word))
            ax.set(title=label.format(word), xlabel="角度 α−β")
            ax.legend()
            save_figure(fig, f"{{word}}{{number}}")
"""
    result = run_scientific_script(Project.init(tmp_path), code=code)

    assert (result["status"], result["stderr"]) == ("success", "")
    folder = tmp_path / "runs/artifacts" / result["run_id"]
    for number in range(len(LABELS)):
        assert (folder / f"偏振{number}.png").read_bytes() != (folder / f"辐射{number}.png").read_bytes()


@needs_chinese_font
def test_font_that_is_not_installed_is_named_once(tmp_path):
    code = """
import matplotlib.pyplot as plt
plt.rcParams["font.family"] = "No Such Font"
fig, ax = plt.subplots()
ax.set(title="辐射概率", xlabel="光子能量", ylabel="概率")
save_figure(fig)
"""
    result = run_scientific_script(Project.init(tmp_path), code=code)

    assert result["status"] == "success"
    assert result["stderr"].count("No Such Font") == 1 and "Glyph" not in result["stderr"]
