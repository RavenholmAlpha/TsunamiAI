"""Validated mathematical task execution and bounded worker entry point.

Supports:
- Real and explicit Complex domains (`"domain": "real" | "complex"`)
- Multi-argument special functions (Bessel, Hankel, Airy, Laguerre/Laguerre-Gaussian,
  Hermite, Legendre, Spherical Harmonics, Gamma, Hypergeometric, Error/Fresnel/Sine integrals)
- Infinite and multi-dimensional symbolic integration with analytical periodic-Bessel reduction
- SciPy special-function, complex-valued, infinite-domain, multi-dimensional, and
  Bessel-zero oscillatory numerical quadrature
- General integral transforms (`integral_transform`), harmonic/series sums (`series_sum`),
  matrix/Pauli/Dirac spinor algebra (`matrix_algebra`), and covariant 4D Clifford traces (`dirac_trace`)
"""

from __future__ import annotations

from collections.abc import Callable
import json
import math
import subprocess
import warnings

import numpy as np
from scipy import __version__ as scipy_version
from scipy import special as sc
from scipy.integrate import IntegrationWarning, nquad, quad
import sympy as sp
from sympy.calculus.util import continuous_domain
from sympy.solvers.inequalities import solve_univariate_inequality

from .expressions import finite_number, parse_expression, prepare_symbols, resolve_domain
from .linalg_spinors import execute_dirac_trace, execute_matrix_algebra
from .plotting import execute_param_sweep
from .sci_ops import (
    execute_dimensional_check,
    execute_ode_solve,
    execute_qmc_integrate,
    execute_series_expand,
    execute_solve_equation,
    expr_to_latex,
)
from .workers import python_command, run_process
from .transforms import (
    execute_integral_transform,
    execute_series_sum,
    reduce_periodic_bessel_integral,
)

MAX_TASK_BYTES = 262_144
PB_PER_GEV_MINUS_2 = 3.893793656e8

OPERATIONS = frozenset(
    {
        "simplify",
        "differentiate",
        "integrate",
        "equivalence",
        "numeric_integral",
        "integral_transform",
        "series_sum",
        "matrix_algebra",
        "dirac_trace",
        "two_body_cross_section",
        "solve_equation",
        "series_expand",
        "ode_solve",
        "dimensional_check",
        "param_sweep",
        "qmc_integrate",
    }
)

LIMITATIONS = (
    "vacuum on-shell 2->2 CM scattering; azimuth-symmetric |M|^2; natural units",
    "input |M|^2 must already be spin/color averaged over initial and summed over final states",
    "no amplitude generation, radiative corrections, IR/collinear handling or external fields",
)

# Safe numerical evaluation mapping binding SymPy special functions to SciPy/NumPy kernels
SCIPY_SPECIAL_MODULES = [
    {
        "besselj": sc.jv,
        "bessely": sc.yv,
        "besseli": sc.iv,
        "besselk": sc.kv,
        "hankel1": sc.hankel1,
        "hankel2": sc.hankel2,
        "jn": sc.spherical_jn,
        "yn": sc.spherical_yn,
        "airyai": lambda z: sc.airy(z)[0],
        "airyaiprime": lambda z: sc.airy(z)[1],
        "airybi": lambda z: sc.airy(z)[2],
        "airybiprime": lambda z: sc.airy(z)[3],
        "laguerre": sc.eval_laguerre,
        "assoc_laguerre": sc.eval_genlaguerre,
        "hermite": lambda n, x: sc.eval_hermite(int(round(float(np.real(n)))), x),
        "legendre": sc.eval_legendre,
        "assoc_legendre": lambda l, m, x: sc.lpmv(m, l, x),
        "chebyshevt": sc.eval_chebyt,
        "chebyshevu": sc.eval_chebyu,
        "gegenbauer": sc.eval_gegenbauer,
        "jacobi": sc.eval_jacobi,
        "Ynm": lambda l, m, theta, phi: sc.sph_harm_y(
            int(round(float(np.real(l)))), int(round(float(np.real(m)))), theta, phi
        ),
        "gamma": sc.gamma,
        "loggamma": sc.loggamma,
        "digamma": sc.psi,
        "polygamma": lambda n, z: sc.polygamma(int(round(float(np.real(n)))), z),
        "beta": sc.beta,
        "factorial": sc.factorial,
        "binomial": sc.binom,
        "erf": sc.erf,
        "erfc": sc.erfc,
        "erfi": sc.erfi,
        "Ei": sc.expi,
        "Si": lambda z: sc.sici(z)[0],
        "Ci": lambda z: sc.sici(z)[1],
        "fresnels": lambda z: sc.fresnel(z)[0],
        "fresnelc": lambda z: sc.fresnel(z)[1],
        "hyper": lambda ap, bq, z: (
            sc.hyp1f1(ap[0], bq[0], z)
            if len(ap) == 1 and len(bq) == 1
            else sc.hyp2f1(ap[0], ap[1], bq[0], z)
            if len(ap) == 2 and len(bq) == 1
            else (_ for _ in ()).throw(ValueError("unsupported hypergeometric signature in numeric evaluation"))
        ),
        "KroneckerDelta": lambda i, j: 1.0 if abs(complex(i) - complex(j)) < 1e-12 else 0.0,
        "Heaviside": lambda x, h0=0.5: float(np.heaviside(np.real(x), float(np.real(h0)))),
        "re": np.real,
        "im": np.imag,
        "conjugate": np.conj,
        "Abs": np.abs,
    },
    "numpy",
]

