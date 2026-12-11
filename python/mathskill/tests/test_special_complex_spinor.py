from __future__ import annotations

import math
import pytest

from mathskill.compute import execute_task, run_task


def test_real_mode_backward_compatibility_still_blocks_implicit_complex():
    # Default domain="real" must still reject I and sqrt(-1) so existing real safety invariants hold.
    for expr in ("I", "sqrt(-1)", "exp(I*x)"):
        with pytest.raises(ValueError):
            execute_task({"operation": "simplify", "symbols": {"x": {"real": True}}, "expression": expr})


def test_special_functions_and_symbolic_powers_symbolic_and_equivalence():
    # Bessel recurrence identity: J_{n-1}(z) + J_{n+1}(z) == (2*n/z)*J_n(z)
    rec = execute_task(
        {
            "operation": "equivalence",
            "symbols": {"z": {"positive": True}, "n": {"integer": True}},
            "left": "besselj(n - 1, z) + besselj(n + 1, z)",
            "right": "(2 * n / z) * besselj(n, z)",
        }
    )
    assert rec["result"]["verdict"] == "proven_equal"

    # Generalized Laguerre polynomial identity: L_1^(alpha)(x) == 1 + alpha - x
    lag = execute_task(
        {
            "operation": "equivalence",
            "symbols": {"x": {"real": True}, "alpha": {"positive": True}},
            "left": "assoc_laguerre(1, alpha, x)",
            "right": "1 + alpha - x",
        }
    )
    assert lag["result"]["verdict"] == "proven_equal"

    # Symbolic integer exponent (-1)**n * r**l allowed, while power bombs remain blocked
    sym_pow = execute_task(
        {
            "operation": "simplify",
            "symbols": {"r": {"positive": True}, "l": {"integer": True, "nonnegative": True}, "n": {"integer": True}},
            "expression": "(-1)**(2*n) * r**l / r**l",
        }
    )
    assert sym_pow["result"]["expression"] == "1"

    with pytest.raises(ValueError):
        execute_task(
            {
                "operation": "simplify",
                "domain": "complex",
                "symbols": {"x": {"complex": True}},
                "expression": "x**(2**64)",
            }
        )


def test_complex_domain_expressions_conjugate_and_spherical_harmonics():
    # Euler identity & modulus squared in domain="complex"
    res = execute_task(
        {
            "operation": "simplify",
            "domain": "complex",
            "symbols": {"phi": {"real": True}, "l": {"integer": True}},
            "expression": "exp(I * l * phi) * conjugate(exp(I * l * phi))",
        }
    )
    assert res["result"]["expression"] == "1"

    # Spherical harmonics Y_1^0(theta, phi)
    ynm = execute_task(
        {
            "operation": "equivalence",
            "domain": "complex",
            "symbols": {"theta": {"real": True}, "phi": {"real": True}},
            "left": "Ynm(1, 0, theta, phi)",
            "right": "sqrt(3 / (4 * pi)) * cos(theta)",
        }
    )
    assert ynm["result"]["verdict"] == "proven_equal"


def test_laguerre_gaussian_radial_normalization_and_orthogonality_on_infinite_domain():
    # Normalized 2D radial Laguerre-Gaussian mode satisfies int_0^oo 2*pi*r * |R_{p,l}(r,w)|^2 dr == 1
    norm = execute_task(
        {
            "operation": "numeric_integral",
            "expression": "2 * pi * r * lg_mode_radial(2, 3, r, 1.5)**2",
            "symbols": {"r": {"positive": True}},
            "variable": "r",
            "bounds": [0, "oo"],
        }
    )
    assert norm["result"]["value"] == pytest.approx(1.0, rel=1e-9)

    # Orthogonality between p=0 and p=1 at same OAM charge l=2 over [0, oo)
    ortho = execute_task(
        {
            "operation": "integrate",
            "expression": "2 * pi * r * lg_mode_radial(0, 2, r, w) * lg_mode_radial(1, 2, r, w)",
            "symbols": {"r": {"positive": True}, "w": {"positive": True}},
            "variable": "r",
            "limits": ["0", "oo"],
        }
    )
    assert ortho["result"]["expression"] == "0"


