import { expect, test } from "bun:test";
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// The real entry point (`bun run start`) and the real `bun run stats`, on one DATA_DIR. Every
// process runs with the clock fixed at local noon on 2026-01-01 (fixed-clock.ts), so the day
// can't change between them.
const DAY = "2026-01-01";

function envFor(dataDir: string, extra: Record<string, string> = {}) {
  return { ...process.env, DATA_DIR: dataDir, BUN_OPTIONS: `--preload=${join(import.meta.dir, "fixed-clock.ts")}`, ...extra };
}

// Starts the server on a free port and waits until /health answers.
async function start(dataDir: string) {
  const probe = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response() });
  const url = new URL(`http://127.0.0.1:${probe.port}`);
  probe.stop(true);
  const proc = Bun.spawn(["bun", "src/server/main.ts"], { env: envFor(dataDir, { PORT: String(url.port) }) });
  for (const deadline = Date.now() + 10_000; ; ) {
    if ((await fetch(new URL("/health", url)).catch(() => null))?.ok) return { proc, url };
    if (proc.exitCode !== null || Date.now() > deadline) {
      proc.kill();
      await proc.exited;
      throw new Error("server did not become healthy");
    }
    await Bun.sleep(50);
  }
}

test("captures survive a restart, and stats counts them on that day's row", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "main-test-"));
  const thoughts = ["one", "two", "three"];
  let running: Awaited<ReturnType<typeof start>> | undefined;
  const stop = async () => {
    running?.proc.kill();
    await running?.proc.exited; // the server holds app.db open; Windows refuses to delete it until it exits
  };
  try {
    running = await start(dataDir);
    for (const text of thoughts) {
      const res = await fetch(new URL("/api/captures", running.url), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text }),
      });
      expect(res.status).toBe(201);
    }
    await stop();

    running = await start(dataDir);
    const today = (await (await fetch(new URL("/api/today", running.url))).json()) as { date: string; content: string };
    await stop();
    const captured = (s: string) => s.split("\n").filter((l) => l.startsWith("- ")).map((l) => l.slice(8));
    expect(today.date).toBe(DAY);
    expect(captured(today.content)).toEqual(thoughts);
    expect(captured(readFileSync(join(dataDir, "notes", `${DAY}.md`), "utf8"))).toEqual(thoughts);

    const stats = Bun.spawnSync(["bun", "run", "--silent", "stats"], { env: envFor(dataDir), stdout: "pipe" });
    const lines = stats.stdout.toString().trim().split(/\r?\n/);
    expect(lines[14]).toBe(`${DAY}  3         0`); // the last row is today
    expect(lines[15]).toBe("captured total=3 avg_per_day=0.2 days_with_any=1/14");
  } finally {
    await stop();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test("search finds a capture and a file edited while stopped after a restart; opening an old note shows in stats", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "main-test-"));
  let running: Awaited<ReturnType<typeof start>> | undefined;
  const stop = async () => {
    running?.proc.kill();
    await running?.proc.exited;
  };
  const get = async (path: string) => {
    const res = await fetch(new URL(path, running!.url));
    expect(res.status).toBe(200);
    return res.json();
  };
  try {
    running = await start(dataDir);
    const res = await fetch(new URL("/api/captures", running.url), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: "zebra crossing" }),
    });
    expect(res.status).toBe(201);
    await stop();

    // While the app is stopped, edit the day's note as a Windows editor would, and add an old note.
    appendFileSync(join(dataDir, "notes", `${DAY}.md`), "- 10:00 walrus\r\n");
    writeFileSync(join(dataDir, "notes", "2025-12-01.md"), "# 2025-12-01\n\n- 09:00 an old thought\n");

    running = await start(dataDir);
    expect(await get("/api/search?q=zebra")).toEqual([{ id: DAY, line: "- 12:00 zebra crossing" }]);
    expect(await get("/api/search?q=walrus")).toEqual([{ id: DAY, line: "- 10:00 walrus" }]);
    await get("/api/notes/2025-12-01");
    await get("/api/notes/2025-12-01");
    await stop();

    const stats = Bun.spawnSync(["bun", "run", "--silent", "stats"], { env: envFor(dataDir), stdout: "pipe" });
    const lines = stats.stdout.toString().trim().split(/\r?\n/);
    expect(lines[14]).toBe(`${DAY}  1         1`);
    expect(lines[16]).toBe("old_opened total=1 days_with_any=1/14");
  } finally {
    await stop();
    rmSync(dataDir, { recursive: true, force: true });
  }
});
