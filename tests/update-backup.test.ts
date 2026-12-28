import crypto from "node:crypto";
import fs from "node:fs/promises";
import http from "node:http";
import net, { type AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { afterEach, describe, expect, it } from "vitest";
import {
  installerCommand,
  UpdateManager,
} from "../src/runtime/update-manager.js";

const cleanup: (() => unknown)[] = [];
afterEach(async () => {
  for (const step of cleanup.splice(0).reverse()) await step();
});

async function fixture() {
  // Short name: a Unix socket path is limited to 104 bytes on macOS.
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "ts-"));
  cleanup.push(() =>
    fs.rm(root, { recursive: true, force: true, maxRetries: 5 }),
  );
  const dataDir = path.join(root, "data");
  await fs.mkdir(dataDir);
  return { root, dataDir, manager: new UpdateManager(dataDir) };
}

async function openDatabase(file: string) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const db = new Database(file);
  cleanup.push(() => db.close());
  db.pragma("journal_mode = WAL");
  db.exec(
    "CREATE TABLE event(id INTEGER PRIMARY KEY, body TEXT); CREATE INDEX event_body ON event(body)",
  );
  return db;
}

function rows(db: Database.Database): number {
  return db.prepare("SELECT COUNT(*) FROM event").pluck().get() as number;
}

describe("data backup", () => {
  it.skipIf(process.platform === "win32")(
    "backs up the data of a running Host without its socket, locks and caches",
    async () => {
      const { root, dataDir, manager } = await fixture();
      const server = net.createServer();
      await new Promise<void>((resolve) =>
        server.listen(path.join(dataDir, "host.sock"), resolve),
      );
      cleanup.push(() => new Promise((resolve) => server.close(resolve)));
      await fs.symlink(
        path.join(root, "instance"),
        path.join(dataDir, "SingletonSocket"),
      );
      await fs.symlink("machine-123", path.join(dataDir, "SingletonLock"));
      for (const [name, text] of [
        ["host.json", "address"],
        ["host.lock", ""],
        ["host.lock-journal", ""],
        ["secrets.json", "{}"],
        ["Cache/Cache_Data/f_0001", "cached page"],
        ["updates/TSUNAMI-0.2.0.dmg", "installer"],
        ["engine/session 1/sessions/记录.jsonl", "line\n"],
      ] as const) {
        const file = path.join(dataDir, name);
        await fs.mkdir(path.dirname(file), { recursive: true });
        await fs.writeFile(file, text, { mode: 0o600 });
      }

      const { backupPath } = await manager.backup();

      expect((await fs.readdir(backupPath!)).sort()).toEqual([
        "engine",
        "secrets.json",
      ]);
      expect(
        await fs.readFile(
          path.join(backupPath!, "engine/session 1/sessions/记录.jsonl"),
          "utf8",
        ),
      ).toBe("line\n");
      expect(
        (await fs.stat(path.join(backupPath!, "secrets.json"))).mode & 0o777,
      ).toBe(0o600);
      expect((await manager.state()).backupPath).toBe(backupPath);
    },
  );

  it("copies databases that are being written without damage", async () => {
    const { dataDir, manager } = await fixture();
    const databases = [
      await openDatabase(path.join(dataDir, "tsunami.db")),
      await openDatabase(path.join(dataDir, "memory", "memory.db")),
    ];
    const write = (count: number) => {
      for (const db of databases) {
        const insert = db.prepare("INSERT INTO event(body) VALUES (?)");
        db.transaction(() => {
          for (let index = 0; index < count; index++)
            insert.run(Math.random().toString(36).repeat(30));
        })();
      }
    };
    write(20_000);
    let writing = true;
    const writer = (async () => {
      while (writing && databases.every((db) => db.open)) {
        write(40);
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
    })();
    try {
      for (let round = 0; round < 3; round++) {
        const committed = databases.map(rows);
        const { backupPath } = await manager.backup();
        for (const [index, name] of [
          "tsunami.db",
          "memory/memory.db",
        ].entries()) {
          const copy = new Database(path.join(backupPath!, name), {
            readonly: true,
          });
          try {
            expect(copy.pragma("integrity_check(1)", { simple: true })).toBe(
              "ok",
            );
            expect(rows(copy)).toBeGreaterThanOrEqual(committed[index]!);
          } finally {
            copy.close();
          }
        }
      }
    } finally {
      writing = false;
      await writer;
    }
  }, 60_000);

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "reports a file it cannot read and leaves no partial backup",
    async () => {
      const { root, dataDir, manager } = await fixture();
      await fs.writeFile(path.join(dataDir, "settings.json"), "{}");
      await fs.writeFile(path.join(dataDir, "locked.json"), "{}", { mode: 0 });
      await expect(manager.backup()).rejects.toThrow(/locked\.json/);
      expect(await fs.readdir(path.join(root, "tsunami-backups"))).toEqual([]);
      expect((await manager.state()).backupPath).toBeUndefined();
    },
  );

  it("restores an older database over a newer one", async () => {
    const { dataDir, manager } = await fixture();
    const file = path.join(dataDir, "tsunami.db");
    const db = await openDatabase(file);
    db.prepare("INSERT INTO event(body) VALUES ('before')").run();
    const { backupPath } = await manager.backup();
    const late = db.prepare("INSERT INTO event(body) VALUES (?)");
    for (let index = 0; index < 500; index++) late.run(`after ${index}`);
    // A Host that was killed leaves the write-ahead log behind.
    const log = await fs.readFile(`${file}-wal`);
    db.close();
    await fs.writeFile(`${file}-wal`, log);

    await manager.restore(backupPath);

    const restored = new Database(file);
    cleanup.push(() => restored.close());
    expect(restored.pragma("integrity_check(1)", { simple: true })).toBe("ok");
    expect(restored.prepare("SELECT body FROM event").pluck().all()).toEqual([
      "before",
    ]);
  });

  it.skipIf(process.platform === "win32")(
    "does not bring back the files of a Host that ran long ago",
    async () => {
      const { root, dataDir, manager } = await fixture();
      // A backup that an older version of the app, or the user by hand, has made.
      const backup = path.join(root, "backup");
      await fs.mkdir(path.join(backup, "engine"), { recursive: true });
      await fs.writeFile(path.join(backup, "engine", "host.json"), "a session");
      await fs.writeFile(path.join(backup, "secrets.json"), "{}");
      for (const name of ["host.json", "host.lock", "host.lock-journal"])
        await fs.writeFile(path.join(backup, name), "of a former process");
      await fs.symlink("machine-123", path.join(backup, "SingletonLock"));
      const server = net.createServer();
      await new Promise<void>((resolve) =>
        server.listen(path.join(backup, "host.sock"), resolve),
      );
      cleanup.push(() => new Promise((resolve) => server.close(resolve)));
      await fs.writeFile(path.join(dataDir, "host.json"), "of the running one");

      await manager.restore(backup);

      expect((await fs.readdir(dataDir)).sort()).toEqual([
        "engine",
        "host.json",
        "secrets.json",
      ]);
      expect(await fs.readFile(path.join(dataDir, "host.json"), "utf8")).toBe(
        "of the running one",
      );
      expect(await fs.readdir(path.join(dataDir, "engine"))).toEqual([
        "host.json",
      ]);
    },
  );
});

