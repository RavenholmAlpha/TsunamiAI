"""First-class scientific parameter sweep & plotting engine (ECharts SciPlotSpec + publication Matplotlib PNG/SVG)."""

from __future__ import annotations

import base64
import io
import math
import os
from pathlib import Path
import threading
from typing import Any

import numpy as np
import sympy as sp

from .expressions import finite_number, parse_expression
from .figure_fonts import use_chinese_fonts
from .sci_ops import expr_to_latex

_MATPLOTLIB = threading.Lock()  # it is not thread-safe, and computations run on several threads


def execute_param_sweep(task: dict, names: dict[str, sp.Expr], allow_complex: bool) -> dict:
    """Evaluate 1D or 2D safe AST expressions across parameter grids and emit ECharts SciPlotSpec + summary stats."""
    from .compute import SCIPY_SPECIAL_MODULES

    # Support 2D heatmap sweep if y_variable & y_range provided
    if task.get("y_variable") and task.get("y_range"):
        return _execute_param_sweep_2d(task, names, allow_complex, SCIPY_SPECIAL_MODULES)

    var_name = task.get("variable")
    if not isinstance(var_name, str) or var_name not in task.get("symbols", {}):
        raise ValueError("param_sweep requires a declared 'variable' symbol")
    sym = names[var_name]

    x_range = task.get("range") or task.get("bounds")
    if not isinstance(x_range, list) or len(x_range) != 2:
        raise ValueError("param_sweep requires 'range': [min, max]")
    lo = finite_number(x_range[0], "range[0]")
    hi = finite_number(x_range[1], "range[1]")
    if not lo < hi:
        raise ValueError("param_sweep range must satisfy min < max")

    n_points = int(task.get("n_points", 200))
    if not 2 <= n_points <= 2000:
        raise ValueError("n_points must be between 2 and 2000")
    x_scale = str(task.get("x_scale", "linear")).lower()
    if x_scale not in {"linear", "log"}:
        raise ValueError("x_scale must be 'linear' or 'log'")
    if x_scale == "log" and lo <= 0:
        raise ValueError("log x_scale requires strictly positive range")
    y_scale = str(task.get("y_scale", "linear")).lower()
    if y_scale not in {"linear", "log"}:
        raise ValueError("y_scale must be 'linear' or 'log'")

    xs = np.geomspace(lo, hi, n_points) if x_scale == "log" else np.linspace(lo, hi, n_points)

    # Accept either single 'expression' or list of 'expressions': [{name, expression, color?, lineStyle?}]
    raw_curves = task.get("expressions")
    if raw_curves is None:
        expr_str = task.get("expression")
        if not isinstance(expr_str, str) or not expr_str.strip():
            raise ValueError("param_sweep requires 'expression' or 'expressions'")
        raw_curves = [{"name": str(task.get("series_name") or expr_str[:48]), "expression": expr_str}]
    if not isinstance(raw_curves, list) or not 1 <= len(raw_curves) <= 12:
        raise ValueError("expressions must be a list of 1..12 curves")

    complex_parts = task.get("complex_parts") or ["abs", "re", "im"]
    if isinstance(complex_parts, str):
        complex_parts = [complex_parts]

    series_out: list[dict[str, Any]] = []
    stats_out: dict[str, dict[str, Any]] = {}
    latex_list: list[str] = []

    for item in raw_curves:
        if not isinstance(item, dict) or not isinstance(item.get("expression"), str):
            raise ValueError("each curve must be {name, expression}")
        cname = str(item.get("name") or item["expression"][:48])
        expr = parse_expression(item["expression"], names, allow_complex=allow_complex)
        if expr.free_symbols - {sym}:
            raise ValueError(f"curve '{cname}' has unresolved symbols: {sorted(str(s) for s in expr.free_symbols - {sym})}")
        latex_list.append(expr_to_latex(expr))
        fn = sp.lambdify((sym,), expr, modules=SCIPY_SPECIAL_MODULES)

        if not allow_complex:
            pts: list[list[float | None]] = []
            valid_x: list[float] = []
            valid_y: list[float] = []
            for xv in xs:
                try:
                    raw_val = fn(float(xv))
                    if isinstance(raw_val, (complex, np.complexfloating)):
                        if abs(raw_val.imag) > 1e-12:
                            pts.append([float(xv), None])
                            continue
                        raw_val = float(raw_val.real)
                    yv = float(np.asarray(raw_val).item())
                    if math.isfinite(yv) and (y_scale != "log" or yv > 0):
                        pts.append([float(xv), yv])
                        valid_x.append(float(xv))
                        valid_y.append(yv)
                    else:
                        pts.append([float(xv), None])
                except Exception:
                    pts.append([float(xv), None])
            if not valid_y:
                raise ValueError(f"curve '{cname}' produced no finite points on [{lo}, {hi}]")
            arr_y = np.array(valid_y, dtype=float)
            arr_x = np.array(valid_x, dtype=float)
            max_idx = int(np.argmax(arr_y))
            min_idx = int(np.argmin(arr_y))
            zero_crossings = int(np.sum(np.signbit(arr_y[:-1]) != np.signbit(arr_y[1:]))) if len(arr_y) > 1 else 0
            stats_out[cname] = {
                "finite_points": len(valid_y),
                "min": float(arr_y[min_idx]),
                "argmin": float(arr_x[min_idx]),
                "max": float(arr_y[max_idx]),
                "argmax": float(arr_x[max_idx]),
                "mean": float(np.mean(arr_y)),
                "zero_crossings": zero_crossings,
            }
            series_out.append(
                {
                    "name": cname,
                    "type": str(item.get("type") or "line"),
                    "showSymbol": bool(item.get("showSymbol", False)),
                    "smooth": bool(item.get("smooth", False)),
                    **({"color": str(item["color"])} if item.get("color") else {}),
                    **({"lineStyle": str(item["lineStyle"])} if item.get("lineStyle") else {}),
                    "data": pts,
                }
            )
        else:
            cvals: list[complex | None] = []
            for xv in xs:
                try:
                    cv = complex(fn(float(xv)))
                    if math.isfinite(cv.real) and math.isfinite(cv.imag):
                        cvals.append(cv)
                    else:
                        cvals.append(None)
                except Exception:
                    cvals.append(None)
            part_extractors = {
                "abs": lambda c: abs(c),
                "re": lambda c: c.real,
                "im": lambda c: c.imag,
                "phase": lambda c: math.atan2(c.imag, c.real),
            }
            for part in complex_parts:
                if part not in part_extractors:
                    continue
                ext = part_extractors[part]
                pts = []
                valid_vals = []
                for xv, cv in zip(xs, cvals):
                    if cv is None:
                        pts.append([float(xv), None])
                    else:
                        yv = float(ext(cv))
                        if math.isfinite(yv) and (y_scale != "log" or yv > 0):
                            pts.append([float(xv), yv])
                            valid_vals.append(yv)
                        else:
                            pts.append([float(xv), None])
                label = f"{cname} ({part})"
                if valid_vals:
                    stats_out[label] = {
                        "finite_points": len(valid_vals),
                        "min": float(min(valid_vals)),
                        "max": float(max(valid_vals)),
                    }
                series_out.append(
                    {
                        "name": label,
                        "type": "line",
                        "showSymbol": False,
                        "data": pts,
                    }
                )

    plot_spec: dict[str, Any] = {
        "title": str(task.get("title") or f"Parameter Sweep over {var_name}"),
        **({"subtitle": str(task["subtitle"])} if task.get("subtitle") else {}),
        "chartType": "line",
        "xAxis": {
            "label": str(task.get("x_label") or var_name),
            **({"unit": str(task["x_unit"])} if task.get("x_unit") else {}),
            "scale": "log" if x_scale == "log" else "value",
        },
        "yAxis": {
            "label": str(task.get("y_label") or "value"),
            **({"unit": str(task["y_unit"])} if task.get("y_unit") else {}),
            "scale": "log" if y_scale == "log" else "value",
        },
        "series": series_out,
        **({"caption": str(task["caption"])} if task.get("caption") else {}),
        "metadata": {
            "operation": "param_sweep",
            "formulaLatex": latex_list[0] if latex_list else "",
        },
    }

    out: dict[str, Any] = {
        "dimension": "1d",
        "variable": var_name,
        "range": [lo, hi],
        "n_points": n_points,
        "statistics": stats_out,
        "plot_spec": plot_spec,
        "result_latex": r",\; ".join(latex_list),
    }

    if task.get("render_image", False):
        png_b64, svg_text = render_matplotlib_figure(plot_spec)
        out["preview_png_base64"] = png_b64
        out["preview_svg"] = svg_text
    return out


