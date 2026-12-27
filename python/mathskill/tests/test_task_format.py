"""Tasks as models write them: one meaning, several spellings."""

import math

import pytest
from scipy.integrate import quad
from scipy.special import jv
import sympy as sp

from mathskill.compute import execute_task, run_task

REAL = {"real": True}


def result(**task):
    return execute_task(task)["result"]


@pytest.mark.parametrize(
    "ranges",
    [
        {"integrations": [{"variable": "x", "bounds": [0, 1]}, {"variable": "y", "bounds": [0, 2]}]},
        {"integrations": [{"variable": "x", "limits": ["0", "1"]}, {"variable": "y", "lower": 0, "upper": 2}]},
        {"limits": [["x", "0", "1"], ["y", "0", "2"]]},
        {"bounds": {"x": [0, 1], "y": [0, 2]}},
        {"variables": ["x", "y"], "bounds": [[0, 1], [0, 2]]},
        {"variables": [{"variable": "x", "lower": "0", "upper": "1"}, {"name": "y", "bounds": [0, 2]}]},
        {"axes": [{"variable": "x", "bounds": [0, 1]}, {"variable": "y", "bounds": [0, 2]}]},
    ],
)
def test_numeric_integral_over_two_variables(ranges):
    value = result(operation="numeric_integral", symbols={"x": REAL, "y": REAL}, expression="x*y", **ranges)["value"]
    assert value == pytest.approx(1.0)


@pytest.mark.parametrize(
    "ranges",
    [
        {"variable": "x", "bounds": [0, "pi"]},
        {"variable": "x", "limits": ["0", "pi"]},
        {"variable": "x", "limits": [["x", "0", "pi"]], "variables": ["x"]},
        {"variables": ["x"], "bounds": [0, "pi"]},
        {"variable": "x", "lower": 0, "upper": "pi"},
        {"variable": "x", "range": [0, "pi"]},
    ],
)
def test_one_variable(ranges):
    task = {"symbols": {"x": REAL}, "expression": "sin(x)", **ranges}
    assert result(operation="numeric_integral", **task)["value"] == pytest.approx(2.0)
    assert result(operation="integrate", **task)["expression"] == "2"


def test_the_field_of_the_operation_goes_before_the_others():
    task = {"symbols": {"u": REAL}, "expression": "u**2", "variable": "u"}
    assert result(operation="integrate", bounds=[-1, 1], limits=[["u", -1, 1]], **task)["expression"] == "2/3"
    assert result(operation="numeric_integral", bounds=[0, 1], limits=["0", "2"], **task)["value"] == pytest.approx(1 / 3)


@pytest.mark.parametrize("more", [{}, {"axes": ["x"]}, {"source_blocks": ["b1"], "description": "of x"}, {"limits": None}])
def test_an_indefinite_integral_stays_one(more):
    assert result(operation="integrate", symbols={"x": REAL}, expression="x", variable="x", **more)["expression"] == "x**2/2"


@pytest.mark.parametrize(
    "more",
    [
        {"axes": [{"name": "x", "range": [-1, 5], "label": "x"}, {"name": "value", "label": "I"}]},
        {"variables": [{"name": "x", "range": [0, 5]}]},
        {"integrations": [{"variable": "x", "lower": 0, "upper": 5}]},
        {"range": [0, 5], "lower": 0},
    ],
)
def test_the_usual_form_goes_before_everything_else(more):
    task = {"operation": "numeric_integral", "symbols": {"x": REAL}, "expression": "x**2"}
    assert result(variable="x", bounds=[0, 1], **more, **task)["value"] == pytest.approx(1 / 3)
    if "integrations" not in more:
        assert result(integrations=[{"variable": "x", "bounds": [0, 1]}], **more, **task)["value"] == pytest.approx(1 / 3)


