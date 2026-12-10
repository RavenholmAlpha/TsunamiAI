import { expect, it } from "vitest";
import { RequestBudget } from "../src/runtime/request-budget.js";

it.each([NaN, Infinity, -Infinity, -1, 0.5, Number.MAX_SAFE_INTEGER + 1])(
  "rejects invalid concurrency limit %s in either lane",
  (limit) => {
    expect(() => new RequestBudget(limit, 1)).toThrow(RangeError);
    expect(() => new RequestBudget(1, limit)).toThrow(RangeError);
  },
);

it("allows either lane to be disabled without affecting the other", () => {
  const noOrdinary = new RequestBudget(0, 1);
  expect(noOrdinary.acquire("snapshot")).toBeUndefined();
  const control = noOrdinary.acquire("approve")!;
  expect(control).toBeTypeOf("function");
  expect(noOrdinary.acquire("abortRun")).toBeUndefined();
  control();
  expect(noOrdinary.acquire("cancelQueuedMessage")).toBeTypeOf("function");
  expect(noOrdinary.acquire("snapshot")).toBeUndefined();
  const noControl = new RequestBudget(1, 0);
  expect(noControl.acquire("approve")).toBeUndefined();
  const ordinary = noControl.acquire("snapshot")!;
  expect(ordinary).toBeTypeOf("function");
  ordinary();
  expect(noControl.acquire("abortRun")).toBeUndefined();
  expect(noControl.acquire("snapshot")).toBeTypeOf("function");
});

it("reserves separately bounded approval/cancellation slots and releases once", () => {
  const budget = new RequestBudget(1, 1);
  const release = budget.acquire("snapshot")!;
  expect(budget.acquire("gitStatus")).toBeUndefined();
  const control = budget.acquire("abortRun")!;
  expect(control).toBeTypeOf("function");
  expect(budget.acquire("approve")).toBeUndefined();
  control();
  control();
  expect(budget.acquire("approve")).toBeTypeOf("function");
  release();
  release();
  expect(budget.acquire("snapshot")).toBeTypeOf("function");
  expect(budget.acquire("snapshot")).toBeUndefined();
});