def _execute_param_sweep_2d(task: dict, names: dict[str, sp.Expr], allow_complex: bool, modules) -> dict:
    x_name = task.get("variable")
    y_name = task.get("y_variable")
    if (
        not isinstance(x_name, str)
        or x_name not in task.get("symbols", {})
        or not isinstance(y_name, str)
        or y_name not in task.get("symbols", {})
        or x_name == y_name
    ):
        raise ValueError("2D param_sweep requires two distinct declared symbols: variable and y_variable")
    x_range = task.get("range")
    y_range = task.get("y_range")
    if not isinstance(x_range, list) or len(x_range) != 2 or not isinstance(y_range, list) or len(y_range) != 2:
        raise ValueError("2D param_sweep requires 'range' and 'y_range'")
    x0, x1 = finite_number(x_range[0], "range[0]"), finite_number(x_range[1], "range[1]")
    y0, y1 = finite_number(y_range[0], "y_range[0]"), finite_number(y_range[1], "y_range[1]")
    if not (x0 < x1 and y0 < y1):
        raise ValueError("2D ranges must be strictly ascending")
    nx = int(task.get("nx", 40))
    ny = int(task.get("ny", 40))
    if not (4 <= nx <= 120 and 4 <= ny <= 120):
        raise ValueError("2D grid dimensions nx, ny must be in 4..120")

    expr_str = task.get("expression")
    if not isinstance(expr_str, str) or not expr_str.strip():
        raise ValueError("2D param_sweep requires 'expression'")
    expr = parse_expression(expr_str, names, allow_complex=allow_complex)
    sx, sy = names[x_name], names[y_name]
    if expr.free_symbols - {sx, sy}:
        raise ValueError("2D param_sweep expression has unresolved symbols")
    fn = sp.lambdify((sx, sy), expr, modules=modules)

    xs = np.linspace(x0, x1, nx)
    ys = np.linspace(y0, y1, ny)
    points: list[list[float | None]] = []
    valid_z: list[float] = []
    for xv in xs:
        for yv in ys:
            try:
                raw = fn(float(xv), float(yv))
                zv = float(abs(raw)) if allow_complex else float(np.asarray(raw).item())
                if math.isfinite(zv):
                    points.append([float(xv), float(yv), zv])
                    valid_z.append(zv)
                else:
                    points.append([float(xv), float(yv), None])
            except Exception:
                points.append([float(xv), float(yv), None])
    if not valid_z:
        raise ValueError("2D param_sweep produced no finite values")
    plot_spec: dict[str, Any] = {
        "title": str(task.get("title") or f"2D Map: {expr_str[:48]}"),
        "chartType": "heatmap",
        "xAxis": {"label": str(task.get("x_label") or x_name), "scale": "value"},
        "yAxis": {"label": str(task.get("y_label") or y_name), "scale": "value"},
        "series": [{"name": str(task.get("series_name") or expr_str[:32]), "type": "heatmap", "data": points}],
        "metadata": {"operation": "param_sweep", "formulaLatex": expr_to_latex(expr)},
    }
    out: dict[str, Any] = {
        "dimension": "2d",
        "variables": [x_name, y_name],
        "grid": [nx, ny],
        "statistics": {"finite_points": len(valid_z), "min": float(min(valid_z)), "max": float(max(valid_z))},
        "plot_spec": plot_spec,
        "result_latex": expr_to_latex(expr),
    }
    if task.get("render_image", False):
        png_b64, svg_text = render_matplotlib_figure(plot_spec)
        out["preview_png_base64"] = png_b64
        out["preview_svg"] = svg_text
    return out


