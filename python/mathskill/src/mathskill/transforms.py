"""General-purpose analytical integral reductions, integral transforms, and series summation.

Handles canonical mathematical-physics reductions where generic Risch/Meijer-G symbolic
integration leaves unevaluated expressions—such as 2*pi-periodic Bessel/Jacobi-Anger
phase integrals, plane-wave Dirac-delta conservation integrals, Hankel/Fourier/Laplace/Mellin
transforms, Graf Bessel addition expansions, and Kronecker-delta harmonic sums.
"""

from __future__ import annotations

import sympy as sp


def _split_var_free_factors(expr: sp.Expr, var: sp.Symbol) -> tuple[sp.Expr, sp.Expr]:
    """Factor `expr` into `(const_factor, var_dependent_factor)`."""
    const_parts = []
    dep_parts = []
    for factor in sp.Mul.make_args(expr):
        if var in factor.free_symbols:
            dep_parts.append(factor)
        else:
            const_parts.append(factor)
    return sp.Mul(*const_parts), sp.Mul(*dep_parts)


def _rewrite_outer_trig_to_exp(expr: sp.Expr, var: sp.Symbol) -> sp.Expr:
    """Convert non-exponent sin/cos factors of `var` to exponentials while keeping exp(...) phases intact."""
    if var not in expr.free_symbols:
        return expr
    if expr.func is sp.exp:
        return expr
    if expr.func in (sp.sin, sp.cos):
        return expr.rewrite(sp.exp)
    if expr.is_Add:
        return sp.Add(*(_rewrite_outer_trig_to_exp(a, var) for a in expr.args))
    if expr.is_Mul:
        return sp.Mul(*(_rewrite_outer_trig_to_exp(a, var) for a in expr.args))
    if expr.is_Pow and var in expr.base.free_symbols and expr.exp.is_Integer and abs(int(expr.exp)) <= 12:
        return _rewrite_outer_trig_to_exp(expr.base, var) ** expr.exp
    return expr


def _combine_exponentials(term: sp.Expr, var: sp.Symbol) -> tuple[sp.Expr, sp.Expr] | None:
    """If `var`-dependent factor of `term` is purely a product of exp(...), return (const_coeff, total_exponent)."""
    const_coeff, dep = _split_var_free_factors(term, var)
    if dep == 1:
        return const_coeff, sp.Integer(0)
    total_exp = sp.Integer(0)
    for factor in sp.Mul.make_args(dep):
        if factor.func is sp.exp:
            total_exp += factor.args[0]
        elif (
            factor.is_Pow
            and factor.base.func is sp.exp
            and var not in factor.exp.free_symbols
        ):
            total_exp += factor.base.args[0] * factor.exp
        else:
            return None
    return const_coeff, sp.expand(total_exp)


def _decompose_periodic_exponent(exponent: sp.Expr, var: sp.Symbol) -> tuple[sp.Expr, sp.Expr, sp.Expr, sp.Expr] | None:
    """Decompose `exponent` into `c0 + alpha * var + u * sin(var) + v * cos(var)` with coefficients free of `var`."""
    expanded = sp.expand_trig(sp.expand(exponent))
    c0 = sp.Integer(0)
    alpha = sp.Integer(0)
    u = sp.Integer(0)
    v = sp.Integer(0)

    for term in sp.Add.make_args(expanded):
        if var not in term.free_symbols:
            c0 += term
            continue
        coeff, dep = _split_var_free_factors(term, var)
        if dep == var:
            alpha += coeff
        elif dep == sp.sin(var):
            u += coeff
        elif dep == sp.cos(var):
            v += coeff
        else:
            return None

    return c0, sp.simplify(alpha), sp.simplify(u), sp.simplify(v)


def _is_integer_expr(expr: sp.Expr) -> bool:
    return (expr.is_integer is True) or (sp.ask(sp.Q.integer(expr)) is True)