# Special functions that are entire in their primary variable argument
ENTIRE_SINGLE_ARG_FUNCS = (
    sp.airyai,
    sp.airybi,
    sp.airyaiprime,
    sp.airybiprime,
    sp.erf,
    sp.erfc,
    sp.erfi,
    sp.Si,
    sp.fresnels,
    sp.fresnelc,
)


BESSEL_FAMILY_FUNCS = (
    sp.besselj,
    sp.bessely,
    sp.besseli,
    sp.besselk,
    sp.hankel1,
    sp.hankel2,
    sp.jn,
    sp.yn,
)


def _simplify_special(expr: sp.Expr) -> sp.Expr:
    """Simplify while guarding float-argument Bessel atoms against unstable upward recurrence."""
    frozen: dict[sp.Expr, sp.Dummy] = {}
    rev: dict[sp.Dummy, sp.Expr] = {}

    def freeze(e: sp.Expr) -> sp.Expr:
        if not e.args:
            return e
        if e.func in BESSEL_FAMILY_FUNCS and any(a.has(sp.Float) for a in e.args):
            if e not in frozen:
                sym = sp.Dummy(f"bessel_{len(frozen)}")
                frozen[e] = sym
                rev[sym] = e
            return frozen[e]
        return e.func(*(freeze(a) for a in e.args))

    staged = freeze(expr)
    out = sp.simplify(staged)
    if not rev and out.has(*BESSEL_FAMILY_FUNCS):
        try:
            out = sp.simplify(sp.besselsimp(out))
        except Exception:
            pass
    return out.xreplace(rev) if rev else out


def _sanitize_for_continuity_check(expr: sp.Expr) -> sp.Expr:
    """Replace entire special-function wrappers with sin(arg) so SymPy continuous_domain succeeds."""
    def _walk(e: sp.Expr) -> sp.Expr:
        if not e.args:
            return e
        new_args = tuple(_walk(a) for a in e.args)
        func = e.func
        if func in ENTIRE_SINGLE_ARG_FUNCS:
            return sp.sin(new_args[0])
        if func in (sp.besselj, sp.besseli, sp.jn):
            order, z_arg = new_args
            if (order.is_integer is True) or (sp.ask(sp.Q.integer(order)) is True) or (
                order.is_nonnegative is True
            ) or (sp.ask(sp.Q.nonnegative(order)) is True):
                return sp.sin(z_arg)
        if func in (sp.laguerre, sp.hermite, sp.legendre, sp.chebyshevt, sp.chebyshevu):
            order, z_arg = new_args
            if (order.is_integer is True and order.is_nonnegative is True) or (
                sp.ask(sp.Q.integer(order)) is True and sp.ask(sp.Q.nonnegative(order)) is True
            ):
                return sp.sin(z_arg)
        if func in (sp.assoc_laguerre, sp.gegenbauer):
            order, _, z_arg = new_args
            if (order.is_integer is True and order.is_nonnegative is True) or (
                sp.ask(sp.Q.integer(order)) is True and sp.ask(sp.Q.nonnegative(order)) is True
            ):
                return sp.sin(z_arg)
        return func(*new_args)

    return _walk(expr)