def render_matplotlib_figure(
    plot_spec: dict[str, Any],
    *,
    png_path: Path | None = None,
    svg_path: Path | None = None,
    dpi: int = 180,
) -> tuple[str, str]:
    """Render a publication-grade Matplotlib PNG (base64) and SVG from a SciPlotSpec."""
    with _MATPLOTLIB:
        return _render_figure(plot_spec, png_path=png_path, svg_path=svg_path, dpi=dpi)


def _render_figure(
    plot_spec: dict[str, Any], *, png_path: Path | None, svg_path: Path | None, dpi: int
) -> tuple[str, str]:
    os.environ.setdefault("MPLBACKEND", "Agg")
    import matplotlib

    matplotlib.use("Agg", force=True)
    use_chinese_fonts()
    import matplotlib.pyplot as plt

    fig, ax = plt.subplots(figsize=(7.2, 4.6), dpi=dpi)
    try:
        chart_type = plot_spec.get("chartType", "line")

        if chart_type == "heatmap" and plot_spec.get("series"):
            raw = plot_spec["series"][0].get("data", [])
            xs = sorted({p[0] for p in raw if p[0] is not None})
            ys = sorted({p[1] for p in raw if p[1] is not None})
            xi = {v: i for i, v in enumerate(xs)}
            yi = {v: i for i, v in enumerate(ys)}
            grid = np.full((len(ys), len(xs)), np.nan, dtype=float)
            for p in raw:
                if p[0] in xi and p[1] in yi and p[2] is not None:
                    grid[yi[p[1]], xi[p[0]]] = float(p[2])
            im = ax.imshow(
                grid,
                origin="lower",
                aspect="auto",
                extent=[min(xs), max(xs), min(ys), max(ys)] if xs and ys else None,
                cmap="viridis",
            )
            fig.colorbar(im, ax=ax, shrink=0.88)
        else:
            for s in plot_spec.get("series", []):
                pts = [(p[0], p[1]) for p in s.get("data", []) if len(p) >= 2 and p[0] is not None and p[1] is not None]
                if not pts:
                    continue
                px, py = zip(*pts)
                stype = s.get("type", chart_type)
                style_map = {"solid": "-", "dashed": "--", "dotted": ":"}
                ls = style_map.get(s.get("lineStyle", "solid"), "-")
                kwargs: dict[str, Any] = {"label": s.get("name", "series")}
                if s.get("color"):
                    kwargs["color"] = s["color"]
                if stype == "scatter":
                    ax.scatter(px, py, s=16, **kwargs)
                elif stype == "bar":
                    ax.bar(px, py, **kwargs)
                else:
                    ax.plot(px, py, linestyle=ls, linewidth=1.8, **kwargs)
            if len(plot_spec.get("series", [])) > 1:
                ax.legend(frameon=True, fontsize=9)
            ax.grid(True, linestyle="--", alpha=0.35)

        x_axis = plot_spec.get("xAxis") or {}
        y_axis = plot_spec.get("yAxis") or {}
        if x_axis.get("scale") == "log":
            ax.set_xscale("log")
        if y_axis.get("scale") == "log":
            ax.set_yscale("log")
        x_lbl = x_axis.get("label", "")
        if x_axis.get("unit"):
            x_lbl = f"{x_lbl} [{x_axis['unit']}]"
        y_lbl = y_axis.get("label", "")
        if y_axis.get("unit"):
            y_lbl = f"{y_lbl} [{y_axis['unit']}]"
        ax.set_xlabel(x_lbl, fontsize=10)
        ax.set_ylabel(y_lbl, fontsize=10)
        title = plot_spec.get("title", "")
        if plot_spec.get("subtitle"):
            title = f"{title}\n{plot_spec['subtitle']}"
        ax.set_title(title, fontsize=11, pad=10)
        fig.tight_layout()

        png_buf = io.BytesIO()
        fig.savefig(png_buf, format="png", dpi=dpi)
        png_bytes = png_buf.getvalue()
        svg_buf = io.StringIO()
        fig.savefig(svg_buf, format="svg")
        svg_text = svg_buf.getvalue()
    finally:
        plt.close(fig)

    if png_path is not None:
        png_path.parent.mkdir(parents=True, exist_ok=True)
        png_path.write_bytes(png_bytes)
    if svg_path is not None:
        svg_path.parent.mkdir(parents=True, exist_ok=True)
        svg_path.write_text(svg_text, encoding="utf-8")

    return base64.b64encode(png_bytes).decode("ascii"), svg_text