def reduce_periodic_bessel_integral(
    integrand: sp.Expr,
    var: sp.Symbol,
    low: sp.Expr,
    high: sp.Expr,
) -> sp.Expr | None:
    """Analytically evaluate 2*pi-periodic harmonic / Jacobi-Anger / Modified-Bessel integrals.

    Recognizes linear combinations of:
        int_{a}^{a + 2*pi} C * cos^p(phi) * sin^q(phi) * exp(i*m*phi + u*sin(phi) + v*cos(phi)) dphi
    and reduces them to exact closed forms in `besselj`, `besseli`, and `KroneckerDelta`.
    Returns None if the interval is not 2*pi-periodic or the integrand is outside this family.
    """
    span_diff = sp.simplify((high - low) - 2 * sp.pi)
    reversed_sign = 1
    if span_diff != 0:
        if sp.simplify((low - high) - 2 * sp.pi) == 0:
            reversed_sign = -1
        else:
            return None

    rewritten = _rewrite_outer_trig_to_exp(integrand, var)
    expanded = sp.expand(rewritten, mul=True, power_base=False, power_exp=False)
    terms = sp.Add.make_args(expanded)

    total = sp.Integer(0)
    for term in terms:
        combined = _combine_exponentials(term, var)
        if combined is None:
            return None
        coeff, exponent = combined
        decomp = _decompose_periodic_exponent(exponent, var)
        if decomp is None:
            return None
        c0, alpha, u, v = decomp
        # Require alpha = I * m where m is an integer expression
        m = sp.simplify(-sp.I * alpha)
        if not _is_integer_expr(m):
            return None

        prefactor = coeff * sp.exp(c0)

        if u == 0 and v == 0:
            if m == 0:
                piece = 2 * sp.pi
            elif (m.is_nonzero is True) or (sp.ask(sp.Q.nonzero(m)) is True):
                piece = sp.Integer(0)
            else:
                piece = 2 * sp.pi * sp.KroneckerDelta(m, 0)
        elif v == 0:
            # int_0^(2*pi) exp(i*m*phi + u*sin(phi)) dphi = 2*pi * J_m(i*u)
            # In standard Jacobi-Anger u = -i*z -> i*u = z -> 2*pi * J_m(z)!
            arg_j = sp.simplify(sp.I * u)
            if not arg_j.has(sp.I):
                piece = 2 * sp.pi * sp.besselj(m, arg_j)
            elif not u.has(sp.I):
                piece = 2 * sp.pi * (sp.I ** m) * sp.besseli(m, u)
            else:
                piece = 2 * sp.pi * sp.besselj(m, arg_j)
        elif u == 0:
            # int_0^(2*pi) exp(i*m*phi + v*cos(phi)) dphi = 2*pi * I_m(v)
            # When v = i*z -> I_m(i*z) = i^m * J_m(z); when v = -i*z -> (-i)^m * J_m(z)
            z_osc = sp.simplify(-sp.I * v)
            if not z_osc.has(sp.I):
                piece = 2 * sp.pi * (sp.I ** m) * sp.besselj(m, z_osc)
            elif not v.has(sp.I):
                piece = 2 * sp.pi * sp.besseli(m, v)
            else:
                piece = 2 * sp.pi * sp.besseli(m, v)
        else:
            # General shifted phase: u*sin(phi) + v*cos(phi); write z1 = i*u, z2 = i*v -> exp(i*(m*phi - z1*sin - z2*cos))
            z1 = sp.simplify(sp.I * u)
            z2 = sp.simplify(sp.I * v)
            rad_sq = sp.simplify(z1 ** 2 + z2 ** 2)
            if rad_sq == 0:
                return None
            rad = sp.sqrt(rad_sq)
            phase_factor = ((z1 - sp.I * z2) / rad) ** m
            piece = 2 * sp.pi * phase_factor * sp.besselj(m, rad)

        total += reversed_sign * prefactor * piece

    return sp.simplify(total)


def reduce_plane_wave_delta(integrand: sp.Expr, var: sp.Symbol) -> tuple[sp.Expr, list[str]]:
    """Reduce int_{-oo}^{oo} sum_j C_j exp(i * K_j * x) dx -> sum_j 2*pi * C_j * DiracDelta(K_j)."""
    expanded = sp.expand(_rewrite_outer_trig_to_exp(integrand, var), mul=True)
    total = sp.Integer(0)
    arguments: list[str] = []

    for term in sp.Add.make_args(expanded):
        combined = _combine_exponentials(term, var)
        if combined is None:
            raise ValueError("plane_wave_delta requires linear exponential phase terms exp(I * K * var)")
        coeff, exponent = combined
        # Decompose exponent = c0 + alpha * var (linear in var)
        poly_check = sp.expand(exponent)
        c0 = poly_check.subs(var, 0)
        rem = sp.simplify(poly_check - c0)
        k_alpha = sp.simplify(rem / var) if rem != 0 else sp.Integer(0)
        if var in c0.free_symbols or var in k_alpha.free_symbols:
            raise ValueError("plane_wave_delta exponent must be linear in integration variable")
        k_real = sp.simplify(-sp.I * k_alpha)
        if k_real.has(sp.I):
            raise ValueError("plane_wave_delta requires purely oscillatory exponent I * K * var with real K")
        arguments.append(str(k_real))
        total += 2 * sp.pi * coeff * sp.exp(c0) * sp.DiracDelta(k_real)

    return sp.simplify(total), list(dict.fromkeys(arguments))


