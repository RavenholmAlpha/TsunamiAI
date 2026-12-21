import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { resolveDockReveal } from "../src/renderer/dockOrchestrator.js";
import { formatAutoGroundPromptContext } from "../src/runtime/sci/sci-report-store.js";
import { SciRuntimeManager } from "../src/runtime/sci/sci-runtime.js";
import { createSciToolProvider } from "../src/runtime/sci/sci-tools.js";
import type { RunEvent } from "../src/shared/contracts.js";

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

describe("TSUNAMI Sci Global Knowledge Base & cross-project auto-grounding", () => {
  it("compounds literature in Global KB and automatically retrieves it from a separate untouched project", async () => {
    const globalKb = await mkTemp("tsunami-global-kb-");
    const externalPapers = await mkTemp("tsunami-ext-papers-");
    const projectA = await mkTemp("tsunami-proj-a-");
    const projectB = await mkTemp("tsunami-proj-b-");

    await fs.writeFile(
      path.join(externalPapers, "stationary_phase_optics.md"),
      [
        "# Stationary Phase Method for High-Frequency Diffraction",
        "",
        "## Asymptotic Saddle-Point Expansion",
        "For rapidly oscillating integrals I(k) = int g(x) exp(i k phi(x)) dx, " +
          "expanding around stationary points phi'(x_0) = 0 reduces the integral to a Gaussian Fresnel sum.",
        "Validity: valid in the large-k asymptotic regime with non-degenerate Hessian.",
      ].join("\n"),
      "utf8",
    );

    const sci = new SciRuntimeManager();
    runtimes.push(sci);

    // 1. Feed external literature folder into Global KB (independent of any project)
    const batchRes = await sci.call<{
      kb_scope: string;
      ingested_count: number;
      cards_created: number;
    }>("batch_ingest", {
      global_kb_root: globalKb,
      sources: [externalPapers],
      scope: "global",
    });
    expect(batchRes.kb_scope).toBe("global");
    expect(batchRes.ingested_count).toBe(1);
    expect(batchRes.cards_created).toBeGreaterThanOrEqual(1);

    // 2. From Project B (completely different folder, ZERO local docs), agent sci_* tools find it!
    const events: Array<{ type: string; payload: Record<string, unknown> }> =
      [];
    const providerB = createSciToolProvider(sci, {
      projectId: "proj-b",
      projectRoot: projectB,
      globalKbRoot: globalKb,
      sessionId: "sess-b",
      runId: "run-b",
      tier: "full",
      onEvent: (type, payload) => events.push({ type, payload }),
    });

    const routeReply = (await providerB.callTool("sci_route", {
      query: "rapidly oscillating integral stationary phase Fresnel expansion",
      slots: [3, 2, 3],
    })) as ToolReply<{
      channels: {
        channel_a_relevance: Array<{ block_id: string; kb_scope: string }>;
        channel_b_inspiration: Array<{ card_id: string; kb_scope: string }>;
      };
    }>;
    const routed = routeReply.structuredContent;
    expect(routed.channels.channel_a_relevance.length).toBeGreaterThanOrEqual(
      1,
    );
    expect(routed.channels.channel_a_relevance[0]?.kb_scope).toBe("global");

    // 3. Auto-grounding prompt formatter builds compact context for Execute/Plan/Goal modes
    const autoCtx = formatAutoGroundPromptContext(routed, 42);
    expect(autoCtx).toBeDefined();
    expect(autoCtx!.totalHits).toBeGreaterThanOrEqual(1);
    expect(autoCtx!.text).toContain("Global Knowledge Base Auto-Context");
    expect(autoCtx!.text).toContain("[global]");

    // Empty route result produces undefined (zero prompt bloat when KB has no hits)
    expect(
      formatAutoGroundPromptContext(
        {
          channels: {
            channel_a_relevance: [],
            channel_m_framework: [],
            channel_b_inspiration: [],
          },
        },
        5,
      ),
    ).toBeUndefined();

    // 4. sci_show resolves the Global KB block from Project B
    const blockId = routed.channels.channel_a_relevance[0]!.block_id;
    const showReply = (await providerB.callTool("sci_show", {
      block_id: blockId,
    })) as ToolReply<{
      block_id: string;
      kb_scope: string;
      text: string;
    }>;
    const shown = showReply.structuredContent;
    expect(shown.block_id).toBe(blockId);
    expect(shown.kb_scope).toBe("global");
    expect(shown.text).toContain("stationary");

    // 5. Distilling a solved MethodCard in Project B compounds into Global KB and becomes visible in Project A!
    const cardReply = (await providerB.callTool("sci_card_add", {
      card: {
        title: "Mellin-Barnes Representation for Multiscale Loop Integrals",
        mathematical_form:
          "1/(A+B)^nu = (1/2pi i) int dz Gamma(-z) Gamma(nu+z) A^z B^{-nu-z}",
        core_obstacle:
          "Coupled denominator scales prevent direct analytical integration",
        transformation_effect:
          "Factorizes multi-scale propagators into factorized Gamma residues",
        validity_regime: "Re(nu) > 0, contour separates left/right poles",
        context_domains: ["strong_field_qed"],
        math_branches: ["30_complex_analysis"],
        techniques: ["mellin_barnes", "residue_theorem"],
      },
    })) as ToolReply<{
      card_id: string;
      kb_scope: string;
    }>;
    const savedCard = cardReply.structuredContent;
    expect(savedCard.kb_scope).toBe("global");
    expect(events.some((e) => e.type === "sci.ingest.completed")).toBe(true);
    await expect(
      providerB.callTool("sci_card_add", {
        card: {
          mathematical_form: "f",
          core_obstacle: "o",
          transformation_effect: "e",
          anchor_block_ids: ["blk_of_no_library"],
        },
      }),
    ).rejects.toThrow("No library has these source blocks: blk_of_no_library");

    // Project A now immediately sees the distilled card from Project B!
    const providerA = createSciToolProvider(sci, {
      projectId: "proj-a",
      projectRoot: projectA,
      globalKbRoot: globalKb,
      sessionId: "sess-a",
      runId: "run-a",
      tier: "readonly",
    });
    const cardsReply = (await providerA.callTool(
      "sci_cards",
      {},
    )) as ToolReply<{
      cards: Array<{ card_id: string; kb_scope: string }>;
    }>;
    const cardsA = cardsReply.structuredContent;
    expect(cardsA.cards.some((c) => c.card_id === savedCard.card_id)).toBe(
      true,
    );
  }, 60_000);

  it("maps sci.kb.grounded events to non-intrusive Literature panel activity badge", () => {
    const evt: RunEvent = {
      eventId: "e-ground-1",
      sequence: 10,
      timestamp: "2026-12-11T00:00:00.000Z",
      projectId: "p1",
      sessionId: "s1",
      runId: "r1",
      type: "sci.kb.grounded",
      schemaVersion: 1,
      payload: {
        totalHits: 5,
        channelA: 2,
        channelM: 1,
        channelB: 2,
      },
    };
    const decision = resolveDockReveal(evt, {
      activeProjectId: "p1",
      activeSessionId: "s1",
    });
    expect(decision).not.toBeNull();
    expect(decision?.panel).toBe("literature");
    expect(decision?.autoOpen).toBe(false);
    expect(decision?.activityKind).toBe("updated");
    expect(decision?.reasonZh).toContain("5 条");
  });
});
