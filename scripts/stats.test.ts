import { expect, setSystemTime, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/server/app";
import { openDb } from "../src/server/db";
import { renderStats } from "./stats";

test("a late-evening capture counts on its local day, even where UTC is already the next day", async () => {
  const previousTz = process.env.TZ;
  const offsetBefore = new Date(2026, 0, 1, 12).getTimezoneOffset();
  const dir = mkdtempSync(join(tmpdir(), "stats-test-"));
  const db = openDb(join(dir, "app.db"));
  process.env.TZ = "America/Los_Angeles";
  try {
    const lateEvening = new Date(2026, 0, 1, 23, 30);
    expect(lateEvening.toISOString()).toBe("2026-01-02T07:30:00.000Z"); // UTC has moved on
    setSystemTime(lateEvening);
    const res = await createApp(db, dir).request("/api/captures", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: "late thought" }),
    });
    expect(res.status).toBe(201);

    const lines = renderStats(db, new Date(2026, 0, 2, 9, 0)).split("\n");
    expect(lines[1]).toStartWith("2025-12-20 "); // the 14 days end today
    expect(lines[13]).toBe("2026-01-01  1         0");
    expect(lines[14]).toBe("2026-01-02  0         0");
    expect(lines[15]).toBe("captured total=1 avg_per_day=0.1 days_with_any=1/14");
  } finally {
    setSystemTime();
    if (previousTz === undefined) delete process.env.TZ;
    else process.env.TZ = previousTz;
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
  expect(new Date(2026, 0, 1, 12).getTimezoneOffset()).toBe(offsetBefore); // later tests keep their zone
});
