# Architecture

## Stack
- Bun (runtime, package manager, test runner, SQLite), TypeScript strict, React + Vite for the UI, Hono on Bun for the API, SQLite through `bun:sqlite`, tests with `bun test`, type check with `tsc --noEmit`.
- Why: the kit's supported stack, with the same commands on Windows, macOS and Linux. It is already scaffolded from the kit's `stack/` folder, so Phase 1 does not scaffold.

## How it runs
- Install: `bun install`
- Develop: `bun run dev` (Vite dev server for the UI, with the API server beside it)
- Start (production mode): `bun run start`, one Bun process serving the API and the built UI, reading the port from `PORT` (default 3000), bound to `127.0.0.1`
- Build the UI: `bun run build` (into `dist/`)
- Health: `GET /health` answers `200 ok` once the app is ready
- Test everything: `bun run check` (`tsc --noEmit`, then `bun test`). CI runs exactly this.
- The bet's command: `bun run stats`

## Shape
- Browser UI -> HTTP API under `/api` -> markdown files and one SQLite file.
- `src/server/app.ts`: the API routes under `/api`, plus `/health`.
- `src/server/db.ts`: the SQLite file and its tables (schema changes are additive), and `EVENT_TYPES`, the one place event names live: the name `bun run stats` shows for each, and the name stored in the events table. The server and `bun run stats` both import it.
- `src/server/notes.ts` (Phase 1–4): lists, reads, creates, and appends markdown note files, parses `[[links]]`, owns created dates, the "old" rule, and deterministic daily resurfacing. The only code that touches the notes folder.
- `src/server/notion.ts` (Release 2): optional two-way Notion API adapter (`HttpNotionClient` behind `NotionClient` interface) with retry/backoff, outbound sync queue flushing, and incremental inbound page pulling.
- `src/server/main.ts`: production entry; reads `PORT`, `DATA_DIR` (default `data/`), and optional `NOTION_API_KEY` + `NOTION_DATABASE_ID` (starting initial + 5-minute background Notion sync when configured).
- `src/web/`: the React UI. `App.tsx` is the home screen: the capture box, search with its results, and today's daily note or the note opened from a result.
- `scripts/stats.ts`: the bet's command. `scripts/dev.ts`: the dev servers.
- Tests are `*.test.ts` beside the code.

## Data
- **Notes are markdown files**, the source of truth, under `<DATA_DIR>/notes/`.
  - A daily note is `YYYY-MM-DD.md` (local date), starting with `# YYYY-MM-DD`. Each capture appends one line: `- HH:MM <text>` (local time).
  - A titled note (Phase 4) is `<Title>.md`, with characters that are invalid in file names on Windows, macOS or Linux replaced by `-`. It starts with `# <Title>`.
  - A note's created date: the date in a daily note's name; for a titled note, the date it was first created, recorded in SQLite. Until Phase 4, a `.md` file whose name is not a valid date has no created date, so it is searchable and openable but never "old".
- **SQLite at `<DATA_DIR>/app.db`**, created on first start, never committed. Holds:
  - Events: `note_captured` and `old_note_opened` (the note's id and the local date). `bun run stats` reads only these.
  - The search index (Phase 2): `note_lines`, one row per non-blank line of each note. `createApp` rebuilds it from the files on every start, and each capture re-indexes its note. Search is a case-insensitive (ASCII) substring match over these lines, showing each note's first matching line.
  - Links & metadata (Phase 4): `note_links` derived from `[[...]]` in markdown files (rebuilt on start), and `note_meta` recording titled notes' first-created dates.
  - Notion sync (Release 2): `notion_pages` (local mirror of shared Notion pages indexed into `note_lines` for search & resurfacing), `notion_sync_queue` (persistent outbound queue), and `notion_sync_state` (pull cursor & status).
- "Old" means a note created more than 7 calendar days before the day it is opened. `old_note_opened` is written at most once per note per day: a partial unique index on `events` keeps that rule for every writer. Only `GET /api/notes/:id` records an open.
- Resurfacing (Phase 3) picks 3 old notes at random with the local date as the seed, so the list is stable all day and across restarts.

## `bun run stats` output
Prints, for the 14 local days ending today:
```
date        captured  old_opened
2026-10-30  0         0
...
2026-11-12  3         1
captured total=<n> avg_per_day=<x.x> days_with_any=<d>/14
old_opened total=<n> days_with_any=<d>/14
```
With no data (or no database file yet), it prints 14 zero rows and zero totals, and exits 0.

## Boundaries
- Local only: the server binds to `127.0.0.1`, no auth because it is single user on localhost.
- Optional external network calls: only `src/server/notion.ts` calls the Notion API when `NOTION_API_KEY` and `NOTION_DATABASE_ID` are set (listed in `.env.example`). Without them the app runs 100% locally and `bun run check` passes with zero network calls using a fake client.
- The app never deletes or rewrites a note file. Writes are appends, or creating a new file.
- Path safety: note names from the browser are never used as paths directly; `src/server/notes.ts` serves a note only when the id exactly matches a file it listed in `<DATA_DIR>/notes/`.

## Decisions deferred
- Search ranking beyond "contains the word": settle when search results exceed one screen in real use.
- Watching the notes folder for edits while the app runs: Phase 2 rebuilds the index on start only. Settle if the owner edits files with the app open and misses results.
- Asking notes with an AI model: a later release, using the Anthropic SDK with `ANTHROPIC_API_KEY`, and a fake in tests.
