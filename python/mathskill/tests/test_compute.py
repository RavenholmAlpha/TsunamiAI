import math

import pytest

from mathskill.compute import execute_task, run_task


def test_symbolic_operations_and_assumptions():
    simplified = execute_task({"operation": "simplify", "expression": "sin(x)**2 + cos(x)**2", "symbols": {"x": {"real": True}}})
    assert simplified["result"]["expression"] == "1"
    derivative = execute_task({"operation": "differentiate", "expression": "x**3", "symbols": {"x": {}}, "variable": "x"})
    assert derivative["result"]["expression"] == "3*x**2"
    integral = execute_task({"operation": "integrate", "expression": "2*x", "symbols": {"x": {}}, "variable": "x", "limits": ["0", "1"]})
    assert integral["result"]["expression"] == "1"
    assert simplified["assumptions"]["symbols"]["x"] == {"real": True}


def test_equivalence_proven_or_unknown_not_false():
    known = execute_task({"operation": "equivalence", "left": "(x+1)**2", "right": "x**2+2*x+1", "symbols": {"x": {}}})
    unknown = execute_task({"operation": "equivalence", "left": "x", "right": "x+1", "symbols": {"x": {}}})
    assert known["result"]["verdict"] == "proven_equal"
    assert unknown["result"]["verdict"] == "unknown"


@pytest.mark.parametrize("left,right", [("x/x", "1"), ("(x**2-1)/(x-1)", "x+1")])
def test_equivalence_does_not_claim_unconditional_identity_across_removed_pole(left, right):
    result = execute_task({"operation": "equivalence", "left": left, "right": right,
                           "symbols": {"x": {"real": True}}})
    assert result["result"]["verdict"] == "unknown"


def test_equivalence_assumption_can_remove_division_pole():
    result = execute_task({"operation": "equivalence", "left": "x/x", "right": "1",
                           "symbols": {"x": {"real": True, "nonzero": True}}})
    assert result["result"]["verdict"] == "proven_equal"


@pytest.mark.parametrize("function,condition", [("log(x)", "x > 0"), ("sqrt(x)", "x >= 0"), ("tan(x)", "cos(x) != 0")])
def test_equivalence_marks_function_domain_unproven(function, condition):
    result = execute_task({"operation": "equivalence", "left": function, "right": function,
                           "symbols": {"x": {"real": True}}})
    assert result["result"]["verdict"] == "unknown"
    assert condition in result["result"]["domain_conditions"]


def test_equivalence_sqrt_nonnegative_assumption_proves_domain():
    result = execute_task({"operation": "equivalence", "left": "sqrt(x)", "right": "sqrt(x)",
                           "symbols": {"x": {"nonnegative": True}}})
    assert result["result"]["verdict"] == "proven_equal"


def test_fractional_power_equivalence_requires_real_domain():
    result = execute_task({"operation": "equivalence", "left": "x**0.5", "right": "x**0.5",
                           "symbols": {"x": {"real": True}}})
    assert result["result"]["verdict"] == "unknown"
    assert "x >= 0" in result["result"]["domain_conditions"]
    proven = execute_task({"operation": "equivalence", "left": "x**0.5", "right": "x**0.5",
                           "symbols": {"x": {"nonnegative": True}}})
    assert proven["result"]["verdict"] == "proven_equal"


def test_negative_fractional_power_requires_strict_positive_domain():
    result = execute_task({"operation": "equivalence", "left": "x**-0.5", "right": "x**-0.5",
                           "symbols": {"x": {"nonnegative": True}}})
    assert result["result"]["verdict"] == "unknown"
    assert "x > 0" in result["result"]["domain_conditions"]


@pytest.mark.parametrize("operation,extras", [("simplify", {}), ("differentiate", {"variable": "x"}),
                                             ("integrate", {"variable": "x"})])
def test_symbolic_results_report_original_canceled_pole(operation, extras):
    result = execute_task({"operation": operation, "expression": "x/x", "symbols": {"x": {"real": True}}, **extras})
    assert "x != 0" in result["result"]["input_domain_conditions"]


def test_reversed_definite_bounds_still_check_pole():
    with pytest.raises(ValueError, match="singular|domain"):
        execute_task({"operation": "integrate", "expression": "1/x", "symbols": {"x": {"real": True}},
                      "variable": "x", "limits": ["1", "-1"]})


