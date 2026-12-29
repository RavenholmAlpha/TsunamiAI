"""General scientific computing operations: equations, series, ODEs, dimensional checks, and LaTeX formatting."""

from __future__ import annotations

import ast
import math
import warnings
from typing import Any

import numpy as np
from scipy.integrate import solve_ivp
from scipy.optimize import brentq, root
from scipy.stats import qmc
import sympy as sp
from sympy.printing.latex import LatexPrinter

from .expressions import IDENTIFIER, finite_number, parse_expression


def expr_to_latex(expr: sp.Basic | Any) -> str:
    """Render a SymPy expression or matrix into KaTeX-compatible LaTeX."""
    if isinstance(expr, sp.MatrixBase):
        return sp.latex(expr)
    if not isinstance(expr, sp.Basic):
        return str(expr)

    # Custom pretty rendering for covariant Dirac trace helpers dot(p, q) and eps(a, b, c, d)
    dot_fn = sp.Function("dot")
    eps_fn = sp.Function("eps")

    if expr.has(dot_fn) or expr.has(eps_fn):
        class _SciLatexPrinter(LatexPrinter):
            def _print_Function(self, func_expr, exp=None):
                name = func_expr.func.__name__
                if name == "dot" and len(func_expr.args) == 2:
                    rendered = rf"({self._print(func_expr.args[0])} \cdot {self._print(func_expr.args[1])})"
                    return rf"{rendered}^{{{exp}}}" if exp is not None else rendered
                if name == "eps" and len(func_expr.args) == 4:
                    args_str = ", ".join(self._print(a) for a in func_expr.args)
                    rendered = rf"\varepsilon({args_str})"
                    return rf"{rendered}^{{{exp}}}" if exp is not None else rendered
                return super()._print_Function(func_expr, exp)

        return _SciLatexPrinter().doprint(expr)
    return sp.latex(expr)


def execute_solve_equation(task: dict, names: dict[str, sp.Expr], allow_complex: bool) -> dict:
    """Solve single or coupled algebraic/transcendental equations symbolically or numerically."""
    from .compute import SCIPY_SPECIAL_MODULES, _simplify_special

    mode = str(task.get("mode", "symbolic")).strip().lower()
    if mode not in {"symbolic", "numeric"}:
        raise ValueError("solve_equation mode must be 'symbolic' or 'numeric'")

    raw_eqs = task.get("equations")
    if raw_eqs is None:
        single = task.get("equation") or task.get("expression")
        if not isinstance(single, str) or not single.strip():
            raise ValueError("solve_equation requires 'equation'/'expression' or 'equations' list")
        raw_eqs = [single]
    if not isinstance(raw_eqs, list) or not 1 <= len(raw_eqs) <= 8:
        raise ValueError("equations must be a list of 1..8 equation strings")

    raw_vars = task.get("variables")
    if raw_vars is None:
        v = task.get("variable")
        if not isinstance(v, str) or not v.strip():
            raise ValueError("solve_equation requires 'variable' or 'variables'")
        raw_vars = [v]
    if not isinstance(raw_vars, list) or not 1 <= len(raw_vars) <= 8:
        raise ValueError("variables must be a list of 1..8 declared symbol names")
    declared = task.get("symbols", {})
    if any(not isinstance(v, str) or v not in declared for v in raw_vars):
        raise ValueError("all solve variables must be declared symbols")
    solve_syms = [names[v] for v in raw_vars]

    input_conditions: list = []
    residuals: list[sp.Expr] = []
    for eq_str in raw_eqs:
        if not isinstance(eq_str, str) or not eq_str.strip():
            raise ValueError("each equation must be a non-empty string")
        if "=" in eq_str:
            parts = eq_str.split("=")
            if len(parts) != 2:
                raise ValueError(f"equation must contain at most one '=': {eq_str}")
            lhs = parse_expression(parts[0].strip(), names, input_conditions, allow_complex=allow_complex)
            rhs = parse_expression(parts[1].strip(), names, input_conditions, allow_complex=allow_complex)
            residuals.append(lhs - rhs)
        else:
            residuals.append(parse_expression(eq_str.strip(), names, input_conditions, allow_complex=allow_complex))

    if mode == "symbolic":
        raw_sols = sp.solve(residuals if len(residuals) > 1 else residuals[0], solve_syms if len(solve_syms) > 1 else solve_syms[0], dict=True)
        formatted = []
        latex_rows = []
        for sol in raw_sols[:32]:
            row = {}
            l_parts = []
            for sym in solve_syms:
                if sym in sol:
                    val = _simplify_special(sol[sym])
                    if not allow_complex and val.has(sp.I):
                        row = None
                        break
                    row[str(sym)] = str(val)
                    l_parts.append(f"{sp.latex(sym)} = {expr_to_latex(val)}")
            if row is not None and row:
                formatted.append(row)
                latex_rows.append(r",\; ".join(l_parts))
        return {
            "mode": "symbolic",
            "variables": raw_vars,
            "solutions": formatted,
            "solution_count": len(formatted),
            "result_latex": r" \\ ".join(latex_rows) if latex_rows else r"\emptyset",
        }

    # Numeric root finding (real domain)
    if allow_complex:
        raise ValueError("numeric solve_equation currently supports real-valued systems only")
    if len(residuals) != len(solve_syms):
        raise ValueError("numeric solve_equation requires equal number of equations and variables")
    all_free = set().union(*(r.free_symbols for r in residuals))
    unresolved = all_free - set(solve_syms)
    if unresolved:
        raise ValueError(f"numeric solve_equation has unresolved symbols: {sorted(str(s) for s in unresolved)}")

    if len(solve_syms) == 1 and "bracket" in task and task["bracket"] is not None:
        bracket = task["bracket"]
        if not isinstance(bracket, list) or len(bracket) != 2:
            raise ValueError("bracket must be [low, high]")
        a = finite_number(bracket[0], "bracket[0]")
        b = finite_number(bracket[1], "bracket[1]")
        if not a < b:
            raise ValueError("bracket must satisfy low < high")
        fn = sp.lambdify((solve_syms[0],), residuals[0], modules=SCIPY_SPECIAL_MODULES)
        root_val = float(brentq(lambda x: float(fn(x)), a, b, xtol=1e-12, rtol=1e-10, maxiter=200))
        res_val = float(fn(root_val))
        return {
            "mode": "numeric",
            "method": "brentq",
            "variables": raw_vars,
            "solution": {raw_vars[0]: root_val},
            "max_residual": abs(res_val),
            "result_latex": rf"{sp.latex(solve_syms[0])} \approx {root_val:.10g}",
        }

    guess = task.get("initial_guess")
    if not isinstance(guess, list) or len(guess) != len(solve_syms):
        raise ValueError("numeric solve_equation requires 'bracket' (1D) or 'initial_guess' list matching variables")
    x0 = np.array([finite_number(v, "initial_guess") for v in guess], dtype=float)
    fns = [sp.lambdify(tuple(solve_syms), r, modules=SCIPY_SPECIAL_MODULES) for r in residuals]

    def vec_fn(x):
        return np.array([float(f(*x)) for f in fns], dtype=float)

    sol = root(vec_fn, x0, tol=1e-11)
    if not sol.success or not np.all(np.isfinite(sol.x)):
        raise ValueError(f"numeric solver failed to converge: {sol.message}")
    res_vec = vec_fn(sol.x)
    max_res = float(np.max(np.abs(res_vec)))
    if max_res > 1e-6:
        raise ValueError(f"numeric solver residual too large ({max_res:.3e})")
    sol_map = {v: float(val) for v, val in zip(raw_vars, sol.x)}
    latex_str = r",\; ".join(rf"{sp.latex(sym)} \approx {val:.10g}" for sym, val in zip(solve_syms, sol.x))
    return {
        "mode": "numeric",
        "method": "scipy.optimize.root",
        "variables": raw_vars,
        "solution": sol_map,
        "max_residual": max_res,
        "result_latex": latex_str,
    }


