import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  AttachmentService,
  resolveMessageImages,
} from "../src/runtime/attachments.js";
import { RuntimeStore } from "../src/runtime/store.js";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0))
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
});

describe("image attachment delivery", () => {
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
