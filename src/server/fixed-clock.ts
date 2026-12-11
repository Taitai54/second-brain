// Test fixture, preloaded into spawned processes (BUN_OPTIONS=--preload=<this file>) so a server,
// its restart and `bun run stats` all see the same local day, whatever the real clock says.
import { setSystemTime } from "bun:test";

setSystemTime(new Date(2026, 0, 1, 12, 0)); // local noon on 2026-01-01
