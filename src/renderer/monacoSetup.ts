import * as monaco from "monaco-editor";
import EditorWorker from "monaco-editor/editor/editor.worker.js?worker";
import CssWorker from "monaco-editor/language/css/css.worker.js?worker";
import HtmlWorker from "monaco-editor/language/html/html.worker.js?worker";
import JsonWorker from "monaco-editor/language/json/json.worker.js?worker";
import TsWorker from "monaco-editor/language/typescript/ts.worker.js?worker";

self.MonacoEnvironment = {
  getWorker(_workerId: string, label: string) {
    if (label === "json") return new JsonWorker();
    if (label === "css" || label === "scss" || label === "less")
      return new CssWorker();
    if (label === "html" || label === "handlebars" || label === "razor")
      return new HtmlWorker();
    if (label === "typescript" || label === "javascript") return new TsWorker();
    return new EditorWorker();
  },
};

// Project files are opened one at a time without a tsconfig, so cross-file
// imports can't resolve; keep syntax errors but drop "cannot find module".
for (const defaults of [
  monaco.typescript.typescriptDefaults,
  monaco.typescript.javascriptDefaults,
]) {
  defaults.setDiagnosticsOptions({
    noSemanticValidation: true,
    noSyntaxValidation: false,
  });
  defaults.setCompilerOptions({
    target: monaco.typescript.ScriptTarget.ESNext,
    module: monaco.typescript.ModuleKind.ESNext,
    moduleResolution: monaco.typescript.ModuleResolutionKind.NodeJs,
    jsx: monaco.typescript.JsxEmit.Preserve,
    allowJs: true,
    allowNonTsExtensions: true,
  });
}

// Register scientific LaTeX & BibTeX Monarch syntax highlighting
if (!monaco.languages.getLanguages().some((l) => l.id === "latex")) {
  monaco.languages.register({
    id: "latex",
    extensions: [".tex", ".ltx", ".sty", ".cls"],
    aliases: ["LaTeX", "TeX", "latex", "tex"],
  });
  monaco.languages.setMonarchTokensProvider("latex", {
    tokenizer: {
      root: [
        [/%.*$/, "comment"],
        [/\$\$/, { token: "string.math", next: "@displayMath" }],
        [/\$/, { token: "string.math", next: "@inlineMath" }],
        [/\\(?:begin|end)\{[^}]+\}/, "keyword"],
        [
          /\\(?:section|subsection|subsubsection|chapter|label|ref|eqref|cite|usepackage|documentclass)\b/,
          "type.identifier",
        ],
        [/\\[a-zA-Z@]+\*?/, "keyword"],
        [/[{}[\]()]/, "delimiter.bracket"],
        [/\d+(?:\.\d+)?/, "number"],
      ],
      inlineMath: [
        [/\$/, { token: "string.math", next: "@pop" }],
        [/\\[a-zA-Z]+/, "keyword"],
        [/[^$\\]+/, "string.math"],
      ],
      displayMath: [
        [/\$\$/, { token: "string.math", next: "@pop" }],
        [/\\[a-zA-Z]+/, "keyword"],
        [/[^$\\]+/, "string.math"],
      ],
    },
  });
}

if (!monaco.languages.getLanguages().some((l) => l.id === "bibtex")) {
  monaco.languages.register({
    id: "bibtex",
    extensions: [".bib"],
    aliases: ["BibTeX", "bibtex"],
  });
  monaco.languages.setMonarchTokensProvider("bibtex", {
    tokenizer: {
      root: [
        [/%.*$/, "comment"],
        [/@[a-zA-Z]+/, "keyword"],
        [/[a-zA-Z_-]+(?=\s*=)/, "attribute.name"],
        [/"([^"\\]|\\.)*"/, "string"],
        [/[{}(),=]/, "delimiter"],
        [/\d+/, "number"],
      ],
    },
  });
}

export { monaco };
