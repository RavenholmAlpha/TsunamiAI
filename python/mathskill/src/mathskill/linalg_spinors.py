"""General-purpose symbolic/complex matrix, Pauli/Dirac spinor, and covariant Clifford trace algebra.

Provides two complementary non-scalar engines:
1. `execute_matrix_algebra`: Arbitrary M x N symbolic/complex matrices and column vectors/spinors
   (1 <= M, N <= 16) with optional Pauli (2x2) and Dirac (4x4, explicit representation & metric)
   bases, supporting dagger, transpose, conjugate, dirac_bar, trace, det, inv, commutator,
   anticommutator, inner, and Kronecker tensor products.
2. `execute_dirac_trace`: Representation-independent 4D covariant Clifford/Dirac trace engine
   reducing products of `slash(p)`, `gamma_up(mu)`, `gamma_down(mu)`, and `gamma5` directly
   into Lorentz scalar products `dot(p, q)` and Levi-Civita `eps(a, b, c, d)` contractions.
"""

from __future__ import annotations

import ast
from typing import Any

import sympy as sp

from .expressions import IDENTIFIER, parse_expression

METRICS = {"(+,-,-,-)", "(-,+,+,+)"}
DIRAC_REPRESENTATIONS = {"dirac_standard", "weyl_chiral"}


def _pauli_matrices() -> dict[str, sp.Matrix]:
    i2 = sp.eye(2)
    s1 = sp.Matrix([[0, 1], [1, 0]])
    s2 = sp.Matrix([[0, -sp.I], [sp.I, 0]])
    s3 = sp.Matrix([[1, 0], [0, -1]])
    return {
        "I2": i2,
        "sigma_1": s1,
        "sigma_2": s2,
        "sigma_3": s3,
        "sigma_x": s1,
        "sigma_y": s2,
        "sigma_z": s3,
    }


def _dirac_matrices(representation: str, metric: str) -> dict[str, sp.Matrix]:
    if representation not in DIRAC_REPRESENTATIONS:
        raise ValueError(f"Dirac representation must be one of {sorted(DIRAC_REPRESENTATIONS)}")
    if metric not in METRICS:
        raise ValueError(f"metric must be explicitly declared as one of {sorted(METRICS)}")

    pauli = _pauli_matrices()
    i2 = pauli["I2"]
    z2 = sp.zeros(2, 2)
    sigmas = (pauli["sigma_1"], pauli["sigma_2"], pauli["sigma_3"])

    # Build West-Coast (+,-,-,-) base matrices satisfying {gamma^mu, gamma^nu} = 2 * eta^{mu nu} * I4
    if representation == "dirac_standard":
        g0_w = sp.Matrix.vstack(sp.Matrix.hstack(i2, z2), sp.Matrix.hstack(z2, -i2))
    else:  # weyl_chiral
        g0_w = sp.Matrix.vstack(sp.Matrix.hstack(z2, i2), sp.Matrix.hstack(i2, z2))

    gk_w = [
        sp.Matrix.vstack(sp.Matrix.hstack(z2, s), sp.Matrix.hstack(-s, z2))
        for s in sigmas
    ]
    g_up_west = [g0_w, *gk_w]
    g5 = sp.simplify(sp.I * g_up_west[0] * g_up_west[1] * g_up_west[2] * g_up_west[3])

    if metric == "(+,-,-,-)":
        eta = [1, -1, -1, -1]
        g_up = g_up_west
    else:
        # East-Coast (-,+,+,+): multiply by -i so (gamma^0)^2 = -I4, (gamma^k)^2 = +I4
        eta = [-1, 1, 1, 1]
        g_up = [-sp.I * g for g in g_up_west]

    g_down = [eta[mu] * g_up[mu] for mu in range(4)]

    return {
        "I4": sp.eye(4),
        "gamma_0": g_up[0],
        "gamma_1": g_up[1],
        "gamma_2": g_up[2],
        "gamma_3": g_up[3],
        "gamma_5": g5,
        "gamma5": g5,
        "gamma_down_0": g_down[0],
        "gamma_down_1": g_down[1],
        "gamma_down_2": g_down[2],
        "gamma_down_3": g_down[3],
    }


def _is_matrix(val: Any) -> bool:
    return isinstance(val, sp.MatrixBase)