def execute_series_expand(task: dict, names: dict[str, sp.Expr], allow_complex: bool) -> dict:
    """Compute symbolic Taylor, Laurent, or asymptotic series expansion."""
    var_name = task.get("variable")
    if not isinstance(var_name, str) or var_name not in task.get("symbols", {}):
        raise ValueError("series_expand requires a declared variable symbol")
    sym = names[var_name]
    order = task.get("order", 6)
    if type(order) is not int or not 1 <= order <= 20:
        raise ValueError("series_expand order must be an integer in 1..20")
    point_raw = task.get("point", "0")
    point = parse_expression(str(point_raw), names, allow_complex=allow_complex, allow_infinity=True)
    direction = str(task.get("direction", "+"))
    if direction not in {"+", "-"}:
        raise ValueError("direction must be '+' or '-'")
    input_conditions: list = []
    expr = parse_expression(task.get("expression"), names, input_conditions, allow_complex=allow_complex)
    expanded = sp.series(expr, sym, point, n=order, dir=direction)
    truncated = expanded.removeO()
    return {
        "expression": str(expanded),
        "without_order": str(truncated),
        "point": str(point),
        "order": order,
        "direction": direction,
        "result_latex": expr_to_latex(expanded),
        "without_order_latex": expr_to_latex(truncated),
    }


