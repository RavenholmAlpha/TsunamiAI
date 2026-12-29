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

import mpmath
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
    execute_limit,
    execute_ode_solve,
    execute_qmc_integrate,
    execute_series_expand,
    execute_solve_equation,
    expr_to_latex,
)
from .task_format import normalize_task
from .task_runner import MAX_TASK_BYTES, run_task
from .transforms import (
    execute_integral_transform,
    execute_series_sum,
    reduce_periodic_bessel_integral,
)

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
        "limit",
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


def _precise_callable(expr: sp.Expr, symbols: tuple[sp.Symbol, ...]):
    """For places where the computer finds inf*0 or inf/inf, as in exp(x)*erfc(x) at x = 800. Numbers of any size fit
    here, but not all digits: cosh(x) - sinh(x) needs hundreds of them there, and two precisions differ."""
    function = sp.lambdify(symbols, expr, modules="mpmath")
    # exp(1e300) takes long, and exp(exp(3e6)) minutes.
    functions = expr.atoms(sp.Function) - expr.atoms(sp.log, sp.Abs)
    arguments = [part for node in functions for part in node.args if isinstance(part, sp.Expr)]
    arguments_of = sp.lambdify(symbols, arguments, modules=SCIPY_SPECIAL_MODULES)

    def evaluate(*values) -> complex:
        results = []
        try:
            if not all(abs(argument) < 1e60 for argument in arguments_of(*values)):
                raise ValueError("the argument of a function is too large")
            for digits in (80, 110):
                with mpmath.workdps(digits):
                    results.append(mpmath.mpmathify(function(*map(mpmath.mpf, values))))
        except Exception as exc:
            raise ValueError(str(exc) or type(exc).__name__) from None
        if not abs(results[0] - results[1]) <= 1e-10 * abs(results[1]):
            raise ValueError("it has no reliable digits")
        return complex(results[1])

    return evaluate


def _numeric_callable(
    expr: sp.Expr, symbols: tuple[sp.Symbol, ...], label: str, *, allow_complex: bool = False, precise: bool = True
):
    function = sp.lambdify(symbols, expr, modules=SCIPY_SPECIAL_MODULES)
    precise_function = None

    def evaluate(*values):
        nonlocal precise_function
        try:
            output = function(*values)
            if precise and not np.isfinite(output):
                precise_function = precise_function or _precise_callable(expr, symbols)
                output = precise_function(*values)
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


def _integrate_numeric_1d_real(fn, knots: list[float]) -> tuple[float, float]:
    """The sum of the integrals from knot to knot."""
    values, errors, size, doubtful = [], [], 0.0, 0.0
    # The widest parts first: where the integrand oscillates without end, they fail at once.
    for low, high in sorted(zip(knots, knots[1:]), key=lambda part: part[0] - part[1]):
        with warnings.catch_warnings(record=True) as caught:
            warnings.simplefilter("ignore")  # 1/cosh(x) overflows far out, and is 0 there.
            warnings.simplefilter("always", IntegrationWarning)
            try:
                value, error = quad(fn, low, high, epsabs=1e-10, epsrel=1e-9, limit=200)
                if caught or not error <= max(1e-8, abs(value) * 1e-5):
                    # At a step of the integrand quad warns, however short the part is. At a pole the integrand grows.
                    width = high - low
                    around = [abs(fn(x)) for x in (low - 100 * width, high + 100 * width) if knots[0] < x < knots[-1]]
                    if not abs(value) + error <= 10 * width * max(around, default=0):
                        raise ValueError("it did not converge reliably")
                    doubtful += abs(value) + error
            except (ValueError, ArithmeticError, OverflowError) as exc:
                raise ValueError(f"numerical integration failed: {exc}") from None
        values.append(value)
        errors.append(error)
        size += abs(value)
        if not (math.isfinite(size) and doubtful <= 1e-9 * size):
            raise ValueError("numerical integration failed: it did not converge reliably")
    return math.fsum(values), math.fsum(errors)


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
        raise ValueError(
            f"{label} must be [lower, upper] for one variable; several take integrations: "
            f'[{{"variable": "x", "{label}": [lower, upper]}}, ...]'
        )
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


