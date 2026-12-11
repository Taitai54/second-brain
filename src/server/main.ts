import { join } from "node:path";
import { serveStatic } from "hono/bun";
import { createApp } from "./app";
import { openDb } from "./db";
import { createNotionConfigFromEnv, runFullNotionSync } from "./notion";

// Production mode: one process serves the API and the built UI from dist/.
const port = Number(process.env.PORT ?? 3000);
const dataDir = process.env.DATA_DIR ?? "data";
const db = openDb(join(dataDir, "app.db"));
const notion = createNotionConfigFromEnv();
const app = createApp(db, dataDir, { notion });
app.use("/*", serveStatic({ root: "./dist" }));
app.get("*", serveStatic({ path: "./dist/index.html" }));

const server = Bun.serve({ port, hostname: "127.0.0.1", fetch: app.fetch });
console.log(`App on ${server.url}${notion ? " (Notion sync enabled)" : " (local-only mode)"}`);

if (notion) {
  const syncOnce = () => {
    void runFullNotionSync(db, notion).catch((e: unknown) => console.error("background notion sync failed", e));
  };
  syncOnce();
  const interval = setInterval(syncOnce, 5 * 60_000);
  interval.unref();
}
