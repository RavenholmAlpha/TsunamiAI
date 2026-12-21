"""The formulas of a query as the text of a PDF has them, of which the search index knows only letters and numbers."""

from __future__ import annotations

from html.entities import html5
import re
import unicodedata

# HTML calls Greek letters and most signs what LaTeX calls them. Any other command only says how to print.
_COMMANDS = {"cdot": "·", "infty": "∞", "partial": "∂", "sqrt": "√", "to": "→"} | {
    name: name for name in "cos cosh det exp lim ln log max min sin sinh tan tanh".split()
}
_GREEK = "alpha beta gamma delta epsilon eta theta kappa lambda mu nu xi pi rho sigma tau phi chi psi omega".split()
_SPELLED_OUT = re.compile(rf"(?<![A-Za-z])(d?)({'|'.join([*_GREEK, *map(str.title, _GREEK), 'hbar'])})(?![a-z])")
# Next to a sign a letter that is spelled out is meant as a symbol: chi_e, omega' = 1, p_mu, dP/domega.
_SYMBOL = re.compile(rf"{_SPELLED_OUT.pattern}(?=[_^'(]|\s*[=<>≪≫≤≥∼*/])|(?<=[_^=<>*/]){_SPELLED_OUT.pattern}")
_TYPED = {">>": "≫", "<<": "≪", ">=": "≥", "<=": "≤", "->": "→", "~": "∼", "−": "-"}
# Ordinary text has no index, power, relation or Greek letter but π, nor anything like J(z) and dP/dt.
_SIGN = re.compile(r"[_^=<>≪≫≲≳≤≥≃≈∝∼·\u0370-\u03bfρ-\u03ff]|(?<![A-Za-z])(?:[A-Za-z]{1,2}\([A-Za-z]|d[A-Za-z]{1,2}/d)")
_PART = re.compile(r"[^\s,;，。；：？！、\u4e00-\u9fff]+")
_ATOM = re.compile(r"\d+(?:\.\d+)?|[A-Za-z]+|\S")
# The same sign in other fonts, and what some fonts leave of it.
_PRINTED_AS = {
    "-": "[-−–]", "'": "['′’]", "*": "[*∗⋆]", "l": "[lℓ]", "μ": "[μµ]", "ε": "[εϵǫ]", "φ": "[φϕ]", "θ": "[θϑ]",
    "Δ": "[Δ∆]", "ħ": "(?:ℏ|ħ|¯h)", "∼": "[∼~≃≈]", ">": "[>≳≥≫]", "≳": "[≳≥>&]", "≫": "(?:≫|>>)", "≪": "(?:≪|<<)",
    "/": r"(?:/|\s)", "·": "[·⋅.]", "√": "√?",
}  # fmt: skip


def _characters(text: str) -> str:
    """Write the commands of LaTeX, and letters that are spelled out, as characters, and a formula without blanks."""

    def letter(name: re.Match) -> str:
        prefix, spelled = (group for group in name.groups() if group is not None)
        return prefix + html5[spelled + ";"]

    def command(name: re.Match) -> str:
        return _COMMANDS.get(name[1]) or html5.get(name[1] + ";", "")

    text = re.sub(r"\\([A-Za-z]+)(?: (?=[A-Za-z]\b))?", command, text.replace("}{", "}/{"))
    text = re.sub(r"\\[^A-Za-z]|\$", " ", text)
    text = re.sub("[²³¹⁰-₟]+", lambda index: f"^{{{unicodedata.normalize('NFKC', index[0])}}}", text)
    for typed, sign in _TYPED.items():
        text = text.replace(typed, sign)
    text = re.sub(r"\{[^{}]*\}", lambda group: _SPELLED_OUT.sub(letter, group[0]).replace(" ", ""), text)
    text = re.sub(r"\s*([=<>≪≫≲≳≤≥≃≈∝∼→×·/])\s*", r"\1", _SYMBOL.sub(letter, text))
    text = re.sub(r"(?<![A-Za-z]{3})\s+([-+*])\s+(?![A-Za-z]{3})", r"\1", text)
    return re.sub(r"(?<=[\d}]) (?=[A-Za-z]{1,2}[/^])", "", text)  # 10^{22} W/cm^2


def printed(query: str) -> str:
    r"""Return a query with a_0, 10^{22} and J_n as the index has them: a0, 1022 and Jn."""
    return re.sub(r"[_^{}]", "", unicodedata.normalize("NFKC", _characters(query)))


def _pattern(formula: str) -> re.Pattern[str] | None:
    # In the text of a PDF there may be a blank or a line break at an index, a power and a sign.
    atoms = _ATOM.findall(unicodedata.normalize("NFKC", re.sub(r"[_^{}]", " ", formula.strip(".:|=<>≪≫≤≥"))))
    if len(atoms) < 2:
        return None  # A letter alone is on every page.
    parts = [_PRINTED_AS.get(atom) or re.escape(atom) for atom in atoms]
    if re.match("[A-Za-z0-9]", atoms[0]):
        # A pattern that begins with this condition takes ten times as long.
        parts[0] += f"(?<![A-Za-z0-9]{parts[0]})"
    if re.match("[A-Za-z0-9]", atoms[-1]):
        parts[-1] += r"(?![A-Za-z0-9]|\.\d)"
    return re.compile(r"\s*".join(parts))


def formulas_in(query: str) -> tuple[list[re.Pattern[str]], str]:
    """Return how the formulas of a query are printed, and what else the query says."""
    patterns = []

    def formula(part: re.Match) -> str:
        pattern = _pattern(part[0]) if _SIGN.search(part[0]) else None
        if pattern is None:
            return part[0]
        patterns.append(pattern)
        return " "

    rest = _PART.sub(formula, _characters(query))
    return patterns, rest