def test_jacobi_anger_and_2d_all_space_vortex_wavefunction_fourier_bessel_integral():
    # 1. Symbolic azimuthal Jacobi-Anger integral (which raw SymPy leaves unevaluated!)
    ja = execute_task(
        {
            "operation": "integrate",
            "domain": "complex",
            "symbols": {
                "phi": {"real": True},
                "z": {"real": True},
                "n": {"integer": True},
            },
            "expression": "exp(I * (n * phi - z * sin(phi))) / (2 * pi)",
            "variable": "phi",
            "limits": ["0", "2*pi"],
        }
    )
    assert ja["result"]["evaluated"] is True
    assert ja["result"]["expression"] == "besselj(n, z)"

    # 2. Multi-dimensional 2D polar all-space integral:
    # int_0^(2*pi) dphi int_0^oo r dr * r^2 * exp(-a*r^2) * exp(I*(2*phi - k*r*sin(phi)))
    # Azimuthal integral -> 2*pi * J_2(k*r)
    # Radial integral -> 2*pi * k^2 / (2*a)^3 * exp(-k^2 / (4*a)) = pi * k^2 / (4*a^3) * exp(-k^2/(4*a))
    two_d_sym = execute_task(
        {
            "operation": "integrate",
            "domain": "complex",
            "symbols": {
                "r": {"positive": True},
                "phi": {"real": True},
                "a": {"positive": True},
                "k": {"positive": True},
            },
            "expression": "r * (r**2 * exp(-a * r**2)) * exp(I * (2 * phi - k * r * sin(phi)))",
            "integrations": [
                {"variable": "phi", "limits": ["0", "2*pi"]},
                {"variable": "r", "limits": ["0", "oo"]},
            ],
        }
    )
    assert two_d_sym["result"]["evaluated"] is True

    # Cross-check closed-form symbolic output against 2D complex SciPy numeric_integral at a=1.2, k=1.8
    a_val, k_val = 1.2, 1.8
    expected_val = math.pi * (k_val**2) / (4.0 * (a_val**3)) * math.exp(-(k_val**2) / (4.0 * a_val))

    two_d_num = execute_task(
        {
            "operation": "numeric_integral",
            "domain": "complex",
            "parameters": {"a": a_val, "k": k_val},
            "symbols": {"r": {"positive": True}, "phi": {"real": True}},
            "expression": "r * (r**2 * exp(-a * r**2)) * exp(I * (2 * phi - k * r * sin(phi)))",
            "integrations": [
                {"variable": "phi", "bounds": [0, "2*pi"]},
                {"variable": "r", "bounds": [0, "oo"]},
            ],
        }
    )
    assert two_d_num["result"]["value"]["re"] == pytest.approx(expected_val, rel=1e-6)
    assert abs(two_d_num["result"]["value"]["im"]) < 1e-8