def test_a_sum_has_one_variable():
    task = {"operation": "series_sum", "symbols": {"n": {"integer": True}, "k": {"integer": True}}, "expression": "n"}
    assert result(variable="n", limits=["1", "4"], axes=[{"variable": "n", "range": [1, 9]}], **task)["expression"] == "10"
    with pytest.raises(ValueError, match="one variable"):
        result(limits=[["n", 1, 4], ["k", 1, 2]], **task)


def test_series_sum_with_lower_and_upper():
    task = {"operation": "series_sum", "symbols": {"n": {"integer": True}}, "expression": "1/factorial(n)", "lower": 0, "upper": "oo"}
    assert result(variable="n", **task)["expression"] == "E"
    assert result(index="n", **task)["expression"] == "E"


def test_ranges_that_name_another_variable_are_not_guessed():
    with pytest.raises(ValueError, match="variable"):
        result(operation="numeric_integral", symbols={"x": REAL, "y": REAL}, expression="x", variable="x", limits=[["y", 0, 1]])


@pytest.mark.parametrize("symbols", [{"x": "real", "n": "integer"}, {"x": ["real"], "n": ["integer", "positive"]}, ["x", "n"]])
def test_assumptions_as_words(symbols):
    assert result(operation="differentiate", symbols=symbols, expression="n*x**2", variable="x")["expression"] == "2*n*x"


def test_a_symbol_with_a_value_is_named():
    with pytest.raises(ValueError, match="'t'"):
        result(operation="differentiate", symbols={"t": REAL}, parameters={"t": 1}, variable="t", expression="t**2")


def test_names_of_functions_are_names_for_symbols():
    symbols = {"beta": REAL, "gamma": {"positive": True}}
    assert result(operation="differentiate", symbols=symbols, expression="gamma*beta**2", variable="gamma")["expression"] == "beta**2"
    assert result(
        operation="numeric_integral", symbols={"beta": REAL}, expression="beta**2", variable="beta", bounds=[0, 3]
    )["value"] == pytest.approx(9.0)
    with pytest.raises(ValueError, match="gamma"):
        result(operation="simplify", symbols={"gamma": REAL}, expression="gamma(gamma)")


@pytest.mark.parametrize("name, meaning", [("I", "imaginary unit"), ("E", r"exp\(1\)")])
def test_a_reserved_name_is_named(name, meaning):
    with pytest.raises(ValueError, match=f"'{name}'.*{meaning}"):
        result(operation="simplify", symbols={name: REAL}, expression=f"{name} + 1")


@pytest.mark.parametrize(
    "dimensions",
    [
        {"symbol_dimensions": {"m": "energy", "r": "length"}},
        {"symbol_dimensions": {"m": 1, "r": -1}},
        {"symbol_dimensions": {"m": "energy", "r": "energy**-1"}},
        {"dimensions": {"m": "E", "r": "E^-1"}},
        {"symbol_dimensions": {"m": {"energy": 1}, "r": {"E": -1}}},
        {"symbols": {"m": {"dimension": "E"}, "r": {"dimension": "length", "positive": True}}},
    ],
)
def test_dimensions(dimensions):
    checked = result(operation="dimensional_check", unit_system="natural", expression="m**3*r", **dimensions)
    assert checked["exponents"] == {"E": 2.0}


def test_dimensions_leave_the_names_free():
    dims = {"I": "dimensionless", "E": "energy", "m": "energy"}
    checked = result(operation="dimensional_check", symbols={"I": REAL, "E": REAL, "m": REAL}, symbol_dimensions=dims, expression="I*E/m")
    assert checked["dimension"] == "1"
    with pytest.raises(ValueError, match="symbol_dimensions"):
        result(operation="dimensional_check", unit_system="si", symbol_dimensions={"m": 1}, expression="m")


@pytest.mark.parametrize("dims", [{"alpha": 1, "s": "E^2"}, {"m": 1}])
def test_the_number_1_alone_is_not_guessed(dims):
    # As a power it means an energy, as in "1" it means dimensionless.
    with pytest.raises(ValueError, match="dimensionless"):
        result(operation="dimensional_check", symbol_dimensions=dims, expression="+".join(dims))