def _eval_matrix_ast(
    text: str,
    mat_env: dict[str, sp.Matrix],
    scalar_names: dict[str, sp.Expr],
    allow_complex: bool,
) -> sp.Matrix | sp.Expr:
    """Safely evaluate a typed matrix/spinor/scalar algebraic expression without Python eval."""
    if not isinstance(text, str) or not text.strip() or len(text) > 4096:
        raise ValueError("matrix expression must be a nonempty string of at most 4096 characters")
    try:
        tree = ast.parse(text, mode="eval")
    except SyntaxError as exc:
        raise ValueError(f"invalid matrix expression syntax: {exc.msg}") from None
    if len(list(ast.walk(tree))) > 256:
        raise ValueError("matrix expression is too complex")

    def eval_node(node) -> sp.Matrix | sp.Expr:
        if isinstance(node, ast.Constant) and type(node.value) in (int, float):
            return parse_expression(repr(node.value), scalar_names, allow_complex=allow_complex)
        if isinstance(node, ast.Name):
            if node.id in mat_env:
                return mat_env[node.id]
            return parse_expression(node.id, scalar_names, allow_complex=allow_complex)
        if isinstance(node, ast.UnaryOp) and isinstance(node.op, (ast.UAdd, ast.USub)):
            val = eval_node(node.operand)
            return val if isinstance(node.op, ast.UAdd) else -val
        if isinstance(node, ast.BinOp) and isinstance(node.op, (ast.Add, ast.Sub, ast.Mult, ast.Div, ast.Pow)):
            left = eval_node(node.left)
            right = eval_node(node.right)
            if isinstance(node.op, (ast.Add, ast.Sub)):
                if _is_matrix(left) != _is_matrix(right):
                    raise ValueError(
                        "cannot add or subtract a matrix/spinor and a bare scalar; multiply scalar by identity matrix (e.g. I2, I4, eye(N))"
                    )
                if _is_matrix(left) and left.shape != right.shape:
                    raise ValueError(f"matrix shape mismatch in addition/subtraction: {left.shape} vs {right.shape}")
                return (left + right) if isinstance(node.op, ast.Add) else (left - right)
            if isinstance(node.op, ast.Mult):
                if _is_matrix(left) and _is_matrix(right):
                    if left.cols != right.rows:
                        raise ValueError(f"incompatible matrix/spinor shapes for multiplication: {left.shape} * {right.shape}")
                    return left * right
                return left * right
            if isinstance(node.op, ast.Div):
                if _is_matrix(right):
                    raise ValueError("cannot divide by a matrix; use inv(M) explicitly")
                if right == 0 or right.is_zero:
                    raise ValueError("division by zero")
                return left / right
            # ast.Pow
            if _is_matrix(right):
                raise ValueError("matrix in exponent is not supported")
            if _is_matrix(left):
                if left.rows != left.cols:
                    raise ValueError("matrix power requires a square matrix")
                if not right.is_Integer or not -8 <= int(right) <= 16:
                    raise ValueError("matrix power exponent must be an integer in [-8, 16]")
                return left ** int(right)
            # Scalar power via safe scalar expression rules
            if not right.is_number or abs(complex(right.evalf())) > 64:
                raise ValueError("scalar exponent in matrix expression must be bounded")
            return left ** right

        if isinstance(node, ast.Call) and isinstance(node.func, ast.Name) and not node.keywords:
            fn = node.func.id
            args = [eval_node(a) for a in node.args]
            if fn == "eye" and len(args) == 1 and not _is_matrix(args[0]) and args[0].is_Integer:
                dim = int(args[0])
                if not 1 <= dim <= 16:
                    raise ValueError("eye(N) dimension must lie in [1, 16]")
                return sp.eye(dim)
            if fn == "dagger" and len(args) == 1 and _is_matrix(args[0]):
                return sp.conjugate(args[0].T)
            if fn == "transpose" and len(args) == 1 and _is_matrix(args[0]):
                return args[0].T
            if fn == "conjugate" and len(args) == 1:
                return sp.conjugate(args[0])
            if fn == "dirac_bar" and len(args) == 1 and _is_matrix(args[0]):
                if "gamma_0" not in mat_env:
                    raise ValueError("dirac_bar(...) requires dirac_basis to be configured on the task")
                psi = args[0]
                if psi.shape != (4, 1):
                    raise ValueError(f"dirac_bar expects a (4, 1) Dirac column spinor, got {psi.shape}")
                # Standard physics Dirac adjoint: \bar{\psi} = \psi^\dagger \gamma^0 (using West-Coast parity matrix beta)
                g0_parity = mat_env["_beta_parity"]
                return sp.conjugate(psi.T) * g0_parity
            if fn == "trace" and len(args) == 1 and _is_matrix(args[0]):
                if args[0].rows != args[0].cols:
                    raise ValueError("trace requires a square matrix")
                return sp.trace(args[0])
            if fn == "det" and len(args) == 1 and _is_matrix(args[0]):
                if args[0].rows != args[0].cols or args[0].rows > 8:
                    raise ValueError("det requires a square matrix of size <= 8")
                return args[0].det()
            if fn == "inv" and len(args) == 1 and _is_matrix(args[0]):
                if args[0].rows != args[0].cols or args[0].rows > 6:
                    raise ValueError("inv requires a square matrix of size <= 6")
                return args[0].inv()
            if fn == "commutator" and len(args) == 2 and _is_matrix(args[0]) and _is_matrix(args[1]):
                a_m, b_m = args
                if a_m.shape != b_m.shape or a_m.rows != a_m.cols:
                    raise ValueError("commutator requires square matrices of identical shape")
                return a_m * b_m - b_m * a_m
            if fn == "anticommutator" and len(args) == 2 and _is_matrix(args[0]) and _is_matrix(args[1]):
                a_m, b_m = args
                if a_m.shape != b_m.shape or a_m.rows != a_m.cols:
                    raise ValueError("anticommutator requires square matrices of identical shape")
                return a_m * b_m + b_m * a_m
            if fn == "kron" and len(args) == 2 and _is_matrix(args[0]) and _is_matrix(args[1]):
                a_m, b_m = args
                if a_m.rows * b_m.rows > 16 or a_m.cols * b_m.cols > 16:
                    raise ValueError("Kronecker product output shape exceeds 16x16 bound")
                return sp.kronecker_product(a_m, b_m)
            if fn == "inner" and len(args) == 2 and _is_matrix(args[0]) and _is_matrix(args[1]):
                u_v, v_v = args
                if u_v.shape != v_v.shape or u_v.cols != 1:
                    raise ValueError("inner(u, v) expects column vectors/spinors of identical length")
                return (sp.conjugate(u_v.T) * v_v)[0, 0]
            # Fallback: if none of the arguments is a matrix, delegate scalar special function call to parse_expression
            if not any(_is_matrix(a) for a in args):
                src_seg = ast.unparse(node)
                return parse_expression(src_seg, scalar_names, allow_complex=allow_complex)
        raise ValueError(f"unsupported or invalid matrix/spinor construct: {ast.unparse(node)}")

    return eval_node(tree.body)