def _numeric_callable(expr: sp.Expr, symbols: tuple[sp.Symbol, ...], label: str, *, allow_complex: bool = False):
    function = sp.lambdify(symbols, expr, modules=SCIPY_SPECIAL_MODULES)

    def evaluate(*values):
        try:
            output = function(*values)
            if allow_complex:
                cval = complex(output)
                re_v = finite_number(cval.real, f"{label}.re")
                im_v = finite_number(cval.imag, f"{label}.im")
                return complex(re_v, im_v)
            if isinstance(output, complex) or isinstance(output, np.complexfloating):
                if abs(output.imag) > 1e-13:
                    raise ValueError(f"{label} produced non-real value; set domain='complex'")
                output = float(output.real)
            elif isinstance(output, np.ndarray) and output.ndim == 0:
                output = output.item()
            return finite_number(float(output), label)
        except (ArithmeticError, TypeError, ValueError, OverflowError) as exc:
            raise ValueError(f"{label} is not finite at {values}: {exc}") from None

    return evaluate


def _integrate_numeric_1d_real(fn, low: float, high: float) -> tuple[float, float]:
    with warnings.catch_warnings(record=True) as caught:
        warnings.simplefilter("always", IntegrationWarning)
        try:
            value, error = quad(fn, low, high, epsabs=1e-10, epsrel=1e-9, limit=200)
        except (ValueError, ArithmeticError, OverflowError) as exc:
            raise ValueError(f"numerical integration failed: {exc}") from None
    if caught or not math.isfinite(value) or not math.isfinite(error) or error > max(1e-8, abs(value) * 1e-5):
        raise ValueError("numerical integration did not converge reliably")
    return value, error


def _parse_numeric_bound(raw_bound, names: dict[str, sp.Expr], label: str) -> float:
    if isinstance(raw_bound, (int, float)) and not isinstance(raw_bound, bool):
        return finite_number(raw_bound, label)
    if isinstance(raw_bound, str):
        s = raw_bound.strip()
        if s in ("oo", "+oo", "inf", "+inf"):
            return math.inf
        if s in ("-oo", "-inf"):
            return -math.inf
        parsed = parse_expression(s, names, allow_complex=False, allow_infinity=True)
        if parsed == sp.oo:
            return math.inf
        if parsed == -sp.oo:
            return -math.inf
        if parsed.is_number and parsed.is_real and parsed.is_finite:
            return finite_number(float(parsed.evalf()), label)
    raise ValueError(f"{label} endpoint must be a finite real expression or '-oo'/'oo'")


def _interval(value, label, allowed=None, *, names: dict[str, sp.Expr] | None = None, allow_infinite: bool = False):
    if not isinstance(value, (list, tuple)) or len(value) != 2:
        raise ValueError(f"{label} must have two endpoints")
    if allow_infinite:
        low = _parse_numeric_bound(value[0], names or {}, label)
        high = _parse_numeric_bound(value[1], names or {}, label)
    else:
        low, high = (finite_number(number, label) for number in value)
    if not low < high or (allowed is not None and (low < allowed[0] or high > allowed[1])):
        raise ValueError(f"{label} endpoints are out of range or unordered")
    return low, high


def _sympy_bound(val: float) -> sp.Expr:
    if math.isinf(val):
        return sp.oo if val > 0 else -sp.oo
    return sp.Float(val)


def _require_continuous_real_interval(expr, symbol, low, high):
    """Reject known real-domain gaps; conservative check supporting entire special functions & infinite intervals."""
    try:
        interval = sp.Interval(_sympy_bound(low) if isinstance(low, float) else low,
                               _sympy_bound(high) if isinstance(high, float) else high)
        sanitized = _sanitize_for_continuity_check(expr)
        domain = continuous_domain(sanitized, symbol, sp.S.Reals)
        missing = interval - domain
        if missing.is_empty is not True:
            raise ValueError(f"integrand has a singularity or real-domain gap in interval: {missing}")
    except (NotImplementedError, TypeError, RecursionError) as exc:
        raise ValueError(f"integrand real domain cannot be established: {exc}") from None


def _require_finite_symbolic(expr, *, allow_complex: bool = False):
    bad = (sp.oo, -sp.oo, sp.zoo, sp.nan) if allow_complex else (sp.oo, -sp.oo, sp.zoo, sp.nan, sp.I)
    if expr.has(*bad) or (not allow_complex and expr.is_real is False) or expr.is_finite is False:
        raise ValueError("symbolic result is non-finite or outside declared domain")