def execute_limit(task: dict, names: dict[str, sp.Expr], allow_complex: bool) -> dict:
    """Compute a symbolic limit sp.limit(expr, var, point, dir=...) with optional expected comparison."""
    from .compute import _simplify_special

    var_name = task.get("variable")
    if not isinstance(var_name, str) or var_name not in task.get("symbols", {}):
        raise ValueError("limit requires a declared 'variable' symbol")
    sym = names[var_name]

    input_conditions: list = []
    expr = parse_expression(task.get("expression"), names, input_conditions, allow_complex=allow_complex)

    point_raw = task.get("point")
    if point_raw is None:
        raise ValueError("limit requires 'point' (e.g. '0', 'oo', '-oo', or a numeric/symbolic expression)")
    if isinstance(point_raw, bool):
        raise ValueError("limit point cannot be a boolean")

    inferred_dir: str | None = None
    if isinstance(point_raw, int):
        point: sp.Expr = sp.Integer(point_raw)
    elif isinstance(point_raw, float):
        point = sp.Float(finite_number(point_raw, "point"))
    elif isinstance(point_raw, str):
        stripped_pt = point_raw.strip()
        if stripped_pt in {"0+", "0-"}:
            point = sp.Integer(0)
            inferred_dir = stripped_pt[-1]
        else:
            point = parse_expression(stripped_pt, names, allow_complex=allow_complex, allow_infinity=True)
    else:
        raise ValueError("limit point must be a string or finite number")
    if sym in point.free_symbols:
        raise ValueError("limit point cannot depend on variable")

    raw_dir = task.get("direction") if task.get("direction") is not None else task.get("dir")
    if raw_dir is None:
        if inferred_dir is not None:
            direction = inferred_dir
        elif point == sp.oo:
            direction = "+"
        elif point == -sp.oo:
            direction = "-"
        else:
            direction = "+-"
    else:
        direction = str(raw_dir).strip()
        if direction not in {"+", "-", "+-"}:
            raise ValueError("limit direction must be '+', '-', or '+-'")

    try:
        lim = sp.limit(expr, sym, point, dir=direction)
    except Exception as exc:
        raise ValueError(f"limit evaluation failed: {exc}") from None

    if isinstance(lim, sp.Limit) or lim == sp.nan:
        raise ValueError(f"SymPy could not evaluate limit of {expr} as {var_name} -> {point}")
    if not allow_complex and lim.has(sp.I):
        raise ValueError("limit produced non-real value; set domain='complex'")
    if lim not in (sp.oo, -sp.oo, sp.zoo) and not isinstance(lim, sp.AccumBounds):
        lim = _simplify_special(lim)

    lim_str = str(lim)
    lim_latex = expr_to_latex(lim)
    out: dict[str, Any] = {
        "result": lim_str,
        "expression": lim_str,
        "latex": lim_latex,
        "result_latex": lim_latex,
        "variable": var_name,
        "point": str(point),
        "direction": direction,
    }

    if "expected" in task and task["expected"] is not None:
        exp_raw = task["expected"]
        if isinstance(exp_raw, bool):
            raise ValueError("expected cannot be a boolean")
        if isinstance(exp_raw, int):
            expected_expr: sp.Expr = sp.Integer(exp_raw)
        elif isinstance(exp_raw, float):
            expected_expr = sp.Float(finite_number(exp_raw, "expected"))
        elif isinstance(exp_raw, str):
            stripped_exp = exp_raw.strip()
            if stripped_exp == "zoo":
                expected_expr = sp.zoo
            else:
                expected_expr = parse_expression(stripped_exp, names, allow_complex=allow_complex, allow_infinity=True)
        else:
            raise ValueError("expected must be a string or finite number")

        tol_raw = task.get("tolerance")
        tol: float | None = None
        if tol_raw is not None:
            tol = finite_number(tol_raw, "tolerance")
            if tol < 0:
                raise ValueError("tolerance must be nonnegative")

        if lim in (sp.oo, -sp.oo, sp.zoo) or expected_expr in (sp.oo, -sp.oo, sp.zoo) or isinstance(lim, sp.AccumBounds):
            matches = lim == expected_expr
        else:
            diff = _simplify_special(lim - expected_expr)
            matches = bool(diff == 0 or diff.is_zero is True)
            if not matches and diff.is_number and diff.is_finite:
                try:
                    num_diff = abs(complex(diff.evalf()))
                    if tol is not None:
                        matches = num_diff <= tol
                    elif num_diff == 0.0:
                        matches = True
                except Exception:
                    pass

        out["expected"] = str(expected_expr)
        out["expected_latex"] = expr_to_latex(expected_expr)
        out["matches_expected"] = matches
        out["consistent"] = matches
        out["verdict"] = "matches_expected" if matches else "mismatch"

    return out


