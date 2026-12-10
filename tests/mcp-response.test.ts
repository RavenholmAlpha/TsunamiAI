import { expect, it } from "vitest";
import { stringifyBounded } from "../src/runtime/mcp-response.js";

it("accounts boxed primitives like native JSON at exact byte limits", () => {
  const values = [
    new Number(1),
    new Number(NaN),
    new Number(Infinity),
    new Boolean(false),
    new Boolean(true),
    new String(""),
    new String('quoted"value'),
    { value: new Number(1) },
    [new Boolean(false)],
  ];
  for (const value of values) {
    const expected = JSON.stringify(value);
    const bytes = Buffer.byteLength(expected);
    expect(stringifyBounded(value, bytes)).toBe(expected);
    expect(() => stringifyBounded(value, bytes - 1)).toThrow(/byte limit/);
  }
  let calls = 0;
  const boxed = new Number(0);
  boxed.valueOf = () => {
    calls++;
    return 123;
  };
  expect(stringifyBounded(boxed, 3)).toBe("123");
  expect(calls).toBe(1);
  const invalid = new Number(0);
  Object.defineProperty(invalid, Symbol.toPrimitive, { value: () => 1n });
  expect(() => JSON.stringify(invalid)).toThrow(TypeError);
  expect(() => stringifyBounded(invalid, 100)).toThrow(TypeError);
});

it.each([NaN, Infinity, -Infinity, -1, 0.5, Number.MAX_SAFE_INTEGER + 1])(
  "rejects invalid byte budget %s before touching the payload",
  (limit) => {
    let converted = false;
    const value = {
      toJSON() {
        converted = true;
        return "payload";
      },
    };
    expect(() => stringifyBounded(value, limit)).toThrow(RangeError);
    expect(converted).toBe(false);
  },
);

it("supports zero as a rejecting budget and exact primitive byte budgets", () => {
  expect(() => stringifyBounded(null, 0)).toThrow(/byte limit/);
  expect(stringifyBounded(0, 1)).toBe("0");
  expect(stringifyBounded("", 2)).toBe('""');
  expect(stringifyBounded(null, 4)).toBe("null");
});

it("counts empty keys and repeated object occurrences at exact boundaries", () => {
  const shared = { "": "value", next: 1 };
  const values = [
    { "": 0 },
    { "": { "": "nested" }, other: true },
    [shared, shared],
    { first: shared, second: shared },
    new String("long boxed value"),
  ];
  for (const value of values) {
    const expected = JSON.stringify(value);
    const bytes = Buffer.byteLength(expected, "utf8");
    expect(stringifyBounded(value, bytes)).toBe(expected);
    expect(() => stringifyBounded(value, bytes - 1)).toThrow(/byte limit/);
  }
});

it("aborts on sparse/omitted array values before traversing the whole array", () => {
  const values = new Array(2_000_000);
  let traversed = 0;
  const proxy = new Proxy(values, {
    get(target, key, receiver) {
      if (typeof key === "string" && /^\d+$/.test(key)) traversed++;
      return Reflect.get(target, key, receiver);
    },
  });
  expect(() => stringifyBounded(proxy, 1024)).toThrow(/byte limit/);
  expect(traversed).toBeLessThan(values.length);
});

it("matches native compact JSON and UTF-8 byte counts across nested values", () => {
  const values: unknown[] = [
    {
      'quote"key': 'quote" slash\\ tab\t newline\n',
      nested: [0, -0, 1e-7, 1e21, null, true, false],
    },
    [
      undefined,
      () => undefined,
      Symbol("omit"),
      "\u0000\u001f",
      "中文🙂",
      "\ud800",
    ],
    { a: { b: [{ c: "value" }] }, omitted: undefined },
  ];
  for (const value of values) {
    const expected = JSON.stringify(value);
    expect(stringifyBounded(value, Buffer.byteLength(expected))).toBe(expected);
    expect(() =>
      stringifyBounded(value, Buffer.byteLength(expected) - 1),
    ).toThrow(/byte limit/);
  }
});
