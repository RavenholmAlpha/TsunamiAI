"""Constrained mathematical expression construction; user text is never executed.

Supports both strict real-domain mode (default, backward-compatible) and explicit
complex-domain mode (`domain="complex"`), multi-argument special functions
(Bessel/Hankel/Airy, orthogonal polynomials, Laguerre-Gaussian modes, spherical
harmonics, gamma/hypergeometric/error/integral functions), and safe symbolic powers.
"""

from __future__ import annotations

import ast
import math
import re
from typing import Callable

import sympy as sp


DOMAINS = frozenset({"real", "complex"})

ASSUMPTIONS = frozenset(
    {
        "real",
        "complex",
        "positive",
        "negative",
        "nonnegative",
        "nonpositive",
        "integer",
        "even",
        "odd",
        "rational",
        "nonzero",
    }
)

IDENTIFIER = re.compile(r"^[A-Za-z][A-Za-z0-9_]{0,63}$")
RESERVED_CONSTANTS = frozenset({"pi", "E", "EulerGamma", "I", "oo"})
RESERVED_NAMES = {
    "pi": "the number pi",
    "E": "the number exp(1)",
    "EulerGamma": "Euler's constant",
    "I": "the imaginary unit",
    "oo": "infinity",
}
# How deep powers may stand in the base of each other: ((a**2 + b)**2 + c)**2 has three.
MAX_POWER_DEPTH = 4


def _lg_mode_radial(p, l, r, w):
    """Normalized 2D polar Laguerre-Gaussian radial mode R_{p,l}(r; w).

    Satisfies: int_0^(2*pi) dphi int_0^oo r dr |R_{p,l}(r; w) exp(i*l*phi)|^2 = 1.
    """
    abs_l = sp.Abs(l)
    norm = sp.sqrt(2 * sp.factorial(p) / (sp.pi * sp.factorial(p + abs_l))) / w
    rho_scaled = sp.sqrt(2) * r / w
    return norm * (rho_scaled ** abs_l) * sp.assoc_laguerre(p, abs_l, 2 * (r ** 2) / (w ** 2)) * sp.exp(-(r ** 2) / (w ** 2))


def _hyper1f1(a, b, z):
    return sp.hyper([a], [b], z)


def _hyper2f1(a, b, c, z):
    return sp.hyper([a, b], [c], z)


def _heaviside(x):
    return sp.Heaviside(x, sp.Rational(1, 2))


# Registry entry: name -> (constructor, allowed_arities, requires_complex_domain)
FUNCTION_SPECS: dict[str, tuple[Callable, tuple[int, ...], bool]] = {
    # Elementary functions
    "sin": (sp.sin, (1,), False),
    "cos": (sp.cos, (1,), False),
    "tan": (sp.tan, (1,), False),
    "cot": (sp.cot, (1,), False),
    "sec": (sp.sec, (1,), False),
    "csc": (sp.csc, (1,), False),
    "asin": (sp.asin, (1,), False),
    "acos": (sp.acos, (1,), False),
    "atan": (sp.atan, (1,), False),
    "atan2": (sp.atan2, (2,), False),
    "sinh": (sp.sinh, (1,), False),
    "cosh": (sp.cosh, (1,), False),
    "tanh": (sp.tanh, (1,), False),
    "asinh": (sp.asinh, (1,), False),
    "acosh": (sp.acosh, (1,), False),
    "atanh": (sp.atanh, (1,), False),
    "exp": (sp.exp, (1,), False),
    "log": (sp.log, (1,), False),
    "sqrt": (sp.sqrt, (1,), False),
    "Abs": (sp.Abs, (1,), False),
    "sign": (sp.sign, (1,), False),
    # Complex analysis projections
    "re": (sp.re, (1,), False),
    "im": (sp.im, (1,), False),
    "conjugate": (sp.conjugate, (1,), False),
    "arg": (sp.arg, (1,), False),
    # Cylindrical, spherical Bessel, Hankel, and Airy functions
    "besselj": (sp.besselj, (2,), False),
    "bessely": (sp.bessely, (2,), False),
    "besseli": (sp.besseli, (2,), False),
    "besselk": (sp.besselk, (2,), False),
    "hankel1": (sp.hankel1, (2,), True),
    "hankel2": (sp.hankel2, (2,), True),
    "jn": (sp.jn, (2,), False),
    "yn": (sp.yn, (2,), False),
    "airyai": (sp.airyai, (1,), False),
    "airybi": (sp.airybi, (1,), False),
    "airyaiprime": (sp.airyaiprime, (1,), False),
    "airybiprime": (sp.airybiprime, (1,), False),
    # Orthogonal polynomials, spherical harmonics, and radial wave modes
    "laguerre": (sp.laguerre, (2,), False),
    "assoc_laguerre": (sp.assoc_laguerre, (3,), False),
    "hermite": (sp.hermite, (2,), False),
    "legendre": (sp.legendre, (2,), False),
    "assoc_legendre": (sp.assoc_legendre, (3,), False),
    "chebyshevt": (sp.chebyshevt, (2,), False),
    "chebyshevu": (sp.chebyshevu, (2,), False),
    "gegenbauer": (sp.gegenbauer, (3,), False),
    "jacobi": (sp.jacobi, (4,), False),
    "Ynm": (sp.Ynm, (4,), True),
    "lg_mode_radial": (_lg_mode_radial, (4,), False),
    # Gamma, combinatorial, hypergeometric, error, and special integral functions
    "gamma": (sp.gamma, (1,), False),
    "loggamma": (sp.loggamma, (1,), False),
    "digamma": (sp.digamma, (1,), False),
    "polygamma": (sp.polygamma, (2,), False),
    "beta": (sp.beta, (2,), False),
    "factorial": (sp.factorial, (1,), False),
    "binomial": (sp.binomial, (2,), False),
    "erf": (sp.erf, (1,), False),
    "erfc": (sp.erfc, (1,), False),
    "erfi": (sp.erfi, (1,), False),
    "Ei": (sp.Ei, (1,), False),
    "Si": (sp.Si, (1,), False),
    "Ci": (sp.Ci, (1,), False),
    "fresnels": (sp.fresnels, (1,), False),
    "fresnelc": (sp.fresnelc, (1,), False),
    "hyper1f1": (_hyper1f1, (3,), False),
    "hyper2f1": (_hyper2f1, (4,), False),
    "KroneckerDelta": (sp.KroneckerDelta, (2,), False),
    "Heaviside": (_heaviside, (1,), False),
}