class Undecided(ValueError):
    """SymPy can neither prove nor refute that an expression is real and finite in an interval."""


def _require_no_gap(find_gap, message: str) -> None:
    """find_gap gives the part of the interval that is missing. SymPy fails with errors of many kinds."""
    try:
        gap = find_gap()
        empty = gap.is_empty
    except Exception as exc:
        reason = str(exc).strip() or type(exc).__name__
        raise Undecided(f"integrand real domain cannot be established: {reason}") from None
    if empty is None:
        raise Undecided(f"integrand real domain cannot be established: {gap}")
    if not empty:
        raise ValueError(f"{message}: {gap}")


def _require_continuous_real_interval(expr, symbol, low, high):
    """Reject known real-domain gaps; conservative check supporting entire special functions & infinite intervals."""

    def gap():
        interval = sp.Interval(_sympy_bound(low) if isinstance(low, float) else low,
                               _sympy_bound(high) if isinstance(high, float) else high)
        return interval - continuous_domain(_sanitize_for_continuity_check(expr), symbol, sp.S.Reals)

    _require_no_gap(gap, "integrand has a singularity or real-domain gap in interval")


POINTS_CHECKED = 2001


def _place(share: float, low: float, high: float) -> float:
    """From (0, 1) to an interval that may be infinite."""
    if math.isinf(low) and math.isinf(high):
        return math.tan(math.pi * (share - 0.5))
    if math.isinf(high):
        return low + share / (1 - share)
    return high - (1 - share) / share if math.isinf(low) else low + share * (high - low)


def _integrate_undecided(expr, symbol, low, high, *, allow_complex: bool):
    """For an integrand that SymPy cannot judge: finite all over the bounds, and the same integral for two subdivisions."""
    integrand = _numeric_callable(_with_one_exponential(expr), (symbol,), "integrand", allow_complex=allow_complex)
    for index in range(POINTS_CHECKED):
        place = _place((index + 0.5) / POINTS_CHECKED, low, high)
        try:
            integrand(place)
        except ValueError:
            raise ValueError(f"integrand is not {'' if allow_complex else 'real and '}finite at {symbol} = {place:.6g}") from None
    value, error = _integrate_numeric_1d(expr, symbol, low, high, allow_complex=allow_complex)
    again, _ = _integrate_numeric_1d(expr, symbol, low, high, allow_complex=allow_complex, cuts=OTHER_CUTS)
    first, second = ((complex(v["re"], v["im"]) if allow_complex else v) for v in (value, again))
    if abs(first - second) > max(1e-8, abs(first) * 1e-6):
        raise ValueError(f"numerical integration did not converge reliably: {first:.6g} and {second:.6g} for two subdivisions")
    return value, error


def _require_finite_symbolic(expr, *, allow_complex: bool = False):
    bad = (sp.oo, -sp.oo, sp.zoo, sp.nan) if allow_complex else (sp.oo, -sp.oo, sp.zoo, sp.nan, sp.I)
    if expr.has(*bad) or (not allow_complex and expr.is_real is False) or expr.is_finite is False:
        raise ValueError("symbolic result is non-finite or outside declared domain")


def _domain_proven(kind, expr):
    if kind == "nonzero":
        # is_nonzero means real and not zero, which I*pi is not.
        return expr.is_zero is False or (sp.ask(sp.Q.nonzero(expr)) is True)
    if kind == "positive":
        return (expr.is_positive is True) or (sp.ask(sp.Q.positive(expr)) is True)
    return (expr.is_nonnegative is True) or (sp.ask(sp.Q.nonnegative(expr)) is True)


def _domain_labels(conditions):
    suffix = {"nonzero": " != 0", "positive": " > 0", "nonnegative": " >= 0"}
    return list(dict.fromkeys(f"{expr}{suffix[kind]}" for kind, expr in conditions))


