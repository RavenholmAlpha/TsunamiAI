import { expect, it } from "vitest";
import {
  clearMatchingPrDraft,
  EMPTY_PR_DRAFT,
  readPrDraft,
  writePrDraft,
} from "../src/renderer/pullRequestDrafts.js";

it("scopes drafts and removes only the submitted version", () => {
  const entries = new Map<string, string>();
  const storage = {
    getItem: (key: string) => entries.get(key) ?? null,
    setItem: (key: string, value: string) => {
      entries.set(key, value);
    },
    removeItem: (key: string) => {
      entries.delete(key);
    },
  };
  const sent = { ...EMPTY_PR_DRAFT, title: "submitted" };
  writePrDraft(storage, "a", sent);
  writePrDraft(storage, "b", { ...sent, title: "other" });
  expect(clearMatchingPrDraft(storage, "a", sent)).toBe(true);
  expect(readPrDraft(storage, "a")).toEqual(EMPTY_PR_DRAFT);
  expect(readPrDraft(storage, "b").title).toBe("other");
  writePrDraft(storage, "a", { ...sent, title: "newer" });
  expect(clearMatchingPrDraft(storage, "a", sent)).toBe(false);
  expect(readPrDraft(storage, "a").title).toBe("newer");
});
it("rejects corrupt, oversized and inaccessible draft storage", () => {
  for (const raw of ["{broken", "null", "[]", '{"title":42}'])
    expect(() => readPrDraft({ getItem: () => raw }, "a")).toThrow(/invalid/);
  expect(() =>
    writePrDraft({ setItem: () => undefined }, "a", {
      ...EMPTY_PR_DRAFT,
      body: "x".repeat(200001),
    }),
  ).toThrow(/limits/);
  expect(() =>
    writePrDraft(
      {
        setItem: () => {
          throw new Error("quota");
        },
      },
      "a",
      EMPTY_PR_DRAFT,
    ),
  ).toThrow("quota");
});
