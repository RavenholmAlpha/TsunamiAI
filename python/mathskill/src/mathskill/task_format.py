"""One spelling for the tasks of compute.

Every operation has fields of its own, and models mix them up: limits for bounds, one range per variable, a
dimension among the assumptions. What can have only one meaning is rewritten here. Everything else stays as
it is, for the checks of the operation, which name the mistake.
"""

from __future__ import annotations

import re
from typing import Any

# The field that holds the range of an operation, and how to write it.
RANGE_FIELD = {"integrate": "limits", "numeric_integral": "bounds", "series_sum": "limits", "qmc_integrate": "bounds"}
USAGE = {
    "integrate": 'limits: ["0", "1"] beside its variable, or integrations: [{"variable": "x", "limits": ["0", "1"]}, ...] for several',
    "numeric_integral": 'bounds: [0, 1] beside its variable, or integrations: [{"variable": "x", "bounds": [0, 1]}, ...] for several',
    "series_sum": 'limits: ["0", "oo"] beside its one variable',
    "qmc_integrate": 'variables: ["x", "y"] with bounds: [[0, 1], [0, 1]]',
}
RANGE_NAMES = ("limits", "bounds", "range", "ranges")
STEP_NAMES = ("integrations", "integrals", "axes", "variables")
# What an integral without limits may have. Any other field could be meant as its limits.
PLAIN_FIELDS = {
    "operation", "expression", "variable", "symbols", "parameters", "domain", "task_id", "source_blocks", *STEP_NAMES,
    "description", "note", "notes", "purpose", "title", "comment", "epsabs", "epsrel", "tolerance",
}

Range = tuple[str, Any, Any]


def normalize_task(task: dict) -> dict:
    task = dict(task)
    operation = task.get("operation")
    if operation == "dimensional_check" and "symbol_dimensions" not in task and "dimensions" in task:
        task["symbol_dimensions"] = task.pop("dimensions")
    _symbols(task)
    if operation in ("equivalence", "dimensional_check"):
        for side, other in (("left", "lhs"), ("right", "rhs")):
            if side not in task and other in task:
                task[side] = task.pop(other)
    if operation in RANGE_FIELD:
        _ranges(task, operation)
    return task


def _symbols(task: dict) -> None:
    """Assumptions as words, and a dimension beside them."""
    symbols = task.get("symbols")
    if isinstance(symbols, list) and all(isinstance(name, str) for name in symbols):
        symbols = {name: {} for name in symbols}
    if not isinstance(symbols, dict):
        return
    declared, dimensions = {}, {}
    for name, words in symbols.items():
        if isinstance(words, str):
            words = re.split(r"[\s,]+", words.strip())
        if isinstance(words, list) and all(isinstance(word, str) for word in words):
            words = {word: True for word in words}
        if isinstance(words, dict) and "dimension" in words and task.get("operation") == "dimensional_check":
            words = dict(words)
            dimensions[name] = words.pop("dimension")
        declared[name] = words
    if dimensions and isinstance(task.get("symbol_dimensions", {}), dict):
        task["symbol_dimensions"] = {**dimensions, **task.get("symbol_dimensions", {})}
    task["symbols"] = declared


def _ranges(task: dict, operation: str) -> None:
    """The variables and their ranges in the usual form. No range is dropped, and none is overlooked."""
    field = RANGE_FIELD[operation]
    if operation == "series_sum" and "variable" not in task and "index" in task:
        task["variable"] = task.pop("index")
    names = task.get("variables")
    if not (isinstance(names, list) and names and all(isinstance(name, str) for name in names)):
        names = [task["variable"]] if isinstance(task.get("variable"), str) else None
    steps = task.get("integrations")
    usual = operation in ("integrate", "numeric_integral") and isinstance(steps, list) and bool(steps) and all(
        isinstance(step, dict) and isinstance(step.get("variable"), str)
        and (isinstance(step.get(field), list) or set(step) <= {"variable", field})
        for step in steps
    )
    given = _given(task, field, names)
    ranges = next((ranges for _, _, ranges in given if ranges), None)
    if usual:
        variables = [step["variable"] for step in steps]
    elif ranges:
        variables = [name for name, _, _ in ranges]
    else:
        if given:
            raise ValueError(f"{given[0][0]!r} is not clear: {operation} takes {USAGE[operation]}")
        unknown = sorted(name for name, value in task.items() if value is not None and name not in PLAIN_FIELDS)
        if unknown and operation == "integrate":
            raise ValueError(
                f"integrate has no field {unknown[0]!r}: it takes {USAGE[operation]}, and without them gives an antiderivative"
            )
        return
    declared = task.get("symbols") if isinstance(task.get("symbols"), dict) else {}
    others = {name for _, mentioned, _ in given for name in mentioned if name in declared}.union(names or ()) - set(variables)
    if others or (operation == "series_sum" and len(variables) > 1):
        mentioned = ", ".join(sorted(others.union(variables)))
        raise ValueError(f"the ranges of {mentioned} do not fit together: {operation} takes {USAGE[operation]}")
    if usual:
        return
    for name in (*RANGE_NAMES, *STEP_NAMES, "lower", "upper", "variable"):
        task.pop(name, None)
    if operation == "qmc_integrate":
        task["variables"] = variables
        task[field] = [[low, high] for _, low, high in ranges]
    elif len(ranges) == 1:
        task["variable"], low, high = ranges[0]
        task[field] = [low, high]
    else:
        task["integrations"] = [{"variable": name, field: [low, high]} for name, low, high in ranges]