@pytest.mark.parametrize("dims", [{"hbar": "J*s"}, {"P": "N/m^2"}, {"a": "m/s^2"}, {"a": {"m": 1, "s": -2}}])
def test_units_are_no_dimensions(dims):
    # N and J are the dimensions of amount and luminous intensity.
    with pytest.raises(ValueError, match="unit|unknown base"):
        result(operation="dimensional_check", unit_system="si", symbol_dimensions=dims, expression=next(iter(dims)))
    force = {"F": "force", "m": "M", "a": "L/T^2", "W": "force*L"}
    checked = result(operation="dimensional_check", unit_system="si", symbol_dimensions=force, left="F*W", right="(m*a)**2/m*W/a")
    assert checked["homogeneous"]


def test_the_two_sides_of_an_equivalence():
    symbols = {"x": REAL}
    assert result(operation="equivalence", symbols=symbols, lhs="(x+1)**2", rhs="x**2+2*x+1")["verdict"] == "proven_equal"
    with pytest.raises(ValueError, match="'left' and 'right'"):
        result(operation="equivalence", symbols=symbols, left="x")


def test_a_power_of_an_expression_with_powers_is_no_tower():
    symbols = {"x": REAL, "y": REAL}
    assert result(operation="simplify", symbols=symbols, expression="(x/(x**2+y**2))**2 - x**2/(x**2+y**2)**2")["expression"] == "0"
    for tower in ("2**2**64", "x**(2**64)", "(((((x**2)**2)**2)**2)**2)**2"):
        with pytest.raises(ValueError, match="power"):
            result(operation="simplify", symbols=symbols, expression=tower)


def test_an_imaginary_constant_is_not_zero():
    task = {"operation": "numeric_integral", "domain": "complex", "symbols": {"t": REAL}, "variable": "t", "bounds": ["0", "pi"]}
    value = result(expression="exp(I*t)/(I*pi/2)", **task)["value"]
    assert value["re"] == pytest.approx(4 / math.pi) and value["im"] == pytest.approx(0, abs=1e-9)
    with pytest.raises(ValueError, match="not established"):
        result(expression="exp(I*t)/(I*(sin(1)**2+cos(1)**2-1))", **task)


def test_an_integrand_that_sympy_cannot_judge_is_checked_by_points():
    # SymPy cannot say where this root is real. x**2*exp(1-2*x**2) has its maximum 1/2 at 1/sqrt(2).
    task = {"operation": "numeric_integral", "symbols": {"x": REAL}, "variable": "x", "bounds": [0, 3]}
    answer = execute_task({**task, "expression": "sqrt(2 - x**2*exp(1-2*x**2))"})
    expected = quad(lambda x: math.sqrt(2 - x**2 * math.exp(1 - 2 * x**2)), 0, 3)[0]
    assert answer["result"]["value"] == pytest.approx(expected)
    assert any("points" in warning for warning in answer["warnings"])
    with pytest.raises(ValueError, match=r"not real and finite at x = 0\.\d+"):
        execute_task({**task, "expression": "sqrt(0.4 - x**2*exp(1-2*x**2))"})


def test_a_search_for_peaks_that_fails_does_not_end_the_integration():
    # Here SymPy ends with an error of mpmath, NoConvergence.
    expression = "besselj(2, 4*sqrt(0.1*x*(1-x)-0.7*x**2)/(0.3*(1-x)))**2"
    value = result(operation="numeric_integral", symbols={"x": REAL}, variable="x", bounds=[0.01, 0.08], expression=expression)
    integrand = lambda x: jv(2, 4 * math.sqrt(0.1 * x * (1 - x) - 0.7 * x**2) / (0.3 * (1 - x))) ** 2
    assert value["value"] == pytest.approx(quad(integrand, 0.01, 0.08)[0])