def _require_input_domain(conditions, symbol, low, high, *, improper: bool = False):
    """improper: SymPy finds the poles itself, so that single points may be missing, such as x = 0 in log(x)*exp(-x)."""
    interval = sp.Interval(_sympy_bound(low) if isinstance(low, float) else low,
                           _sympy_bound(high) if isinstance(high, float) else high)
    for kind, expr in conditions:
        if symbol not in expr.free_symbols:
            if not _domain_proven(kind, expr):
                raise ValueError(f"parameter domain condition not established: {expr} ({kind})")
            continue
        if kind == "nonzero" and not improper:
            _require_continuous_real_interval(
                sp.Mul(1, sp.Pow(expr, -1, evaluate=False), evaluate=False), symbol, low, high
            )
        elif kind in ("positive", "nonnegative"):
            condition = expr > 0 if kind == "positive" else expr >= 0

            def gap():
                missing = interval - solve_univariate_inequality(condition, symbol, relational=False, domain=interval)
                return sp.S.EmptySet if improper and missing.is_FiniteSet else missing

            try:
                _require_no_gap(gap, "integrand has a real-domain gap in interval")
            except Undecided:
                if not improper:
                    raise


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


CUTS, OTHER_CUTS = 64, 61  # Equal parts of the interval. Both have only its ends in common.
SAMPLES = 5000


def _start(low: float, high: float) -> float:
    """The place from which distances are measured: the finite end of an infinite range, or 0."""
    return high if math.isfinite(high) else low if math.isfinite(low) else 0.0


def _samples(low: float, high: float) -> list[float]:
    """Places all over an interval. Towards infinity they cover all magnitudes, from 1e-40 to 1e40."""
    shares = [(index + 0.5) / SAMPLES for index in range(SAMPLES)]
    if math.isfinite(low) and math.isfinite(high):
        return [low + (high - low) * share for share in shares]
    start, distances = _start(low, high), [10 ** (80 * share - 40) for share in shares]
    below = [start - distance for distance in reversed(distances)] if math.isinf(low) else []
    return below + ([start + distance for distance in distances] if math.isinf(high) else [])


def _magnitudes(fn, low: float, high: float, ratio: float) -> set[float]:
    """Subdivisions of an infinite range: distances that grow by a ratio, wherever the integrand matters."""
    start, weights = _start(low, high), []
    for place in _samples(low, high):
        try:
            weights.append((abs(fn(place) * (place - start)), place - start))
        except ValueError:
            pass
    knots = set()
    for side in (-1, 1):
        most = max((weight for weight, distance in weights if distance * side > 0), default=0)
        distances = [abs(distance) for weight, distance in weights if distance * side > 0 and weight > 1e-20 * most]
        distance = min(distances, default=math.inf)
        while distance < max(distances, default=0) * ratio:
            knots.add(start + side * distance)
            distance *= ratio
    return knots


def _constants_in_exponents(expr: sp.Expr) -> sp.Expr:
    """SymPy turns exp(3000.0 - 1000.0*x) into 7.6e+1302*exp(-1000.0*x). For the computer this is inf*0, and the place
    where the exponent is 0 cannot be seen in it."""
    parts = [_constants_in_exponents(part) for part in expr.args]
    factor = next((place for place, part in enumerate(parts) if part.is_Float), None)
    place = next((place for place, part in enumerate(parts) if isinstance(part, sp.exp)), None)
    if expr.is_Mul and factor is not None and place is not None:
        parts[place] = sp.exp(sp.Add(parts[place].exp, sp.log(abs(parts[factor])), evaluate=False), evaluate=False)
        parts[factor] = sp.sign(parts[factor])
    if all(part is old for part, old in zip(parts, expr.args)):
        return expr
    return expr.func(*parts, evaluate=False)