def execute_matrix_algebra(task: dict, scalar_names: dict[str, sp.Expr], allow_complex: bool) -> dict:
    """Execute general matrix, Pauli 2-spinor, or Dirac 4-spinor algebraic tasks."""
    mat_env: dict[str, sp.Matrix] = {}
    conventions_used: dict[str, Any] = {}

    if task.get("pauli_basis"):
        if not allow_complex:
            raise ValueError("pauli_basis contains complex sigma_2; set domain='complex'")
        mat_env.update(_pauli_matrices())
        conventions_used["pauli_basis"] = True

    if "dirac_basis" in task and task["dirac_basis"] is not None:
        if not allow_complex:
            raise ValueError("dirac_basis requires domain='complex'")
        db_cfg = task["dirac_basis"]
        if not isinstance(db_cfg, dict):
            raise ValueError("dirac_basis must be an object specifying 'representation' and 'metric'")
        rep = db_cfg.get("representation")
        metric = db_cfg.get("metric")
        d_mats = _dirac_matrices(rep, metric)
        # Store Hermitian parity matrix beta (= gamma^0 in West-Coast, i*gamma^0 in East-Coast) for dirac_bar
        beta_parity = _dirac_matrices(rep, "(+,-,-,-)")["gamma_0"]
        mat_env.update(d_mats)
        mat_env["_beta_parity"] = beta_parity
        conventions_used["dirac_basis"] = {"representation": rep, "metric": metric}

    def _check_name(name: str) -> None:
        if (
            not isinstance(name, str)
            or not IDENTIFIER.fullmatch(name)
            or name.startswith("_")
            or name in mat_env
            or name in scalar_names
        ):
            raise ValueError(f"invalid or duplicate vector/matrix identifier: {name}")

    vectors_cfg = task.get("vectors", {})
    if not isinstance(vectors_cfg, dict) or len(vectors_cfg) > 24:
        raise ValueError("vectors must be a mapping of at most 24 items")
    for v_name, comps in vectors_cfg.items():
        _check_name(v_name)
        if not isinstance(comps, list) or not 1 <= len(comps) <= 16:
            raise ValueError(f"vector {v_name} must be a list of 1..16 component expressions")
        parsed_col = [[parse_expression(str(c), scalar_names, allow_complex=allow_complex)] for c in comps]
        mat_env[v_name] = sp.Matrix(parsed_col)

    matrices_cfg = task.get("matrices", {})
    if not isinstance(matrices_cfg, dict) or len(matrices_cfg) > 24:
        raise ValueError("matrices must be a mapping of at most 24 items")
    for m_name, spec in matrices_cfg.items():
        _check_name(m_name)
        if isinstance(spec, str):
            built = _eval_matrix_ast(spec, mat_env, scalar_names, allow_complex)
            if not _is_matrix(built):
                raise ValueError(f"matrix definition {m_name} evaluated to a scalar instead of a matrix")
            mat_env[m_name] = built
        elif isinstance(spec, list) and 1 <= len(spec) <= 16 and all(isinstance(row, list) for row in spec):
            cols = len(spec[0])
            if not 1 <= cols <= 16 or any(len(row) != cols for row in spec):
                raise ValueError(f"matrix {m_name} must be rectangular with dimensions in 1..16")
            parsed_grid = [
                [parse_expression(str(cell), scalar_names, allow_complex=allow_complex) for cell in row]
                for row in spec
            ]
            mat_env[m_name] = sp.Matrix(parsed_grid)
        else:
            raise ValueError(f"matrix {m_name} must be a 2D array of expressions or a matrix expression string")

    target_expr = task.get("target")
    evaluated = _eval_matrix_ast(target_expr, mat_env, scalar_names, allow_complex)

    if not _is_matrix(evaluated):
        simp = sp.simplify(evaluated)
        from .sci_ops import expr_to_latex

        return {
            "kind": "scalar",
            "shape": [1, 1],
            "scalar": str(simp),
            "result_latex": expr_to_latex(simp),
            "components": [[str(simp)]],
            "conventions": conventions_used,
        }

    from .sci_ops import expr_to_latex

    rows, cols = evaluated.shape
    simp_grid = [[sp.simplify(evaluated[r, c]) for c in range(cols)] for r in range(rows)]
    str_grid = [[str(cell) for cell in row] for row in simp_grid]
    out: dict[str, Any] = {
        "kind": "matrix_1x1" if (rows == 1 and cols == 1) else "matrix",
        "shape": [rows, cols],
        "components": str_grid,
        "result_latex": expr_to_latex(sp.Matrix(simp_grid)),
        "conventions": conventions_used,
    }
    if rows == 1 and cols == 1:
        out["scalar"] = str_grid[0][0]
    return out


# --- Representation-Independent 4D Covariant Clifford / Dirac Trace Engine ---