def _domain_proven(kind, expr):
    if kind == "nonzero":
        return (expr.is_nonzero is True) or (sp.ask(sp.Q.nonzero(expr)) is True)
    if kind == "positive":
        return (expr.is_positive is True) or (sp.ask(sp.Q.positive(expr)) is True)
    return (expr.is_nonnegative is True) or (sp.ask(sp.Q.nonnegative(expr)) is True)


def _domain_labels(conditions):
    suffix = {"nonzero": " != 0", "positive": " > 0", "nonnegative": " >= 0"}
    return list(dict.fromkeys(f"{expr}{suffix[kind]}" for kind, expr in conditions))


def _require_input_domain(conditions, symbol, low, high):
    interval = sp.Interval(_sympy_bound(low) if isinstance(low, float) else low,
                           _sympy_bound(high) if isinstance(high, float) else high)
    for kind, expr in conditions:
        if symbol not in expr.free_symbols:
            if not _domain_proven(kind, expr):
                raise ValueError(f"parameter domain condition not established: {expr} ({kind})")
            continue
        if kind == "nonzero":
            _require_continuous_real_interval(
                sp.Mul(1, sp.Pow(expr, -1, evaluate=False), evaluate=False), symbol, low, high
            )
        elif kind in ("positive", "nonnegative"):
            try:
                admissible = solve_univariate_inequality(
                    expr > 0 if kind == "positive" else expr >= 0,
                    symbol,
                    relational=False,
                    domain=interval,
                )
                if (interval - admissible).is_empty is not True:
                    raise ValueError("integrand has a real-domain gap in interval")
            except (NotImplementedError, TypeError, RecursionError) as exc:
                raise ValueError(f"integrand real domain cannot be established: {exc}") from None


def _bessel_zero_breakpoints(expr: sp.Expr, symbol: sp.Symbol, low: float, high: float) -> list[float]:
    """Detect oscillatory besselj(n, c * symbol) factors and generate Bessel-zero lobe breakpoints."""
    breakpoints: list[float] = []
    cap_high = min(high, max(20.0, low + 40.0)) if math.isinf(high) else high
    if not math.isfinite(low) or cap_high <= low:
        return []

    for node in sp.preorder_traversal(expr):
        if node.func is sp.besselj and len(node.args) == 2:
            n_arg, z_arg = node.args
            if symbol in n_arg.free_symbols or not n_arg.is_number:
                continue
            # Check linear scaling z_arg = slope * symbol
            z0 = z_arg.subs(symbol, 0)
            slope = sp.simplify((z_arg - z0) / symbol)
            if z0 == 0 and symbol not in slope.free_symbols and slope.is_number and slope.is_real:
                c_val = abs(float(slope.evalf()))
                n_int = abs(int(round(float(n_arg.evalf()))))
                if c_val > 0 and n_int <= 64:
                    try:
                        zeros = sc.jn_zeros(n_int, 28)
                        for z_root in zeros:
                            pt = float(z_root) / c_val
                            if low < pt < cap_high:
                                breakpoints.append(pt)
                    except Exception:
                        pass
    return sorted(set(breakpoints))[:32]


def _integration_points(expr, symbol, low, high):
    """Find isolated stationary points on finite intervals to split narrow smooth features."""
    if symbol not in expr.free_symbols or math.isinf(low) or math.isinf(high):
        return []
    try:
        roots = sp.solveset(sp.diff(expr, symbol), symbol, domain=sp.Interval(low, high))
        if not isinstance(roots, sp.FiniteSet) or len(roots) > 32:
            return []
        return sorted(
            {float(root) for root in roots if root.is_real and root.is_number and low < float(root) < high}
        )
    except (NotImplementedError, TypeError, ValueError, RecursionError):
        return []


def _integrate_with_features_real(fn, expr, symbol, low: float, high: float) -> tuple[float, float]:
    bessel_pts = _bessel_zero_breakpoints(expr, symbol, low, high)
    if bessel_pts:
        knots = [low, *bessel_pts, high]
        vals = [_integrate_numeric_1d_real(fn, a, b) for a, b in zip(knots, knots[1:])]
        return sum(v for v, _ in vals), sum(err for _, err in vals)

    if math.isinf(low) or math.isinf(high):
        return _integrate_numeric_1d_real(fn, low, high)

    points = [low, *_integration_points(expr, symbol, low, high), high]
    subdivisions = set(points)
    span = high - low
    for peak in points[1:-1]:
        for exponent in range(1, 19):
            delta = span / (2 ** exponent)
            if low < peak - delta < high:
                subdivisions.add(peak - delta)
            if low < peak + delta < high:
                subdivisions.add(peak + delta)
    points = sorted(subdivisions)
    subdivisions_list = [points[0]]
    for left, right in zip(points, points[1:]):
        subdivisions_list.extend((left + (right - left) / 2, right))
    values = [
        _integrate_numeric_1d_real(fn, left, right)
        for left, right in zip(subdivisions_list, subdivisions_list[1:])
    ]
    return sum(value for value, _ in values), sum(error for _, error in values)