def execute_ode_solve(task: dict, names: dict[str, sp.Expr], allow_complex: bool) -> dict:
    """Solve ODE symbolically (sp.dsolve) or numerically as an IVP (scipy.integrate.solve_ivp) with plot_spec."""
    from .compute import SCIPY_SPECIAL_MODULES

    mode = str(task.get("mode", "numeric")).strip().lower()
    if mode not in {"symbolic", "numeric"}:
        raise ValueError("ode_solve mode must be 'symbolic' or 'numeric'")

    if mode == "symbolic":
        indep_name = task.get("independent_variable", "t")
        func_name = task.get("function_name", "y")
        if not isinstance(indep_name, str) or indep_name not in task.get("symbols", {}):
            raise ValueError("symbolic ode_solve requires declared independent_variable")
        if not isinstance(func_name, str) or not IDENTIFIER.fullmatch(func_name):
            raise ValueError("function_name must be a valid identifier")
        t = names[indep_name]
        y_fn = sp.Function(func_name)
        y = y_fn(t)
        # Support y, y1 (dy/dt), y2 (d2y/dt2) in safe expression notation
        local_names = {
            **names,
            func_name: y,
            f"{func_name}1": sp.diff(y, t),
            f"{func_name}2": sp.diff(y, t, 2),
        }
        eq_raw = task.get("equation")
        if not isinstance(eq_raw, str) or not eq_raw.strip():
            raise ValueError("symbolic ode_solve requires 'equation' (using y, y1, y2)")
        if "=" in eq_raw:
            lhs_s, rhs_s = eq_raw.split("=", 1)
            eq_expr = sp.Eq(
                parse_expression(lhs_s.strip(), local_names, allow_complex=allow_complex),
                parse_expression(rhs_s.strip(), local_names, allow_complex=allow_complex),
            )
        else:
            eq_expr = sp.Eq(parse_expression(eq_raw.strip(), local_names, allow_complex=allow_complex), 0)

        ics_map: dict = {}
        raw_ics = task.get("ics")
        if isinstance(raw_ics, dict):
            for k, v in raw_ics.items():
                val = parse_expression(str(v), names, allow_complex=allow_complex)
                if k == f"{func_name}(0)" or k == "y0":
                    ics_map[y.subs(t, 0)] = val
                elif k == f"{func_name}'(0)" or k == "y1_0":
                    ics_map[sp.diff(y, t).subs(t, 0)] = val
                elif "(" in k and k.endswith(")"):
                    fname_part, arg_part = k.split("(", 1)
                    pt = parse_expression(arg_part[:-1], names, allow_complex=allow_complex)
                    if fname_part.endswith("'"):
                        ics_map[sp.diff(y, t).subs(t, pt)] = val
                    else:
                        ics_map[y.subs(t, pt)] = val
        sol = sp.dsolve(eq_expr, y, ics=ics_map or None)
        sol_list = sol if isinstance(sol, list) else [sol]
        return {
            "mode": "symbolic",
            "solutions": [str(s) for s in sol_list],
            "result_latex": r" \\ ".join(expr_to_latex(s) for s in sol_list),
        }

    # Numeric IVP: dy_i/dt = rhs_i(t, y_1, ..., y_n)
    if allow_complex:
        raise ValueError("numeric ode_solve currently supports real-valued IVP systems")
    t_name = task.get("independent_variable", "t")
    if not isinstance(t_name, str) or t_name not in task.get("symbols", {}):
        raise ValueError("numeric ode_solve requires declared independent_variable")
    states = task.get("states")
    rhs_list = task.get("rhs")
    y0_raw = task.get("initial_state")
    t_span_raw = task.get("t_span")
    if (
        not isinstance(states, list)
        or not 1 <= len(states) <= 8
        or any(not isinstance(s, str) or s not in task.get("symbols", {}) for s in states)
    ):
        raise ValueError("states must be a list of 1..8 declared symbol names")
    if not isinstance(rhs_list, list) or len(rhs_list) != len(states):
        raise ValueError("rhs must be a list of expressions matching states")
    if not isinstance(y0_raw, list) or len(y0_raw) != len(states):
        raise ValueError("initial_state must match states length")
    if not isinstance(t_span_raw, list) or len(t_span_raw) != 2:
        raise ValueError("t_span must be [t0, t1]")

    t0 = finite_number(t_span_raw[0], "t_span[0]")
    t1 = finite_number(t_span_raw[1], "t_span[1]")
    if t0 == t1:
        raise ValueError("t_span endpoints must be distinct")
    n_points = int(task.get("n_points", 250))
    if not 10 <= n_points <= 2000:
        raise ValueError("n_points must be in 10..2000")
    method = str(task.get("method", "RK45"))
    if method not in {"RK45", "RK23", "DOP853", "Radau", "BDF", "LSODA"}:
        raise ValueError("unsupported solve_ivp method")
    rtol = finite_number(task.get("rtol", 1e-7), "rtol")
    atol = finite_number(task.get("atol", 1e-9), "atol")

    t_sym = names[t_name]
    state_syms = [names[s] for s in states]
    allowed_syms = {t_sym, *state_syms}
    parsed_rhs = []
    for expr_s in rhs_list:
        expr = parse_expression(expr_s, names, allow_complex=False)
        if expr.free_symbols - allowed_syms:
            raise ValueError(f"ODE rhs has unresolved symbols: {expr.free_symbols - allowed_syms}")
        parsed_rhs.append(expr)

    callables = [sp.lambdify((t_sym, *state_syms), e, modules=SCIPY_SPECIAL_MODULES) for e in parsed_rhs]
    y0 = [finite_number(v, "initial_state") for v in y0_raw]
    t_eval = np.linspace(t0, t1, n_points)

    def deriv(t_val, y_vec):
        return [float(fn(t_val, *y_vec)) for fn in callables]

    with warnings.catch_warnings():
        warnings.simplefilter("ignore")
        sol = solve_ivp(deriv, (t0, t1), y0, method=method, t_eval=t_eval, rtol=rtol, atol=atol)
        if not sol.success:
            raise ValueError(f"ODE integration failed: {sol.message}")
        # Independent tolerance-refinement convergence check
        sol_ref = solve_ivp(
            deriv,
            (t0, t1),
            y0,
            method=method,
            t_eval=t_eval,
            rtol=max(1e-12, rtol / 10.0),
            atol=max(1e-14, atol / 10.0),
        )

    max_ref_diff = float(np.max(np.abs(sol.y - sol_ref.y))) if sol_ref.success else None
    series = []
    final_state = {}
    for idx, s_name in enumerate(states):
        ys = sol.y[idx]
        final_state[s_name] = float(ys[-1])
        series.append(
            {
                "name": s_name,
                "type": "line",
                "showSymbol": False,
                "data": [[float(tv), float(yv)] for tv, yv in zip(sol.t, ys)],
            }
        )

    plot_spec = {
        "title": str(task.get("title") or f"ODE Solution ({method})"),
        "subtitle": f"t ∈ [{t0}, {t1}], rtol={rtol}, convergence Δ={max_ref_diff:.2e}" if max_ref_diff is not None else f"t ∈ [{t0}, {t1}]",
        "chartType": "line",
        "xAxis": {"label": str(task.get("x_label") or t_name), "scale": "value"},
        "yAxis": {"label": str(task.get("y_label") or ", ".join(states)), "scale": "value"},
        "series": series,
        "metadata": {"operation": "ode_solve"},
    }
    return {
        "mode": "numeric",
        "method": method,
        "t_span": [t0, t1],
        "n_points": len(sol.t),
        "states": states,
        "final_state": final_state,
        "convergence_max_diff": max_ref_diff,
        "nfev": int(sol.nfev),
        "plot_spec": plot_spec,
        "result_latex": r",\; ".join(rf"{s}({t1:g}) \approx {final_state[s]:.8g}" for s in states),
    }


