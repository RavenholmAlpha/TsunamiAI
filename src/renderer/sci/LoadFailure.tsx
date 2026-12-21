import type { ReactNode } from "react";
import type { Language } from "../../shared/contracts.js";
import { describeFailure } from "../ui/TechnicalErrorDetails";
import type { Loaded } from "./libraryData";
import { explainKernelError } from "./libraryTaskText";

/** Says that something could not be loaded and why, and offers to try again. */
export function LoadFailure({
  loaded,
  what,
  language,
  children,
}: {
  loaded: Pick<Loaded<unknown>, "error" | "loading"> & { reload(): void };
  /** What could not be loaded, as the start of a sentence. */
  what: string;
  language: Language;
  children?: ReactNode;
}) {
  if (loaded.error === undefined) return null;
  const zh = language === "zh-CN";
  const reason = explainKernelError(
    describeFailure(loaded.error, language),
    language,
  ).replace(/[.。]$/, "");
  return (
    <div className="sci-notice-banner err sci-load-failure" role="alert">
      <span>
        {zh
          ? `${what}加载失败：${reason}。`
          : `${what} could not be loaded: ${reason}. `}
        {children}
      </span>
      <button
        type="button"
        className="sci-mini-btn"
        disabled={loaded.loading}
        onClick={loaded.reload}
      >
        {loaded.loading
          ? zh
            ? "正在重试…"
            : "Trying again…"
          : zh
            ? "重试"
            : "Try again"}
      </button>
    </div>
  );
}
