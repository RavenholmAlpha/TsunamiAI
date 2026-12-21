import fs from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { HostClient } from "../src/desktop/host-client.js";
import {
  AttachmentService,
  resolveMessageImages,
} from "../src/runtime/attachments.js";
import { RuntimeHost } from "../src/runtime/host.js";
import { RuntimeStore } from "../src/runtime/store.js";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0))
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
});

it("rejects unsupported image attachments at Host IPC before persisting a message", async () => {
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), "tsunami-host-image-capability-"),
  );
  roots.push(root);
  const dataDir = path.join(root, "data");
  const host = new RuntimeHost(dataDir, 60 * 60 * 1000);
  const client = new HostClient(dataDir);
  try {
    await host.start();
    const project = (await client.request("createProject", {
      rootPath: root,
      name: "No image model",
    })) as { id: string };
    const session = (await client.request("createSession", {
      projectId: project.id,
      title: "Image rejection",
    })) as { id: string };
    const provider = (await client.request("saveProvider", {
      id: "text-only",
      name: "Text only",
      protocol: "openai-chat",
      baseUrl: "http://127.0.0.1:9/v1",
      modelId: "text-model",
      tools: true,
      images: false,
    })) as { id: string };
    const attachment = (await client.request("attachData", {
      name: "image.png",
      mimeType: "image/png",
      dataBase64: Buffer.from("image").toString("base64"),
      projectId: project.id,
      sessionId: session.id,
    })) as { id: string };
    await expect(
      client.request("sendMessage", {
        sessionId: session.id,
        prompt: "Describe this",
        providerId: provider.id,
        attachmentIds: [attachment.id],
        mode: "execute",
        permissionMode: "auto",
      }),
    ).rejects.toThrow(/does not support images/);
    const snapshot = (await client.request("snapshot")) as {
      messages: Array<{ sessionId: string; text: string }>;
      runs: Array<{ sessionId: string }>;
    };
    expect(
      snapshot.messages.filter(
        (message) =>
          message.sessionId === session.id && message.text === "Describe this",
      ),
    ).toEqual([]);
    expect(snapshot.runs.filter((run) => run.sessionId === session.id)).toEqual(
      [],
    );
  } finally {
    client.close();
    await host.stop();
  }
});

describe("image attachment delivery", () => {
  it("sends the picture of a message to a model that reads pictures", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-picture-"));
    roots.push(root);
    const dataBase64 =
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
    const requests: string[] = [];
    const server = http.createServer(async (request, response) => {
      let body = "";
      for await (const chunk of request) body += chunk;
      requests.push(body);
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.end(
        'data: {"choices":[{"delta":{"content":"A point."},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
      );
    });
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const host = new RuntimeHost(path.join(root, "data"), 60 * 60 * 1000);
    const client = new HostClient(host.dataDir);
    try {
      await host.start();
      const { id: projectId } = (await client.request("createProject", {
        rootPath: root,
      })) as { id: string };
      const { id: sessionId } = (await client.request("createSession", {
        projectId,
      })) as { id: string };
      await client.request("saveProvider", {
        id: "vision",
        name: "Vision",
        protocol: "openai-chat",
        baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
        modelId: "vision",
        apiKey: "fixture",
        tools: true,
        images: true,
      });
      const picture = (await client.request("attachData", {
        name: "point.png",
        mimeType: "image/png",
        dataBase64,
        projectId,
        sessionId,
      })) as { id: string };
      await client.request("sendMessage", {
        sessionId,
        prompt: "What is this?",
        providerId: "vision",
        attachmentIds: [picture.id],
      });
      await expect.poll(() => requests.length, { timeout: 45_000 }).toBe(1);
      expect(requests[0]).toContain(dataBase64);
    } finally {
      client.close();
      await host.stop();
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
  }, 60_000);

  it("reads only owned, unchanged image bytes and links metadata to a user message", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-image-"));
    roots.push(root);
    const store = new RuntimeStore(path.join(root, "data"));
    try {
      const project = store.createProject({ rootPath: root });
      const owner = store.createSession(project.id);
      const other = store.createSession(project.id);
      const service = new AttachmentService(store, path.join(root, "data"));
      const saved = await service.saveData({
        dataBase64: Buffer.from("image bytes").toString("base64"),
        name: "paste.png",
        mimeType: "image/png",
        projectId: project.id,
        sessionId: owner.id,
      });
      await expect(
        resolveMessageImages(
          service,
          [saved.id],
          {
            capabilities: {
              tools: true,
              images: false,
              reasoning: false,
              parallelTools: false,
            },
          },
          owner.id,
          project.id,
        ),
      ).rejects.toThrow(/support images/);
      expect(
        await resolveMessageImages(
          service,
          [saved.id],
          {
            capabilities: {
              tools: true,
              images: true,
              reasoning: false,
              parallelTools: false,
            },
          },
          owner.id,
          project.id,
        ),
      ).toMatchObject([{ type: "image", mimeType: "image/png" }]);
      await expect(
        service.readImage(saved.id, other.id, project.id),
      ).rejects.toThrow(/session|ownership/i);
      expect(
        await service.readImage(saved.id, owner.id, project.id),
      ).toMatchObject({
        type: "image",
        data: Buffer.from("image bytes").toString("base64"),
        mimeType: "image/png",
      });
      const message = store.addMessage(owner.id, "user", "Look at this");
      store.linkMessageAttachments(message.id, [saved.id]);
      expect(store.listMessages(owner.id)[0]?.attachments).toMatchObject([
        { id: saved.id, name: "paste.png" },
      ]);
      await fs.writeFile(saved.path, "tampered");
      await expect(
        service.readImage(saved.id, owner.id, project.id),
      ).rejects.toThrow(/hash/);
    } finally {
      store.close();
    }
  });
});