# Dimensional analysis: SI base vector (M, L, T, I, Theta, N, J) or natural-units energy dimension (E,)
SI_BASES = ("M", "L", "T", "I", "Theta", "N", "J")
SI_ALIASES: dict[str, dict[str, float]] = {
    "1": {},
    "dimensionless": {},
    "M": {"M": 1},
    "kg": {"M": 1},
    "L": {"L": 1},
    "m": {"L": 1},
    "T": {"T": 1},
    "s": {"T": 1},
    "I": {"I": 1},
    "A": {"I": 1},
    "Theta": {"Theta": 1},
    "K": {"Theta": 1},
    "N": {"N": 1},
    "mol": {"N": 1},
    "J": {"J": 1},
    "velocity": {"L": 1, "T": -1},
    "acceleration": {"L": 1, "T": -2},
    "force": {"M": 1, "L": 1, "T": -2},
    "energy": {"M": 1, "L": 2, "T": -2},
    "power": {"M": 1, "L": 2, "T": -3},
    "pressure": {"M": 1, "L": -1, "T": -2},
    "frequency": {"T": -1},
    "momentum": {"M": 1, "L": 1, "T": -1},
    "charge": {"I": 1, "T": 1},
    "voltage": {"M": 1, "L": 2, "T": -3, "I": -1},
    "electric_field": {"M": 1, "L": 1, "T": -3, "I": -1},
    "magnetic_field": {"M": 1, "T": -2, "I": -1},
    "area": {"L": 2},
    "volume": {"L": 3},
}
NATURAL_ALIASES: dict[str, dict[str, float]] = {
    "1": {},
    "dimensionless": {},
    "E": {"E": 1},
    "GeV": {"E": 1},
    "MeV": {"E": 1},
    "eV": {"E": 1},
    "mass": {"E": 1},
    "energy": {"E": 1},
    "momentum": {"E": 1},
    "length": {"E": -1},
    "time": {"E": -1},
    "area": {"E": -2},
    "cross_section": {"E": -2},
    "volume": {"E": -3},
}


def _dim_zero(bases: tuple[str, ...]) -> tuple[float, ...]:
    return tuple(0.0 for _ in bases)


def _dim_add(a: tuple[float, ...], b: tuple[float, ...]) -> tuple[float, ...]:
    return tuple(x + y for x, y in zip(a, b))


def _dim_sub(a: tuple[float, ...], b: tuple[float, ...]) -> tuple[float, ...]:
    return tuple(x - y for x, y in zip(a, b))


def _dim_scale(a: tuple[float, ...], factor: float) -> tuple[float, ...]:
    return tuple(x * factor for x in a)


def _dim_eq(a: tuple[float, ...], b: tuple[float, ...]) -> bool:
    return all(abs(x - y) < 1e-9 for x, y in zip(a, b))


# In a product, N and J are the dimensions of amount and luminous intensity, so units beside them would mislead.
SI_UNITS = ("kg", "m", "s", "A", "K", "mol")
SI_ONLY_DIM_TOKENS = frozenset(
    {
        *SI_BASES,
        *SI_UNITS,
        "velocity",
        "acceleration",
        "force",
        "power",
        "pressure",
        "frequency",
        "charge",
        "voltage",
        "electric_field",
        "magnetic_field",
    }
)


def _strip_dim_brackets(text: str) -> str:
    cleaned = text.strip()
    if cleaned.startswith("[") and cleaned.endswith("]"):
        cleaned = cleaned[1:-1].strip()
    return cleaned


def _spec_implies_si(raw: Any) -> bool:
    if isinstance(raw, str):
        key = _strip_dim_brackets(raw)
        if not key:
            return False
        try:
            tree = ast.parse(key.replace("^", "**"), mode="eval")
        except SyntaxError:
            return False
        tokens = {node.id for node in ast.walk(tree) if isinstance(node, ast.Name)}
        return bool(tokens & SI_ONLY_DIM_TOKENS)
    if isinstance(raw, dict):
        return bool(set(raw.keys()) & SI_ONLY_DIM_TOKENS)
    return False


def _parse_dim_spec(raw: Any, bases: tuple[str, ...], aliases: dict[str, dict[str, float]]) -> tuple[float, ...]:
    if isinstance(raw, str):
        key = _strip_dim_brackets(raw)
        if key in aliases:
            mapping = aliases[key]
            return tuple(float(mapping.get(b, 0.0)) for b in bases)
        # Support expressions like "E^-2", "M*L^2/T^2" or "energy**2*length"
        tree = ast.parse(key.replace("^", "**"), mode="eval")
        units = sorted({node.id for node in ast.walk(tree) if isinstance(node, ast.Name)} & set(SI_UNITS))
        if units and "T" in bases:
            raise ValueError(f"{key!r} has the unit {units[0]}; use M, L, T, I, Theta, or names such as force and energy")
        known = {name: tuple(float(mapping.get(b, 0.0)) for b in bases) for name, mapping in aliases.items()}
        known.update({b: tuple(1.0 if x == b else 0.0 for x in bases) for b in bases})
        return _eval_dim_ast(tree.body, known, bases)
    if type(raw) in (int, float) and (bases == ("E",) or raw == 0):
        # In natural units a number is a power of the energy.
        return tuple(finite_number(raw, "dimension") for _ in bases)
    if isinstance(raw, dict):
        known = {name: mapping for name, mapping in aliases.items() if name not in SI_UNITS} | {b: {b: 1} for b in bases}
        unknown = set(raw) - set(known)
        if unknown:
            raise ValueError(f"unknown base dimension(s): {sorted(unknown)}")
        powers = {name: finite_number(power, f"dim.{name}") for name, power in raw.items()}
        return tuple(sum(power * known[name].get(b, 0.0) for name, power in powers.items()) for b in bases)
    raise ValueError(
        'symbol_dimensions takes a name like "energy", a product like "' + ("E^-1" if bases == ("E",) else "M*L^2/T^2")
        + '", or a mapping {base: exponent}'
    )


