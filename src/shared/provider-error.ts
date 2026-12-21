import type { Language } from "./contracts.js";

interface Meaning {
  zh: readonly [what: string, advice: string];
  en: readonly [what: string, advice: string];
}

/** The first pattern that fits decides: a used-up quota is reported as 429, too. */
const MEANINGS: ReadonlyArray<readonly [RegExp, Meaning]> = [
  [
    /GOAL_BUDGET_EXCEEDED.+does not fit remaining tokens/,
    {
      zh: [
        "这个目标的 Token 预算用完了：剩下的额度不够再调用一次模型，每次调用都要预留模型的整个上下文长度。",
        "请在目标面板的“配置预算”里把 Tokens 调到下面 recommendedTotalTokens 的数值以上，然后继续。",
      ],
      en: [
        "The token budget of this goal is used up: what is left does not cover another call of the model, and every call reserves the whole context length of the model.",
        "Raise Tokens under “Configure budget” in the goal panel to at least recommendedTotalTokens below, then continue.",
      ],
    },
  ],
  [
    /GOAL_MODEL_UNREACHABLE/,
    {
      zh: [
        "连接不上模型服务，它的地址和原因见下。",
        "请检查网络、代理和服务地址，然后继续这个目标。",
      ],
      en: [
        "The model service cannot be reached; its address and the reason are given below.",
        "Check the network, the proxy and the base URL, then continue the goal.",
      ],
    },
  ],
  [
    /reached its output limit before/,
    {
      zh: [
        "模型还没开始写回答就达到了输出长度上限，多半都用在思考上了。",
        "请降低思考强度，或把问题拆小后再试。",
      ],
      en: [
        "The model reached its output limit before it began to answer, most likely by thinking.",
        "Choose a lower thinking level, or ask for less at a time.",
      ],
    },
  ],
  [
    /without producing a final assistant message/,
    {
      zh: ["模型没有给出回答。", "请再试一次，或换一个模型连接。"],
      en: [
        "The model gave no answer.",
        "Try again, or choose another model connection.",
      ],
    },
  ],
  [
    /\b402\b|insufficient[_ ](quota|balance|credit)|quota exceeded|usage limit|out of budget|billing/i,
    {
      zh: [
        "模型服务的余额或额度用完了。",
        "请在服务商处充值，或换一个模型连接。",
      ],
      en: [
        "The balance or quota of the model service is used up.",
        "Top it up with the provider, or choose another model connection.",
      ],
    },
  ],
  [
    /context[_ ](length|window)|maximum context|too many tokens|prompt is too long/i,
    {
      zh: [
        "这次对话超出了模型的上下文长度。",
        "请新建会话继续，或在设置中核对这个模型的上下文长度。",
      ],
      en: [
        "The conversation exceeds the context length of the model.",
        "Continue in a new session, or check the model's context length in the settings.",
      ],
    },
  ],
  [
    /\b401\b|unauthori[sz]ed|invalid[_ ]api[_ ]key|authentication|token_revoked|invalidated oauth/i,
    {
      zh: [
        "模型服务不接受当前的 API Key 或登录。",
        "请在设置的模型连接中检查，或重新登录。",
      ],
      en: [
        "The model service does not accept the API key or login.",
        "Check the model connection in the settings, or sign in again.",
      ],
    },
  ],
  [
    /\b403\b|forbidden/i,
    {
      zh: [
        "模型服务拒绝了这次请求：没有权限使用这个模型，或所在地区不受支持。",
        "请向服务商确认，或换一个模型连接。",
      ],
      en: [
        "The model service refused the request: no permission for this model, or the region is not supported.",
        "Ask the provider, or choose another model connection.",
      ],
    },
  ],
  [
    /\b404\b|model[_ ]not[_ ]found/i,
    {
      zh: [
        "模型服务找不到这个模型或地址。",
        "请在设置中检查 Model ID 和服务地址。",
      ],
      en: [
        "The model service does not know this model or address.",
        "Check the model ID and the base URL in the settings.",
      ],
    },
  ],
  [
    /\b429\b|rate.?limit|too many requests/i,
    {
      zh: ["请求太频繁，模型服务暂时限流。", "请稍后再试。"],
      en: [
        "The model service limits the rate of requests.",
        "Try again later.",
      ],
    },
  ],
  [
    /\b5\d\d\b|overloaded|service.?unavailable|server.?error|bad gateway/i,
    {
      zh: ["模型服务暂时出错或过载。", "请稍后再试。"],
      en: [
        "The model service has a temporary error or is overloaded.",
        "Try again later.",
      ],
    },
  ],
  [
    /connection|network|fetch failed|terminated|socket|premature close|timed? ?out|ECONN|ENOTFOUND|EAI_AGAIN|EPIPE/i,
    {
      zh: [
        "连接不上模型服务，或连接中途断开。",
        "请检查网络、代理和服务地址，然后再试。",
      ],
      en: [
        "The model service cannot be reached, or the connection broke off.",
        "Check the network, the proxy and the base URL, then try again.",
      ],
    },
  ],
];

const UNKNOWN: Meaning = {
  zh: ["模型没有完成这次回答。", "原因见下。"],
  en: ["The model did not complete its answer.", "The reason is given below."],
};

/** What an error of the model service means for the user, and what they can do. */
export function explainProviderError(
  message: string,
  language: Language,
): { what: string; advice: string } {
  const meaning =
    MEANINGS.find(([pattern]) => pattern.test(message))?.[1] ?? UNKNOWN;
  const [what, advice] = language === "zh-CN" ? meaning.zh : meaning.en;
  return { what, advice };
}