def _integrate_numeric_1d(expr: sp.Expr, symbol: sp.Symbol, low: float, high: float, *, allow_complex: bool):
    if not allow_complex:
        fn = _numeric_callable(expr, (symbol,), "integrand", allow_complex=False)
        val, err = _integrate_with_features_real(fn, expr, symbol, low, high)
        return val, err
    fn_c = _numeric_callable(expr, (symbol,), "integrand", allow_complex=True)
    re_val, re_err = _integrate_with_features_real(lambda x: fn_c(x).real, sp.re(expr), symbol, low, high)
    im_val, im_err = _integrate_with_features_real(lambda x: fn_c(x).imag, sp.im(expr), symbol, low, high)
    return {"re": re_val, "im": im_val}, {"re": re_err, "im": im_err, "modulus": math.hypot(re_err, im_err)}


def _integrate_numeric_nd(
    expr: sp.Expr,
    specs: list[tuple[sp.Symbol, tuple[float, float]]],
    *,
    allow_complex: bool,
):
    if len(specs) == 1:
        sym, (lo, hi) = specs[0]
        val, err = _integrate_numeric_1d(expr, sym, lo, hi, allow_complex=allow_complex)
        return val, err, [[lo, hi]]
    if not 2 <= len(specs) <= 3:
        raise ValueError("multi-dimensional numeric_integral supports 1 to 3 variables")

    syms = tuple(s for s, _ in specs)
    ranges = [list(b) for _, b in specs]
    opts = {"epsabs": 1e-8, "epsrel": 1e-7, "limit": 120}

    def run_component(part_fn):
        with warnings.catch_warnings(record=True) as caught:
            warnings.simplefilter("always", IntegrationWarning)
            try:
                val, err = nquad(part_fn, ranges, opts=opts)
            except (ValueError, ArithmeticError, OverflowError) as exc:
                raise ValueError(f"multi-dimensional numerical integration failed: {exc}") from None
        if caught or not math.isfinite(val) or not math.isfinite(err) or err > max(1e-6, abs(val) * 1e-4):
            raise ValueError("multi-dimensional numerical integration did not converge reliably")
        return float(val), float(err)

    if not allow_complex:
        fn_r = _numeric_callable(expr, syms, "integrand", allow_complex=False)
        val, err = run_component(fn_r)
        return val, err, ranges

    fn_c = _numeric_callable(expr, syms, "integrand", allow_complex=True)
    re_v, re_e = run_component(lambda *xs: fn_c(*xs).real)
    im_v, im_e = run_component(lambda *xs: fn_c(*xs).imag)
    return {"re": re_v, "im": im_v}, {"re": re_e, "im": im_e, "modulus": math.hypot(re_e, im_e)}, ranges


def _symbolic_single_step(
    expr: sp.Expr,
    symbol: sp.Symbol,
    limits,
    names: dict[str, sp.Expr],
    input_conditions: list,
    allow_complex: bool,
) -> sp.Expr:
    if limits is None:
        return sp.integrate(expr, symbol)
    if not isinstance(limits, list) or len(limits) != 2:
        raise ValueError("limits must contain two expression strings")
    endpoints = [
        parse_expression(str(ep), names, allow_complex=False, allow_infinity=True)
        for ep in limits
    ]
    if any(symbol in ep.free_symbols for ep in endpoints):
        raise ValueError("integration endpoints cannot depend on variable")
    if not all((ep in (sp.oo, -sp.oo)) or (ep.is_number and ep.is_real and ep.is_finite) for ep in endpoints):
        raise ValueError("definite integration bounds must be finite numeric expressions or '-oo'/'oo'")
    if endpoints[0] == endpoints[1]:
        raise ValueError("definite integration bounds must be distinct")

    lo_ep, hi_ep = (endpoints[0], endpoints[1]) if (endpoints[1] - endpoints[0]).is_positive else (endpoints[1], endpoints[0])
    if not allow_complex:
        _require_continuous_real_interval(expr, symbol, lo_ep, hi_ep)
    _require_input_domain(input_conditions, symbol, lo_ep, hi_ep)

    # First check exact analytical 2*pi-periodic Bessel / Jacobi-Anger / Fourier harmonic reducer!
    reduced = reduce_periodic_bessel_integral(expr, symbol, endpoints[0], endpoints[1])
    if reduced is not None:
        return reduced

    integrated = sp.integrate(expr, (symbol, endpoints[0], endpoints[1]))
    _require_finite_symbolic(integrated, allow_complex=allow_complex)
    return _simplify_special(integrated)