describe("installer hand-over", () => {
  it("keeps the file type that the system needs to open the installer", async () => {
    const { manager } = await fixture();
    const image = Buffer.from("disk image");
    const server = http.createServer((request, response) => {
      const { port } = server.address() as AddressInfo;
      response.end(
        request.url === "/manifest.json"
          ? JSON.stringify({
              version: "0.2.0",
              url: `http://127.0.0.1:${port}/TSUNAMI-Sci-0.2.0-mac-x64.dmg`,
              sha256: crypto.createHash("sha256").update(image).digest("hex"),
            })
          : image,
      );
    });
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    cleanup.push(() => new Promise((resolve) => server.close(resolve)));
    const { port } = server.address() as AddressInfo;
    await manager.check(`http://127.0.0.1:${port}/manifest.json`);
    const { phase, artifactPath } = await manager.download();
    expect(phase).toBe("ready");
    expect(path.basename(artifactPath!)).toBe(
      process.platform === "darwin" ? "TSUNAMI-0.2.0.dmg" : "TSUNAMI-0.2.0.exe",
    );
  });

  it("opens the installer on macOS and runs it elsewhere", () => {
    expect(installerCommand("/data/updates/T-1.0.0.dmg", "darwin")).toEqual({
      file: "/usr/bin/open",
      args: ["/data/updates/T-1.0.0.dmg"],
    });
    expect(installerCommand("C:\\updates\\T-1.0.0.exe", "win32")).toEqual({
      file: "C:\\updates\\T-1.0.0.exe",
      args: [],
    });
  });
});
