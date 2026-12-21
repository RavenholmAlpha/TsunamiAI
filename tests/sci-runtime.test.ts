import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { EngineAdapter } from "../src/runtime/engine-adapter.js";
import { endpointFor } from "../src/runtime/host.js";
import { startMcpToolEndpoint } from "../src/runtime/mcp-tool-source.js";
import {
  resolveSciPython,
  SciRuntimeManager,
} from "../src/runtime/sci/sci-runtime.js";
import { createSciToolProvider } from "../src/runtime/sci/sci-tools.js";
import { RuntimeStore } from "../src/runtime/store.js";
import { BUILTIN_ROLES } from "../src/runtime/subagent-roles.js";
import { computeWorkspaceDigest } from "../src/runtime/workspace-digest.js";
import { PRODUCT } from "../src/shared/contracts.js";
import type { SciReviewProposal } from "../src/shared/sci-contracts.js";

const tempDirs: string[] = [];
const runtimes: SciRuntimeManager[] = [];

afterEach(async () => {
  for (const rt of runtimes.splice(0)) {
    await rt.stop();
  }
  for (const dir of tempDirs.splice(0)) {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

type ToolReply<T = unknown> = {
  content: Array<Record<string, unknown>>;
  structuredContent: T;
};

async function mkTemp(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function machO64Fixture(): Buffer {
  const bytes = Buffer.alloc(64);
  // MH_MAGIC_64 (0xfeedfacf) big-endian / 0xcffaedfe little-endian
  bytes.writeUInt32BE(0xcffaedfe, 0);
  return bytes;
}

it("starts the kernel without loading modules from the current folder", async () => {
  const folder = await mkTemp("tsunami-sci-cwd-");
  await fs.writeFile(path.join(folder, "json.py"), "raise SystemExit(7)\n");
  const before = process.cwd();
  const sci = new SciRuntimeManager(before);
  runtimes.push(sci);
  process.chdir(folder);
  try {
    await expect(sci.call("ping")).resolves.toBeTruthy();
  } finally {
    process.chdir(before);
  }
});

describe("TSUNAMI Sci identity, cross-platform IPC, and staging", () => {
  it("uses an independent scientific AppID, branding, and pipe prefix", () => {
    expect(PRODUCT.appId).toBe("com.tsunami.sci");
    expect(PRODUCT.name).toBe("TSUNAMI Sci");
    expect(PRODUCT.pipePrefix).toBe("tsunami-sci");
    expect(PRODUCT.devAppName).toBe("tsunami-sci-dev");
  });

  it("produces Windows named pipes and safe macOS AF_UNIX endpoints under 104 bytes", () => {
    const winPipe = endpointFor(
      "C:\\Users\\researcher\\AppData\\TSUNAMI Sci",
      "win32",
    );
    expect(winPipe).toMatch(/^\\\\\.\\pipe\\tsunami-sci-[a-f0-9]{16}$/);

    const shortMac = endpointFor("/tmp/tsci", "darwin");
    expect(shortMac).toContain("host.sock");
    expect(Buffer.byteLength(shortMac, "utf8")).toBeLessThanOrEqual(96);

    const deepMac = endpointFor(
      "/Users/very-long-researcher-username/Library/Application Support/TSUNAMI Sci/workspace-profile-alpha-beta-gamma",
      "darwin",
    );
    expect(Buffer.byteLength(deepMac, "utf8")).toBeLessThan(104);
    expect(deepMac).toMatch(/tsunami-sci-[a-f0-9]{16}\.sock$/);
  });

  it("computes deterministic fs workspace digests for non-Git research folders", async () => {
    const dir = await mkTemp("tsunami-sci-nongit-");
    await fs.writeFile(path.join(dir, "notes.tex"), "\\section{Intro}\n");
    const first = await computeWorkspaceDigest(dir);
    expect(first).toMatch(/^fs:[a-f0-9]{64}$/);
    const second = await computeWorkspaceDigest(dir);
    expect(second).toBe(first);

    await fs.writeFile(path.join(dir, "notes.tex"), "\\section{Updated}\n");
    const third = await computeWorkspaceDigest(dir);
    expect(third).not.toBe(first);
  });

  it("stages macOS darwin/arm64 Mach-O search tools and rejects invalid Mach-O binaries", async () => {
    const root = await mkTemp("tsunami-sci-mac-tools-");
    const source = path.join(root, "bundle");
    await fs.mkdir(source, { recursive: true });
    const files: Record<string, string> = {};
    for (const name of ["rg", "fd", "LICENSES.txt"]) {
      const bytes =
        name === "LICENSES.txt" ? Buffer.from("MIT License") : machO64Fixture();
      files[name] = crypto.createHash("sha256").update(bytes).digest("hex");
      await fs.writeFile(path.join(source, name), bytes);
    }
    await fs.writeFile(
      path.join(source, "manifest.json"),
      JSON.stringify({ platform: "darwin", arch: "arm64", files }),
    );
    const script = path.resolve("scripts/stage-search-tools.mjs");
    const run = (extraEnv: Record<string, string> = {}) =>
      spawnSync(process.execPath, [script], {
        cwd: root,
        env: {
          ...process.env,
          ELECTRON_RUN_AS_NODE: "1",
          TSUNAMI_SEARCH_TOOLS_SOURCE: source,
          ...extraEnv,
        },
        encoding: "utf8",
        timeout: 10_000,
      });

    const ok = run({
      TSUNAMI_TARGET_PLATFORM: "darwin",
      TSUNAMI_TARGET_ARCH: "arm64",
    });
    expect(ok.status, ok.stderr).toBe(0);
    expect(
      (await fs.readdir(path.join(root, "dist-search-tools"))).sort(),
    ).toEqual(["LICENSES.txt", "fd", "manifest.json", "rg"]);

    // Reject non-Mach-O payload for darwin
    const bad = Buffer.from("not-a-macho-binary-at-all");
    await fs.writeFile(path.join(source, "rg"), bad);
    files.rg = crypto.createHash("sha256").update(bad).digest("hex");
    await fs.writeFile(
      path.join(source, "manifest.json"),
      JSON.stringify({ platform: "darwin", arch: "arm64", files }),
    );
    const failed = run();
    expect(failed.status).not.toBe(0);
    expect(failed.stderr).toMatch(/Mach-O/);
  });

  it("fails closed when staging Python without TSUNAMI_PYTHON_BUNDLE_SOURCE", async () => {
    const root = await mkTemp("tsunami-sci-py-stage-");
    const script = path.resolve("scripts/stage-python.mjs");
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      ELECTRON_RUN_AS_NODE: "1",
    };
    delete env.TSUNAMI_PYTHON_BUNDLE_SOURCE;
    delete env.TSUNAMI_ALLOW_DEV_PYTHON;
    const res = spawnSync(process.execPath, [script], {
      cwd: path.resolve("."),
      env,
      encoding: "utf8",
      timeout: 10_000,
    });
    expect(res.status).not.toBe(0);
    expect(res.stderr).toContain("TSUNAMI_PYTHON_BUNDLE_SOURCE");
    // Also verify invalid bundle header is rejected
    const fakeBundle = path.join(root, "fake-mac-python");
    await fs.mkdir(path.join(fakeBundle, "bin"), { recursive: true });
    await fs.writeFile(
      path.join(fakeBundle, "bin", "python3"),
      Buffer.from("plain text not macho"),
    );
    const badHeader = spawnSync(process.execPath, [script], {
      cwd: path.resolve("."),
      env: {
        ...env,
        TSUNAMI_TARGET_PLATFORM: "darwin",
        TSUNAMI_TARGET_ARCH: "arm64",
        TSUNAMI_PYTHON_BUNDLE_SOURCE: fakeBundle,
      },
      encoding: "utf8",
      timeout: 10_000,
    });
    expect(badHeader.status).not.toBe(0);
    expect(badHeader.stderr).toMatch(/Mach-O/);
  });

  it("registers the 4 built-in scientific subagent roles", () => {
    const names = Object.keys(BUILTIN_ROLES);
    expect(names).toEqual(
      expect.arrayContaining([
        "literature-scout",
        "deriver",
        "sci-verifier",
        "method-curator",
      ]),
    );
    expect(BUILTIN_ROLES["sci-verifier"]?.isolation).toBe("scratch");
  });
});

describe("TSUNAMI Sci end-to-end Python sidecar and tool provider", () => {
  it("runs doctor, ingest, route, compute, plot (multimodal PNG), script, and human-only review proposal", async () => {
    const resolved = resolveSciPython();
    expect(resolved.executable).toBeTruthy();

    const workspace = await mkTemp("tsunami-sci-e2e-");
    const dataDir = await mkTemp("tsunami-sci-store-");
    const store = new RuntimeStore(dataDir);
    const sci = new SciRuntimeManager();
    runtimes.push(sci);

    try {
      const docReport = await sci.doctor(workspace);
      expect(["ok", "success"]).toContain(docReport.status);
      expect(docReport.sidecarReady).toBe(true);
      expect(docReport.versions?.sympy).toBeTruthy();
      expect(docReport.versions?.scipy).toBeTruthy();
      expect(docReport.versions?.matplotlib).toBeTruthy();
      expect(docReport.versions?.lancedb).toBeTruthy();

      // Check 3-tier tool isolation
      const roProvider = createSciToolProvider(sci, {
        projectId: "proj_1",
        projectRoot: workspace,
        sessionId: "sess_1",
        runId: "run_ro",
        tier: "readonly",
        store,
      });
      const roNames = (await roProvider.listTools()).map((t) => t.name);
      expect(roNames).toContain("sci_route");
      expect(roNames).toContain("sci_show");
      expect(roNames).not.toContain("sci_compute");
      expect(roNames).not.toContain("sci_ingest");

      const verifierProvider = createSciToolProvider(sci, {
        projectId: "proj_1",
        projectRoot: workspace,
        sessionId: "sess_1",
        runId: "run_ver",
        tier: "verifier",
        store,
      });
      const verNames = (await verifierProvider.listTools()).map((t) => t.name);
      expect(verNames).toContain("sci_compute");
      expect(verNames).toContain("sci_plot");
      expect(verNames).toContain("sci_review_propose");
      expect(verNames).not.toContain("sci_run_script");
      expect(verNames).not.toContain("sci_ingest");

      const fullProvider = createSciToolProvider(sci, {
        projectId: "proj_1",
        projectRoot: workspace,
        sessionId: "sess_1",
        runId: "run_full",
        tier: "full",
        store,
      });
      expect((await fullProvider.listTools()).length).toBeGreaterThanOrEqual(
        16,
      );

      // Ingest a real scientific LaTeX document
      const texFile = path.join(workspace, "damped_oscillator.tex");
      await fs.writeFile(
        texFile,
        [
          "\\section{Damped Harmonic Oscillator}",
          "We consider the linear second-order ODE in SI units for displacement $x(t)$:",
          "\\begin{equation}",
          "\\ddot{x} + 2\\zeta\\omega_0 \\dot{x} + \\omega_0^2 x = 0",
          "\\end{equation}",
          "\\begin{theorem}",
          "For underdamped motion $0 < \\zeta < 1$, the envelope decays as $e^{-\\zeta \\omega_0 t}$.",
          "\\end{theorem}",
        ].join("\n"),
      );

      const ingestRes = (await fullProvider.callTool("sci_ingest", {
        source: texFile,
        document_id: "osc_note",
        title: "Damped Oscillator Notes",
        doc_role: "paper",
      })) as ToolReply<{
        document_id: string;
        block_count: number;
      }>;
      const ingestPayload = ingestRes.structuredContent;
      expect(ingestPayload.document_id).toBe("osc_note");
      expect(ingestPayload.block_count).toBeGreaterThan(0);

      // Extract MethodCards and run 3-channel router
      await fullProvider.callTool("sci_card_extract", {
        document_id: "osc_note",
      });
      const routeRes = (await fullProvider.callTool("sci_route", {
        query: "underdamped harmonic oscillator envelope decay",
        abstract_query: "second order linear ode exponential damping",
      })) as ToolReply<{
        channels: {
          channel_a_relevance: Array<{ block_id: string }>;
        };
      }>;
      const routeData = routeRes.structuredContent;
      expect(routeData.channels.channel_a_relevance.length).toBeGreaterThan(0);
      const firstBlockId = routeData.channels.channel_a_relevance[0]!.block_id;

      // First-class compute: dimensional check + equation solve
      const dimRes = (await fullProvider.callTool("sci_compute", {
        task: {
          operation: "dimensional_check",
          left: "F * d",
          right: "m * v**2 / 2",
          unit_system: "si",
          symbol_dimensions: {
            F: "M*L*T^-2",
            d: "L",
            m: "M",
            v: "L*T^-1",
          },
        },
      })) as ToolReply<{
        status: string;
        result: { homogeneous: boolean; verdict: string };
      }>;
      const dimData = dimRes.structuredContent;
      expect(dimData.status).toBe("success");
      expect(dimData.result.homogeneous).toBe(true);
      expect(dimData.result.verdict).toBe("dimensionally_consistent");

      // First-class plotting: interactive ECharts spec + Matplotlib PNG multimodal preview
      const plotRes = (await fullProvider.callTool("sci_plot", {
        title: "Damped Cosine Sweep",
        symbols: { x: { real: true } },
        expression: "exp(-0.2 * x) * cos(3 * x)",
        variable: "x",
        range: [0, 10],
        n_points: 80,
        render_image: true,
      })) as ToolReply<{
        status: string;
        result?: { plot_spec?: { series: unknown[] } };
        image_artifacts?: string[];
      }>;
      const plotData = plotRes.structuredContent;
      expect(plotData.status).toBe("success");
      expect(plotData.result?.plot_spec?.series.length).toBe(1);
      expect(plotData.image_artifacts?.length).toBeGreaterThan(0);
      const imageBlock = plotRes.content.find(
        (item) => item.type === "image" && item.mimeType === "image/png",
      ) as { data?: string } | undefined;
      expect(imageBlock?.data?.length).toBeGreaterThan(100);

      // Controlled Python scientific script execution
      const scriptRes = (await fullProvider.callTool("sci_run_script", {
        title: "Sine curve check",
        code: [
          "import numpy as np",
          "xs = np.linspace(0, 2*np.pi, 32)",
          "ys = np.sin(xs)",
          "emit_plot_spec({'title': 'Sine', 'kind': 'line', 'x_label': 'x', 'y_label': 'sin(x)', 'series': [{'name': 'sin', 'data': [[float(x), float(y)] for x, y in zip(xs, ys)]}]})",
          "print('max=', float(np.max(ys)))",
        ].join("\n"),
      })) as ToolReply<{
        status: string;
        plot_specs?: Array<{ title: string }>;
      }>;
      const scriptData = scriptRes.structuredContent;
      expect(scriptData.status).toBe("success");
      expect(scriptData.plot_specs?.[0]?.title).toBe("Sine");

      // Human verification red line: AI review proposal queues without promoting block
      const propRes = (await fullProvider.callTool("sci_review_propose", {
        block_id: firstBlockId,
        kind: "derivation",
        proposed_status: "human_verified",
        scope: "Underdamped decay factor verified numerically",
        evidence: "Matched ODE envelope in param_sweep",
      })) as ToolReply<{
        status: string;
        proposal: SciReviewProposal;
      }>;
      const propData = propRes.structuredContent;
      expect(propData.status).toBe("queued_for_human_signoff");
      expect(propData.proposal.status).toBe("pending");
      const storedProposals = store.listDocuments<SciReviewProposal>(
        "sci-review-proposals",
      );
      expect(storedProposals).toHaveLength(1);

      // Confirm block itself was NOT promoted to human_verified
      const shownRes = (await fullProvider.callTool("sci_show", {
        block_id: firstBlockId,
      })) as ToolReply<{
        derivation_status: string;
      }>;
      const shown = shownRes.structuredContent;
      expect(shown.derivation_status).not.toBe("human_verified");
    } finally {
      store.close();
    }
  }, 60_000);

  it("wires Engine RPC to sci_* tools and executes a real sci_compute tool call end-to-end", async () => {
    const workspace = await mkTemp("tsunami-sci-engine-e2e-");
    const agentDir = await mkTemp("tsunami-sci-engine-agent-");
    const sci = new SciRuntimeManager();
    runtimes.push(sci);

    const requestBodies: Array<Record<string, unknown>> = [];
    let turn = 0;
    const server = http.createServer((req, res) => {
      if (!req.url?.endsWith("/chat/completions")) {
        res.writeHead(404);
        res.end();
        return;
      }
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        const parsed = JSON.parse(
          Buffer.concat(chunks).toString("utf8"),
        ) as Record<string, unknown>;
        requestBodies.push(parsed);
        turn += 1;
        res.writeHead(200, { "content-type": "text/event-stream" });
        if (turn === 1) {
          const toolArgs = JSON.stringify({
            task: {
              operation: "solve_equation",
              equation: "x**2 - 9 = 0",
              symbols: { x: { real: true } },
              variable: "x",
            },
          });
          res.write(
            `data: ${JSON.stringify({
              choices: [
                {
                  delta: {
                    role: "assistant",
                    tool_calls: [
                      {
                        index: 0,
                        id: "call_sci_1",
                        type: "function",
                        function: { name: "sci_compute", arguments: toolArgs },
                      },
                    ],
                  },
                  finish_reason: "tool_calls",
                },
              ],
            })}\n\n`,
          );
        } else {
          res.write(
            `data: ${JSON.stringify({
              choices: [
                {
                  delta: { content: "Solved: x = -3 or x = 3." },
                  finish_reason: "stop",
                },
              ],
            })}\n\n`,
          );
        }
        res.write("data: [DONE]\n\n");
        res.end();
      });
    });

    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const addr = server.address();
    if (!addr || typeof addr !== "object")
      throw new Error("mock provider failed to bind");
    const baseUrl = `http://127.0.0.1:${addr.port}/v1`;

    const sciProvider = createSciToolProvider(sci, {
      projectId: "proj_engine",
      projectRoot: workspace,
      sessionId: "sess_engine",
      runId: "run_engine",
      tier: "full",
    });
    const mcpEndpoint = await startMcpToolEndpoint(sciProvider);
    if (!mcpEndpoint) throw new Error("mcpEndpoint failed to start");

    const adapter = new EngineAdapter({
      projectRoot: workspace,
      engineRoot: process.env.TSUNAMI_ENGINE_ROOT ?? path.resolve("engine"),
      agentDir,
      model: {
        protocol: "openai-chat",
        baseUrl,
        modelId: "fixture-sci",
        apiKey: "fixture",
      },
      persistSession: false,
      approveProject: true,
      mcpTools: mcpEndpoint,
    });

    try {
      expect(adapter.status.available, adapter.status.reason).toBe(true);
      const result = await adapter.run({
        message: "Solve x^2 - 9 = 0 with sci_compute",
        timeoutMs: 60_000,
      });
      expect(result.accepted, result.error).toBe(true);
      expect(requestBodies.length).toBeGreaterThanOrEqual(2);

      const firstTools = (
        (requestBodies[0]?.tools as Array<{ function?: { name?: string } }>) ??
        []
      ).map((t) => t.function?.name);
      expect(firstTools).toContain("sci_compute");
      expect(firstTools).toContain("sci_plot");
      expect(firstTools).toContain("sci_route");

      const secondBodyText = JSON.stringify(requestBodies[1]);
      expect(secondBodyText).toContain("solve_equation");
      expect(secondBodyText).toContain("-3");
      expect(secondBodyText).toContain("3");
    } finally {
      await adapter.dispose();
      await mcpEndpoint.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }, 60_000);
});