def _eval_dim_ast(node: ast.AST, sym_dims: dict[str, tuple[float, ...]], bases: tuple[str, ...]) -> tuple[float, ...]:
    zero = _dim_zero(bases)
    if isinstance(node, ast.Constant) and type(node.value) in (int, float):
        return zero
    if isinstance(node, ast.Name):
        if node.id in sym_dims:
            return sym_dims[node.id]
        if node.id in {"pi", "E", "EulerGamma", "I"}:
            return zero
        raise ValueError(f"missing dimension declaration for symbol '{node.id}'")
    if isinstance(node, ast.UnaryOp) and isinstance(node.op, (ast.UAdd, ast.USub)):
        return _eval_dim_ast(node.operand, sym_dims, bases)
    if isinstance(node, ast.BinOp):
        left = _eval_dim_ast(node.left, sym_dims, bases)
        if isinstance(node.op, (ast.Add, ast.Sub)):
            right = _eval_dim_ast(node.right, sym_dims, bases)
            if not _dim_eq(left, right):
                raise ValueError(
                    f"dimensional mismatch in addition/subtraction: {_format_dim(left, bases)} vs {_format_dim(right, bases)}"
                )
            return left
        if isinstance(node.op, ast.Mult):
            return _dim_add(left, _eval_dim_ast(node.right, sym_dims, bases))
        if isinstance(node.op, ast.Div):
            return _dim_sub(left, _eval_dim_ast(node.right, sym_dims, bases))
        if isinstance(node.op, ast.Pow):
            right_dim = _eval_dim_ast(node.right, sym_dims, bases)
            if not _dim_eq(right_dim, zero):
                raise ValueError("exponent must be dimensionless")
            exp_val = _eval_scalar_const(node.right)
            return _dim_scale(left, exp_val)
    if isinstance(node, ast.Call) and isinstance(node.func, ast.Name) and not node.keywords:
        fn = node.func.id
        args_dims = [_eval_dim_ast(a, sym_dims, bases) for a in node.args]
        if fn == "sqrt" and len(args_dims) == 1:
            return _dim_scale(args_dims[0], 0.5)
        if fn in {"Abs", "re", "im", "conjugate"} and len(args_dims) == 1:
            return args_dims[0]
        if fn in {
            "sin", "cos", "tan", "exp", "log", "sinh", "cosh", "tanh",
            "asin", "acos", "atan", "besselj", "bessely", "besseli", "besselk",
            "airyai", "airybi", "erf", "erfc", "gamma", "Heaviside", "sign",
        }:
            for d in args_dims:
                if not _dim_eq(d, zero):
                    raise ValueError(f"transcendental/special function '{fn}' requires dimensionless arguments, got {_format_dim(d, bases)}")
            return zero
    raise ValueError(f"unsupported construct in dimensional_check: {ast.unparse(node)}")


def _eval_scalar_const(node: ast.AST) -> float:
    if isinstance(node, ast.Constant) and type(node.value) in (int, float):
        return float(node.value)
    if isinstance(node, ast.UnaryOp) and isinstance(node.op, ast.USub):
        return -_eval_scalar_const(node.operand)
    if isinstance(node, ast.UnaryOp) and isinstance(node.op, ast.UAdd):
        return _eval_scalar_const(node.operand)
    if isinstance(node, ast.BinOp) and isinstance(node.op, ast.Div):
        return _eval_scalar_const(node.left) / _eval_scalar_const(node.right)
    raise ValueError("exponent in dimensional_check must be a numeric literal or simple fraction")


def _format_dim(vec: tuple[float, ...], bases: tuple[str, ...]) -> str:
    parts = []
    for base, exp in zip(bases, vec):
        if abs(exp) > 1e-9:
            parts.append(base if abs(exp - 1.0) < 1e-9 else f"{base}^{exp:g}")
    return " * ".join(parts) if parts else "1"


def _format_dim_latex(vec: tuple[float, ...], bases: tuple[str, ...]) -> str:
    parts = []
    for base, exp in zip(bases, vec):
        if abs(exp) > 1e-9:
            b_tex = r"\Theta" if base == "Theta" else rf"\mathrm{{{base}}}"
            parts.append(b_tex if abs(exp - 1.0) < 1e-9 else rf"{b_tex}^{{{exp:g}}}")
    return r" \cdot ".join(parts) if parts else "1"