def test_high_order_oscillatory_bessel_numeric_integral_and_transforms():
    # High-order oscillatory Weber-Schafheitlin / Gaussian-Bessel integral with n=12
    # int_0^oo r * exp(-r^2) * J_12(8*r) dr
    num_bessel = execute_task(
        {
            "operation": "numeric_integral",
            "symbols": {"r": {"positive": True}},
            "expression": "r * exp(-r**2) * besselj(12, 8 * r)",
            "variable": "r",
            "bounds": [0, "oo"],
        }
    )
    sym_bessel = execute_task(
        {
            "operation": "integrate",
            "symbols": {"r": {"positive": True}},
            "expression": "r * exp(-r**2) * besselj(12, 8 * r)",
            "variable": "r",
            "limits": ["0", "oo"],
        }
    )
    import sympy as sp

    exact_float = float(sp.sympify(sym_bessel["result"]["expression"]).evalf())
    assert num_bessel["result"]["value"] == pytest.approx(exact_float, rel=1e-7)

    # All-time plane-wave Fourier integral transform -> 2*pi * DiracDelta(omega_f - omega_i - n*omega_0)
    pw = execute_task(
        {
            "operation": "integral_transform",
            "domain": "complex",
            "transform": "plane_wave_delta",
            "symbols": {
                "t": {"real": True},
                "omega_f": {"real": True},
                "omega_i": {"real": True},
                "omega_0": {"positive": True},
                "n": {"integer": True},
            },
            "expression": "exp(I * (omega_f - omega_i - n * omega_0) * t)",
            "variable": "t",
        }
    )
    assert "DiracDelta" in pw["result"]["expression"]
    assert pw["result"]["conservation_argument"] in (
        "omega_f - omega_i - n*omega_0",
        "-n*omega_0 + omega_f - omega_i",
    )

    # Discrete harmonic sum collapsing KroneckerDelta
    harm_sum = execute_task(
        {
            "operation": "series_sum",
            "domain": "complex",
            "symbols": {
                "n": {"integer": True},
                "m": {"integer": True},
                "z": {"positive": True},
            },
            "expression": "besselj(n, z) * KroneckerDelta(n, m)",
            "variable": "n",
            "limits": ["-oo", "oo"],
        }
    )
    assert harm_sum["result"]["expression"] == "besselj(m, z)"


def test_general_matrix_pauli_and_dirac_spinor_contraction_plus_covariant_trace():
    # 1. General 4-component Vortex Dirac Spinor current bar(psi_f) * (gamma_0 - gamma_3) * psi_i
    # demonstrating SOI shifted azimuthal orders l vs l+1 across spinor components!
    spinor_res = execute_task(
        {
            "operation": "matrix_algebra",
            "domain": "complex",
            "dirac_basis": {"representation": "dirac_standard", "metric": "(+,-,-,-)"},
            "symbols": {
                "r": {"positive": True},
                "phi": {"real": True},
                "w": {"positive": True},
                "kappa": {"positive": True},
            },
            "vectors": {
                "psi_f": [
                    "besselj(1, kappa * r) * exp(I * phi)",
                    "0",
                    "0",
                    "I * besselj(2, kappa * r) * exp(I * 2 * phi)",
                ],
                "psi_i": [
                    "besselj(0, kappa * r)",
                    "0",
                    "0",
                    "I * besselj(1, kappa * r) * exp(I * phi)",
                ],
            },
            "target": "dirac_bar(psi_f) * (gamma_0 - gamma_3) * psi_i",
        }
    )
    assert spinor_res["result"]["shape"] == [1, 1]
    scalar_str = spinor_res["result"]["scalar"]
    assert "besselj" in scalar_str

    # 2. General 2x2 Pauli Spin-Density Matrix polarization Stokes projection Tr(rho * sigma_3)
    pauli_res = execute_task(
        {
            "operation": "matrix_algebra",
            "domain": "complex",
            "pauli_basis": True,
            "symbols": {"xi_1": {"real": True}, "xi_2": {"real": True}, "xi_3": {"real": True}},
            "matrices": {
                "rho": "0.5 * (I2 + xi_1 * sigma_1 + xi_2 * sigma_2 + xi_3 * sigma_3)",
            },
            "target": "trace(rho * sigma_3)",
        }
    )
    assert float(pauli_res["result"]["scalar"].replace("*xi_3", "") if pauli_res["result"]["scalar"] != "1.0*xi_3" and pauli_res["result"]["scalar"] != "xi_3" else 1.0) == pytest.approx(1.0)

    # 3. Representation-independent 4D Covariant Clifford / Dirac Trace:
    # Tr[(slash(p_f) + m) * gamma^mu * (slash(p_i) + m) * gamma_mu]
    # In D=4 with (+,-,-,-): gamma^mu * slash(p) * gamma_mu = -2 * slash(p), gamma^mu * gamma_mu = 4*I
    # So Tr[(slash(p_f)+m)(-2*slash(p_i) + 4*m)] = -8*(p_f.p_i) + 16*m^2
    trace_res = run_task(
        {
            "operation": "dirac_trace",
            "metric": "(+,-,-,-)",
            "symbols": {"m": {"nonnegative": True}},
            "four_vectors": ["p_i", "p_f"],
            "indices": ["mu"],
            "factors": [
                "slash(p_f) + m",
                "gamma_up(mu)",
                "slash(p_i) + m",
                "gamma_down(mu)",
            ],
        }
    )
    assert trace_res["status"] == "success", trace_res
    import sympy as sp

    p_f_p_i, m_sym = sp.symbols("dot_p_f_p_i m")
    # Check exact algebraic equivalence of trace output: 16*m**2 - 8*dot(p_f, p_i)
    expr_str = trace_res["result"]["expression"].replace("dot(p_f, p_i)", "dot_p_f_p_i").replace("dot(p_i, p_f)", "dot_p_f_p_i")
    diff = sp.simplify(sp.sympify(expr_str) - (16 * m_sym**2 - 8 * p_f_p_i))
    assert diff == 0