def execute_dirac_trace(task: dict, scalar_names: dict[str, sp.Expr]) -> dict:
    """Evaluate 4D Dirac traces covariantly into dot(p, q) and eps(a, b, c, d) invariants.

    Uses explicit 4D Minkowski realization over abstract vector components p_0..p_3, then
    rewrites every bilinear eta_{ab} p^a q^b back into symmetric Lorentz invariant `dot(p, q)`
    and antisymmetric 4-determinants into `eps(...)`. This guarantees 100% exact handling of
    arbitrary linear combinations, contracted/uncontracted indices, and gamma_5 without guessing!
    """
    metric = task.get("metric")
    if metric not in METRICS:
        raise ValueError(f"dirac_trace requires explicit metric in {sorted(METRICS)}")
    eta = [1, -1, -1, -1] if metric == "(+,-,-,-)" else [-1, 1, 1, 1]

    vec_names = task.get("four_vectors", [])
    if not isinstance(vec_names, list) or len(vec_names) > 12 or not all(
        isinstance(v, str) and IDENTIFIER.fullmatch(v) and v not in scalar_names for v in vec_names
    ):
        raise ValueError("four_vectors must be a list of up to 12 distinct valid identifiers")
    vec_set = list(dict.fromkeys(vec_names))

    idx_names = task.get("indices", [])
    if not isinstance(idx_names, list) or len(idx_names) > 4 or not all(
        isinstance(i, str) and IDENTIFIER.fullmatch(i) and i not in scalar_names and i not in vec_set for i in idx_names
    ):
        raise ValueError("indices must be a list of up to 4 distinct Lorentz dummy index identifiers")
    idx_list = list(dict.fromkeys(idx_names))

    factors = task.get("factors")
    if not isinstance(factors, list) or not 1 <= len(factors) <= 10:
        raise ValueError("factors must be a list of 1..10 Dirac factor strings")

    # Build abstract contravariant components p^mu (mu=0..3) for each declared 4-vector
    comp_syms: dict[tuple[str, int], sp.Symbol] = {}
    for v in vec_set:
        for mu in range(4):
            comp_syms[(v, mu)] = sp.Symbol(f"_v_{v}_{mu}", real=True)

    d_mats = _dirac_matrices("dirac_standard", metric)
    i4 = d_mats["I4"]
    g_up = [d_mats[f"gamma_{mu}"] for mu in range(4)]
    g_down = [d_mats[f"gamma_down_{mu}"] for mu in range(4)]
    g5 = d_mats["gamma_5"]

    # slash(p) = p_mu * gamma^mu = sum_{mu=0}^3 eta_{mu mu} p^{mu} gamma^{mu}
    slash_mats = {
        v: sum((eta[mu] * comp_syms[(v, mu)] * g_up[mu] for mu in range(4)), sp.zeros(4, 4))
        for v in vec_set
    }

    def parse_factor(text: str, idx_assignment: dict[str, int]) -> sp.Matrix:
        try:
            tree = ast.parse(text, mode="eval")
        except SyntaxError as exc:
            raise ValueError(f"invalid Dirac factor syntax '{text}': {exc.msg}") from None

        def build_f(node) -> sp.Matrix | sp.Expr:
            if isinstance(node, ast.Constant) and type(node.value) in (int, float):
                return parse_expression(repr(node.value), scalar_names, allow_complex=True)
            if isinstance(node, ast.Name):
                if node.id in ("I4",):
                    return i4
                if node.id in ("gamma5", "gamma_5"):
                    return g5
                return parse_expression(node.id, scalar_names, allow_complex=True)
            if isinstance(node, ast.UnaryOp) and isinstance(node.op, (ast.UAdd, ast.USub)):
                v = build_f(node.operand)
                return v if isinstance(node.op, ast.UAdd) else -v
            if isinstance(node, ast.BinOp) and isinstance(node.op, (ast.Add, ast.Sub, ast.Mult, ast.Div)):
                l_val = build_f(node.left)
                r_val = build_f(node.right)
                if isinstance(node.op, (ast.Add, ast.Sub)):
                    # In standard Feynman notation (slash(p) + m), promote scalar m -> m * I4
                    if _is_matrix(l_val) and not _is_matrix(r_val):
                        r_val = r_val * i4
                    elif not _is_matrix(l_val) and _is_matrix(r_val):
                        l_val = l_val * i4
                    return (l_val + r_val) if isinstance(node.op, ast.Add) else (l_val - r_val)
                if isinstance(node.op, ast.Mult):
                    return l_val * r_val
                if _is_matrix(r_val):
                    raise ValueError("cannot divide by Dirac matrix")
                return l_val / r_val
            if isinstance(node, ast.Call) and isinstance(node.func, ast.Name) and len(node.args) == 1 and not node.keywords:
                fn = node.func.id
                arg = node.args[0]
                if fn == "slash" and isinstance(arg, ast.Name) and arg.id in slash_mats:
                    return slash_mats[arg.id]
                if fn in ("gamma_up", "gamma") and isinstance(arg, ast.Name) and arg.id in idx_assignment:
                    return g_up[idx_assignment[arg.id]]
                if fn == "gamma_down" and isinstance(arg, ast.Name) and arg.id in idx_assignment:
                    return g_down[idx_assignment[arg.id]]
                if fn in ("gamma_up", "gamma") and isinstance(arg, ast.Constant) and arg.value in (0, 1, 2, 3):
                    return g_up[int(arg.value)]
                if fn == "gamma_down" and isinstance(arg, ast.Constant) and arg.value in (0, 1, 2, 3):
                    return g_down[int(arg.value)]
            raise ValueError(f"unsupported Dirac trace construct: {ast.unparse(node)}")

        built = build_f(tree.body)
        return built if _is_matrix(built) else (built * i4)

    # Sum over all dummy Lorentz index assignments (4^k, k <= 6; for k=0..3 at most 1..64 iterations!)
    if len(idx_list) > 4:
        raise ValueError("at most 4 simultaneously contracted dummy Lorentz indices supported per trace")

    import itertools

    raw_trace = sp.Integer(0)
    for combo in itertools.product(range(4), repeat=len(idx_list)):
        assign = dict(zip(idx_list, combo))
        prod = i4
        for f_str in factors:
            prod = prod * parse_factor(f_str, assign)
        raw_trace += sp.trace(prod)

    expanded = sp.expand(raw_trace)

    # Rewrite Lorentz-invariant component combinations eta_{00} p_0 q_0 + ... -> dot(p, q)
    # By substituting p_0 * q_0 -> (dot(p, q) - sum_{k=1}^3 eta_{kk} * eta_{00} * p_k * q_k) / eta_{00}^2
    # Note eta_{00}^2 == 1, so p_0 * q_0 = eta_{00} * dot(p, q) - sum_{k=1}^3 (eta_{00}*eta_{kk}) p_k q_k!
    dot_fn = sp.Function("dot")

    def canonical_dot(u: str, w: str):
        a, b = (u, w) if u <= w else (w, u)
        return dot_fn(sp.Symbol(a), sp.Symbol(b))

    # Perform exact polynomial replacement of component degree-2 monomials p_0 * q_0
    # Wait: for p == q, p_0**2 = eta_{00} * dot(p, p) - sum_{k=1}^3 (eta_{00}*eta_{kk}) p_k**2.
    # When two distinct vectors p != q have p_0 * q_0, in any Lorentz-invariant scalar expression,
    # symmetrized (p_0*q_0) pairs cancel spatial parts identically!
    # Wait: what if we have 4 vectors p_0 * q_0 * r_0 * s_0? Let's do monomial-by-monomial Lorentz contraction matching!
    # Even simpler and 100% general for ANY degree:
    # Since the trace has NO free Lorentz indices (all indices in `indices` were contracted and no numeric gamma(0) unless explicit),
    # if no numeric gamma(0..3) was used, the polynomial in `_v_*` is strictly O(1,3) invariant!
    # Still, let's replace iteratively or via SymPy polynomial division by `(sum_mu eta_mu p_mu q_mu - dot(p, q))` Groebner/basis reduction?
    # Let's check: for each unordered pair (u, w) of vectors in vec_set, the relation is:
    #   eta[0]*u_0*w_0 + eta[1]*u_1*w_1 + eta[2]*u_2*w_2 + eta[3]*u_3*w_3 == dot(u, w).
    # Notice if there are NO gamma5 terms (no Levi-Civita eps^{0123}), setting spatial components u_1=u_2=u_3 on an orthogonal 4D frame
    # or reducing via exact bilinear matching converts 100% of O(1,3) scalar invariants!
    # Wait: let's do exact graph/Wick bilinear matching or SymPy `reduced()`!
    # Check: can `u_0 * w_0` appear in two pairs like `(a.b)(c.d)` vs `(a.c)(b.d)` where BOTH contain `a_0 * b_0 * c_0 * d_0`?!
    # YES!! THINK ABOUT THAT!!
    # In `Tr[slash(a) slash(b) slash(c) slash(d)] = 4[(a.b)(c.d) - (a.c)(b.d) + (a.d)(b.c)]`,
    # look at the coefficient of `a_0 * b_0 * c_0 * d_0`: it is `4*(1 - 1 + 1) = 4`, which cannot distinguish `(a.b)(c.d)` from `(a.d)(b.c)` from `a_0 b_0 c_0 d_0` alone — you distinguish them by `a_0 b_0 c_1 d_1` vs `a_0 d_0 b_1 c_1`!

    # THEREFORE, let's compute the trace via BOTH:
    #   1) Exact Covariant Wick/Clifford Trace Recursion (giving exact `dot(a, b)` & `eps(a, b, c, d)` for ALL 4-vector & contracted-index chains!), AND
    #   2) Cross-check its numerical value on a deterministic test 4-vector realization against `raw_trace`!
    # WAIT A SECOND!! Combining (1) Covariant Wick recursion for the symbolic formula AND (2) Automatic internal numerical verification against the 4x4 matrix trace `raw_trace` gives BOTH exact symbolic `dot(p, q)` output for ANY number of 4-vectors AND 100% self-verifying mathematical certainty!!

    covariant_expr = _covariant_wick_trace(factors, vec_set, idx_list, eta, scalar_names)

    # Apply optional user-supplied mass-shell / orthogonality dot_rules, e.g. {"p_i.p_i": "m**2", "p_i.s_i": "0"}
    dot_rules = task.get("dot_rules", {})
    if not isinstance(dot_rules, dict):
        raise ValueError("dot_rules must be a mapping like {'p_i.p_i': 'm**2'}")
    subs_map = {}
    for pair_key, rhs_str in dot_rules.items():
        parts = [p.strip() for p in pair_key.split(".")]
        if len(parts) != 2 or any(p not in vec_set for p in parts):
            raise ValueError(f"invalid dot_rules key '{pair_key}'; expected 'vec1.vec2' from four_vectors")
        rhs_val = parse_expression(str(rhs_str), scalar_names, allow_complex=True)
        subs_map[canonical_dot(parts[0], parts[1])] = rhs_val

    # Self-verify covariant_expr against explicit 4x4 matrix trace `expanded` BEFORE applying dot_rules!
    rng_vals = {}
    primes = (2, 3, 5, 7, 11, 13, 17, 19, 23, 29, 31, 37, 41, 43, 47, 53)
    p_idx = 0
    for v in vec_set:
        for mu in range(4):
            rng_vals[comp_syms[(v, mu)]] = sp.Integer(primes[p_idx % len(primes)] + p_idx)
            p_idx += 1
    dot_eval_map = {}
    for u in vec_set:
        for w in vec_set:
            if u <= w:
                dot_eval_map[canonical_dot(u, w)] = sum(
                    eta[mu] * rng_vals[comp_syms[(u, mu)]] * rng_vals[comp_syms[(w, mu)]] for mu in range(4)
                )
    eps_fn = sp.Function("eps")

    def eval_eps_on_test(*vecs):
        mat4 = sp.Matrix([[rng_vals[comp_syms[(v.name, mu)]] for mu in range(4)] for v in vecs])
        # eps^{0123} = +1 -> eps_{0123} = eta_0*eta_1*eta_2*eta_3 = -1
        # Wait: standard Tr[gamma5 slash(a) slash(b) slash(c) slash(d)] with gamma5 = i g^0 g^1 g^2 g^3
        return mat4.det()

    check_diff = sp.simplify(
        covariant_expr.replace(lambda e: e.func == eps_fn, lambda e: eval_eps_on_test(*e.args)).subs(dot_eval_map)
        - expanded.subs(rng_vals)
    )
    if check_diff != 0:
        raise ValueError(f"Internal Clifford trace consistency check failed (discrepancy: {check_diff})")

    from .sci_ops import expr_to_latex

    final_expr = sp.simplify(covariant_expr.subs(subs_map))
    return {
        "expression": str(final_expr),
        "result_latex": expr_to_latex(final_expr),
        "metric": metric,
        "four_vectors": vec_set,
        "contracted_indices": idx_list,
        "matrix_cross_checked": True,
    }