def execute_dimensional_check(task: dict) -> dict:
    """Verify dimensional homogeneity in SI or natural units (hbar=c=1)."""
    raw_dims = task.get("symbol_dimensions")
    if not isinstance(raw_dims, dict):
        raise ValueError(
            'dimensional_check requires symbol_dimensions, for example {"m": "energy", "r": "length", "n": "dimensionless"}'
        )
    expected_raw = task.get("expected_dimension") if "expected_dimension" in task else task.get("expected")
    if isinstance(expected_raw, str) and not expected_raw.strip():
        expected_raw = None

    raw_system = task.get("unit_system")
    if raw_system is None or str(raw_system).strip().lower() == "auto":
        candidates = list(raw_dims.values())
        if expected_raw is not None:
            candidates.append(expected_raw)
        system = "si" if any(_spec_implies_si(v) for v in candidates) else "natural"
    else:
        system = str(raw_system).strip().lower()
        if system not in {"si", "natural"}:
            raise ValueError("unit_system must be 'si', 'natural', or 'auto'")
    bases = SI_BASES if system == "si" else ("E",)
    aliases = SI_ALIASES if system == "si" else NATURAL_ALIASES

    if system == "natural" and {raw for raw in raw_dims.values() if type(raw) in (int, float)} == {1}:
        raise ValueError('the number 1 could mean energy^1 or dimensionless here; write "energy" or "dimensionless"')
    sym_dims = {
        str(k): _parse_dim_spec(v, bases, aliases)
        for k, v in raw_dims.items()
        if isinstance(k, str) and IDENTIFIER.fullmatch(k)
    }

    if "left" in task and "right" in task:
        l_dim = _eval_dim_ast(ast.parse(str(task["left"]), mode="eval").body, sym_dims, bases)
        r_dim = _eval_dim_ast(ast.parse(str(task["right"]), mode="eval").body, sym_dims, bases)
        homogeneous = _dim_eq(l_dim, r_dim)
        out: dict[str, Any] = {
            "unit_system": system,
            "homogeneous": homogeneous,
            "consistent": homogeneous,
            "left_dimension": _format_dim(l_dim, bases),
            "right_dimension": _format_dim(r_dim, bases),
            "verdict": "dimensionally_consistent" if homogeneous else "dimensional_mismatch",
            "result_latex": rf"[{_format_dim_latex(l_dim, bases)}] {'=' if homogeneous else r'\neq'} [{_format_dim_latex(r_dim, bases)}]",
        }
        if expected_raw is not None:
            expected_dim = _parse_dim_spec(expected_raw, bases, aliases)
            matches = homogeneous and _dim_eq(l_dim, expected_dim)
            out["expected_dimension"] = _format_dim(expected_dim, bases)
            out["matches_expected"] = matches
            out["consistent"] = matches
            out["verdict"] = "dimensionally_consistent" if matches else "dimensional_mismatch"
        return out

    expr_str = task.get("expression")
    if not isinstance(expr_str, str) or not expr_str.strip():
        raise ValueError("dimensional_check requires 'expression' or ('left' and 'right')")
    dim = _eval_dim_ast(ast.parse(expr_str, mode="eval").body, sym_dims, bases)
    out = {
        "unit_system": system,
        "dimension": _format_dim(dim, bases),
        "exponents": {b: e for b, e in zip(bases, dim) if abs(e) > 1e-9},
        "result_latex": rf"[{_format_dim_latex(dim, bases)}]",
    }
    if expected_raw is not None:
        expected_dim = _parse_dim_spec(expected_raw, bases, aliases)
        matches = _dim_eq(dim, expected_dim)
        out["expected_dimension"] = _format_dim(expected_dim, bases)
        out["matches_expected"] = matches
        out["homogeneous"] = matches
        out["consistent"] = matches
        out["verdict"] = "dimensionally_consistent" if matches else "dimensional_mismatch"
        out["result_latex"] = (
            rf"[{_format_dim_latex(dim, bases)}] {'=' if matches else r'\neq'} [{_format_dim_latex(expected_dim, bases)}]"
        )
    return out