def _given(task: dict, field: str, names: list[str] | None) -> list[tuple[str, list[str], list[Range] | None]]:
    """Every field with ranges, the one of the operation first, with the variables in it and the ranges if they are clear."""
    fields = (field, *(name for name in RANGE_NAMES if name != field))
    plain = []
    for name in (name for name in fields if task.get(name) is not None):
        ranges = _ranges_in(task[name], names)
        if ranges and names and {variable for variable, _, _ in ranges} != set(names):
            ranges = None
        plain.append((name, _mentioned(task[name]), ranges))
    listed = []
    for name in STEP_NAMES:
        steps = task.get(name)
        if steps is None or (isinstance(steps, list) and all(isinstance(step, str) for step in steps)):
            continue
        ranges = [_range_of(step, fields) for step in steps] if isinstance(steps, list) else [None]
        listed.append((name, _mentioned(steps), None if None in ranges else ranges))
    ends = [name for name in ("lower", "upper") if task.get(name) is not None]
    if ends:
        clear = names and len(names) == 1 and len(ends) == 2
        listed.append((ends[0], [], [(names[0], task["lower"], task["upper"])] if clear else None))
    own = 1 if task.get(field) is not None else 0
    return [*plain[:own], *listed, *plain[own:]]


def _mentioned(value: Any) -> list[str]:
    """The names of variables in a field with ranges."""
    if isinstance(value, dict):
        return [name for name in value if isinstance(name, str)]
    items = value if isinstance(value, (list, tuple)) else []
    names = [_name(item) if isinstance(item, dict) else item[0] if isinstance(item, (list, tuple)) and item else None for item in items]
    return [name for name in names if isinstance(name, str)]


def _pair(value: Any) -> tuple[Any, Any] | None:
    """[0, 1] or {"lower": 0, "upper": 1}."""
    if isinstance(value, dict) and set(value) == {"lower", "upper"}:
        return value["lower"], value["upper"]
    if isinstance(value, (list, tuple)) and len(value) == 2 and not any(isinstance(end, (list, tuple, dict)) for end in value):
        return value[0], value[1]
    return None


def _ranges_in(value: Any, names: list[str] | None) -> list[Range] | None:
    """["x", 0, 1], [["x", 0, 1], ...], {"x": [0, 1], ...}, and with names [0, 1] or [[0, 1], ...]."""
    pair = _pair(value)
    if pair and names and len(names) == 1:
        return [(names[0], *pair)]
    if isinstance(value, dict):
        found = [(name, _pair(ends)) for name, ends in value.items()]
    elif isinstance(value, (list, tuple)) and value:
        items = [value] if len(value) == 3 and isinstance(value[0], str) else value
        if all(isinstance(item, (list, tuple)) and len(item) == 3 and isinstance(item[0], str) for item in items):
            found = [(item[0], _pair(item[1:])) for item in items]
        elif names and len(names) == len(items):
            found = [(name, _pair(item)) for name, item in zip(names, items)]
        else:
            return None
    else:
        return None
    if not found or any(ends is None for _, ends in found) or len({name for name, _ in found}) < len(found):
        return None
    return [(name, *ends) for name, ends in found]


def _name(step: dict) -> Any:
    return next((step[key] for key in ("variable", "name", "symbol") if key in step), None)


def _range_of(step: Any, fields: tuple[str, ...]) -> Range | None:
    if isinstance(step, (list, tuple)):
        found = _ranges_in(step, None)
        return found[0] if found and len(found) == 1 else None
    name = _name(step) if isinstance(step, dict) else None
    if not isinstance(name, str):
        return None
    for field in fields:
        found = _ranges_in(step.get(field), [name])
        if found and found[0][0] == name:
            return found[0]
    return (name, step["lower"], step["upper"]) if "lower" in step and "upper" in step else None
