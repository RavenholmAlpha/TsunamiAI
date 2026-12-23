import { createRoot } from "react-dom/client";
import { MarkdownMessage } from "../src/renderer/MarkdownMessage.js";
import { copyFormulasAsTex } from "../src/shared/copy-formulas.js";

document.addEventListener("copy", copyFormulasAsTex);
const content = String.raw`设 $\frac{a^2}{b}$ 为振幅，**于是**

$$\int_0^1 x\,dx = \tfrac12$$

- 能级 $E_n$
- 动量

没有公式的一段：

$$E = mc^2$$`;
createRoot(document.getElementById("root")!).render(
  <MarkdownMessage content={content} language="zh-CN" />,
);