def test_zero_width_definite_interval_rejected():
    with pytest.raises(ValueError, match="bounds|distinct"):
        execute_task({"operation": "integrate", "expression": "1/x", "symbols": {"x": {"real": True}},
                      "variable": "x", "limits": ["0", "0"]})


def test_cross_section_rejects_canceled_angle_pole():
    with pytest.raises(ValueError, match="singular|domain"):
        cross_section(matrix_element_squared="cos_theta/cos_theta")


def test_numeric_integration_reports_value_and_error():
    result = execute_task({"operation": "numeric_integral", "expression": "sin(x)", "variable": "x", "symbols": {"x": {}}, "bounds": [0, math.pi]})
    assert result["result"]["value"] == pytest.approx(2, rel=1e-10)
    assert result["result"]["absolute_error"] >= 0


def test_numeric_integration_does_not_report_false_zero_for_narrow_spike():
    result = execute_task({"operation": "numeric_integral", "expression": "exp(-((x-0.5)*100000)**2)",
                           "variable": "x", "symbols": {"x": {"real": True}}, "bounds": [0, 1]})
    assert result["result"]["value"] == pytest.approx(math.sqrt(math.pi) / 100000, rel=1e-4)
    assert result["result"]["absolute_error"] >= 0
    assert any("error" in warning.lower() for warning in result["warnings"])


@pytest.mark.parametrize("expression", ["__import__('os').system('echo bad')", "x.__class__", "x[0]", "foo(x)", "y+1", "[x]", "10**1000000", "sqrt(-1)"])
def test_unsafe_or_undefined_expression_rejected(expression):
    with pytest.raises(ValueError):
        execute_task({"operation": "simplify", "symbols": {"x": {}}, "expression": expression})


@pytest.mark.parametrize("payload", [
    {"operation": "simplify", "expression": "x", "symbols": {"x": {"fish": True}}},
    {"operation": "simplify", "expression": "x", "symbols": {"x": {"positive": "yes"}}},
    {"operation": "simplify", "expression": "x", "symbols": {"x": {}}, "parameters": {"x": 1}},
    {"operation": "simplify", "expression": "x", "symbols": {"x": {}}, "parameters": {"z": float("nan")}},
    {"operation": "integrate", "expression": "x", "symbols": {"x": {}}, "variable": "y"},
    {"operation": "bad"},
])
def test_invalid_task_rejected(payload):
    with pytest.raises(ValueError):
        execute_task(payload)


def cross_section(**changes):
    task = {"operation": "two_body_cross_section", "s": 100, "masses": [0, 0, 0, 0],
            "matrix_element_squared": "1", "spin_color_averaged_summed": True,
            "symmetry_factor": 1}
    task.update(changes)
    return execute_task(task)


def test_massless_constant_matrix_element_analytic_total():
    result = cross_section()
    assert result["result"]["total_gev_minus_2"] == pytest.approx(1 / (16 * math.pi * 100), rel=1e-9)
    assert result["result"]["total_pb"] == pytest.approx(1 / (16 * math.pi * 100) * 3.893793656e8, rel=1e-9)
    assert result["result"]["integration_absolute_error_gev_minus_2"] >= 0
    assert result["result"]["units"] == {"s": "GeV^2", "mass": "GeV", "cross_section": "GeV^-2", "converted": "pb"}


def test_angular_dependent_kernel_and_partial_range():
    result = cross_section(matrix_element_squared="1+cos_theta**2", angle_range=[0, 1])
    assert result["result"]["total_gev_minus_2"] == pytest.approx((4 / 3) / (32 * math.pi * 100), rel=1e-9)


def test_cross_section_accepts_s_and_parameters_in_matrix_element():
    result = cross_section(matrix_element_squared="g**2/s", parameters={"g": 2})
    assert result["result"]["total_gev_minus_2"] == pytest.approx(.04 / (16 * math.pi * 100), rel=1e-9)


def test_cross_section_massive_final_momentum_ratio():
    result = cross_section(masses=[0, 0, 3, 4])
    ratio = math.sqrt((100 - 49) * (100 - 1)) / 100
    assert result["result"]["total_gev_minus_2"] == pytest.approx(ratio / (16 * math.pi * 100), rel=1e-9)