def execute_integral_transform(task: dict, names: dict[str, sp.Expr], allow_complex: bool) -> dict:
    """Execute general analytical integral transforms (Fourier, Hankel, Laplace, Mellin, plane-wave delta, Graf)."""
    from .expressions import parse_expression

    transform = task.get("transform")
    supported = {
        "fourier",
        "inverse_fourier",
        "hankel",
        "laplace",
        "mellin",
        "plane_wave_delta",
        "graf_addition_expand",
    }
    if not isinstance(transform, str) or transform not in supported:
        raise ValueError(f"transform must be one of {sorted(supported)}")

    if transform == "graf_addition_expand":
        # Expand J_m(w) * exp(I*m*chi) around primary origin: sum_{n=-N}^{N} J_{m+n}(u) * J_n(v) * exp(I*n*phi)
        order_expr = parse_expression(str(task.get("order", "0")), names, allow_complex=allow_complex)
        u_expr = parse_expression(task.get("u"), names, allow_complex=allow_complex)
        v_expr = parse_expression(task.get("v"), names, allow_complex=allow_complex)
        phi_expr = parse_expression(task.get("angle"), names, allow_complex=allow_complex)
        max_n = task.get("max_harmonic", 3)
        if type(max_n) is not int or not 0 <= max_n <= 24:
            raise ValueError("max_harmonic must be an integer in [0, 24]")
        terms = [
            sp.besselj(order_expr + n, u_expr) * sp.besselj(n, v_expr) * sp.exp(sp.I * n * phi_expr if allow_complex else 0)
            if allow_complex
            else sp.besselj(order_expr + n, u_expr) * sp.besselj(n, v_expr) * sp.cos(n * phi_expr)
            for n in range(-max_n, max_n + 1)
        ]
        series_expr = sp.Add(*terms)
        return {
            "transform": transform,
            "expression": str(series_expr),
            "truncated_harmonic_window": [-max_n, max_n],
            "exact_identity": "sum_{n=-oo}^{oo} besselj(m + n, u) * besselj(n, v) * exp(I * n * angle)",
        }

    var_name = task.get("variable")
    if not isinstance(var_name, str) or var_name not in task.get("symbols", {}):
        raise ValueError("variable must be a declared symbol")
    var = names[var_name]
    expr = parse_expression(task.get("expression"), names, allow_complex=allow_complex)

    from .sci_ops import expr_to_latex

    if transform == "plane_wave_delta":
        reduced, args_list = reduce_plane_wave_delta(expr, var)
        return {
            "transform": transform,
            "expression": str(reduced),
            "result_latex": expr_to_latex(reduced),
            "conservation_arguments": args_list,
            "conservation_argument": args_list[0] if len(args_list) == 1 else None,
            "convention": "int_{-oo}^{oo} exp(I * K * x) dx = 2*pi * DiracDelta(K)",
        }

    target_name = task.get("target_variable")
    if not isinstance(target_name, str) or target_name not in task.get("symbols", {}) or target_name == var_name:
        raise ValueError("target_variable must be a distinct declared symbol")
    target = names[target_name]

    if transform == "fourier":
        # Physics angular-frequency convention: int_{-oo}^{oo} f(t) exp(-I * target * t) dt
        integrand = expr * sp.exp(-sp.I * target * var)
        out = sp.integrate(integrand, (var, -sp.oo, sp.oo))
        simp = sp.simplify(out)
        return {
            "transform": "fourier",
            "expression": str(simp),
            "result_latex": expr_to_latex(simp),
            "evaluated": not out.has(sp.Integral),
            "convention": "int_{-oo}^{oo} f(var) * exp(-I * target_variable * var) d(var)",
        }
    if transform == "inverse_fourier":
        integrand = expr * sp.exp(sp.I * target * var) / (2 * sp.pi)
        out = sp.integrate(integrand, (var, -sp.oo, sp.oo))
        simp = sp.simplify(out)
        return {
            "transform": "inverse_fourier",
            "expression": str(simp),
            "result_latex": expr_to_latex(simp),
            "evaluated": not out.has(sp.Integral),
            "convention": "(1/(2*pi)) * int_{-oo}^{oo} F(var) * exp(I * target_variable * var) d(var)",
        }
    if transform == "hankel":
        nu_expr = parse_expression(str(task.get("order", "0")), names, allow_complex=allow_complex)
        out = sp.integrate(expr * sp.besselj(nu_expr, target * var) * var, (var, 0, sp.oo))
        simp = sp.simplify(out)
        return {
            "transform": "hankel",
            "order": str(nu_expr),
            "expression": str(simp),
            "result_latex": expr_to_latex(simp),
            "evaluated": not out.has(sp.Integral),
            "convention": "int_{0}^{oo} f(var) * besselj(order, target_variable * var) * var d(var)",
        }
    if transform == "laplace":
        val, plane, cond = sp.laplace_transform(expr, var, target, noconds=False)
        simp = sp.simplify(val)
        return {
            "transform": "laplace",
            "expression": str(simp),
            "result_latex": expr_to_latex(simp),
            "convergence_plane": str(plane),
            "auxiliary_conditions": str(cond),
            "evaluated": not val.has(sp.LaplaceTransform),
        }
    # mellin
    val, strip, cond = sp.mellin_transform(expr, var, target)
    simp = sp.simplify(val)
    return {
        "transform": "mellin",
        "expression": str(simp),
        "result_latex": expr_to_latex(simp),
        "fundamental_strip": [str(strip[0]), str(strip[1])],
        "auxiliary_conditions": str(cond),
        "evaluated": not val.has(sp.MellinTransform),
    }