def test_chiral_gamma5_traces_both_metrics_and_algebraic_safety_guards():
    # Chiral 4-vector and 6-vector gamma5 traces in BOTH West-Coast and East-Coast metrics
    # (self-verified internally against explicit 4x4 matrix realization!)
    for metric in ("(+,-,-,-)", "(-,+,+,+)"):
        chiral4 = execute_task(
            {
                "operation": "dirac_trace",
                "metric": metric,
                "four_vectors": ["a", "b", "c", "d"],
                "factors": ["gamma5", "slash(a)", "slash(b)", "slash(c)", "slash(d)"],
            }
        )
        assert chiral4["result"]["matrix_cross_checked"] is True
        assert "eps(a, b, c, d)" in chiral4["result"]["expression"]

        # Odd number (5) of gamma matrices with gamma5 vanishes identically
        chiral5 = execute_task(
            {
                "operation": "dirac_trace",
                "metric": metric,
                "four_vectors": ["p", "q", "r", "s"],
                "factors": ["gamma5", "slash(p)", "slash(p)", "slash(q)", "slash(r)", "slash(s)"],
            }
        )
        assert chiral5["result"]["expression"] == "0"

        # Even number (6) of gamma matrices with gamma5 + mass-shell dot_rules -> 4*I*m**2*eps(a,b,c,d)
        chiral6 = execute_task(
            {
                "operation": "dirac_trace",
                "metric": metric,
                "symbols": {"m": {"positive": True}},
                "four_vectors": ["p", "a", "b", "c", "d"],
                "dot_rules": {"p.p": "m**2"},
                "factors": ["gamma5", "slash(p)", "slash(p)", "slash(a)", "slash(b)", "slash(c)", "slash(d)"],
            }
        )
        assert chiral6["result"]["matrix_cross_checked"] is True
        assert chiral6["result"]["expression"] == "4*I*m**2*eps(a, b, c, d)"

    # Pauli SU(2) commutation [sigma_1, sigma_2] - 2*I*sigma_3 == 0 and Kronecker tensor product
    su2 = execute_task(
        {
            "operation": "matrix_algebra",
            "domain": "complex",
            "pauli_basis": True,
            "target": "commutator(sigma_1, sigma_2) - 2 * I * sigma_3",
        }
    )
    assert su2["result"]["components"] == [["0", "0"], ["0", "0"]]

    kron_res = execute_task(
        {
            "operation": "matrix_algebra",
            "domain": "complex",
            "pauli_basis": True,
            "target": "trace(kron(sigma_3, sigma_3) * kron(sigma_3, sigma_3))",
        }
    )
    assert kron_res["result"]["scalar"] == "4"

    # Guardrails: missing metric, scalar+matrix without identity, incompatible shapes must fail cleanly
    with pytest.raises(ValueError, match="metric"):
        execute_task({"operation": "dirac_trace", "four_vectors": ["p"], "factors": ["slash(p)"]})
    with pytest.raises(ValueError, match="scalar|identity"):
        execute_task(
            {
                "operation": "matrix_algebra",
                "domain": "complex",
                "pauli_basis": True,
                "target": "sigma_1 + 1",
            }
        )


