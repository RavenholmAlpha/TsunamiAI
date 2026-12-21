"""What a text must have in common with a question to count as an answer to it."""

from __future__ import annotations

import bisect
from collections.abc import Collection
import re

from .formulas import printed
from .normalization import light_singular, query_tokens, tokenize_for_fts
from .physics_terms import translated_terms

_BACK_MATTER = re.compile(
    r"^[^\w\n]*(?:[IVXLC\d]{1,5}\.?[ \t]+)?"
    r"(?:(?:Acknowledge?ments?|ACKNOWLEDGE?MENTS?)\b"
    r"|(?:References(?: and [Nn]otes)?|REFERENCES(?: AND NOTES)?|Bibliography|BIBLIOGRAPHY|参考文献|致谢)"
    r"[ \t]*[:.]?[ \t]*(?=$|\[?1\b))"
    r"(?![ .\t]*\d+[ \t]*$)",  # A line of a table of contents ends with a page number.
    re.MULTILINE,
)
_BACK_MATTER_TITLE = re.compile(_BACK_MATTER.pattern, re.IGNORECASE)
_APPENDIX = re.compile(r"^[^\w\n]*(?:Appendi(?:x|ces)|APPENDI(?:X|CES)|附录)\b", re.MULTILINE)
_REFERENCE = re.compile(r"^[ \t]*(?:\[\d{1,3}\]|\d{1,3}[.)]?[ \t]+[A-Z])", re.MULTILINE)
_CITATION = re.compile(
    r"\b(?:Phys|Rev|Lett|Nucl|arXiv|JETP|Proc|Opt|Commun|Sov|Mod|Math|Instrum|Nat|Sci|Ann|Plasmas|doi|pp|vol|eds?)\b"
    r"|\bJ\."
    r"|\(\s*(?:19|20)\d\d\s*\)"
    r"|\b(?:19|20)\d\d[,;.]"
)
# A page of references has some 20 to 30 of these per 1000 characters, other pages hardly ever 5.
_CITATIONS_PER_CHARACTER = 8 / 1000

# These say nothing about a subject.
_FUNCTION_WORDS = frozenset(
    "a about above after again all also am an and any are as at be because been before being below between both but "
    "by can continue could describe did do does done each explain few find for from further get give had has have he "
    "hello help her here hi his how i if in into is it its just let like list many may me might more most much must my "
    "no nor not now of off ok okay on once only open or other our out over own page please same save say see send she "
    "should show so some such summarize tell than thank thanks that the their them then there these they this those "
    "through to too translate under until up us use used using very want was we were what when where whether which while "
    "who whom whose why will with would write yes you your "
    # The form of an answer is no subject either.
    "arxiv csv doi excel html http https jpg json latex markdown matlab mathematica pdf png ppt python tex txt url word"
    .split()
)
_CHINESE_FUNCTION_CHARACTERS = frozenset("的了吗呢么这那哪请把被让是及以与其怎什")
# These are said of every subject or asked of a calculation and its figures, and so are letters and numbers.
_GENERAL_WORDS = frozenset(
    "absorption acceleration amplitude analysis axis breakdown brilliance calculation case code collision color condition "
    "conservation creation current density divergence divergent effect emission energy equation evolution experiment "
    "experimental figure file flux focused focusing font frequency function gaussian general imaging intensity label large "
    "legend limit line luminosity measurement method model modulation momentum new normalization number numerical "
    "oscillation paper parameter phase plot power probability process production propagation rate reflection result script "
    "simulation small spectra spectrum step study table theory threshold time title trajectory transition validity value "
    "wavelength yield".split()
)
# A title is short, and half a name says nothing in it: exotic states are no Volkov states.
_GENERAL_WORDS_OF_TITLES = _GENERAL_WORDS | frozenset(
    "angular approximation classical component constant correction degree diagram distribution expansion external factor "
    "finite high higher integral interaction light linear matrix mode nonlinear operator order particle point potential "
    "quantum radiation reduced shift solution source state strength structure system term wave".split()
)
_SYMBOL = re.compile(r"[a-z]|\d.*|chi|eta|mu|nu|phi|pi|psi|rho|tau|xi")
# These occur in most papers of this field.
_COMMON_OBJECTS = frozenset("beam electron field laser photon plasma positron pulse strong strong-field".split())
_COMMON_NAMES = frozenset("breit-wheeler compton qed thomson".split())


def _is_dense(citations: int, length: int) -> bool:
    return citations > max(length, 600) * _CITATIONS_PER_CHARACTER


def _without_references(text: str) -> str:
    """Cut a page where a list of references begins that has no heading or began on an earlier page."""
    citations = [match.start() for match in _CITATION.finditer(text)]
    for entry in _REFERENCE.finditer(text):
        start = entry.start()
        before = bisect.bisect_left(citations, start)
        if _is_dense(len(citations) - before, len(text) - start):
            return "" if _is_dense(before, start) else text[:start]
    return "" if _is_dense(len(citations), len(text)) else text


def main_text(block: dict) -> str:
    """Return the text of a block without acknowledgements and references."""
    text = block["text"]
    if (block.get("page_index_1based") or 1) > 1:
        text = _without_references(text)
    kept = []
    start = 0
    while heading := _BACK_MATTER.search(text, start):
        kept.append(text[start : heading.start()])
        appendix = _APPENDIX.search(text, heading.end())
        if appendix is None:
            return "\n".join(kept)
        start = appendix.start()
    return "\n".join([*kept, text[start:]])