def _require_nonnegative(expr, symbol, low, high):
    if expr.is_nonnegative is True:
        return
    if expr.is_negative is True:
        raise ValueError("matrix_element_squared must be nonnegative")
    if expr.has(sp.sin, sp.cos, sp.tan, sp.sinh, sp.cosh, sp.exp, sp.log):
        raise ValueError("matrix_element_squared nonnegative sign cannot be proven for transcendental expression")
    try:
        allowed = solve_univariate_inequality(expr >= 0, symbol, relational=False, domain=sp.Interval(low, high))
        if (sp.Interval(low, high) - allowed).is_empty is True:
            return
    except (NotImplementedError, TypeError, ValueError, RecursionError):
        pass
    raise ValueError("matrix_element_squared nonnegative sign cannot be proven on entire angle_range")


def _cross_section(task, names):
    s = finite_number(task.get("s"), "s")
    masses = task.get("masses")
    if s <= 0 or not isinstance(masses, list) or len(masses) != 4:
        raise ValueError("s must be positive and masses must contain four values")
    masses = [finite_number(value, "mass") for value in masses]
    if any(mass < 0 for mass in masses):
        raise ValueError("masses must be nonnegative")
    if math.sqrt(s) <= max(masses[0] + masses[1], masses[2] + masses[3]):
        raise ValueError("initial and final states must be above threshold")
    if task.get("spin_color_averaged_summed") is not True:
        raise ValueError("explicit spin_color_averaged_summed: true is required")
    symmetry = finite_number(task.get("symmetry_factor"), "symmetry_factor")
    if not 0 < symmetry <= 1:
        raise ValueError("symmetry_factor must lie in (0,1]")
    angle = _interval(task.get("angle_range", [-1, 1]), "angle_range", (-1, 1))

    def momentum(a, b):
        return math.sqrt((s - (a + b) ** 2) * (s - (a - b) ** 2)) / (2 * math.sqrt(s))

    ratio = momentum(masses[2], masses[3]) / momentum(masses[0], masses[1])
    cost = names["cos_theta"]
    input_conditions = []
    expr = parse_expression(task.get("matrix_element_squared"), {**names, "s": sp.Float(s)}, input_conditions)
    if any(symbol != cost for symbol in expr.free_symbols):
        raise ValueError("matrix_element_squared contains unresolved symbols")
    _require_continuous_real_interval(expr, cost, *angle)
    _require_input_domain(input_conditions, cost, *angle)
    _require_nonnegative(expr, cost, *angle)
    matrix = _numeric_callable(expr, (cost,), "matrix_element_squared", allow_complex=False)

    def differential(angle_value):
        value = matrix(angle_value)
        if value < -1e-12:
            raise ValueError("matrix_element_squared must be nonnegative")
        return symmetry * ratio * max(0.0, value) / (32 * math.pi * s)

    # Sample as well as integrate: quad alone can miss an isolated bad point.
    for index in range(129):
        differential(angle[0] + (angle[1] - angle[0]) * index / 128)
    total, error = _integrate_with_features_real(differential, expr, cost, *angle)
    return {
        "total_gev_minus_2": total,
        "total_pb": total * PB_PER_GEV_MINUS_2,
        "integration_absolute_error_gev_minus_2": error,
        "differential_formula": "symmetry_factor/(32*pi*s)*(p_out/p_in)*matrix_element_squared(cos_theta)",
        "momentum_in_gev": momentum(masses[0], masses[1]),
        "momentum_out_gev": momentum(masses[2], masses[3]),
        "angle_range": list(angle),
        "units": {"s": "GeV^2", "mass": "GeV", "cross_section": "GeV^-2", "converted": "pb"},
    }


