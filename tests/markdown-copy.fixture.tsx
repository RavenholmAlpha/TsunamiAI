import { createRoot } from "react-dom/client";
import { MarkdownMessage } from "../src/renderer/MarkdownMessage.js";

let resolveWrite: (() => void) | undefined;
let rejectWrite: (() => void) | undefined;
Object.defineProperty(navigator, "clipboard", {
  configurable: true,
  value: {
    writeText: (text: string) =>
      new Promise<void>((resolve, reject) => {
        document.getElementById("received")!.textContent = text;
        resolveWrite = resolve;
        rejectWrite = () => reject(new Error("denied"));
      }),
  },
});
createRoot(document.getElementById("root")!).render(
  <>
    <button onClick={() => resolveWrite?.()}>Resolve clipboard</button>
    <button onClick={() => rejectWrite?.()}>Reject clipboard</button>
    <output id="received" />
    <MarkdownMessage
      content={'```js\nconsole.log("fixture");\n```'}
      language={location.search.includes("en-US") ? "en-US" : "zh-CN"}
    />
  </>,
);