# Backward-compatible export of function name mapping
FUNCTIONS = {name: spec[0] for name, spec in FUNCTION_SPECS.items()}


def finite_number(value, label):
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise ValueError(f"{label} must be a finite number")
    try:
        number = float(value)
    except (OverflowError, ValueError):
        raise ValueError(f"{label} must be a finite number") from None
    if not math.isfinite(number) or abs(number) > 1e100:
        raise ValueError(f"{label} must be a finite number of supported magnitude")
    return number


def resolve_domain(task: dict) -> str:
    domain = task.get("domain", "real")
    if not isinstance(domain, str) or domain not in DOMAINS:
        raise ValueError(f"domain must be one of {sorted(DOMAINS)}")
    return domain


def _check_name(name) -> None:
    if not isinstance(name, str) or not IDENTIFIER.fullmatch(name):
        raise ValueError(f"{name!r} cannot be the name of a symbol; use letters, digits and _")
    if name in RESERVED_NAMES:
        raise ValueError(f"{name!r} is {RESERVED_NAMES[name]} here; give this symbol another name, for example {name}0")


def _power_depth(node: ast.AST) -> int:
    inner = max((_power_depth(child) for child in ast.iter_child_nodes(node)), default=0)
    return inner + (isinstance(node, ast.BinOp) and isinstance(node.op, ast.Pow))


def prepare_symbols(task, extra=(), *, allow_complex: bool = False):
    definitions = task.get("symbols", {})
    parameters = task.get("parameters", {})
    if not isinstance(definitions, dict) or not isinstance(parameters, dict) or len(definitions) + len(parameters) > 48:
        raise ValueError("symbols and parameters must be small mappings")
    for name in definitions:
        if name in parameters:
            raise ValueError(f"{name!r} is in symbols and has a value in parameters; leave out one of them")
    names = {}
    assumptions = {}
    for name, props in definitions.items():
        _check_name(name)
        if not isinstance(props, dict) or any(
            key not in ASSUMPTIONS or type(value) is not bool for key, value in props.items()
        ):
            raise ValueError(f'invalid assumptions for {name}; use for example {{"{name}": {{"real": true}}}} with {sorted(ASSUMPTIONS)}')
        if not allow_complex and props.get("complex") is True and props.get("real") is not True:
            raise ValueError(f"symbol {name} declares complex=true; set task domain='complex'")
        try:
            names[name] = sp.Symbol(name, **props)
        except (TypeError, ValueError) as exc:
            raise ValueError(f"inconsistent assumptions for {name}: {exc}") from None
        assumptions[name] = props
    for name, value in parameters.items():
        _check_name(name)
        if name in extra:
            raise ValueError(f"{name!r} cannot be a parameter of this operation")
        if allow_complex and isinstance(value, dict) and set(value.keys()) <= {"re", "im"} and value:
            re_val = finite_number(value.get("re", 0.0), f"{name}.re")
            im_val = finite_number(value.get("im", 0.0), f"{name}.im")
            names[name] = sp.Float(re_val) + sp.I * sp.Float(im_val)
        else:
            names[name] = sp.Float(finite_number(value, name))
    for name in extra:
        if name in names or name in FUNCTION_SPECS or name in RESERVED_CONSTANTS:
            raise ValueError(f"reserved symbol {name}")
        names[name] = sp.Symbol(name, real=True)
    return names, assumptions