def is_back_matter(title: str) -> bool:
    return _BACK_MATTER_TITLE.match(title) is not None


def _says_nothing(token: str) -> bool:
    return token in _FUNCTION_WORDS or not _CHINESE_FUNCTION_CHARACTERS.isdisjoint(token)


def _word(token: str) -> str:
    # A plural is looked up in both its forms but is one word, and so is a_0 = a0.
    return (light_singular(token) or token).replace("_", "")


def _chinese_characters(text: str) -> int:
    return sum("\u4e00" <= character <= "\u9fff" and not _says_nothing(character) for character in text)


class Question:
    """The words of a query, to tell which texts share more with it than a word any text could contain.

    A text answers it that shares two of its words, one that tells the subject, or all that it says in the
    language of the text.
    """

    def __init__(self, query: str, *, to_titles: bool = False):
        general_words = _GENERAL_WORDS_OF_TITLES if to_titles else _GENERAL_WORDS
        terms = translated_terms(query)
        self._tokens = set(query_tokens(query))
        self._words = {token: _word(token) for token in self._tokens if not _says_nothing(token)}
        if to_titles:
            # Letters and numbers are in the headings of every subject.
            self._words = {token: word for token, word in self._words.items() if not _SYMBOL.fullmatch(word)}
        words = set(self._words.values())
        names_of_terms = [
            [{*map(_word, tokenize_for_fts(name, is_query=True).split())} for name in term["target"].split(" / ")]
            for term in terms
        ]
        # The words of each name that the query has of a translated term.
        self._names_of_terms = [[name for name in names if name <= words] for names in names_of_terms]
        translated = {word for names in self._names_of_terms for name in names for word in name}
        typed = {_word(token) for token in tokenize_for_fts(printed(query), is_query=True).split() if token.isascii()}
        typed -= translated
        rest = query
        for term in terms:
            rest = rest.replace(term["source"], " ")

        general = {word for word in words if word in general_words or _SYMBOL.fullmatch(word)}
        abbreviations = {name.casefold() for name in re.findall(r"\b[A-Z]{2,}\b", query)}
        # Two Chinese characters are often the end of one word and the beginning of the next.
        short = {word for word in words if len(word) <= 3} - abbreviations
        self._telling = words - general - _COMMON_OBJECTS - _COMMON_NAMES - short
        # The number of a preprint names one paper.
        self._telling |= {word for word in words if re.fullmatch(r"\d{4}\.\d{4,5}", word)}
        # What the question says: each word typed in English, and each translated term by its names.
        said = [[{word}] for word in typed & words] + [names for names in self._names_of_terms if names]
        in_english = set().union(*(min(names, key=len) for names in said)) - general
        self.has_subject = bool(in_english)
        # 把 a_0 改成 5 names a symbol to change it and asks nothing about it.
        self.is_instruction = re.search("[把令]", query) is not None and in_english <= short
        in_chinese = {word for word in words if not word.isascii()}
        for only in (in_english, in_chinese):
            # The energy of a photon is more than the photon.
            if len(only) == 1 and not (only & _COMMON_OBJECTS and general & general_words):
                self._telling |= only
        if 2 * _chinese_characters(rest) > _chinese_characters(query):
            # A common word may be a part of one that the table does not know: 电子秤 is no electron.
            self._telling -= translated & _COMMON_OBJECTS
            if not in_english or self.is_instruction:
                # 把阈值改成 0.1 再跑一次 asks nothing about thresholds.
                said_in_passing = {word for word in general | short if word.isascii()}
                self._words = {token: word for token, word in self._words.items() if word not in said_in_passing}
        elif len(said) == 1 and len(typed) + len(terms) == 1:
            self._telling |= set().union(*(name for name in said[0] if len(name) == 1))

    def is_matched_by(self, text_tokens: Collection[str]) -> bool:
        if not self._words:
            return not self._tokens
        shared = {self._words[token] for token in self._words.keys() & text_tokens}
        for names in self._names_of_terms:
            if len(names) > 1:
                # The names of a term say the same: 实验 = experiment / experimental is one word in common.
                said = max(names, key=lambda name: len(name & shared))
                shared -= set().union(*names) - said
        return len(shared) > 1 or not shared.isdisjoint(self._telling)

    def is_about(self, block: dict, *, with_references: bool = False) -> bool:
        text = block["text"] if with_references else main_text(block)
        return self.is_matched_by(set(tokenize_for_fts(text).split()))

    def is_name_of(self, document: dict) -> bool:
        return self.is_matched_by(set(tokenize_for_fts(document["title"]).split()))

    def own_page(self, pages: list[dict]) -> dict | None:
        """Return the page of a paper that shares most with a translated question.

        None if the paper has less than half of the English words outside its references, or no page with enough of them.
        """
        asked = {token for token in self._words if token.isascii()}
        shared = [asked.intersection(tokenize_for_fts(main_text(page)).split()) for page in pages]
        if 2 * len(set().union(*shared)) < len(asked):
            return None
        best = max(range(len(pages)), key=lambda index: len(shared[index]))
        return pages[best] if self.is_matched_by(shared[best]) else None
