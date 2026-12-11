import { expect, setSystemTime, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/server/app";
import { EVENT_TYPES, openDb, recordEvent, type EventType } from "../src/server/db";
import { renderStats } from "./stats";

function withDb(run: (db: ReturnType<typeof openDb>, dir: string) => Promise<void> | void) {
  return async () => {
    const dir = mkdtempSync(join(tmpdir(), "stats-test-"));
    const db = openDb(join(dir, "app.db"));
    try {
      await run(db, dir);
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  };
}

test(
  "each day's row and both summary lines count the events in the 14 days ending today",
  withDb((db) => {
    const on = (type: EventType, localDate: string) => recordEvent(db, type, { noteId: localDate, localDate });
    on(EVENT_TYPES.captured, "2025-12-18"); // the 15th day back: outside the window
    on(EVENT_TYPES.captured, "2025-12-19"); // the oldest day shown
    on(EVENT_TYPES.captured, "2025-12-25");
    on(EVENT_TYPES.captured, "2025-12-25");
    on(EVENT_TYPES.old_opened, "2025-12-25");
    on(EVENT_TYPES.captured, "2026-01-01");
    on(EVENT_TYPES.old_opened, "2026-01-01");
    on(EVENT_TYPES.old_opened, "2026-01-01");

    const lines = renderStats(db, new Date(2026, 0, 1, 12, 0)).split("\n");
    expect(lines).toHaveLength(17);
    expect(lines[0]).toBe("date        captured  old_opened");
    expect(lines[1]).toBe("2025-12-19  1         0");
    expect(lines[7]).toBe("2025-12-25  2         1");
    expect(lines[14]).toBe("2026-01-01  1         2");
    expect(lines[15]).toBe("captured total=4 avg_per_day=0.3 days_with_any=3/14");
    expect(lines[16]).toBe("old_opened total=3 days_with_any=2/14");
  }),
);

test(
  "a late-evening capture counts on its local day, even where UTC is already the next day",
  withDb(async (db, dir) => {
    const previousTz = process.env.TZ;
    const offsetBefore = new Date(2026, 0, 1, 12).getTimezoneOffset();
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

      const lines = renderStats(db).split("\n"); // still 23:30 on Jan 1, local
      expect(lines[14]).toBe("2026-01-01  1         0"); // today, the last row, is the local day
      expect(lines[15]).toBe("captured total=1 avg_per_day=0.1 days_with_any=1/14");
    } finally {
      setSystemTime();
      if (previousTz === undefined) delete process.env.TZ;
      else process.env.TZ = previousTz;
    }
    expect(new Date(2026, 0, 1, 12).getTimezoneOffset()).toBe(offsetBefore); // later tests keep their zone
  }),
);