@pytest.mark.parametrize("place, width", [(0.3, 1 / 800), (3.337, 1 / 300), (7.7713, 1 / 100)])
def test_a_narrow_peak_in_a_long_expression_is_found(place, width):
    rest = "(1 + x*cos(x)*sin(2*x) + besselj(0, x)**2 + sin(x+x**2)**2*x)"
    integrand = lambda x: math.exp(-(((x - place) / width) ** 2)) * (
        1 + x * math.cos(x) * math.sin(2 * x) + jv(0, x) ** 2 + math.sin(x + x**2) ** 2 * x
    )
    value = result(
        operation="numeric_integral", symbols={"x": REAL}, variable="x", bounds=[0, 10],
        expression=f"exp(-((x-{place})*{1 / width})**2)*{rest}",
    )["value"]
    assert value == pytest.approx(quad(integrand, place - 8 * width, place + 8 * width)[0], rel=1e-6)


@pytest.mark.parametrize(
    "expression, low, high, expected",
    [
        ("exp(-(x-(1/3+sqrt(3)/7-pi/50))**2/(1/1000000)**2)*sqrt(2/pi)*(1+sqrt(7))/(3+pi)", 0, 1, 8.395006376942636e-07),
        ("exp(-((x-(1/3+sqrt(3)/7-pi/50))**2/(1/1000000)**2+sqrt(3)/pi+(x-1/2)**2/(1+sqrt(2))))", 0, 1, 1.0211227686561524e-06),
        ("x*(1-x/40)*exp(-(x-0.3333333)**2/(2*0.0001**2))/(sqrt(2*pi)*0.0001)+0.5*exp(-x**2)", -5, 20, 1.2167824479798546),
        ("besselj(0,7.5*x)*exp(-((x-2.2)/0.001)**2)*(1+x**2)*cos(x/3)", 0, 10, -0.0015102139511036343),
        ("1/((x-0.37)**2+1e-16)", 0, 1, math.pi * 1e8 - 1 / 0.37 - 1 / 0.63),
        ("exp(-((x-7)/0.0001)**2)", "-oo", "oo", math.sqrt(math.pi) * 1e-4),
        ("exp(-x)*exp(-x**2/4)", "-oo", "oo", 2 * math.sqrt(math.pi) * math.e),
        ("cosh(x)*exp(-x**2)", "-oo", "oo", math.sqrt(math.pi) * math.exp(0.25)),
        ("1e-3/((x-1e6)**2+1e-6)", "-oo", 2e6, math.pi),
        ("exp(-x)+1e6/cosh(1e6*(x-3))", 0, 10, 1 - math.exp(-10) + math.pi),
        ("exp(-x)+1e6*(1-tanh(1e6*(x-3))**2)", 0, 10, 1 - math.exp(-10) + 2),
        ("exp(-x)+1e6*(1/(1+exp(1e6*(x-3))))*(1-1/(1+exp(1e6*(x-3))))", 0, 10, 1 - math.exp(-10) + 1),
        ("exp(-x)+1e6*exp(-(1e6*(x-3)+exp(-1e6*(x-3))))", 0, 10, 1 - math.exp(-10) + 1),
        ("x/(1+exp((x-5)/0.005))", 0, 10, 12.5 + math.pi**2 * 0.005**2 / 6),
        ("1+1e6/cosh(1e6*x)", -1, 2, 3 + math.pi),
        ("erfc((1000000*(x-37/100))**2)", 0, 1, 1.382734678e-6),
        ("besselk(0,1+(1e6*(x-0.37))**2)", 0, 1, 6.520991372640993e-7),
        ("x**4*exp(x)/(exp(x)-1)**2", "1e-3", 2000, 4 * math.pi**4 / 15),
        ("exp(-exp(-1000000*(x-3)))", 0, 10, 6.9999994227843351),
        ("exp(x)*erfc(sqrt(x))/(1+x)**2", "0", "oo", 0.4378134541011731),
        ("exp(-x)/(1+exp(-1e3*(x-3)))", 0, "oo", math.exp(-3) * (math.pi / 1e3) / math.sin(math.pi / 1e3)),
        ("Heaviside(x-0.3)*cos(x)", 0, 1, math.sin(1) - math.sin(0.3)),
        ("1.1e7*Heaviside(x-6.167628)", 0, 10, 1.1e7 * 3.832372),
        ("sin(400*x)*exp(-x)", 0, 20, 400 / 160001),
    ],
)
def test_narrow_peaks_steps_and_fast_oscillations(expression, low, high, expected):
    task = {"operation": "numeric_integral", "symbols": {"x": REAL}, "variable": "x", "bounds": [low, high], "expression": expression}
    assert result(**task)["value"] == pytest.approx(expected, rel=1e-6)


