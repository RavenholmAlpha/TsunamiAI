import type { Language } from "../../shared/contracts";

/** What the Host refuses in everyday work, in words that say what to do next. */
const REASONS: ReadonlyArray<[pattern: RegExp, zh: string, en?: string]> = [
  [
    /^PLAN_APPROVAL_REQUIRED\b/,
    "这个会话里有一份计划还没有处理。请先在「计划审阅」中执行或拒绝它，再发送消息。",
    "A plan in this session has not been dealt with. Execute or reject it in “Plan review” before you send a message.",
  ],
  [
    /^PLAN_(?:CONFLICT|NOT_APPROVED)\b/,
    "计划已经变动。请查看当前版本后再决定。",
    "The plan has changed. Look at its current version before you decide.",
  ],
  [
    /^This session already has an active run$/,
    "这个会话正在运行任务。请等它结束，或者先停止它。",
  ],
  [
    /^This session is already preparing a run$/,
    "这个会话正在启动任务，请稍等。",
  ],
  [/^Runtime Host is stopping$/, "后台服务正在退出，请稍后再试。"],
  [
    /^(?:Select an enabled model before sending a message|No active model is configured)$/,
    "还没有可用的模型。请先选择一个已启用的模型。",
  ],
  [
    /^The model configuration changed\b/,
    "模型配置在发送之后有改动。请取消这条消息，检查模型后重新发送。",
  ],
  [/^Provider not found$/, "找不到这个模型配置，它可能已被删除。"],
  [
    /^Stop the running (?:agent|task) before\b/,
    "请先停止正在运行的任务，再试一次。",
  ],
  [
    /^File changed on disk since it was opened$/,
    "文件打开之后在磁盘上被改动过。请重新打开后再保存。",
  ],
  [/^Nothing to commit$/, "没有可以提交的更改。"],
  [/^Source file not found: /, "找不到这个文件，它可能已被移动或删除。"],
];

/** A refusal of the Host in the language of the window; undefined if it has no wording here. */
export function hostReason(
  reason: string,
  language: Language,
): string | undefined {
  const known = REASONS.find(([pattern]) => pattern.test(reason));
  return known?.[language === "zh-CN" ? 1 : 2];
}

/** The Host does not start anything while a plan of the session waits. */
export function waitsForPlan(reason: string | undefined): boolean {
  return reason?.startsWith("PLAN_APPROVAL_REQUIRED") ?? false;
}