@pytest.mark.parametrize("changes", [
    {"s": 0}, {"masses": [5, 5, 0, 0]}, {"masses": [0, 0, 5, 5]},
    {"masses": [0, -1, 0, 0]}, {"spin_color_averaged_summed": False},
    {"symmetry_factor": 0}, {"angle_range": [-2, 1]},
    {"matrix_element_squared": "-1"},
])
def test_cross_section_rejects_unphysical_or_ambiguous_inputs(changes):
    with pytest.raises(ValueError):
        cross_section(**changes)


def test_subprocess_result_and_error_envelope():
    success = run_task({"task_id": "demo", "operation": "simplify", "expression": "2+2"})
    assert success["status"] == "success"
    assert success["task_id"] == "demo"
    assert success["result"]["expression"] == "4"
    failure = run_task({"operation": "simplify", "expression": "bad()"})
    assert failure["status"] == "error"
    assert failure["error"]["type"] == "ValueError"


def test_unhashable_variable_is_clean_validation_error():
    task = {"operation": "differentiate", "expression": "x", "symbols": {"x": {}}, "variable": ["x"]}
    with pytest.raises(ValueError, match="variable"):
        execute_task(task)
    assert run_task(task)["error"]["type"] == "ValueError"


def test_unhashable_operation_is_clean_validation_error():
    task = {"operation": ["simplify"], "expression": "x"}
    with pytest.raises(ValueError, match="operation"):
        execute_task(task)
    assert run_task(task)["error"]["type"] == "ValueError"


@pytest.mark.parametrize("expression,limits", [
    ("1/x", ["0", "1"]),
    ("1/(x-1)", ["0", "2"]),
    ("log(x)", ["-1", "1"]),
])
def test_symbolic_definite_integral_cannot_claim_divergent_or_nonreal_result(expression, limits):
    with pytest.raises(ValueError):
        execute_task({"operation": "integrate", "expression": expression,
                      "symbols": {"x": {"real": True}}, "variable": "x", "limits": limits})


@pytest.mark.parametrize("expression,bounds", [
    ("1/x", [-1, 1]),
    ("1/(x-0.123456789)", [-1, 1]),
    ("1/sqrt(x)", [0, 1]),
])
def test_numeric_integral_rejects_known_singularities(expression, bounds):
    with pytest.raises(ValueError, match="singular|domain"):
        execute_task({"operation": "numeric_integral", "expression": expression,
                      "symbols": {"x": {"real": True}}, "variable": "x", "bounds": bounds})


def test_numeric_integral_rejects_pole_cancelled_during_parse():
    with pytest.raises(ValueError, match="singular|domain"):
        execute_task({"operation": "numeric_integral", "expression": "x/x", "symbols": {"x": {"real": True}},
                      "variable": "x", "bounds": [-1, 1]})


def test_cross_section_rejects_known_angle_pole():
    with pytest.raises(ValueError, match="singular|domain"):
        cross_section(matrix_element_squared="1/(cos_theta-0.123456789)**2")


def test_cross_section_rejects_narrow_negative_matrix_element_dip():
    with pytest.raises(ValueError, match="nonnegative|negative"):
        cross_section(matrix_element_squared="1-2/(1+((cos_theta-0.123456789)*1000000)**2)")


def test_cross_section_rejects_unproven_matrix_element_sign():
    with pytest.raises(ValueError, match="nonnegative|negative"):
        cross_section(matrix_element_squared="sin(cos_theta*1000000)+1")


def test_symbolic_definite_integral_rejects_unproven_parameter_bounds():
    with pytest.raises(ValueError, match="numeric|bounds"):
        execute_task({"operation": "integrate", "expression": "1/x", "symbols":
                      {"x": {"real": True}, "a": {"real": True}, "b": {"real": True}},
                      "variable": "x", "limits": ["a", "b"]})


def test_cross_section_rejects_overflowed_result():
    with pytest.raises(ValueError):
        cross_section(s=1e-100, matrix_element_squared="1e100*1e100*1e100")


@pytest.mark.parametrize("expression", ["2**64**64", "9**9**9", "(2**64)**64", "(x**2)**2**2**2**2", "8" * 310])
def test_parser_rejects_numerical_power_bombs_and_huge_literals(expression):
    with pytest.raises(ValueError):
        execute_task({"operation": "simplify", "expression": expression,
                      "symbols": {"x": {}}})