def test_an_integrand_that_is_zero_everywhere_has_a_warning():
    task = {"operation": "numeric_integral", "symbols": {"x": REAL}, "variable": "x", "bounds": [0, 1]}
    assert any("0 wherever" in warning for warning in execute_task({**task, "expression": "Heaviside(x-5)"})["warnings"])
    assert not any("0 wherever" in warning for warning in execute_task({**task, "expression": "x-1/2"})["warnings"])


@pytest.mark.parametrize(
    "expression, limits, expected",
    [
        ("sin(x)", ["0", "pi/2"], "1"),
        ("sin(x)", ["pi/2", "0"], "-1"),
        ("1/cosh(x)", ["-oo", "oo"], "pi"),
        ("1/(1+x**2)", ["oo", "0"], "-pi/2"),
        ("exp(-(x-3)**2*10000)", ["-oo", "oo"], "sqrt(pi)/100"),
        ("sin(x)/x", ["0", "oo"], "pi/2"),
        ("log(x)/(1+x**2)", ["0", "oo"], "0"),
        ("exp(-1/x)/x**2", ["0", "oo"], "1"),
        ("fresnels(x)", ["0", "1"], "-1/pi + fresnels(1)"),
    ],
)
def test_a_closed_form(expression, limits, expected):
    assert result(operation="integrate", symbols={"x": REAL}, variable="x", expression=expression, limits=limits)["expression"] == expected


@pytest.mark.parametrize("limits", [["0", "oo"], ["oo", "0"], ["-1", "oo"]])
def test_a_part_without_real_values_in_an_infinite_interval_is_refused(limits):
    with pytest.raises(ValueError, match="real-domain gap"):
        result(operation="integrate", symbols={"x": REAL}, variable="x", expression="sqrt(-x)**2*exp(-x)", limits=limits)


def test_a_pole_in_an_infinite_interval_is_refused():
    with pytest.raises(ValueError, match="non-finite"):
        result(operation="integrate", symbols={"x": REAL}, variable="x", expression="1/(x-1)**3", limits=["0", "oo"])


def test_a_wrong_closed_form_is_refused():
    # SymPy gives 2 for the first. For the second, simplify() gives a value that still contains x.
    task = {"operation": "integrate", "symbols": {"x": REAL}, "variable": "x"}
    with pytest.raises(ValueError, match="gives 2 .* gives 6; use numeric_integral"):
        result(expression="Abs(sin(x))", limits=["0", "3*pi"], **task)
    assert not result(expression="Abs(x**2-1)", limits=["2", "0"], **task)["evaluated"]


def test_a_known_singularity_is_still_refused():
    with pytest.raises(ValueError, match="singularity"):
        result(operation="numeric_integral", symbols={"x": REAL}, expression="1/x", variable="x", bounds=[-1, 1])


def test_an_unexpected_error_of_the_worker_has_a_message():
    answer = run_task({"operation": "solve_equation", "symbols": {"x": REAL}, "variable": "x", "equation": "besselj(0, x) + erf(x**3) = x**5"})
    assert "without valid JSON" not in str(answer)


def test_an_endpoint_is_a_number():
    task = {"operation": "integrate", "symbols": {"t": REAL, "b": {"positive": True}}, "variable": "t"}
    with pytest.raises(ValueError, match="for symbols in the bounds, integrate without limits"):
        result(expression="sin(t)", limits=["0", "b"], **task)


