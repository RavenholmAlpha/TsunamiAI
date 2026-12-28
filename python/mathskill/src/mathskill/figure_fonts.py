"""Chinese text in Matplotlib figures, which its own fonts would draw as boxes.

The source of this module is also copied into the helpers of every script that draws, so it uses
nothing else of this package.
"""

# The first one that is installed is used for what DejaVu Sans does not have.
CHINESE_FONTS = (
    "PingFang SC",
    "Hiragino Sans GB",
    "Heiti TC",
    "Songti SC",
    "Arial Unicode MS",
    "Microsoft YaHei",
    "SimHei",
    "Noto Sans CJK SC",
    "WenQuanYi Micro Hei",
)


class _ChineseInMath:
    """What mathtext asks for a character that none of its fonts has.

    A label with a formula in it is drawn by mathtext as a whole, which ignores font.family.
    """

    def __init__(self, family):
        self.family = family

    def _get_glyph(self, _fontname, _font_class, symbol):
        from matplotlib.font_manager import findfont, get_font

        font = get_font(findfont(self.family))
        if len(symbol) == 1 and font.get_char_index(ord(symbol)):
            return font, ord(symbol), False
        return get_font(findfont("DejaVu Sans")), ord("\N{CURRENCY SIGN}"), False  # what mathtext draws itself


def use_chinese_fonts():
    import logging

    import matplotlib
    from matplotlib import _mathtext
    from matplotlib.font_manager import fontManager

    installed = {font.name for font in fontManager.ttflist}
    normal_weight = {
        font.name for font in fontManager.ttflist if font.weight in (400, "normal", "regular")
    }
    family = next((name for name in CHINESE_FONTS if name in normal_weight), None) or next(
        (name for name in CHINESE_FONTS if name in installed), None
    )
    validators = matplotlib.rcParams.validate
    if not family or hasattr(validators["font.family"], "chinese"):
        return
    validate = validators["font.family"]

    def with_chinese(families):
        """Keep the Chinese font behind what a script or a style sheet chooses, also rcdefaults()."""
        families = validate(families)
        return families if family in families else [*families, family]

    def once(record, _seen=set()):
        # Matplotlib says with every text it draws that a font is not installed.
        message = record.getMessage()
        # Some system CJK fonts (e.g. macOS Hiragino Sans GB) ship W3=300 rather than normal=400.
        if message.startswith("findfont: Failed to find font weight ") and f"for {family}," in message:
            return False
        return not message.startswith("findfont:") or not (message in _seen or _seen.add(message))

    with_chinese.chinese = family
    validators["font.family"] = with_chinese
    logging.getLogger("matplotlib.font_manager").addFilter(once)
    matplotlib.rcParams["font.family"] = ["DejaVu Sans"]
    _mathtext.StixFonts._fallback_font = _ChineseInMath(family)  # these are the last that mathtext tries
