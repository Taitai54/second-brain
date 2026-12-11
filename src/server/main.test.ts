import { expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { localDate } from "./notes";

// Starts the real entry point (`bun run start`) on DATA_DIR and waits until it listens.
// main.ts prints the URL it bound to; PORT=0 lets the OS pick a free port.
async function start(dataDir: string) {
  const proc = Bun.spawn(["bun", "src/server/main.ts"], {
    env: { ...process.env, DATA_DIR: dataDir, PORT: "0" },
    stdout: "pipe",
  });
  const reader = proc.stdout.getReader();
  let out = "";
  while (!/App on (\S+)/.test(out)) {
    const { value, done } = await reader.read();
    if (done) throw new Error(`server exited before listening: ${out}`);
    out += new TextDecoder().decode(value);
  }
  reader.releaseLock();
  return { proc, url: new URL(out.match(/App on (\S+)/)![1]!) };
}

const post = (url: URL, text: string) =>
  fetch(new URL("/api/captures", url), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ text }),
  });

test("the started server saves a capture into its data dir", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "main-test-"));
  const { proc, url } = await start(dataDir);
  try {
    expect((await post(url, "from the real server")).status).toBe(201);
    const [file] = readdirSync(join(dataDir, "notes"));
    expect(readFileSync(join(dataDir, "notes", file!), "utf8")).toContain("from the real server");
  } finally {
    proc.kill();
    await proc.exited; // the server holds app.db open; Windows refuses to delete it until it exits
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test("captures survive a restart, and stats counts them on today's row", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "main-test-"));
  const thoughts = ["one", "two", "three"];
  let running: Awaited<ReturnType<typeof start>> | undefined;
  try {
    running = await start(dataDir);
    for (const t of thoughts) expect((await post(running.url, t)).status).toBe(201);
    running.proc.kill();
    await running.proc.exited;

    running = await start(dataDir);
    const today = (await (await fetch(new URL("/api/today", running.url))).json()) as { date: string; content: string };
    const onDisk = readFileSync(join(dataDir, "notes", `${today.date}.md`), "utf8");
    const captured = (s: string) => s.split("\n").filter((l) => l.startsWith("- ")).map((l) => l.slice(8));
    expect(captured(today.content)).toEqual(thoughts);
    expect(captured(onDisk)).toEqual(thoughts);
    running.proc.kill();
    await running.proc.exited;

    const stats = Bun.spawnSync(["bun", "scripts/stats.ts"], { env: { ...process.env, DATA_DIR: dataDir }, stdout: "pipe" });
    const out = stats.stdout.toString();
    expect(out).toContain(`${localDate(new Date())}  3         0`);
    expect(out).toContain("captured total=3 ");
  } finally {
    running?.proc.kill();
    await running?.proc.exited;
    rmSync(dataDir, { recursive: true, force: true });
  }
});
