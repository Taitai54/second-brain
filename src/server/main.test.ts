import { expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// The real entry point (`bun run start`) serves the capture API over HTTP into its DATA_DIR.
test("the started server saves a capture into its data dir", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "main-test-"));
  const proc = Bun.spawn(["bun", "src/server/main.ts"], {
    env: { ...process.env, DATA_DIR: dataDir, PORT: "0" },
    stdout: "pipe",
  });
  try {
    // main.ts prints the URL it bound to; PORT=0 lets the OS pick a free port.
    const reader = proc.stdout.getReader();
    let out = "";
    while (!/App on (\S+)/.test(out)) {
      const { value, done } = await reader.read();
      if (done) throw new Error(`server exited before listening: ${out}`);
      out += new TextDecoder().decode(value);
    }
    const url = new URL(out.match(/App on (\S+)/)![1]!);
    reader.releaseLock();

    const res = await fetch(new URL("/api/captures", url), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: "from the real server" }),
    });
    expect(res.status).toBe(201);
    const [file] = readdirSync(join(dataDir, "notes"));
    expect(readFileSync(join(dataDir, "notes", file!), "utf8")).toContain("from the real server");
  } finally {
    proc.kill();
    await proc.exited; // the server holds app.db open; Windows refuses to delete it until it exits
    rmSync(dataDir, { recursive: true, force: true });
  }
});