def _collapse_kronecker_sum(expr: sp.Expr, idx: sp.Symbol, low: sp.Expr, high: sp.Expr) -> sp.Expr | None:
    """Exact algebraic collapse for sums linear in KroneckerDelta(idx, target) over [-oo, oo] or proven bounds."""
    expanded = sp.expand(expr)
    total = sp.Integer(0)
    for term in sp.Add.make_args(expanded):
        deltas = [f for f in sp.Mul.make_args(term) if isinstance(f, sp.KroneckerDelta) and idx in f.free_symbols]
        if not deltas:
            return None
        chosen = None
        target = None
        for d in deltas:
            a, b = d.args
            if a == idx and idx not in b.free_symbols:
                chosen, target = d, b
                break
            if b == idx and idx not in a.free_symbols:
                chosen, target = d, a
                break
        if chosen is None or not _is_integer_expr(target):
            return None
        in_lower = (low == -sp.oo) or (sp.ask(sp.Q.ge(target - low, 0)) is True) or ((target - low).is_nonnegative is True)
        in_upper = (high == sp.oo) or (sp.ask(sp.Q.ge(high - target, 0)) is True) or ((high - target).is_nonnegative is True)
        if not (in_lower and in_upper):
            return None
        rest = sp.Mul(*(f for f in sp.Mul.make_args(term) if f != chosen))
        total += rest.subs(idx, target)
    return sp.simplify(total)


def execute_series_sum(task: dict, names: dict[str, sp.Expr], allow_complex: bool) -> dict:
    """Evaluate symbolic finite or infinite discrete harmonic/series sums."""
    from .expressions import parse_expression

    var_name = task.get("variable")
    if not isinstance(var_name, str) or var_name not in task.get("symbols", {}):
        raise ValueError("variable must be a declared symbol")
    idx = names[var_name]
    limits = task.get("limits")
    if not isinstance(limits, list) or len(limits) != 2:
        raise ValueError("limits must contain [lower, upper] expression strings")
    low = parse_expression(str(limits[0]), names, allow_complex=False, allow_infinity=True)
    high = parse_expression(str(limits[1]), names, allow_complex=False, allow_infinity=True)
    expr = parse_expression(task.get("expression"), names, allow_complex=allow_complex)

    collapsed = _collapse_kronecker_sum(expr, idx, low, high)
    if collapsed is not None:
        return {
            "expression": str(collapsed),
            "evaluated": True,
            "method": "kronecker_delta_collapse",
        }

    summed = sp.summation(expr, (idx, low, high))
    if summed.has(sp.oo, -sp.oo, sp.zoo, sp.nan):
        raise ValueError("series sum diverged or produced non-finite value")
    simplified = sp.simplify(summed)
    return {
        "expression": str(simplified),
        "evaluated": not simplified.has(sp.Sum),
        "method": "sympy_summation",
    }
