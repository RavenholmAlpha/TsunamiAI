import { expect, it } from "vitest";
import { explainProviderError } from "../src/shared/provider-error.js";

it.each([
  ['401: {"message":"Incorrect API key provided"}', "API Key"],
  ['402: {"message":"Insufficient Balance"}', "余额"],
  ['429: {"code":"insufficient_quota"}', "余额"],
  ["You have hit your ChatGPT usage limit (plus plan).", "额度"],
  ["403: region not supported", "没有权限"],
  ['404: {"message":"The model `gpt-9` does not exist"}', "Model ID"],
  ["400: maximum context length is 32768 tokens", "上下文长度"],
  ["429: Too Many Requests", "请求太频繁"],
  ["500: internal error", "暂时出错"],
  ["529: overloaded_error", "暂时出错"],
  ["Connection error.", "网络"],
  ["terminated", "网络"],
  ["Engine RPC process ended with code 1", "没有完成"],
  [
    "The model reached its output limit before it wrote an answer (finish reason: length)",
    "输出长度上限",
  ],
  [
    "Engine settled without producing a final assistant message",
    "没有给出回答",
  ],
  // What the budget of a goal answers in place of the model.
  [
    '503: {"message":"GOAL_MODEL_UNREACHABLE: http://127.0.0.1:1234: connect ECONNREFUSED 127.0.0.1:1234"}',
    "连接不上模型服务",
  ],
  [
    '400: {"message":"GOAL_BUDGET_EXCEEDED: {\\"reason\\":\\"declared context bound does not fit remaining tokens\\"}"}',
    "预算用完了",
  ],
])("says what %s means", (message, meaning) => {
  const { what, advice } = explainProviderError(message, "zh-CN");
  expect(what + advice).toContain(meaning);
  const english = explainProviderError(message, "en-US");
  expect(english.what + english.advice).not.toMatch(/[一-龥]/);
});