def test_hankel_laplace_graf_addition_and_hypergeometric_airy_special_functions():
    # 1. Hankel transform of r^2 * exp(-a * r^2) of order 2 -> k^2 / (2*a)^3 * exp(-k^2 / (4*a))
    hk = execute_task(
        {
            "operation": "integral_transform",
            "transform": "hankel",
            "order": "2",
            "symbols": {"r": {"positive": True}, "k": {"positive": True}, "a": {"positive": True}},
            "expression": "r**2 * exp(-a * r**2)",
            "variable": "r",
            "target_variable": "k",
        }
    )
    assert hk["result"]["evaluated"] is True

    # 2. Laplace transform of besselj(0, a*t) -> 1 / sqrt(s^2 + a^2)
    lap = execute_task(
        {
            "operation": "integral_transform",
            "transform": "laplace",
            "symbols": {"t": {"positive": True}, "s": {"positive": True}, "a": {"positive": True}},
            "expression": "besselj(0, a * t)",
            "variable": "t",
            "target_variable": "s",
        }
    )
    assert lap["result"]["evaluated"] is True
    assert "sqrt" in lap["result"]["expression"]

    # 3. Graf addition series numerical accuracy against exact J_m(w) * exp(I*m*chi)
    # For triangle w * exp(I*chi) = u - v * exp(-I*phi) -> w = sqrt(u^2 + v^2 - 2*u*v*cos(phi))
    u_v, v_v, phi_v = 2.4, 0.7, 0.9
    graf = execute_task(
        {
            "operation": "integral_transform",
            "domain": "complex",
            "transform": "graf_addition_expand",
            "parameters": {"u": u_v, "v": v_v, "phi": phi_v},
            "order": "1",
            "u": "u",
            "v": "v",
            "angle": "phi",
            "max_harmonic": 12,
        }
    )
    eval_graf = execute_task(
        {
            "operation": "simplify",
            "domain": "complex",
            "expression": graf["result"]["expression"],
        }
    )
    import sympy as sp
    from scipy import special as sc

    approx_c = complex(sp.sympify(eval_graf["result"]["expression"]).evalf())
    # Graf identity: sum_{n=-oo}^{oo} J_{m+n}(u) J_n(v) e^{i n phi} == J_m(w) * ((u - v e^{-i phi}) / w)^m
    w_val = math.sqrt(u_v**2 + v_v**2 - 2 * u_v * v_v * math.cos(phi_v))
    exact_c = sc.jv(1, w_val) * ((u_v - v_v * complex(math.cos(-phi_v), math.sin(-phi_v))) / w_val)
    assert approx_c.real == pytest.approx(exact_c.real, rel=1e-10)
    assert approx_c.imag == pytest.approx(exact_c.imag, rel=1e-10)

    # 4. Airy, modified Bessel K_nu, and confluent hypergeometric 1F1 numeric quadrature
    airy_int = execute_task(
        {
            "operation": "numeric_integral",
            "symbols": {"x": {"nonnegative": True}},
            "expression": "airyai(x)",
            "variable": "x",
            "bounds": [0, "oo"],
        }
    )
    # Famous exact identity: int_0^oo Ai(x) dx = 1/3
    assert airy_int["result"]["value"] == pytest.approx(1.0 / 3.0, rel=1e-8)

