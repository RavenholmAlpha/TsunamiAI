/**
 * Puts formulas on the clipboard as LaTeX, `$…$` or `$$…$$`, and the text around them as the browser does. The browser
 * would copy all that KaTeX writes for one formula: the characters of its MathML, its source and its HTML,
 * "a2b\frac{a^2}{b}ba2".
 * The exported report contains the text of this function, so it must not use anything from outside.
 */
export function copyFormulasAsTex(event: ClipboardEvent): void {
  const selection = document.getSelection();
  if (event.defaultPrevented || !event.clipboardData) return;
  if (!selection?.rangeCount || selection.isCollapsed) return;
  const range = selection.getRangeAt(0).cloneRange();
  const [first, last] = [range.startContainer, range.endContainer].map(
    (node) => {
      const element = node instanceof Element ? node : node.parentElement;
      const formula = element?.closest(".katex");
      return formula?.closest(".katex-display") ?? formula;
    },
  );
  // A formula is taken whole, or left out if no character of it is selected: a triple click on a paragraph ends
  // within the formula below. U+200B is KaTeX's own filler.
  const seen = document.createRange();
  if (first) {
    seen.selectNodeContents(first.querySelector(".katex-html") ?? first);
    seen.setStart(range.startContainer, range.startOffset);
    if (/[^\s\u200b]/.test(seen.toString())) range.setStartBefore(first);
    else range.setStartAfter(first);
  }
  if (last) {
    seen.selectNodeContents(last.querySelector(".katex-html") ?? last);
    seen.setEnd(range.endContainer, range.endOffset);
    if (/[^\s\u200b]/.test(seen.toString())) range.setEndAfter(last);
    else range.setEndBefore(last);
  }
  const node = range.commonAncestorContainer;
  const common = node instanceof Element ? node : node.parentElement;
  if (!common) return;
  // Of a formula that is left out the browser would still copy the MathML, which nobody sees.
  const formulas = Array.from(common.querySelectorAll(".katex"));
  const some = formulas.some((formula) => range.intersectsNode(formula));
  if (!first && !last && !some) return;
  if (range.collapsed) {
    event.preventDefault();
    return;
  }

  // LaTeX has these environments, and \tag, for paragraphs, and others for what stands between $$ and $$. There it also
  // refuses blank lines, and a comment would take the closing dollar signs along.
  const inner: Record<string, string> = {
    align: "aligned",
    alignat: "alignedat",
    darray: "array",
    gather: "gathered",
    split: "aligned",
  };
  const texOf = (formula: Element) =>
    (formula.querySelector("annotation")?.textContent ?? "")
      .replace(/(\\[\s\S])|%.*/g, "$1")
      .replace(/\\(?:begin|end)\{equation\*?\}/g, "")
      .replace(
        /\\(begin|end)\{(align|alignat|darray|gather|split)\*?\}/g,
        (_, side, name) => `\\${side}{${inner[name]}}`,
      )
      .replace(
        /\\tag(\*?)\s*\{((?:[^{}]|\{[^{}]*\})*)\}/g,
        (_, star, name) => `\\qquad\\text{${star ? name : `(${name})`}}`,
      )
      .replace(/\n\s*\n/g, "\n")
      .trim();
  // innerText leaves out blanks at the ends of a paragraph, but not beside this character.
  const edge = "\u2060";

  // The copy stands apart from the page, so each element of it carries the styles on which its text depends.
  const copyOf = (element: Element): Element | string => {
    const style = getComputedStyle(element);
    const selectable =
      style.visibility === "visible" &&
      (style.userSelect ?? style.webkitUserSelect) !== "none";
    if (
      style.display === "none" ||
      element.matches("input, select, textarea, iframe, webview") ||
      (!selectable && element.matches("img"))
    )
      return "";
    const tex = element.matches(".katex-display, .katex") && texOf(element);
    if (tex) {
      const display = element.matches(".katex-display");
      const formula = document.createElement(display ? "p" : "span");
      formula.style.cssText = "white-space:pre-wrap;text-transform:none";
      formula.textContent = display ? `$$${tex}$$` : `$${tex}$`;
      return selectable ? formula : "";
    }
    const copy = element.matches("button")
      ? document.createElement("span")
      : (element.cloneNode(false) as HTMLElement);
    copy.removeAttribute("id");
    copy.removeAttribute("class");
    copy.style.cssText = `display:${style.display};white-space:${style.whiteSpace};text-transform:${style.textTransform}`;
    for (const node of element.childNodes) {
      if (!range.intersectsNode(node)) continue;
      if (node instanceof Element) copy.append(copyOf(node));
      else if (node instanceof Text && selectable) {
        const starts = node === range.startContainer;
        const ends = node === range.endContainer;
        const text = node.data.slice(
          starts ? range.startOffset : 0,
          ends ? range.endOffset : node.length,
        );
        copy.append((starts ? edge : "") + text + (ends ? edge : ""));
      }
    }
    return copy;
  };
  const copy = copyOf(
    common.matches("tr, tbody, thead, tfoot")
      ? (common.closest("table") ?? common)
      : common,
  );
  if (!(copy instanceof Element)) return;
  const html = copy.matches("table, ul, ol") ? copy.outerHTML : copy.innerHTML;
  event.clipboardData.setData("text/html", html.replaceAll(edge, ""));
  for (const image of copy.querySelectorAll("img")) {
    const title = document.createElement("span");
    title.style.cssText = image.style.cssText;
    title.textContent = image.alt;
    image.replaceWith(title);
  }
  // innerText knows the paragraphs, but only of an element that has a place on the page.
  const place = document.createElement("div");
  place.style.cssText = "position:fixed;left:-99999px;top:0;width:60em";
  place.append(copy);
  document.body.append(place);
  event.clipboardData.setData(
    "text/plain",
    place.innerText.replaceAll(edge, "").replaceAll("\u00a0", " "),
  );
  place.remove();
  event.preventDefault();
}
