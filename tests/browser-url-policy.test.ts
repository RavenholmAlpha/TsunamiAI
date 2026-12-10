import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { validateUrl } from "../src/runtime/browser.js";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0))
    await fs.rm(root, { recursive: true, force: true });
});

describe("browser URL policy", () => {
  it("opens file: pages only inside a project root", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "browser-policy-"));
    roots.push(root);
    const project = path.join(root, "project");
    await fs.mkdir(project);
    const inside = path.join(project, "index.html");
    const outside = path.join(root, "secret.html");
    await fs.writeFile(inside, "<p>ok</p>");
    await fs.writeFile(outside, "<p>no</p>");

    expect(
      validateUrl(pathToFileURL(inside).href, undefined, [project]),
    ).toMatch(/^file:/);
    expect(() =>
      validateUrl(pathToFileURL(outside).href, undefined, [project]),
    ).toThrow(/inside an open project/);
    expect(() => validateUrl(pathToFileURL(inside).href)).toThrow(
      /inside an open project/,
    );
  });

  it("keeps the origin allowlist and refuses other protocols", () => {
    expect(validateUrl("https://a.test/x", ["https://a.test"])).toBe(
      "https://a.test/x",
    );
    expect(() => validateUrl("https://b.test/", ["https://a.test"])).toThrow(
      /origin/,
    );
    expect(() => validateUrl("javascript:alert(1)")).toThrow(/only allows/);
    expect(() => validateUrl("data:text/html,x")).toThrow(/only allows/);
  });
});
