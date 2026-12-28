import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import http from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import {
  type ElectronApplication,
  _electron as electron,
  type Locator,
} from "playwright";
import { createServer, type ViteDevServer } from "vite";
import { expect, it } from "vitest";
import { HostClient } from "../src/desktop/host-client";
import { RuntimeHost } from "../src/runtime/host";
import { RuntimeStore } from "../src/runtime/store";

const execute = promisify(execFile);
it.each(["en-US", "zh-CN"])(
  "registers a real Engine command through source UI/Host/SQLite in %s",
  async (language) => {
    const output = path.resolve(
      "output/ui-maturity-repair",
      new Date().toISOString().replace(/[:.]/g, "-") + "-" + randomUUID(),
    );
    await fs.mkdir(output, { recursive: true });
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), "tsunami-evidence-ui-"),
    );
    const repo = path.join(root, "repo");
    await fs.mkdir(repo);
    let host: RuntimeHost | undefined;
    let client: HostClient | undefined;
    let app: ElectronApplication | undefined;
    let vite: ViteDevServer | undefined;
    const command = "echo ui-trusted-command-fixture";
    const args = { command };
    const model = http.createServer((request, response) => {
      let body = "";
      request.on("data", (chunk) => {
        body += chunk;
      });
      request.on("end", () => {
        const messages = JSON.parse(body).messages as { role: string }[];
        const called = messages.some((item) => item.role === "tool");
        const delta = called
          ? { content: "local command completed" }
          : {
              tool_calls: [
                {
                  index: 0,
                  id: "ui_trusted_echo",
                  type: "function",
                  function: {
                    name: "run_command",
                    arguments: JSON.stringify(args),
                  },
                },
              ],
            };
        response.writeHead(200, { "content-type": "text/event-stream" });
        response.end(
          "data: " +
            JSON.stringify({
              choices: [
                {
                  index: 0,
                  delta,
                  finish_reason: called ? "stop" : "tool_calls",
                },
              ],
            }) +
            "\n\ndata: [DONE]\n\n",
        );
      });
    });
    try {
      for (const argv of [
        ["init", "-q"],
        ["config", "user.name", "Fixture"],
        ["config", "user.email", "fixture@example.invalid"],
      ])
        await execute("git", argv, { cwd: repo });
      await fs.writeFile(path.join(repo, "source.txt"), "original");
      await execute("git", ["add", "."], { cwd: repo });
      await execute("git", ["commit", "-qm", "initial"], { cwd: repo });
      await new Promise<void>((resolve) =>
        model.listen(0, "127.0.0.1", resolve),
      );
      host = new RuntimeHost(path.join(root, "data"));
      await host.start();
      client = new HostClient(host.dataDir);
      await client.connect();
      const project = host.store.createProject({
        rootPath: repo,
        permissionMode: "yolo",
      });
      const session = host.store.createSession(
        project.id,
        "Actual local verification",
      );
      await client.request("saveProvider", {
        id: "local",
        name: "Local synthetic model",
        protocol: "openai-chat",
        baseUrl:
          "http://127.0.0.1:" + (model.address() as AddressInfo).port + "/v1",
        modelId: "fixture",
        apiKey: "synthetic",
        contextWindow: 8192,
        tools: true,
      });
      const started = (await client.request("sendMessage", {
        sessionId: session.id,
        prompt: "execute local echo",
        providerId: "local",
        permissionMode: "yolo",
      })) as { runId: string };
      await expect
        .poll(() => host!.store.getRun(started.runId)?.status, {
          timeout: process.platform === "win32" ? 30_000 : 12_000,
        })
        .toBe("succeeded");
      const event = host.store
        .listEvents(0, 1000)
        .find(
          (item) =>
            item.runId === started.runId &&
            item.type === "engine.tool_execution_end",
        )!;
      expect(event).toBeTruthy();
      const trusted = host.store.getTrustedToolExecution(event.eventId)!;
      expect(trusted.toolCallId).toBe("ui_trusted_echo");
      expect(trusted.exitCode).toBe(0);
      expect(trusted.versionStatus).toBe("known");
      const goal = host.store.createGoal(
        project.id,
        "Register actual local command",
        ["local command passes"],
      );
      await client.request("startGoal", { goalId: goal.id });
      const html = path.join(output, "fixture.html");
      await fs.writeFile(
        html,
        '<div id="root"></div><script type="module" src="/tests/goal-execution-evidence-ui.fixture.tsx"></script>',
      );
      vite = await createServer({
        root: process.cwd(),
        optimizeDeps: { entries: [html] },
        logLevel: "error",
        server: { host: "127.0.0.1", port: 5332, strictPort: false },
      });
      await vite.listen();
      const base =
        "http://127.0.0.1:" +
        (vite.httpServer!.address() as AddressInfo).port +
        "/" +
        path.relative(process.cwd(), html).replaceAll("\\", "/");
      const url = base + "?goalId=" + goal.id + "&language=" + language;
      const env: NodeJS.ProcessEnv = {
        ...process.env,
        TSUNAMI_EVIDENCE_DATA: host.dataDir,
        VITE_DEV_SERVER_URL: url,
      };
      delete env.ELECTRON_RUN_AS_NODE;
      delete env.TSUNAMI_ALLOW_INSECURE_SECRETS;
      app = await electron.launch({
        executablePath: createRequire(import.meta.url)("electron") as string,
        args: [
          path.resolve("tests/goal-execution-evidence-ui.fixture.cjs"),
          `--user-data-dir=${host.dataDir}`,
        ],
        env: Object.fromEntries(
          Object.entries(env).filter(
            (entry): entry is [string, string] => typeof entry[1] === "string",
          ),
        ),
        timeout: 45_000,
      });
      const page = await app.firstWindow();
      page.on("pageerror", (error) => {
        void fs.appendFile(
          path.join(output, "page-errors.log"),
          String(error) + "\n",
        );
      });
      page.on("console", (message) => {
        if (message.type() === "error")
          void fs.appendFile(
            path.join(output, "page-errors.log"),
            message.text() + "\n",
          );
      });
      page.setDefaultTimeout(process.platform === "win32" ? 15_000 : 5000);
      const label = (zh: string, en: string) =>
        language === "zh-CN" ? zh : en;
      // The Result field is a themed combobox whose list is portaled to <body>.
      const choosePass = async (scope: Locator) => {
        await scope
          .getByRole("combobox", { name: label("结果", "Result"), exact: true })
          .click();
        await page
          .getByRole("option", { name: label("通过", "Pass"), exact: true })
          .click();
      };
      const open = async (runId: string, ref: string) => {
        await page
          .getByRole("button", {
            name: label("登记验证", "Record verification"),
            exact: true,
          })
          .click();
        const modal = page.getByRole("dialog");
        await modal.getByLabel("Run ID", { exact: true }).fill(runId);
        await modal
          .getByLabel(label("命令结束事件 ID", "Command end event ID"), {
            exact: true,
          })
          .fill(ref);
        await modal
          .getByRole("button", {
            name: label("读取权威执行证据", "Load authoritative execution"),
            exact: true,
          })
          .click();
        return modal;
      };
      const dialog = await open(started.runId, event.eventId);
      const readonly = dialog.locator("dl");
      await expect.poll(() => readonly.count(), { timeout: 10_000 }).toBe(1);
      for (const value of [
        trusted.toolCallId,
        command,
        trusted.worktreeDigest!,
        event.eventId,
        trusted.startedAt,
        trusted.endedAt,
      ])
        expect(await readonly.textContent()).toContain(value);
      expect(await readonly.locator("input,textarea").count()).toBe(0);
      await choosePass(dialog);
      await dialog
        .getByLabel(label("证据摘要", "Evidence summary"), { exact: true })
        .fill("actual local command output");
      await dialog
        .getByRole("button", {
          name: label("保存验证记录", "Save verification record"),
          exact: true,
        })
        .click();
      await expect
        .poll(() => dialog.innerText(), { timeout: 10_000 })
        .toContain(label("验证记录已保存", "Verification record saved"));
      await page.screenshot({
        path: path.join(output, "trusted-evidence-saved.png"),
      });
      const requests = await page.evaluate(
        () => (window as any).evidenceFixture.trace,
      );
      const submitted = requests.find(
        (item: any) => item.method === "recordGoalVerification",
      ).params;
      expect(submitted.record).toMatchObject({
        runId: started.runId,
        toolCallId: trusted.toolCallId,
        args,
        command,
        startedAt: trusted.startedAt,
        endedAt: trusted.endedAt,
        worktreeDigest: trusted.worktreeDigest,
        outputRef: event.eventId,
        exitCode: 0,
      });
      const reopened = new RuntimeStore(host.dataDir);
      try {
        const quality = reopened
          .listGoals()
          .find((item) => item.id === goal.id)!.quality!;
        expect(quality.verifications).toHaveLength(1);
        expect(quality.verifications[0]).toMatchObject(submitted.record);
      } finally {
        reopened.close();
      }
      await dialog
        .getByRole("button", { name: label("关闭", "Close"), exact: true })
        .click();
      await expect
        .poll(
          () =>
            page.locator(".goal-quality details summary").first().textContent(),
          { timeout: 10_000 },
        )
        .toContain(label("证据通过", "Evidence passed"));
      await expect(
        client.request("completeGoal", { goalId: goal.id, evidence: [] }),
      ).rejects.toThrow(/independent passing review/);
      for (const patch of [
        { toolCallId: "forged" },
        { args: { command: "not-the-command" } },
        { startedAt: new Date(0).toISOString() },
        { worktreeDigest: "stale" },
        { criteriaRevision: "old-criteria" },
      ])
        await expect(
          client.request("recordGoalVerification", {
            goalId: goal.id,
            record: { ...submitted.record, id: randomUUID(), ...patch },
          }),
        ).rejects.toThrow();
      const foreign = host.store.createSession(project.id, "unrelated run");
      const foreignRun = host.store.createRun(foreign.id);
      host.store.updateRun(foreignRun.id, "interrupted");
      const mismatch = await open(foreignRun.id, event.eventId);
      await mismatch.getByRole("alert").waitFor();
      expect(
        await mismatch
          .getByRole("button", {
            name: label("保存验证记录", "Save verification record"),
            exact: true,
          })
          .isDisabled(),
      ).toBe(true);
      await mismatch
        .getByRole("button", { name: label("关闭", "Close"), exact: true })
        .click();
      const legacy = await open(started.runId, "legacy-missing-event");
      await legacy.getByRole("alert").waitFor();
      expect(
        await legacy
          .getByRole("button", {
            name: label("保存验证记录", "Save verification record"),
            exact: true,
          })
          .isDisabled(),
      ).toBe(true);
      await legacy
        .getByRole("button", { name: label("关闭", "Close"), exact: true })
        .click();
      const unknownGoal = host.store.createGoal(
        project.id,
        "Uncertain record acknowledgement",
        ["actual command accepted"],
      );
      await client.request("startGoal", { goalId: unknownGoal.id });
      await page.goto(
        base + "?goalId=" + unknownGoal.id + "&language=" + language,
      );
      await page
        .getByRole("button", {
          name: label("登记验证", "Record verification"),
          exact: true,
        })
        .waitFor();
      await page.evaluate(() => {
        (window as any).evidenceFixture.dropRecordAck = true;
      });
      const uncertain = await open(started.runId, event.eventId);
      await expect
        .poll(() => uncertain.locator("dl").count(), { timeout: 10_000 })
        .toBe(1);
      await uncertain
        .getByLabel(label("证据摘要", "Evidence summary"), { exact: true })
        .fill("committed record acknowledgement loss");
      await choosePass(uncertain);
      await uncertain
        .getByRole("button", {
          name: label("保存验证记录", "Save verification record"),
          exact: true,
        })
        .click();
      await expect
        .poll(
          () =>
            uncertain
              .getByRole("button", {
                name: label("查询登记状态", "Query registration status"),
                exact: true,
              })
              .isEnabled(),
          { timeout: 10_000 },
        )
        .toBe(true);
      expect(
        await uncertain
          .getByRole("button", {
            name: label("保存验证记录", "Save verification record"),
            exact: true,
          })
          .isDisabled(),
      ).toBe(true);
      const uncertainTrace = await page.evaluate(
        () => (window as any).evidenceFixture.trace,
      );
      expect(
        uncertainTrace.filter(
          (item: any) => item.method === "recordGoalVerification",
        ),
      ).toHaveLength(1);
      expect(
        host.store.listGoals().find((item) => item.id === unknownGoal.id)!
          .quality!.verifications,
      ).toHaveLength(1);
      await page.reload();
      await page
        .getByRole("button", {
          name: label("重开验证状态", "Reopen verification status"),
          exact: true,
        })
        .click();
      const restored = page.getByRole("dialog");
      await restored
        .getByRole("button", {
          name: label("查询登记状态", "Query registration status"),
          exact: true,
        })
        .click();
      await expect
        .poll(() => restored.innerText(), { timeout: 10_000 })
        .toContain(label("验证记录已保存", "Verification record saved"));
      expect(
        (
          await page.evaluate(() => (window as any).evidenceFixture.trace)
        ).filter((item: any) => item.method === "recordGoalVerification"),
      ).toHaveLength(0);
      await fs.writeFile(
        path.join(output, "unknown-no-replay.json"),
        JSON.stringify(
          {
            uncertainTrace,
            afterReload: await page.evaluate(
              () => (window as any).evidenceFixture.trace,
            ),
          },
          null,
          2,
        ),
      );
      const foreignRoot = path.join(root, "foreign");
      await fs.mkdir(foreignRoot);
      const foreignProject = host.store.createProject({
        rootPath: foreignRoot,
        permissionMode: "ask",
      });
      const foreignGoal = host.store.createGoal(
        foreignProject.id,
        "Foreign project must not borrow evidence",
        ["separate project"],
      );
      await client.request("startGoal", { goalId: foreignGoal.id });
      await page.goto(
        base + "?goalId=" + foreignGoal.id + "&language=" + language,
      );
      const foreignDialog = await open(started.runId, event.eventId);
      await foreignDialog.getByRole("alert").waitFor();
      expect(
        await foreignDialog
          .getByRole("button", {
            name: label("保存验证记录", "Save verification record"),
            exact: true,
          })
          .isDisabled(),
      ).toBe(true);
      expect(
        host.store.listGoals().find((item) => item.id === foreignGoal.id)!
          .quality!.verifications,
      ).toHaveLength(0);
      await page.goto(base + "?goalId=" + goal.id + "&language=" + language);
      await fs.writeFile(path.join(repo, "source.txt"), "changed revision");
      const stale = await open(started.runId, event.eventId);
      await expect
        .poll(() => stale.locator("dl").count(), { timeout: 10_000 })
        .toBe(1);
      await stale
        .getByLabel(label("证据摘要", "Evidence summary"), { exact: true })
        .fill("stale must not pass");
      await choosePass(stale);
      await stale
        .getByRole("button", {
          name: label("保存验证记录", "Save verification record"),
          exact: true,
        })
        .click();
      await stale.getByRole("alert").waitFor();
      expect(
        host.store.listGoals().find((item) => item.id === goal.id)!.quality!
          .verifications,
      ).toHaveLength(1);
      await page.screenshot({
        path: path.join(output, "stale-evidence-refused.png"),
      });
      await page.goto(base + "?goalId=" + goal.id + "&language=" + language);
      await page
        .getByRole("button", {
          name: label("人工接受（未验证）", "Accept unverified"),
          exact: true,
        })
        .click();
      const acceptance = page.getByRole("dialog");
      await acceptance
        .getByLabel(
          label("原因（将保留审计记录）", "Reason (retained in audit)"),
          { exact: true },
        )
        .fill("explicit human accepts stale result without verification");
      await acceptance.locator('button[type="submit"]').click();
      await expect
        .poll(
          () =>
            host!.store.listGoals().find((item) => item.id === goal.id)?.quality
              ?.completionKind,
          { timeout: 10_000 },
        )
        .toBe("accepted_unverified");
      await expect
        .poll(() => page.locator(".goal-quality").innerText(), {
          timeout: 10_000,
        })
        .toContain(label("人工接受（未验证）", "Human accepted (unverified)"));
      await fs.writeFile(
        path.join(output, "real-ui-registration.json"),
        JSON.stringify(
          {
            language,
            trusted,
            submitted,
            requests,
            withoutIndependentReview: "refused",
            stale: "refused",
            legacy: "refused",
            mismatch: "refused",
          },
          null,
          2,
        ),
      );
    } catch (error) {
      if (app) {
        const page = await app.firstWindow();
        await fs.writeFile(
          path.join(output, "failure.json"),
          JSON.stringify(
            {
              error: String(error),
              url: page.url(),
              body: await page
                .locator("body")
                .innerText()
                .catch(() => "unavailable"),
            },
            null,
            2,
          ),
        );
      }
      throw error;
    } finally {
      if (app) await app.close();
      client?.close();
      await host?.stop();
      model.closeAllConnections();
      await new Promise<void>((resolve) => model.close(() => resolve()));
      await vite?.close();
    }
  },
  process.platform === "win32" ? 90_000 : 60_000,
);