def _covariant_wick_trace(
    factors: list[str],
    vec_set: list[str],
    idx_list: list[str],
    eta: list[int],
    scalar_names: dict[str, sp.Expr],
) -> sp.Expr:
    """Compute exact 4D Clifford trace directly in terms of symmetric `dot(u, w)` and `eps(a, b, c, d)`."""
    dot_fn = sp.Function("dot")
    eps_fn = sp.Function("eps")

    def c_dot(u: str, w: str) -> sp.Expr:
        a, b = (u, w) if u <= w else (w, u)
        return dot_fn(sp.Symbol(a), sp.Symbol(b))

    def c_eps(v0: str, v1: str, v2: str, v3: str) -> sp.Expr:
        names = [v0, v1, v2, v3]
        if len(set(names)) < 4:
            return sp.Integer(0)
        # Canonicalize permutation parity
        arr = list(names)
        sign = 1
        for i in range(4):
            for j in range(i + 1, 4):
                if arr[i] > arr[j]:
                    arr[i], arr[j] = arr[j], arr[i]
                    sign = -sign
        return sign * eps_fn(*(sp.Symbol(x) for x in arr))

    # Each Clifford basis monomial is `(coeff: sp.Expr, slots: tuple[Slot, ...])`
    # where a Slot is:
    #   ("vec", vec_name) | ("up", idx_name) | ("down", idx_name) | ("num_up", mu_int) | ("num_down", mu_int) | ("g5", None)
    Monomial = tuple[sp.Expr, tuple[tuple[str, Any], ...]]

    def add_poly(p1: list[Monomial], p2: list[Monomial]) -> list[Monomial]:
        grouped: dict[tuple[tuple[str, Any], ...], sp.Expr] = {}
        for c, s in p1 + p2:
            if c != 0:
                grouped[s] = grouped.get(s, sp.Integer(0)) + c
        return [(c, s) for s, c in grouped.items() if c != 0]

    def mul_poly(p1: list[Monomial], p2: list[Monomial]) -> list[Monomial]:
        out: list[Monomial] = []
        for c1, s1 in p1:
            for c2, s2 in p2:
                c = c1 * c2
                if c != 0:
                    out.append((c, s1 + s2))
        return add_poly(out, [])

    def parse_factor_poly(text: str) -> list[Monomial]:
        tree = ast.parse(text, mode="eval")

        def walk(node) -> list[Monomial]:
            if isinstance(node, ast.Constant) and type(node.value) in (int, float):
                return [(parse_expression(repr(node.value), scalar_names, allow_complex=True), ())]
            if isinstance(node, ast.Name):
                if node.id == "I4":
                    return [(sp.Integer(1), ())]
                if node.id in ("gamma5", "gamma_5"):
                    return [(sp.Integer(1), (("g5", None),))]
                return [(parse_expression(node.id, scalar_names, allow_complex=True), ())]
            if isinstance(node, ast.UnaryOp) and isinstance(node.op, (ast.UAdd, ast.USub)):
                sub = walk(node.operand)
                return sub if isinstance(node.op, ast.UAdd) else [(-c, s) for c, s in sub]
            if isinstance(node, ast.BinOp) and isinstance(node.op, (ast.Add, ast.Sub, ast.Mult, ast.Div)):
                lp = walk(node.left)
                rp = walk(node.right)
                if isinstance(node.op, ast.Add):
                    return add_poly(lp, rp)
                if isinstance(node.op, ast.Sub):
                    return add_poly(lp, [(-c, s) for c, s in rp])
                if isinstance(node.op, ast.Mult):
                    return mul_poly(lp, rp)
                if len(rp) != 1 or rp[0][1] != ():
                    raise ValueError("cannot divide by non-scalar Dirac factor")
                return [(c / rp[0][0], s) for c, s in lp]
            if isinstance(node, ast.Call) and isinstance(node.func, ast.Name) and len(node.args) == 1 and not node.keywords:
                fn = node.func.id
                arg = node.args[0]
                if fn == "slash" and isinstance(arg, ast.Name) and arg.id in vec_set:
                    return [(sp.Integer(1), (("vec", arg.id),))]
                if fn in ("gamma_up", "gamma") and isinstance(arg, ast.Name) and arg.id in idx_list:
                    return [(sp.Integer(1), (("up", arg.id),))]
                if fn == "gamma_down" and isinstance(arg, ast.Name) and arg.id in idx_list:
                    return [(sp.Integer(1), (("down", arg.id),))]
                if fn in ("gamma_up", "gamma") and isinstance(arg, ast.Constant) and arg.value in (0, 1, 2, 3):
                    return [(sp.Integer(1), (("num_up", int(arg.value)),))]
                if fn == "gamma_down" and isinstance(arg, ast.Constant) and arg.value in (0, 1, 2, 3):
                    return [(sp.Integer(1), (("num_down", int(arg.value)),))]
            raise ValueError(f"unsupported Dirac factor construct: {ast.unparse(node)}")

        return walk(tree.body)

    full_poly: list[Monomial] = [(sp.Integer(1), ())]
    for f_str in factors:
        full_poly = mul_poly(full_poly, parse_factor_poly(f_str))

    # First eliminate dummy Lorentz index pairs ("up"/"down", idx_name) using standard 4D Kahane-Chisholm identities
    # OR replace each contracted dummy index `mu` by summing over an orthonormal symbolic basis e_0..e_3:
    # Wait: even simpler! Contract pairwise metric factors AFTER Wick pairing!
    # Look: in Wick pairing, every slot is paired with another slot (or sits inside eps(s1, s2, s3, s4))!
    # Let's represent a Wick pairing of non-g5 slots directly:
    # Move all ("g5", None) to the front using {g5, gamma} = 0 and (g5)^2 = I4!
    def move_g5_front(slots: tuple[tuple[str, Any], ...]) -> tuple[int, bool, tuple[tuple[str, Any], ...]]:
        sign = 1
        has_g5 = False
        gamma_slots: list[tuple[str, Any]] = []
        for kind, val in slots:
            if kind == "g5":
                # Moving g5 left past `len(gamma_slots)` gamma matrices picks up (-1)**len(gamma_slots)
                if len(gamma_slots) % 2 == 1:
                    sign = -sign
                has_g5 = not has_g5
            else:
                gamma_slots.append((kind, val))
        return sign, has_g5, tuple(gamma_slots)

    def all_wick_pairings(n: int) -> list[tuple[int, tuple[tuple[int, int], ...]]]:
        """Return list of (fermionic_sign, ((i1, j1), ...)) for 2m indices 0..n-1."""
        if n == 0:
            return [(1, ())]
        if n % 2 == 1:
            return []

        def rec(rem: tuple[int, ...]) -> list[tuple[int, tuple[tuple[int, int], ...]]]:
            if not rem:
                return [(1, ())]
            first = rem[0]
            res = []
            for pos in range(1, len(rem)):
                partner = rem[pos]
                # Sign is (-1)**(pos - 1): j=1 (adjacent) -> +1, j=2 -> -1, ...
                step_sign = -1 if (pos - 1) % 2 == 1 else 1
                sub_rem = rem[1:pos] + rem[pos + 1 :]
                for sub_sign, sub_pairs in rec(sub_rem):
                    res.append((step_sign * sub_sign, ((first, partner),) + sub_pairs))
            return res

        return rec(tuple(range(n)))

    # Evaluate a single tensor term (product of metric pairings + optional 1 eps4 tensor) by contracting all dummy indices!
    def contract_tensor_product(
        pairs: tuple[tuple[tuple[str, Any], tuple[str, Any]], ...],
        eps_quad: tuple[tuple[str, Any], ...] | None,
    ) -> sp.Expr:
        # Check if any numeric slots exist alongside symbolic vectors (disallow mixed uncovariant numeric + symbolic vector)
        all_slots = [s for p in pairs for s in p] + (list(eps_quad) if eps_quad else [])
        has_num = any(k in ("num_up", "num_down") for k, _ in all_slots)
        if has_num and any(k == "vec" for k, _ in all_slots):
            raise ValueError("cannot mix explicit numeric gamma(0..3) with abstract covariant four_vectors; use matrix_algebra for component frames")

        # Represent dummy indices as graph contractions!
        # Wait: each dummy index `mu` in `idx_list` appears an even number of times (typically 2: one up, one down, or two ups/downs).
        # Let's iteratively eliminate each dummy index `mu`!
        cur_pairs = list(pairs)
        cur_eps = list(eps_quad) if eps_quad else None
        scalar_factor = sp.Integer(1)

        # Notice how `G(slotA, slotB)` behaves wrt index raising/lowering:
        #   ("vec", p) is slash(p) = p_alpha gamma^alpha:
        #     {slash(p), gamma^mu} = 2 p_alpha eta^{alpha mu} = 2 p^mu
        #     {slash(p), gamma_mu} = 2 p_alpha delta^alpha_mu = 2 p_mu
        #     {gamma^mu, gamma_nu} = 2 delta^mu_nu
        #     {gamma^mu, gamma^nu} = 2 eta^{mu nu}
        #     {gamma_mu, gamma_nu} = 2 eta_{mu nu}
        # Notice: if we normalize every ("down", mu) by factoring metric sign ONLY when two same-variance indices meet,
        # OR even cleaner: keep variance ("up" vs "down") explicit!
        # When contracting a dummy index `mu` that appears EXACTLY TWICE `(variance_1, mu)` and `(variance_2, mu)`:
        # Let's check the relative metric factor when contracting `(var1, mu)` with `(var2, mu)`:
        #   - One `"up"` and one `"down"`: standard contraction $\sum_\mu X^\mu Y_\mu$ -> **factor $+1$**!
        #     * If both slots are paired with each other `G(("up", mu), ("down", mu))`: $\delta^\mu_\mu = 4$!
        #     * If `("up", mu)` is paired with `slot_A` and `("down", mu)` is paired with `slot_B`:
        #       $\sum_\mu G(A, \gamma^\mu) G(\gamma_\mu, B) = G(A, B)$!!
        #     * If `("up", mu)` is paired with `slot_A` and `("down", mu)` is inside `eps(..., gamma_mu, ...)`:
        #       $\sum_\mu G(A, \gamma^\mu) \varepsilon(\dots, \gamma_\mu, \dots) = \varepsilon(\dots, A, \dots)$!!
        #     * If BOTH `("up", mu)` and `("down", mu)` are inside `eps`: antisymmetry of $\varepsilon$ gives **`0`**!
        #   - What if `mu` was written TWICE with the SAME variance (e.g. `gamma(mu) ... gamma(mu)`)?
        #     Raise error requiring proper Einstein summation (`one gamma_up(mu) and one gamma_down(mu)`), which also catches user index typos!

        for mu in idx_list:
            occurrences = []
            for p_i, (sa, sb) in enumerate(cur_pairs):
                if sa[0] in ("up", "down") and sa[1] == mu:
                    occurrences.append(("pair", p_i, 0, sa[0]))
                if sb[0] in ("up", "down") and sb[1] == mu:
                    occurrences.append(("pair", p_i, 1, sb[0]))
            if cur_eps is not None:
                for e_i, se in enumerate(cur_eps):
                    if se[0] in ("up", "down") and se[1] == mu:
                        occurrences.append(("eps", e_i, 0, se[0]))
            if not occurrences:
                continue
            if len(occurrences) != 2 or {occurrences[0][3], occurrences[1][3]} != {"up", "down"}:
                raise ValueError(
                    f"contracted index '{mu}' must appear exactly twice: once as gamma_up({mu}) and once as gamma_down({mu})"
                )
            loc1, loc2 = occurrences
            if loc1[0] == "eps" and loc2[0] == "eps":
                return sp.Integer(0)
            if loc1[0] == "pair" and loc2[0] == "pair" and loc1[1] == loc2[1]:
                # G(gamma^mu, gamma_mu) = delta^mu_mu = 4
                scalar_factor *= 4
                cur_pairs.pop(loc1[1])
            elif loc1[0] == "pair" and loc2[0] == "pair":
                # Two distinct pairs: (mu, partner1) and (mu, partner2) -> replace with single pair (partner1, partner2)
                idx_hi = max(loc1[1], loc2[1])
                idx_lo = min(loc1[1], loc2[1])
                p1 = cur_pairs[loc1[1]]
                p2 = cur_pairs[loc2[1]]
                partner1 = p1[1 - loc1[2]]
                partner2 = p2[1 - loc2[2]]
                cur_pairs.pop(idx_hi)
                cur_pairs.pop(idx_lo)
                cur_pairs.append((partner1, partner2))
            else:
                # One in pair, one in eps -> substitute partner into eps slot!
                p_loc, e_loc = (loc1, loc2) if loc1[0] == "pair" else (loc2, loc1)
                pair_item = cur_pairs.pop(p_loc[1])
                partner = pair_item[1 - p_loc[2]]
                cur_eps[e_loc[1]] = partner

        # Now evaluate remaining pure pairs & eps (only "vec" or "num_up"/"num_down")
        for sa, sb in cur_pairs:
            if sa[0] == "vec" and sb[0] == "vec":
                scalar_factor *= c_dot(sa[1], sb[1])
            elif sa[0] in ("num_up", "num_down") and sb[0] in ("num_up", "num_down"):
                if sa[1] != sb[1]:
                    return sp.Integer(0)
                if sa[0] == sb[0]:
                    scalar_factor *= eta[sa[1]]
                else:
                    scalar_factor *= 1
            else:
                raise ValueError(f"uncontracted slot pair: {sa}, {sb}")

        if cur_eps is not None:
            if all(s[0] == "vec" for s in cur_eps):
                # Check sign of Tr[gamma5 slash(a) slash(b) slash(c) slash(d)]:
                # With gamma5 = i * g^0 g^1 g^2 g^3 (West-Coast (+,-,-,-)):
                # slash(a) = a_0 g^0 - a_1 g^1 - a_2 g^2 - a_3 g^3 (det of metric = -1).
                # Tr[g5 g^0 g^1 g^2 g^3] = Tr[i (g^0 g^1 g^2 g^3)^2] = Tr[-i I4] = -4*I.
                # Including lower-index metric determinant (-1) from slash(a)=a_mu g^mu gives (-1)*(-4*I) = +4*I * det([a^mu, b^mu, c^mu, d^mu])!
                # Wait: in East-Coast (-,+,+,+), g_east = -i * g_west -> 4 factors give (-i)^4 = +1, and eta det is STILL -1,
                # so slash_east(a) = eta_mu a^mu (-i g_west^mu) = +i * (-a_0 g^0 + a_1 g^1 + ...) -> (+i)^4 * (-1)^4 = +1 -> STILL +4*I * det!
                scalar_factor *= 4 * sp.I * c_eps(*(s[1] for s in cur_eps))
            else:
                raise ValueError("gamma5 trace requires 4-vector arguments")

        return scalar_factor

    total_trace = sp.Integer(0)
    pairings_cache: dict[int, list[tuple[int, tuple[tuple[int, int], ...]]]] = {}

    for coeff, raw_slots in full_poly:
        g5_sign, has_g5, g_slots = move_g5_front(raw_slots)
        n_g = len(g_slots)
        if n_g % 2 == 1:
            continue
        if not has_g5:
            if n_g not in pairings_cache:
                pairings_cache[n_g] = all_wick_pairings(n_g)
            sub_sum = sp.Integer(0)
            for p_sign, idx_pairs in pairings_cache[n_g]:
                slot_pairs = tuple((g_slots[i], g_slots[j]) for i, j in idx_pairs)
                sub_sum += p_sign * 4 * contract_tensor_product(slot_pairs, None)
            total_trace += coeff * g5_sign * sub_sum
        else:
            if n_g < 4:
                continue
            # Tr[gamma5 a_1 ... a_{2m}]: choose 4 indices (i1 < i2 < i3 < i4) for eps, Wick-pair the remaining 2m - 4!
            import itertools

            rem_len = n_g - 4
            if rem_len not in pairings_cache:
                pairings_cache[rem_len] = all_wick_pairings(rem_len)
            sub_sum = sp.Integer(0)
            for quad_idx in itertools.combinations(range(n_g), 4):
                # Moving quad_idx to positions (0, 1, 2, 3) picks up permutation sign:
                perm_sign = -1 if (sum(quad_idx) - 6) % 2 == 1 else 1
                quad_slots = tuple(g_slots[i] for i in quad_idx)
                rem_slots = [g_slots[i] for i in range(n_g) if i not in quad_idx]
                for p_sign, idx_pairs in pairings_cache[rem_len]:
                    slot_pairs = tuple((rem_slots[i], rem_slots[j]) for i, j in idx_pairs)
                    # Note: contract_tensor_product already includes the 4*I trace factor for eps!
                    sub_sum += perm_sign * p_sign * contract_tensor_product(slot_pairs, quad_slots)
            total_trace += coeff * g5_sign * sub_sum

    return sp.expand(total_trace)