@pytest.mark.parametrize("bounds", [{"upper": 1, "lower": 0}, {"x": {"upper": 1, "lower": 0}}, {"lower": 0, "upper": 1}])
def test_named_ends_of_a_range_are_not_read_in_their_order(bounds):
    for operation in ("integrate", "numeric_integral"):
        found = result(operation=operation, symbols={"x": REAL}, expression="x", variable="x", bounds=bounds)
        assert float(sp.sympify(found.get("value", found.get("expression")))) == pytest.approx(0.5)


@pytest.mark.parametrize(
    "fields",
    [
        {"variable": "x", "bounds": {"from": 0, "to": 1}},
        {"variable": "x", "lower": 0},
        {"integrations": [{"variable": "x", "bounds": [0, 1]}, {"variable": "y"}]},
        {"integrations": [{"variable": "x", "limits": [0, 1]}, {"variable": "y", "upper": 1}]},
        {"variable": "x", "axes": [{"variable": "x", "bounds": {"from": 0, "to": 1}}]},
        {"variable": "x", "variables": [{"name": "x", "bounds": {"from": 0, "to": 1}}]},
        {"variable": "x", "interval": ["0", "1"]},
        {"variable": "x", "from": 0, "to": 1},
        {"variable": "x", "lower_limit": 0, "upper_limit": 1},
        {"variable": "x", "variables": [["x", 0, 1], ["y", 0]]},
        {"integrations": [{"variable": "x", "from": "0", "to": "1"}]},
        {"integrations": [{"variable": "x", "limits": ["0", "1"]}, {"variable": "y", "from": 0, "to": 1}]},
        # One range for x and another for y, in different fields.
        {"variable": "x", "limits": ["0", "1"], "integrations": [{"variable": "y", "lower": 0, "upper": 1}]},
        {"variable": "x", "limits": ["0", "1"], "integrations": [{"variable": "y", "limits": ["0", "1"]}]},
        {"variable": "x", "limits": {"x": [0, 1], "y": [0, 1]}},
    ],
)
def test_a_range_that_is_not_understood_never_gives_an_antiderivative(fields):
    with pytest.raises(ValueError, match="limits"):
        result(operation="integrate", symbols={"x": REAL, "y": REAL}, expression="x*y", **fields)


@pytest.mark.parametrize(
    "expression, low, high",
    [
        ("1/(cos(x)-x)", 0, 1.2),
        ("1/(cos(x)-x)**2", 0, 1.2),
        ("tan(x+x**2)", 0, 1.2),
        # The pole is at 1/4 or 1/2 of the interval, where a subdivision may end.
        ("1/(x*exp(x)-1.7*exp(1.7))**2", "1.7-0.1", "1.7+0.3"),
        ("1/(x*exp(x)-1.7*exp(1.7))", "1.7-0.1", "1.7+0.1"),
        ("1/(cos(x)-exp(x)/3)", 0.6935785408943306, 0.9935785408943305),
        ("1/(cos(x)-exp(x)/3)**2", 0.6935785408943306, 0.9935785408943305),
        ("1/(besselj(0,x)-x/3)**2", 1.4132569699720305, 1.8132569699720307),
    ],
)
def test_a_singularity_that_only_the_numbers_show_is_refused(expression, low, high):
    task = {"operation": "numeric_integral", "symbols": {"x": REAL}, "variable": "x", "bounds": [low, high]}
    with pytest.raises(ValueError):
        result(expression=expression, **task)
    with pytest.raises(ValueError):
        result(expression=f"I*({expression})", domain="complex", **task)


def test_a_sweep_over_a_few_values():
    found = result(
        operation="param_sweep", symbols={"q": REAL}, variable="q", range=[0, 3], n_points=4, expression="besselj(q, 2)"
    )
    assert found["n_points"] == 4
