/**
 * Check that a packaged app is complete and works. electron-builder runs this
 * before it builds an installer (scripts/after-sign.mjs). To check any other app:
 *
 *   npm run verify:package -- "<path of the app>"
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { extractAll } from "@electron/asar";
import { HostClient, waitForHost } from "../src/desktop/host-client.js";
import {
  createGroundedSolveReport,
  upsertSciReportStep,
} from "../src/runtime/sci/sci-report-store.js";
import type { Project, RunEvent, Session } from "../src/shared/contracts.js";
import {
  importProblems,
  linkProblems,
  systemVersionProblems,
  walk,
} from "./package-contents.js";
import {
  killPackagedHost,
  packagedApp,
  startPackagedHost,
} from "./packaged-app.js";

const problems: string[] = [];

async function check(part: string, run: () => unknown): Promise<void> {
  const started = Date.now();
  const before = problems.length;
  try {
    await run();
  } catch (error) {
    // The client appends details for the window; they are of no use here.
    const [message] = (error as Error).message.split("\n[TSUNAMI_REQUEST:");
    problems.push(`${part}: ${message}`);
  }
  const result = problems.length === before ? "ok    " : "FAILED";
  console.log(`  ${result} ${part} (${Date.now() - started} ms)`);
}

/** Repeat an attempt until it returns something or the time is up. */
async function until<T>(
  seconds: number,
  attempt: () => T | undefined | Promise<T | undefined>,
): Promise<T> {
  const deadline = Date.now() + seconds * 1000;
  for (;;) {
    let failure = new Error(`no result within ${seconds} s`);
    try {
      const value = await attempt();
      if (value !== undefined) return value;
    } catch (error) {
      failure = error as Error;
    }
    if (Date.now() > deadline) throw failure;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

/** Every file with its size and time, to notice what the app writes into itself. */
function listing(root: string): Map<string, string> {
  return new Map(
    [...walk(root)]
      .filter((entry) => entry.isFile())
      .map((entry) => {
        const file = path.join(entry.parentPath, entry.name);
        const { size, mtimeMs } = fs.statSync(file);
        return [path.relative(root, file), `${size} ${mtimeMs}`];
      }),
  );
}

function pdf(text: string): string {
  const content = `BT /F1 12 Tf 72 720 Td (${text}) Tj ET`;
  let body = "%PDF-1.4\n";
  const offsets = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ].map((object, index) => {
    const offset = String(body.length).padStart(10, "0");
    body += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return `${offset} 00000 n \n`;
  });
  return `${body}xref\n0 6\n0000000000 65535 f \n${offsets.join("")}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${body.length}\n%%EOF\n`;
}

/**
 * Answers as a model that writes one file and then finishes. It also serves a
 * page for the browser and an update that nobody signed.
 */
const server = http.createServer(async (request, response) => {
  if (request.url === "/update") {
    response.end(
      JSON.stringify({
        version: "99.0.0",
        url: "http://127.0.0.1/update.exe",
        sha256: "0".repeat(64),
      }),
    );
    return;
  }
  if (request.url === "/page") {
    response.writeHead(200, { "content-type": "text/html" });
    response.end(
      "<title>Packaged browser</title><script>console.error('noticed')</script>",
    );
    return;
  }
  let body = "";
  for await (const chunk of request) body += chunk;
  const answer = body.includes("call_write")
    ? { delta: { content: "The file is written." }, finish_reason: "stop" }
    : {
        delta: {
          tool_calls: [
            {
              index: 0,
              id: "call_write",
              function: {
                name: "write_file",
                arguments: '{"path":"result.txt","content":"packaged"}',
              },
            },
          ],
        },
        finish_reason: "tool_calls",
      };
  response.writeHead(200, { "content-type": "text/event-stream" });
  response.end(
    `data: ${JSON.stringify({ choices: [answer] })}\n\ndata: [DONE]\n\n`,
  );
});

const original = packagedApp();
console.log(`Checking ${original.root}`);
await check("links stay inside of the package", () => {
  problems.push(...linkProblems(original.root));
});

if (process.platform === "darwin")
  await check("macOS version", () => {
    const version = execFileSync(
      "plutil",
      [
        ...["-extract", "LSMinimumSystemVersion", "raw"],
        path.join(original.root, "Contents", "Info.plist"),
      ],
      { encoding: "utf8" },
    ).trim();
    problems.push(...systemVersionProblems(original.root, version));
  });

const work = fs.mkdtempSync(path.join(os.tmpdir(), "tsunami-"));
let host: ReturnType<typeof startPackagedHost> | undefined;
let client: HostClient | undefined;
try {
  // Work on a copy that is far away from this repository. What the package lacks
  // cannot be found here instead, and the check cannot change what is shipped.
  const copy = path.join(work, "app", path.basename(original.root));
  fs.cpSync(original.root, copy, {
    recursive: true,
    verbatimSymlinks: true,
    mode: fs.constants.COPYFILE_FICLONE,
  });
  const app = packagedApp(copy);
  const upstream = path.join(app.resources, "upstream");
  const win = process.platform === "win32";

  await check("imports of the Host, the window and the vault", async () => {
    const asar = path.join(work, "asar");
    extractAll(path.join(app.resources, "app.asar"), asar);
    problems.push(...(await importProblems(asar, ["dist-electron"])));
  });
  await check("imports of the Engine", async () => {
    problems.push(
      ...(await importProblems(upstream, [
        "tsunami-coding-agent/dist/bundle",
        "tsunami-ai",
      ])),
    );
  });
  await check("imports of the Python kernel", () => {
    const kernel = path.join(upstream, "python-engine");
    const { pythonRelativePath, mathskillSrc } = JSON.parse(
      fs.readFileSync(path.join(kernel, "manifest.json"), "utf8"),
    ) as { pythonRelativePath: string; mathskillSrc: string };
    const missing = execFileSync(
      path.join(kernel, pythonRelativePath),
      [
        "-c",
        `
import importlib, pkgutil, re, sys, tomllib
import mathskill
project = tomllib.load(open(sys.argv[1], "rb"))["project"]
names = {re.match(r"[\\w-]+", item)[0] for item in project["dependencies"]}
names = {"yaml" if name == "PyYAML" else name for name in names}
names |= {f"mathskill.{item.name}" for item in pkgutil.iter_modules(mathskill.__path__)}
for name in sorted(names - {"mathskill.__main__"}):
    try:
        importlib.import_module(name)
    except Exception as error:
        print(f"{name}: {type(error).__name__}: {error}")
`,
        path.resolve("python", "mathskill", "pyproject.toml"),
      ],
      {
        cwd: work,
        encoding: "utf8",
        env: {
          ...process.env,
          PYTHONPATH: path.join(kernel, mathskillSrc),
          PYTHONNOUSERSITE: "1",
          PYTHONDONTWRITEBYTECODE: "1",
        },
      },
    );
    problems.push(...missing.split(/\r?\n/).filter(Boolean));
  });
  await check("search tools", () => {
    for (const tool of ["rg", "fd"])
      execFileSync(
        path.join(upstream, "search-tools", win ? `${tool}.exe` : tool),
        ["--version"],
      );
  });

  const before = listing(app.root);
  const dataDir = path.join(work, "data");
  const events: RunEvent[] = [];
  let log = "";
  await check("Host starts", async () => {
    host = startPackagedHost(app, dataDir);
    host.stderr?.on("data", (chunk: Buffer) => {
      log = (log + chunk.toString("utf8")).slice(-4_000);
    });
    await Promise.race([
      waitForHost(dataDir, 60_000),
      once(host, "exit").then(([code, signal]) => {
        throw new Error(`it ended with ${code ?? signal}\n${log}`);
      }),
    ]);
    client = new HostClient(dataDir);
    client.onEvent((event) => events.push(event));
  });

  if (client) {
    const request = client.request.bind(client);
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const local = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const projectRoot = path.join(work, "project");
    fs.mkdirSync(projectRoot);
    const project = (await request("createProject", {
      rootPath: projectRoot,
      name: "Packaged app",
    })) as Project;

    if (process.platform === "darwin")
      await check("Host has no icon in the Dock", () =>
        assert.doesNotMatch(
          execFileSync(
            "lsappinfo",
            ["info", "-only", "ApplicationType", String(host?.pid)],
            { encoding: "utf8" },
          ),
          /Foreground/,
        ),
      );
    await check("vault opens", async () => {
      const { vault } = (await request("hostStatus")) as {
        vault?: { available: boolean; message?: string };
      };
      assert(vault?.available, vault?.message);
    });

    await check("Engine answers and uses a tool", async () => {
      const session = (await request("createSession", {
        projectId: project.id,
        title: "Packaged app",
      })) as Session;
      await request("saveProvider", {
        id: "packaged",
        name: "Packaged app",
        protocol: "openai-chat",
        baseUrl: `${local}/v1`,
        apiKey: "fixture",
        modelId: "fixture",
        tools: true,
      });
      const { runId } = (await request("sendMessage", {
        sessionId: session.id,
        prompt: "Write result.txt.",
        mode: "execute",
        permissionMode: "auto",
      })) as { runId: string };
      const end = await until(60, () =>
        events.find(
          (event) =>
            event.runId === runId &&
            ["run.finished", "run.failed"].includes(event.type),
        ),
      );
      if (end.type !== "run.finished")
        throw new Error(String(end.payload.error));
      assert.equal(
        fs.readFileSync(path.join(projectRoot, "result.txt"), "utf8"),
        "packaged",
      );
    });

    await check("Python kernel starts", async () => {
      // macOS and virus scanners read every library when it is first used.
      const doctor = (await until(120, () => request("sciDoctor"))) as {
        status: string;
        pythonSource: string;
        error?: string;
      };
      assert.notEqual(doctor.status, "error", doctor.error);
      assert.equal(doctor.pythonSource, "bundled");
    });
    await check("Python kernel imports Markdown and PDF", async () => {
      const papers = path.join(work, "papers");
      fs.mkdirSync(papers);
      fs.writeFileSync(
        path.join(papers, "note.md"),
        "# Graf\n\nGraf addition theorem of Bessel functions.\n",
      );
      fs.writeFileSync(
        path.join(papers, "paper.pdf"),
        pdf("Nonlinear Compton scattering in a strong laser field."),
      );
      await request("sciBatchIngest", { sources: [papers] });
      for (const query of ["Graf addition theorem", "Compton scattering"])
        await until(60, async () => {
          const { results } = (await request("sciSearch", { query })) as {
            results: unknown[];
          };
          return results.length > 0 || undefined;
        });
    });
    let plotRun = "";
    await check("Python kernel calculates and plots", async () => {
      const symbols = { x: { real: true } };
      const solved = (await request("sciCompute", {
        projectId: project.id,
        task: {
          operation: "solve_equation",
          symbols,
          equation: "x**2 - 49 = 0",
          variable: "x",
        },
      })) as { result: { solutions: unknown[] } };
      assert.deepEqual(solved.result.solutions, [{ x: "-7" }, { x: "7" }]);
      const plot = (await request("sciPlot", {
        projectId: project.id,
        task: {
          title: "Cosine",
          symbols,
          expression: "cos(x)",
          variable: "x",
          range: [0, 6],
          render_image: true,
        },
      })) as { status: string; image_artifacts?: string[]; run_id: string };
      assert.equal(plot.status, "success");
      assert(plot.image_artifacts?.length, "no image was drawn");
      plotRun = plot.run_id;
    });
    await check("exported report shows the plot", async () => {
      const { reportId } = createGroundedSolveReport({
        projectRoot,
        projectId: project.id,
        sessionId: "packaged",
        prompt: "Plot the cosine.",
      });
      upsertSciReportStep(projectRoot, reportId, {
        stepId: "step-001",
        title: "Cosine",
        originKind: "ai_draft",
        derivationStatus: "not_assessed",
        methodChoiceReason: "",
        derivationMarkdown: "",
        equations: [],
        runIds: [plotRun],
      });
      const { absolutePath } = (await request("sciReportExportHtml", {
        projectId: project.id,
        reportId,
      })) as { absolutePath: string };
      for (const step of [
        () =>
          request("browserOpen", {
            url: pathToFileURL(absolutePath).href,
            headless: true,
          }),
        () =>
          request("browserAction", {
            action: "wait",
            selector: "figure .chart-host svg",
            timeoutMs: 10_000,
          }),
      ]) {
        const { ok, error } = (await step()) as { ok: boolean; error?: string };
        assert(ok, error);
      }
      await request("browserClose");
    });

    await check("terminal runs a command", async () => {
      const { terminalId } = (await request("terminalStart", {
        projectId: project.id,
        command: "echo packaged terminal",
      })) as { terminalId: string };
      const own = () =>
        events.filter((event) => event.payload.terminalId === terminalId);
      const exit = await until(30, () =>
        own().find((event) => event.type === "terminal.exit"),
      );
      assert.equal(exit.payload.exitCode, 0);
      assert.match(
        own()
          .map((event) => event.payload.text ?? "")
          .join(""),
        /packaged terminal/,
      );
    });

    await check("browser opens a page", async () => {
      const opened = (await request("browserOpen", {
        url: `${local}/page`,
        headless: true,
      })) as { ok: boolean; error?: string };
      assert(opened.ok, opened.error);
      const page = (await request("browserAction", {
        action: "snapshot",
      })) as { value?: { title?: string; consoleErrors?: string[] } };
      assert.equal(page.value?.title, "Packaged browser");
      assert.deepEqual(page.value.consoleErrors, ["noticed"]);
      await request("browserClose");
    });

    await check("unsigned update is refused", async () => {
      const { phase, error } = (await request("checkUpdate", {
        manifestUrl: `${local}/update`,
      })) as { phase: string; error?: string };
      assert.equal(phase, "failed");
      assert.match(
        String(error),
        /signing key is not configured|signature is missing/,
      );
    });
  }

  if (host) await killPackagedHost(host);
  await check("app does not write into its own files", () => {
    const after = listing(app.root);
    for (const [file, state] of after)
      if (before.get(file) !== state)
        problems.push(`${file} was written while the app was running`);
  });
  if (fs.existsSync(path.join(app.root, "Contents", "_CodeSignature")))
    await check("signature is valid", () =>
      execFileSync("codesign", ["--verify", "--deep", "--strict", app.root], {
        stdio: "pipe",
      }),
    );
} catch (error) {
  problems.push(`The check could not go on: ${(error as Error).stack}`);
} finally {
  client?.close();
  server.close();
  if (host) await killPackagedHost(host);
  fs.rmSync(work, { recursive: true, force: true, maxRetries: 10 });
}

if (problems.length) {
  console.error(
    `\nThis app must not be shipped:\n${problems.map((item) => `  - ${item}`).join("\n")}`,
  );
  process.exitCode = 1;
} else console.log("The app is complete and works.");