def _with_one_exponential(expr: sp.Expr) -> sp.Expr:
    """For the computer exp(-x)*exp(-x**2) is inf*0 far out."""
    return _constants_in_exponents(sp.powsimp(expr, combine="exp"))


def _peak_makers(fn, expr, symbol):
    """Functions whose maxima show the narrow peaks and steps of the integrand: the logarithms of itself, of its
    exponentials and denominators, and the places where the argument of a function is smallest. A Gaussian or erfc(u**2)
    may be 0 at every sample, but not the logarithm of its exponent or argument."""

    def number(part):
        return _numeric_callable(part, (symbol,), "factor", allow_complex=True, precise=False)

    def power(base, exponent):
        base, exponent = number(base), number(exponent)
        return lambda place: exponent(place).real * math.log(abs(base(place)))

    def smallness(part, of=abs):
        part = number(part)
        return lambda place: -math.log(of(part(place)))

    nodes = [node for node in expr.atoms(sp.Function, sp.Pow) if symbol in node.free_symbols]
    nodes.sort(key=sp.default_sort_key)
    # 1/(1 + exp(u)) changes where u is 0; exp(u) alone does not.
    within = {part for node in nodes for argument in node.args for part in argument.atoms(sp.exp)}
    makers = [lambda place: math.log(abs(fn(place)))]
    for node in nodes:
        if isinstance(node, sp.exp):
            makers.append(lambda place, exponent=number(node.exp): exponent(place).real)
            if node in within:
                makers.append(smallness(node.exp, of=lambda exponent: abs(exponent.real)))
        elif not isinstance(node, sp.Pow):
            makers.extend(smallness(part) for part in node.args if symbol in part.free_symbols)
        elif symbol in node.exp.free_symbols or sp.re(node.exp).is_negative:
            makers.append(power(node.base, node.exp))
    return makers


GOLDEN = (math.sqrt(5) - 1) / 2