def execute_task(task: dict) -> dict:
    """Run a validated task in-process; callers must use run_task for untrusted workloads."""
    if not isinstance(task, dict) or not isinstance(task.get("operation"), str) or task["operation"] not in OPERATIONS:
        raise ValueError("unsupported operation")
    if len(json.dumps(task, allow_nan=True, default=str)) > MAX_TASK_BYTES:
        raise ValueError("task is too large")
    if "task_id" in task and (not isinstance(task["task_id"], str) or len(task["task_id"]) > 128):
        raise ValueError("invalid task_id")

    operation = task["operation"]
    domain = resolve_domain(task)
    allow_complex = domain == "complex"
    if operation == "two_body_cross_section" and allow_complex:
        raise ValueError("two_body_cross_section requires real-valued |M|^2 (domain='real')")

    extra = ("cos_theta",) if operation == "two_body_cross_section" else ()
    names, assumptions = prepare_symbols(task, extra=extra, allow_complex=(allow_complex or operation == "dirac_trace"))
    if operation == "two_body_cross_section" and ("s" in names or "s" in task.get("symbols", {})):
        raise ValueError("s is reserved for cross-section energy")

    metadata = {"sympy_version": sp.__version__, "scipy_version": scipy_version, "domain": domain}

    if operation == "dimensional_check":
        result = execute_dimensional_check(task)
        response = {
            "status": "success",
            "operation": operation,
            "domain": domain,
            "result": result,
            "assumptions": {"symbols": {}, "parameters": {}},
            "warnings": [],
            "environment": metadata,
        }
        if "task_id" in task:
            response["task_id"] = task["task_id"]
        return response

    if operation in ("simplify", "differentiate", "integrate", "numeric_integral"):
        input_conditions = []
        expr = parse_expression(task.get("expression"), names, input_conditions, allow_complex=allow_complex)
        if operation == "simplify":
            simplified = _simplify_special(expr)
            result = {"expression": str(simplified), "result_latex": expr_to_latex(simplified)}
        elif operation == "differentiate":
            variable = task.get("variable")
            if not isinstance(variable, str) or variable not in task.get("symbols", {}):
                raise ValueError("variable must be a declared symbol")
            symbol = names[variable]
            order = task.get("order", 1)
            if type(order) is not int or not 1 <= order <= 10:
                raise ValueError("order must be an integer from 1 through 10")
            deriv = _simplify_special(sp.diff(expr, symbol, order))
            result = {"expression": str(deriv), "result_latex": expr_to_latex(deriv)}
        elif operation == "integrate":
            if "integrations" in task and task["integrations"] is not None:
                steps = task["integrations"]
                if not isinstance(steps, list) or not 1 <= len(steps) <= 4:
                    raise ValueError("integrations must be a list of 1..4 {variable, limits} objects")
                current = expr
                for step in steps:
                    if not isinstance(step, dict):
                        raise ValueError("each integration step must be an object")
                    v_name = step.get("variable")
                    if not isinstance(v_name, str) or v_name not in task.get("symbols", {}):
                        raise ValueError("each integration step variable must be a declared symbol")
                    current = _symbolic_single_step(
                        current, names[v_name], step.get("limits"), names, input_conditions, allow_complex
                    )
                integrated = current
            else:
                variable = task.get("variable")
                if not isinstance(variable, str) or variable not in task.get("symbols", {}):
                    raise ValueError("variable must be a declared symbol")
                integrated = _symbolic_single_step(
                    expr, names[variable], task.get("limits"), names, input_conditions, allow_complex
                )
            _require_finite_symbolic(integrated, allow_complex=allow_complex)
            result = {
                "expression": str(integrated),
                "result_latex": expr_to_latex(integrated),
                "evaluated": not integrated.has(sp.Integral),
            }
        else:
            # numeric_integral (1D or multi-dimensional, finite or infinite bounds, real or complex)
            if "integrations" in task and task["integrations"] is not None:
                raw_steps = task["integrations"]
                if not isinstance(raw_steps, list) or not 1 <= len(raw_steps) <= 3:
                    raise ValueError("numeric_integral integrations must be a list of 1..3 {variable, bounds} objects")
                specs = []
                seen_syms = set()
                for step in raw_steps:
                    if not isinstance(step, dict):
                        raise ValueError("each numeric integration step must be an object")
                    v_name = step.get("variable")
                    if not isinstance(v_name, str) or v_name not in task.get("symbols", {}) or v_name in seen_syms:
                        raise ValueError("each integration variable must be a distinct declared symbol")
                    seen_syms.add(v_name)
                    b_pair = _interval(step.get("bounds"), "bounds", names=names, allow_infinite=True)
                    sym = names[v_name]
                    if not allow_complex:
                        _require_continuous_real_interval(expr, sym, *b_pair)
                    _require_input_domain(input_conditions, sym, *b_pair)
                    specs.append((sym, b_pair))
                if expr.free_symbols - {s for s, _ in specs}:
                    raise ValueError("numerical integral has unresolved symbols")
                val, err, ranges = _integrate_numeric_nd(expr, specs, allow_complex=allow_complex)
                result = {
                    "value": val,
                    "absolute_error": err,
                    "bounds": [
                        ["-oo" if math.isinf(lo) and lo < 0 else ("oo" if math.isinf(lo) else lo),
                         "-oo" if math.isinf(hi) and hi < 0 else ("oo" if math.isinf(hi) else hi)]
                        for lo, hi in ranges
                    ],
                }
            else:
                variable = task.get("variable")
                if not isinstance(variable, str) or variable not in task.get("symbols", {}):
                    raise ValueError("variable must be a declared symbol")
                symbol = names[variable]
                bounds = _interval(task.get("bounds"), "bounds", names=names, allow_infinite=True)
                if expr.free_symbols - {symbol}:
                    raise ValueError("numerical integral has unresolved symbols")
                if not allow_complex:
                    _require_continuous_real_interval(expr, symbol, *bounds)
                _require_input_domain(input_conditions, symbol, *bounds)
                value, error = _integrate_numeric_1d(expr, symbol, *bounds, allow_complex=allow_complex)
                serialized_bounds = [
                    "-oo" if math.isinf(b) and b < 0 else ("oo" if math.isinf(b) else b)
                    for b in bounds
                ]
                result = {"value": value, "absolute_error": error, "bounds": serialized_bounds}
        result["input_domain_conditions"] = _domain_labels(input_conditions)
    elif operation == "equivalence":
        domain_conditions = []
        left = parse_expression(task.get("left"), names, domain_conditions, allow_complex=allow_complex)
        right = parse_expression(task.get("right"), names, domain_conditions, allow_complex=allow_complex)
        difference = _simplify_special(left - right)
        domains_proven = all(_domain_proven(kind, expression) for kind, expression in domain_conditions)
        result = {
            "verdict": "proven_equal" if difference == 0 and domains_proven else "unknown",
            "difference": str(difference),
            "result_latex": expr_to_latex(difference),
            "domain_conditions": _domain_labels(domain_conditions),
        }
    elif operation == "integral_transform":
        result = execute_integral_transform(task, names, allow_complex)
    elif operation == "series_sum":
        result = execute_series_sum(task, names, allow_complex)
    elif operation == "matrix_algebra":
        result = execute_matrix_algebra(task, names, allow_complex)
    elif operation == "dirac_trace":
        result = execute_dirac_trace(task, names)
    elif operation == "solve_equation":
        result = execute_solve_equation(task, names, allow_complex)
    elif operation == "series_expand":
        result = execute_series_expand(task, names, allow_complex)
    elif operation == "ode_solve":
        result = execute_ode_solve(task, names, allow_complex)
    elif operation == "param_sweep":
        result = execute_param_sweep(task, names, allow_complex)
    elif operation == "qmc_integrate":
        result = execute_qmc_integrate(task, names, allow_complex)
    else:
        result = _cross_section(task, names)

    warnings_list: list[str] = []
    if operation == "two_body_cross_section":
        warnings_list.extend([*LIMITATIONS, "quadrature error is an estimate, not a rigorous bound"])
    elif operation == "numeric_integral":
        warnings_list.append(
            "quadrature error is an estimate, not a rigorous bound; unresolved narrow features may be missed"
        )
    elif operation == "qmc_integrate":
        warnings_list.append(
            "QMC standard error is estimated from randomized scrambled replicates; verify convergence across sample sizes"
        )
    elif operation == "integral_transform" and result.get("transform") == "plane_wave_delta":
        warnings_list.append("DiracDelta is a tempered distribution, not a pointwise real function")

    response = {
        "status": "success",
        "operation": operation,
        "domain": domain,
        "result": result,
        "assumptions": {"symbols": assumptions, "parameters": task.get("parameters", {})},
        "warnings": warnings_list,
        "environment": metadata,
    }
    if "task_id" in task:
        response["task_id"] = task["task_id"]
    return response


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
        return {"status": "error", "error": {"type": "WorkerError", "message": "worker failed without valid JSON"}}
