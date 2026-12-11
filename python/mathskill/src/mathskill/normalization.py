"""Search-projection text normalization and CJK/math-identifier tokenization.

Normalization strictly targets rebuildable search/embedding projections;
immutable source quotations in catalog/blocks are never modified.
"""

from __future__ import annotations

import re

LIGATURE_MAP = str.maketrans(
    {
        "\ufb00": "ff",
        "\ufb01": "fi",
        "\ufb02": "fl",
        "\ufb03": "ffi",
        "\ufb04": "ffl",
        "\u2013": "-",
        "\u2014": "-",
        "\u2212": "-",
    }
)

# High-precision repair pairs observed in CFF/Type1 arXiv & journal physics PDFs
# (e.g. "fundame ntal", "qua ntum", "trajec tory") without merging separate words/symbols.
BROKEN_STEM_PATTERNS: tuple[tuple[re.Pattern[str], str], ...] = tuple(
    (re.compile(pattern, re.IGNORECASE), replacement)
    for pattern, replacement in (
        (r"\bfundame\s+ntal\b", "fundamental"),
        (r"\bqua\s+ntum\b", "quantum"),
        (r"\btrajec\s+tory\b", "trajectory"),
        (r"\btrajec\s+tories\b", "trajectories"),
        (r"\brelativis\s+tic\b", "relativistic"),
        (r"\belec\s+tron(s?)\b", r"electron\1"),
        (r"\belectro\s+magnetic\b", "electromagnetic"),
        (r"\binten\s+sit(y|ies)\b", r"intensit\1"),
        (r"\binterac\s+tion(s?)\b", r"interaction\1"),
        (r"\bpolari\s+zation\b", "polarization"),
        (r"\bapproxi\s+mation(s?)\b", r"approximation\1"),
        (r"\boscilla\s+tory\b", "oscillatory"),
        (r"\bradia\s+tion\b", "radiation"),
        (r"\bhar\s+monic(s?)\b", r"harmonic\1"),
        (r"\bmonochro\s+matic\b", "monochromatic"),
        (r"\basymp\s+totic(s?)\b", r"asymptotic\1"),
        (r"\bortho\s+gonal(ity)?\b", r"orthogonal\1"),
        (r"\bcomplete\s+ness\b", "completeness"),
        (r"\bdiﬀer\s+ential\b", "differential"),
        (r"\bdiffer\s+ential\b", "differential"),
    )
)

# Domain/object surface nouns stripped when auto-generating an abstract method query
SURFACE_OBJECT_STOPWORDS = {
    "qed",
    "sfqed",
    "strong-field",
    "strong",
    "field",
    "fields",
    "electron",
    "electrons",
    "positron",
    "positrons",
    "photon",
    "photons",
    "laser",
    "lasers",
    "pulse",
    "pulses",
    "compton",
    "thomson",
    "breit-wheeler",
    "breit",
    "wheeler",
    "plasma",
    "plasmas",
    "beam",
    "beams",
    "crystal",
    "nuclear",
    "muon",
    "pion",
    "tweezers",
    "optical",
    "acoustic",
    "电子",
    "正电子",
    "光子",
    "激光",
    "康普顿",
    "强场",
    "等离子体",
}

TOKEN_RE = re.compile(
    r"[A-Za-z][A-Za-z0-9_]*(?:-[A-Za-z0-9_]+)*"
    r"|[0-9]+(?:\.[0-9]+)?"
    r"|[\u4e00-\u9fff]+"
)


def normalize_for_search(text: str) -> str:
    """Repair PDF extraction artifacts for indexing without mutating original quotes."""
    if not text:
        return ""
    out = text.translate(LIGATURE_MAP)
    # Rejoin hyphenated line breaks between lowercase ASCII letters (e.g. "electro-\nmagnetic")
    out = re.sub(r"([a-z]{2,})-\s*\n\s*([a-z]{2,})", r"\1\2", out)
    # Repair known CFF/arXiv broken intra-word spaces
    for pattern, repl in BROKEN_STEM_PATTERNS:
        out = pattern.sub(repl, out)
    # Normalize runs of whitespace
    out = re.sub(r"[ \t\r\f\v]+", " ", out)
    return out.strip()


def _cjk_grams(run: str, *, is_query: bool) -> list[str]:
    if len(run) == 1:
        return [run]
    bigrams = [run[i : i + 2] for i in range(len(run) - 1)]
    if is_query:
        return bigrams
    # Index both unigrams and bigrams so 1-char and multi-char CJK queries both hit cleanly.
    return list(run) + bigrams


def _light_singular(word: str) -> str | None:
    """Conservative math/English plural stemmer that never touches underscore identifiers."""
    if "_" in word or not word.isalpha() or len(word) < 5:
        return None
    if word.endswith("ices") and len(word) >= 7:
        # matrices -> matrix, vortices -> vortex
        if word.startswith("matr"):
            return word[:-4] + "ix"
        if word.startswith("vort") or word.startswith("vert") or word.startswith("ind"):
            return word[:-4] + "ex"
    if word.endswith("ies") and len(word) >= 6:
        return word[:-3] + "y"
    if word.endswith("s") and not word.endswith(("ss", "us", "is")):
        return word[:-1]
    return None


def tokenize_for_fts(text: str, *, is_query: bool = False) -> str:
    """Emit whitespace-separated tokens preserving math identifiers and CJK n-grams."""
    normalized = normalize_for_search(text).casefold()
    tokens: list[str] = []
    for match in TOKEN_RE.finditer(normalized):
        chunk = match.group(0)
        if "\u4e00" <= chunk[0] <= "\u9fff":
            tokens.extend(_cjk_grams(chunk, is_query=is_query))
        else:
            tokens.append(chunk)
            singular = _light_singular(chunk)
            if singular and singular != chunk:
                tokens.append(singular)
            # For hyphenated compound terms like "jacobi-anger" (not underscore identifiers!),
            # also index subparts during document indexing while preserving exact compound token.
            if "-" in chunk and not is_query:
                for part in chunk.split("-"):
                    if len(part) >= 2:
                        tokens.append(part)
                        part_sing = _light_singular(part)
                        if part_sing and part_sing != part:
                            tokens.append(part_sing)
    return " ".join(tokens)


def token_set(text: str) -> set[str]:
    """Return normalized token set for fast lexical overlap / MMR calculations."""
    toks = tokenize_for_fts(text, is_query=True).split()
    return {t for t in toks if len(t) > 1 or ("\u4e00" <= t[0] <= "\u9fff")}


def decontextualize_query(raw_query: str) -> str:
    """Strip concrete physical object nouns to form a fallback structural method query."""
    normalized = normalize_for_search(raw_query)
    words = normalized.split()
    kept = []
    for w in words:
        clean = w.strip(",.;:()[]{}").casefold()
        if clean and clean not in SURFACE_OBJECT_STOPWORDS:
            kept.append(w)
    result = " ".join(kept).strip()
    return result if result else normalized