def execute_qmc_integrate(task: dict, names: dict[str, sp.Expr], allow_complex: bool) -> dict:
    """High-dimensional (1D-16D) Quasi-Monte Carlo integration using scrambled Sobol or Halton sequences.

    Records deterministic seed, sample count, randomized replicate standard error,
    95% confidence interval, and a convergence SciPlotSpec with error bars & confidence band.
    """
    from .compute import SCIPY_SPECIAL_MODULES

    raw_vars = task.get("variables")
    raw_bounds = task.get("bounds")
    if not isinstance(raw_vars, list) or not 1 <= len(raw_vars) <= 16:
        raise ValueError("qmc_integrate requires 'variables': list of 1..16 declared symbols")
    if not isinstance(raw_bounds, list) or len(raw_bounds) != len(raw_vars):
        raise ValueError("qmc_integrate requires 'bounds' matching 'variables' length: [[lo, hi], ...]")

    declared = task.get("symbols", {})
    syms: list[sp.Expr] = []
    lower: list[float] = []
    upper: list[float] = []
    seen: set[str] = set()
    for v_name, b_pair in zip(raw_vars, raw_bounds):
        if not isinstance(v_name, str) or v_name not in declared or v_name in seen:
            raise ValueError(f"Invalid or duplicate integration variable: {v_name}")
        seen.add(v_name)
        if not isinstance(b_pair, list) or len(b_pair) != 2:
            raise ValueError(f"Bounds for {v_name} must be [min, max]")
        lo = finite_number(b_pair[0], f"bounds[{v_name}][0]")
        hi = finite_number(b_pair[1], f"bounds[{v_name}][1]")
        if not lo < hi:
            raise ValueError(f"Bounds for {v_name} must satisfy min < max")
        syms.append(names[v_name])
        lower.append(lo)
        upper.append(hi)

    input_conditions: list = []
    expr = parse_expression(task.get("expression"), names, input_conditions, allow_complex=allow_complex)
    unresolved = expr.free_symbols - set(syms)
    if unresolved:
        raise ValueError(f"qmc_integrate has unresolved symbols: {sorted(str(s) for s in unresolved)}")

    method = str(task.get("method", "sobol")).strip().lower()
    if method not in {"sobol", "halton"}:
        raise ValueError("qmc_integrate method must be 'sobol' or 'halton'")

    seed = int(task.get("seed", 42))
    n_samples = int(task.get("n_samples", 4096))
    if not 64 <= n_samples <= 262_144:
        raise ValueError("n_samples must be between 64 and 262144")
    n_replicates = int(task.get("n_replicates", 8))
    if not 2 <= n_replicates <= 32:
        raise ValueError("n_replicates must be between 2 and 32")

    # For Sobol, round up to next power of 2 for balanced net property
    if method == "sobol":
        power = max(6, math.ceil(math.log2(n_samples)))
        power = min(power, 18)
        n_effective = 1 << power
    else:
        power = 0
        n_effective = n_samples

    dim = len(syms)
    volume = float(math.prod(hi - lo for lo, hi in zip(lower, upper)))
    fn = sp.lambdify(syms, expr, modules=[*SCIPY_SPECIAL_MODULES, "numpy"])

    replicates_real: list[float] = []
    replicates_imag: list[float] = []
    # Track convergence checkpoints (at powers of 2 or fractions of N)
    checkpoints = sorted(
        {
            max(16, n_effective // 16),
            max(32, n_effective // 8),
            max(64, n_effective // 4),
            max(128, n_effective // 2),
            n_effective,
        }
    )
    checkpoint_samples: dict[int, list[float]] = {cp: [] for cp in checkpoints}

    with warnings.catch_warnings():
        warnings.simplefilter("ignore")
        for rep in range(n_replicates):
            rep_seed = seed + rep * 1009
            if method == "sobol":
                sampler = qmc.Sobol(d=dim, scramble=True, seed=rep_seed)
                unit_pts = sampler.random_base2(m=power)
            else:
                sampler = qmc.Halton(d=dim, scramble=True, seed=rep_seed)
                unit_pts = sampler.random(n=n_effective)
            scaled = qmc.scale(unit_pts, lower, upper)
            cols = [scaled[:, j] for j in range(dim)]
            raw_vals = np.asarray(fn(*cols))
            if raw_vals.ndim == 0:
                raw_vals = np.full(n_effective, raw_vals.item())
            if allow_complex and np.iscomplexobj(raw_vals):
                real_vals = np.real(raw_vals).astype(float)
                imag_vals = np.imag(raw_vals).astype(float)
                if not (np.all(np.isfinite(real_vals)) and np.all(np.isfinite(imag_vals))):
                    raise ValueError("qmc_integrate encountered non-finite integrand values")
                replicates_real.append(float(np.mean(real_vals) * volume))
                replicates_imag.append(float(np.mean(imag_vals) * volume))
                for cp in checkpoints:
                    checkpoint_samples[cp].append(float(np.mean(real_vals[:cp]) * volume))
            else:
                real_vals = np.real(raw_vals).astype(float)
                if not np.all(np.isfinite(real_vals)):
                    raise ValueError("qmc_integrate encountered non-finite integrand values")
                replicates_real.append(float(np.mean(real_vals) * volume))
                for cp in checkpoints:
                    checkpoint_samples[cp].append(float(np.mean(real_vals[:cp]) * volume))

    mean_real = float(np.mean(replicates_real))
    std_err_real = float(np.std(replicates_real, ddof=1) / math.sqrt(n_replicates))
    ci95_half = 1.96 * std_err_real

    curve_pts: list[list[float]] = []
    err_bars: list[list[float]] = []
    conf_band: list[list[float]] = []
    for cp in checkpoints:
        arr = checkpoint_samples[cp]
        m = float(np.mean(arr))
        se = float(np.std(arr, ddof=1) / math.sqrt(len(arr))) if len(arr) > 1 else 0.0
        curve_pts.append([float(cp), m])
        err_bars.append([float(cp), m - se, m + se])
        conf_band.append([float(cp), m - 1.96 * se, m + 1.96 * se])

    plot_spec = {
        "schemaVersion": 1,
        "title": f"QMC ({method.upper()}, {dim}D) Convergence",
        "subtitle": f"seed={seed}, replicates={n_replicates}, N={n_effective}",
        "chartType": "line",
        "xAxis": {"label": "Samples N", "scale": "log"},
        "yAxis": {"label": "Integral Estimate", "scale": "linear"},
        "series": [
            {
                "name": "QMC Estimate",
                "type": "line",
                "data": curve_pts,
                "errorBars": err_bars,
                "confidenceBand": conf_band,
            }
        ],
        "formulaLatex": rf"I_{{{dim}\mathrm{{D}}}} \approx {mean_real:.6g} \pm {std_err_real:.2e}",
    }

    if replicates_imag:
        mean_imag = float(np.mean(replicates_imag))
        std_err_imag = float(np.std(replicates_imag, ddof=1) / math.sqrt(n_replicates))
        return {
            "method": f"qmc_{method}",
            "dimension": dim,
            "seed": seed,
            "n_samples_per_replicate": n_effective,
            "n_replicates": n_replicates,
            "total_evaluations": n_effective * n_replicates,
            "value_real": mean_real,
            "value_imag": mean_imag,
            "std_error_real": std_err_real,
            "std_error_imag": std_err_imag,
            "ci95_real": [mean_real - ci95_half, mean_real + ci95_half],
            "result_latex": rf"({mean_real:.6g} + {mean_imag:.6g}i) \pm ({std_err_real:.2e} + {std_err_imag:.2e}i)",
            "plot_spec": plot_spec,
        }

    return {
        "method": f"qmc_{method}",
        "dimension": dim,
        "seed": seed,
        "n_samples_per_replicate": n_effective,
        "n_replicates": n_replicates,
        "total_evaluations": n_effective * n_replicates,
        "value": mean_real,
        "std_error": std_err_real,
        "ci95": [mean_real - ci95_half, mean_real + ci95_half],
        "result_latex": rf"{mean_real:.6g} \pm {std_err_real:.2e}",
        "plot_spec": plot_spec,
    }