def _peaks(maker, places, low: float, high: float, most: int = 100):
    """(place, width) of the highest maxima that are narrow. The function may fail at some places."""

    def height(place):
        try:
            return maker(place)
        except (ValueError, ArithmeticError):
            return -math.inf

    heights = [-math.inf, *map(height, places), -math.inf]
    tops = [i for i in range(len(places)) if heights[i] <= heights[i + 1] > heights[i + 2]]
    for i in sorted(tops, key=lambda i: heights[i + 1], reverse=True)[:most]:
        nearby = heights[max(i + 1 - len(places) // 100, 1) : i + 2 + len(places) // 100]
        if min(nearby) > heights[i + 1] - 1:
            continue
        left = places[i - 1] if i else (places[0] if math.isinf(low) else low)
        right = places[i + 1] if i + 1 < len(places) else (places[-1] if math.isinf(high) else high)
        first, second = right - GOLDEN * (right - left), left + GOLDEN * (right - left)
        at_first, at_second = height(first), height(second)
        while left < first < second < right and right - left > 1e-45:
            if at_first < at_second:
                left, first, at_first = first, second, at_second
                second = left + GOLDEN * (right - left)
                at_second = height(second)
            else:
                right, second, at_second = second, first, at_first
                first = right - GOLDEN * (right - left)
                at_first = height(first)
        peak = left + (right - left) / 2
        top = max(height(left), height(peak), height(right))
        width = max(abs(peak) * 1e-15, 1e-60)
        while width < 1e60 and all(
            not low <= place <= high or height(place) > top - 1 for place in (peak - width, peak + width)
        ):
            width *= 2
        yield peak, width


def _peak_knots(fn, expr, symbol, low: float, high: float) -> set[float]:
    """Subdivisions around the peaks that quad would not see by itself, in steps that grow from the width of the peak."""
    if symbol not in expr.free_symbols:
        return set()
    infinite = math.isinf(low) or math.isinf(high)
    size = 0.0 if infinite else high - low
    places = _samples(low, high)
    found = sorted(peak for maker in _peak_makers(fn, expr, symbol) for peak in _peaks(maker, places, low, high))
    peaks: list[tuple[float, float]] = []
    for peak, width in found:
        if width > (abs(peak - _start(low, high)) / 20 if infinite else size / 100):
            continue
        if peaks and peak - peaks[-1][0] <= max(1e-15 * max(abs(peak), size), 1e-44):  # the same place
            peak, width = peaks[-1][0], min(peaks.pop()[1], width)
        peaks.append((peak, width))
    knots = set()
    for peak, width in peaks:
        farthest = 1e15 * width if infinite else size
        for step in (0, *(width * 4**exponent for exponent in range(int(math.log(farthest / width, 4)) + 2))):
            knots.update(place for place in (peak - step, peak + step) if low < place < high)
    return knots


def _integrate_with_features_real(fn, expr, symbol, low: float, high: float, cuts: int = CUTS) -> tuple[float, float]:
    if math.isinf(low) or math.isinf(high):
        parts = _magnitudes(fn, low, high, 4 if cuts == CUTS else 3)
    else:
        parts = {low + (high - low) * index / cuts for index in range(1, cuts)}
    knots = {*parts, *_bessel_zero_breakpoints(expr, symbol, low, high), *_peak_knots(fn, expr, symbol, low, high)}
    ordered = [low]
    for knot in sorted(knots):
        if min(knot - ordered[-1], high - knot) > 1e-13 * abs(knot):
            ordered.append(knot)
    ordered.append(high)
    return _integrate_numeric_1d_real(fn, ordered)


def _integrate_numeric_1d(expr: sp.Expr, symbol: sp.Symbol, low: float, high: float, *, allow_complex: bool, cuts: int = CUTS):
    expr = _with_one_exponential(expr)
    if not allow_complex:
        fn = _numeric_callable(expr, (symbol,), "integrand", allow_complex=False)
        val, err = _integrate_with_features_real(fn, expr, symbol, low, high, cuts)
        return val, err
    fn_c = _numeric_callable(expr, (symbol,), "integrand", allow_complex=True)
    re_val, re_err = _integrate_with_features_real(lambda x: fn_c(x).real, expr, symbol, low, high, cuts)
    im_val, im_err = _integrate_with_features_real(lambda x: fn_c(x).imag, expr, symbol, low, high, cuts)
    return {"re": re_val, "im": im_val}, {"re": re_err, "im": im_err, "modulus": math.hypot(re_err, im_err)}


def _integrate_checked_1d(expr, input_conditions, symbol, low, high, *, allow_complex: bool):
    """Value, error, and whether SymPy could not judge the integrand."""
    try:
        if not allow_complex:
            _require_continuous_real_interval(expr, symbol, low, high)
        _require_input_domain(input_conditions, symbol, low, high)
    except Undecided:
        return *_integrate_undecided(expr, symbol, low, high, allow_complex=allow_complex), True
    return *_integrate_numeric_1d(expr, symbol, low, high, allow_complex=allow_complex), False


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
        raise ValueError(
            "definite integration bounds must be finite numeric expressions or '-oo'/'oo'; "
            "for symbols in the bounds, integrate without limits and insert them into the antiderivative"
        )
    if endpoints[0] == endpoints[1]:
        raise ValueError("definite integration bounds must be distinct")

    # For SymPy, oo is not positive but only extended_positive.
    upwards = (endpoints[1] - endpoints[0]).is_extended_positive
    low, high = endpoints if upwards else reversed(endpoints)
    finite = low.is_finite and high.is_finite
    if finite and not allow_complex:
        _require_continuous_real_interval(expr, symbol, low, high)
    _require_input_domain(input_conditions, symbol, low, high, improper=not finite)

    # First check exact analytical 2*pi-periodic Bessel / Jacobi-Anger / Fourier harmonic reducer!
    reduced = reduce_periodic_bessel_integral(expr, symbol, endpoints[0], endpoints[1])
    if reduced is not None:
        return reduced

    integrated = sp.integrate(expr, (symbol, low, high))
    _require_finite_symbolic(integrated, allow_complex=allow_complex)
    integrated = _simplify_special(integrated)
    _require_numeric_agreement(integrated, expr, symbol, low, high)
    return integrated if upwards else -integrated  # simplify() gives nonsense for some negated integrals.


def _require_numeric_agreement(integrated, expr, symbol, low, high):
    """SymPy gives wrong values for some integrands, such as Abs(sin(x)) over several periods."""
    if symbol in integrated.free_symbols:
        raise ValueError("SymPy has no closed form for this definite integral; use numeric_integral")
    if integrated.has(sp.Integral) or expr.free_symbols != {symbol}:
        return
    try:
        value, error = _integrate_numeric_1d(expr, symbol, float(low), float(high), allow_complex=True)
        claimed = complex(integrated.evalf())
    except Exception:
        return  # There is nothing to compare with.
    number = complex(value["re"], value["im"])
    if abs(claimed - number) > max(100 * error["modulus"], 1e-6 * abs(number)):
        raise ValueError(
            f"SymPy gives {integrated} for this integral, but numerical integration gives "
            f"{number if number.imag else number.real:.10g}; use numeric_integral"
        )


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

    task = normalize_task(task)
    operation = task["operation"]
    domain = resolve_domain(task)
    allow_complex = domain == "complex"
    if operation == "two_body_cross_section" and allow_complex:
        raise ValueError("two_body_cross_section requires real-valued |M|^2 (domain='real')")

    extra = ("cos_theta",) if operation == "two_body_cross_section" else ()
    # A check of dimensions takes its names from symbol_dimensions, where I may be an intensity.
    names, assumptions = (
        ({}, {})
        if operation == "dimensional_check"
        else prepare_symbols(task, extra=extra, allow_complex=(allow_complex or operation == "dirac_trace"))
    )
    if operation == "two_body_cross_section" and ("s" in names or "s" in task.get("symbols", {})):
        raise ValueError("s is reserved for cross-section energy")

    metadata = {"sympy_version": sp.__version__, "scipy_version": scipy_version, "domain": domain}
    undecided = False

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
                    if len(raw_steps) > 1:
                        if not allow_complex:
                            _require_continuous_real_interval(expr, sym, *b_pair)
                        _require_input_domain(input_conditions, sym, *b_pair)
                    specs.append((sym, b_pair))
                if expr.free_symbols - {s for s, _ in specs}:
                    raise ValueError("numerical integral has unresolved symbols")
                if len(specs) == 1:
                    (sym, b_pair), ranges = specs[0], [specs[0][1]]
                    val, err, undecided = _integrate_checked_1d(expr, input_conditions, sym, *b_pair, allow_complex=allow_complex)
                else:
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
                value, error, undecided = _integrate_checked_1d(
                    expr, input_conditions, symbol, *bounds, allow_complex=allow_complex
                )
                serialized_bounds = [
                    "-oo" if math.isinf(b) and b < 0 else ("oo" if math.isinf(b) else b)
                    for b in bounds
                ]
                result = {"value": value, "absolute_error": error, "bounds": serialized_bounds}
        result["input_domain_conditions"] = _domain_labels(input_conditions)
    elif operation == "equivalence":
        if not (isinstance(task.get("left"), str) and isinstance(task.get("right"), str)):
            raise ValueError("equivalence needs two expressions, 'left' and 'right'")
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
    elif operation == "limit":
        result = execute_limit(task, names, allow_complex)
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
        if expr != 0 and result["absolute_error"] in (0, {"re": 0, "im": 0, "modulus": 0}):
            warnings_list.append(
                "the integrand is 0 wherever it was evaluated; if it has a narrow peak, put the bounds close around it"
            )
        if undecided:
            warnings_list.append(
                "SymPy could not prove that the integrand has no gap or singularity within the bounds; instead, it was "
                f"evaluated at {POINTS_CHECKED} points and integrated over two different subdivisions, which agree"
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