def _record_function_domains(func_name: str, args: list[sp.Expr], allow_complex: bool, domain_conditions: list | None):
    if domain_conditions is None:
        return
    if func_name == "sqrt" and not allow_complex:
        domain_conditions.append(("nonnegative", args[0]))
    elif func_name == "log":
        domain_conditions.append(("nonzero" if allow_complex else "positive", args[0]))
    elif func_name in ("tan", "sec"):
        domain_conditions.append(("nonzero", sp.cos(args[0])))
    elif func_name in ("cot", "csc"):
        domain_conditions.append(("nonzero", sp.sin(args[0])))
    elif func_name in ("bessely", "besselk", "yn"):
        domain_conditions.append(("nonzero", args[1]))
    elif func_name == "lg_mode_radial":
        domain_conditions.append(("positive", args[3]))


def parse_expression(text, names, domain_conditions=None, *, allow_complex: bool = False, allow_infinity: bool = False):
    if not isinstance(text, str) or not text.strip() or len(text) > 8192:
        raise ValueError("expression must be a nonempty string of at most 8192 characters")
    stripped = text.strip()
    if allow_infinity:
        if stripped in ("oo", "+oo", "inf", "+inf"):
            return sp.oo
        if stripped in ("-oo", "-inf"):
            return -sp.oo

    try:
        tree = ast.parse(text, mode="eval")
    except SyntaxError as exc:
        raise ValueError(f"invalid expression syntax: {exc.msg}") from None
    nodes = list(ast.walk(tree))
    if len(nodes) > 1200 or sum(isinstance(n, ast.BinOp) for n in nodes) > 500:
        raise ValueError("expression is too complex")

    def depth(node):
        return 1 + max((depth(child) for child in ast.iter_child_nodes(node)), default=0)

    if depth(tree) > 48:
        raise ValueError("expression is too deeply nested")

    def check_value(value):
        bad_atoms = [sp.zoo, sp.nan]
        if not allow_infinity:
            bad_atoms.extend([sp.oo, -sp.oo])
        if not allow_complex:
            bad_atoms.append(sp.I)
        if value.has(*bad_atoms):
            raise ValueError("non-finite or non-real expression")
        if not allow_complex and value.is_real is False:
            raise ValueError("non-real expression is not supported in real domain; set domain='complex'")
        if value.is_number and value.is_Rational and (value.p.bit_length() > 2048 or value.q.bit_length() > 2048):
            raise ValueError("numeric expression is too large")
        if sp.count_ops(value) > 1200:
            raise ValueError("expression is too complex")
        return value

    def build(node):
        if isinstance(node, ast.Constant) and type(node.value) in (int, float):
            if isinstance(node.value, int) and node.value.bit_length() > 2048:
                raise ValueError("numeric literal is too large")
            value = finite_number(node.value, "numeric literal")
            return sp.Integer(node.value) if isinstance(node.value, int) else sp.Float(value)
        if isinstance(node, ast.Name):
            if node.id in names:
                return names[node.id]
            if node.id in ("pi", "E", "EulerGamma"):
                return {"pi": sp.pi, "E": sp.E, "EulerGamma": sp.EulerGamma}[node.id]
            if node.id == "I":
                if not allow_complex:
                    raise ValueError("imaginary unit I requires domain='complex'")
                return sp.I
            if node.id == "oo" and allow_infinity:
                return sp.oo
            raise ValueError(f"undefined symbol: {node.id}")
        if isinstance(node, ast.UnaryOp) and isinstance(node.op, (ast.UAdd, ast.USub)):
            item = build(node.operand)
            return item if isinstance(node.op, ast.UAdd) else -item
        if isinstance(node, ast.BinOp) and isinstance(node.op, (ast.Add, ast.Sub, ast.Mult, ast.Div, ast.Pow)):
            if isinstance(node.op, ast.Pow):
                # Block exponent towers (e.g. 2**64**64, x**(2**64), ((((x**9)**9)**9)**9)**9)
                if any(isinstance(sub, ast.Pow) for sub in ast.walk(node.right)):
                    raise ValueError("nested power in exponent is not supported")
                if _power_depth(node) > MAX_POWER_DEPTH:
                    raise ValueError(f"powers of powers may be nested {MAX_POWER_DEPTH} deep at most")

            left, right = build(node.left), build(node.right)

            if isinstance(node.op, ast.Pow):
                if right.is_number:
                    if not right.is_finite:
                        raise ValueError("exponent must be finite")
                    if not allow_complex and (right.has(sp.I) or right.is_real is False):
                        raise ValueError("complex exponent requires domain='complex'")
                    mag = abs(complex(right.evalf()))
                    if not math.isfinite(mag) or mag > 64:
                        raise ValueError("numeric exponent magnitude must be <= 64")
                    if left.is_Rational and right.is_Integer and max(left.p.bit_length(), left.q.bit_length()) * abs(int(right)) > 2048:
                        raise ValueError("numeric power is too large")
                    if domain_conditions is not None and not allow_complex:
                        if right.is_integer is not True:
                            domain_conditions.append(("positive" if right.is_negative else "nonnegative", left))
                        elif right.is_negative:
                            domain_conditions.append(("nonzero", left))
                    elif domain_conditions is not None and allow_complex and right.is_negative is True:
                        domain_conditions.append(("nonzero", left))
                    return check_value(sp.Pow(left, right))

                # Controlled symbolic exponent (e.g. r**l, (-1)**(2*n), z**(nu-1))
                if sp.count_ops(right) > 16:
                    raise ValueError("symbolic exponent is too complex")
                if not allow_complex:
                    is_int_exp = (right.is_integer is True) or (sp.ask(sp.Q.integer(right)) is True)
                    pos_base = (left.is_positive is True) or (sp.ask(sp.Q.positive(left)) is True)
                    nonneg_base_pos_exp = (
                        ((left.is_nonnegative is True) or (sp.ask(sp.Q.nonnegative(left)) is True))
                        and ((right.is_positive is True) or (sp.ask(sp.Q.positive(right)) is True))
                    )
                    if not (is_int_exp or pos_base or nonneg_base_pos_exp):
                        raise ValueError(
                            "real-domain symbolic exponent requires integer exponent or positive base; "
                            "or set domain='complex'"
                        )
                    if domain_conditions is not None and is_int_exp and not (
                        right.is_nonnegative is True or sp.ask(sp.Q.nonnegative(right)) is True
                    ):
                        domain_conditions.append(("nonzero", left))
                else:
                    if domain_conditions is not None and (right.is_negative is True):
                        domain_conditions.append(("nonzero", left))
                return check_value(sp.Pow(left, right))

            if isinstance(node.op, ast.Div) and right.is_zero:
                raise ValueError("division by zero")
            if isinstance(node.op, ast.Div) and domain_conditions is not None:
                domain_conditions.append(("nonzero", right))
            return check_value(
                left + right
                if isinstance(node.op, ast.Add)
                else left - right
                if isinstance(node.op, ast.Sub)
                else left * right
                if isinstance(node.op, ast.Mult)
                else left / right
            )
        if (
            isinstance(node, ast.Call)
            and isinstance(node.func, ast.Name)
            and node.func.id in FUNCTION_SPECS
            and not node.keywords
        ):
            fn_name = node.func.id
            if fn_name in names:
                raise ValueError(f"{fn_name!r} is declared as a symbol and used as a function; give the symbol another name")
            constructor, arities, needs_complex = FUNCTION_SPECS[fn_name]
            if len(node.args) not in arities:
                raise ValueError(f"function {fn_name} expects {arities} argument(s), got {len(node.args)}")
            if needs_complex and not allow_complex:
                raise ValueError(f"function {fn_name} requires domain='complex'")
            built_args = [build(arg) for arg in node.args]
            _record_function_domains(fn_name, built_args, allow_complex, domain_conditions)
            value = constructor(*built_args)
            return check_value(value)
        raise ValueError("unsupported expression construct")

    value = build(tree.body)
    return check_value(value)
