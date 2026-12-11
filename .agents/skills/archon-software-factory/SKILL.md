---
name: archon-software-factory
description: |
  Operate the Archon software factory pack day to day: see where every work item is and
  what waits on the operator, order items (one, several, on their own branch, as parts of
  a larger item, or by label), answer the asks stages leave, read the factory report on a
  pull request, split a large item, pause and resume the factory, and bring it back in
  order after a pack update. Use when the operator says "check the factory", "what is the
  factory waiting on", "where is issue N", "order this issue", "send this through the
  factory", "answer that ask", "land it", "send it back", "pause the factory", or starts
  a session on a project where the pack is set up.
  NOT for: setting the pack up (read the README in the pack's repository), or Archon's own commands and
  run control (use the archon-cli skill).
argument-hint: "[item key | ask ref | intent]"
---

# Operating the software factory

The pack `dynamous-community/archon-software-factory` turns a **work order** into an **item** and moves
it through **stages**: order, triage, split (when needed), link, plan, build, check, host round,
land gate, land, landed check, discoveries drain. Each stage is one Archon run on the item.
**Bindings** start the next stage when one ends. A stage that needs a decision ends and
leaves an **ask**; the answer starts what follows. To **land** is to merge the change into
its landing branch.

You operate it for a person. Until they tell you which asks you may answer, bring every
ask to them.

Route by intent:

| The operator wants to... | Read |
|---|---|
| Know where an item is, why it does not move, or split a large one | `items.md` |
| Answer an ask, or read the report on a pull request | `asks.md` |
| Start a session, order work, pause, or handle a pack update | this file |
| Notice a rule the person keeps applying by hand, and suggest it as a policy or ruling | `policies.md` |
| Set the pack up or change a setting | The README at https://github.com/dynamous-community/archon-software-factory. To set models, copy `.pack/models/recommended.yaml` (or `claude-only.yaml`) from there to a file of the person's own and point `--config` at the copy; the installed pack's copy changes on a pack update. |
| Use an Archon command this skill does not teach (resume, cancel, wait, logs) | the `archon-cli` skill |

- Run every command from the project's checkout; the directory selects the project.
- In run lists a stage reads as `dynamous-community/archon-software-factory:<stage>`, or as the bare stage name when the pack is run from a folder. Other packs' runs and items share the lists: a factory item is one whose runs include `order`.
- Answer and rule with `--as <a name for yourself>`, the same name every time, so the record says who decided.
- On routine work, watch for answers the person keeps giving the same way, overrules, and documents no policy names. Suggest a policy or ruling when you see one (`policies.md`); never write one unasked.

## Each time a session starts

Do these before anything else, and tell the person what you found in a few lines.

1. `archon workflow status --json`: which holds are set (`holds`, empty when none: the install
   hold, or a hold on a project or an item), which runs are active,
   and which have a stalled tool call (`attention`).
2. `archon workflow attention --json`: every open ask, and every item that nothing moves
   (`kind: stopped`, with the stage, the outcome and why): its last run failed, ended where
   nothing starts, was cancelled or abandoned (`cancelled: true`), or left asks or waits that
   all closed with nothing started after them; also a run whose process is gone and a start
   that was refused. A failed run that only observes its item (a landed check, say), failed
   at launch, or ran on no item is `kind: run_failed`. All of them wait on an operator and
   take no answer; each entry's text names the commands that close it, and `items.md`, "An
   item that stopped or failed", says which to choose. Step 4 is the cross-check: an item
   whose runs all predate recorded stops can still rest unlisted.
3. `archon trigger check`: exits nonzero and names the file when a binding is broken.
   A broken binding refuses item runs on the whole install, so fix it first.
4. `archon workflow items --since 7d --limit 100 --json`: every item with a run in the window,
   each with its runs, open asks (`questions`), answers and merge. It is paged: pass the
   `next` value back until there is none. Look for an item with no merge, no open ask and
   no run in flight whose last run ended hours ago: that is one to read with step 5.
5. For an item that should be moving and is not: `archon workflow runs --item <key>`
   (`items.md` says what each outcome leads to). It
   says what a start waits behind, when a run's owner process is gone (with the `resume`
   and `abandon` commands), and when an admitted start is `unowned` (run it once with
   `archon trigger execute <request-id> --host <host-id>`). Never abandon a run because
   it is old; abandon only one whose process you have verified is gone.
6. With label intake set up: `archon workflow wake schedule status --json` shows whether
   the wake job is installed, registered, and what its last pass failed on.

Then keep one `archon workflow attention --watch --json` stream open as a background task
for the session (archon-cli skill, "Watch once").

## Ordering

A work order is a JSON file fired at the order binding. The order file is the
`...-order-<digest>.json` in the directory setup wrote the bindings to. If you cannot find
it, ask; do not guess a path.

```json
{ "key": "issue-123", "source": "https://github.com/<owner>/<name>/issues/123", "text": "", "land_on": "", "part_of": "" }
```

```bash
archon trigger fire --config ~/.archon/bindings/<owner>/<name>/<the order file> --inputs order.json
# one issue, with no file:
archon trigger fire --config ~/.archon/bindings/<owner>/<name>/<the order file> --input key=issue-123 --input source=<issue url>
```

`key` and one of `source` or `text` are required. A run reads the item as it was ordered:
an edit or a comment on the issue after the order reaches no later stage. Before ordering,
check that the issue states the problem, the desired outcome and what acceptance looks like.
A thin item produces a confident answer to the wrong question. When the issue lacks one of
these, suggest how to improve it; edit it only when the person agrees.

- **A PRD, an epic or any large piece of work.** Order it whole, as one item: its text or
  the issue that holds it. Do not cut it into orders yourself. Triage judges whether it is one
  change, split cuts it into members and link orders them; cutting it yourself skips all three,
  and nothing then records how the pieces relate. If the person wants it cut a particular way,
  put that in the order's `text` for split to follow.
- **Several items.** One order file and one fire per item, or one work order that lists
  them: `{ "key": "wo-12", "land_on": "", "items": [{ "key": "issue-41", "source": "..." },
  { "key": "issue-42", "source": "...", "depends_on": "issue-41" }] }`. Each member is
  recorded as part of `wo-12` and ordered by itself. `depends_on` is optional: the
  factory's link stage finds and records which member waits for which. Never run
  `archon workflow link` yourself. Stages queue past their capacity
  (three orders, five builds and one landing at once by default), so fire them all.
- **An item on its own branch.** Create the branch first, then order with
  `"land_on": "<branch>"`, which records it on the item:
  `archon workflow landing --item <key> --branch <branch> --from origin/<base branch>`
- **Items that land together.** Create the branch on the work order's key as above, then
  fire the work order with `"land_on": "<branch>"`. The order records the branch and the
  members take it. When the last member is done, the `order-done` stage proposes the branch
  against the base branch and the land gate asks, on the work order's item.
- **The label as an order.** With label intake set up, adding the label `factory` to an
  issue orders it as `issue-<number>`. A label that was already there when intake was first
  seen starts nothing; remove it and add it again. Only issues are ordered by it.
- **The label as a review.** With the `inspect-on-label` binding set up the same way, adding
  the label `factory-review` to a pull request someone else proposed starts `inspect` on
  `pr-<number>`: it posts its report on the pull request and changes nothing in it. One that is
  merged or closed when the run starts is not reviewed.
- **A backlog drain.** Fire the drain file with a new key, such as
  `--input key=drain-<date>`. It judges the open issues it has no judgment for, chooses what
  to take now, and records the list, asks (`approve`, `edit` with the changes in the answer,
  `skip`) or orders it, as the `drain` setting says. Approved picks are ordered as members
  of the drain's item. A second ask lists open issues judged to close; approving it closes them.
- **`depends_on`** in an order, or on a member, states what the person already knows must
  land first. The link stage takes it as given: the item waits and goes on by itself when
  it has landed.
  `items.md` says how to read a waiting item.
- **Priority.** When the person says an item or a work order is urgent, give it priority:
  `archon workflow priority --item <key>`, any time, also before it is ordered. At every
  stage its queued starts, and those of every item part of it, start before ordinary queued
  starts; nothing running is stopped for it. `--clear` takes it back. Give priority only
  when the person asks: when everything has it, nothing does.

## Pause and resume

`archon hold set` stops every new start on the install, not only the factory's. Running
stages finish, and orders, labels and answers are still recorded. A failed run's resume
is refused too (`held`, with the `holds` that keep it): lift that hold before you resume
anything; `archon hold list` shows every hold. `archon hold lift`
starts what was kept. Set it before a pack or Archon update, when the machine is needed,
or when spend must stop. Nothing lifts it on a timer, so say who must lift it.

## After a pack update

Follow "Update the pack" in the README, in this order:

1. `archon hold set`, and wait until `archon workflow status`
   shows no start queued. If the pack was already updated without a hold, set it now and go on.
2. `archon plugin update dynamous-community/archon-software-factory`.
3. `archon pack bindings dynamous-community.archon-software-factory --repo <the same repo> --force`,
   from the project's checkout, with any other flag setup passed (`--host`, `--config`, `--labellers` and so on).
   The binding files setup wrote show the host and config they carry; if you cannot tell, ask.
4. Run every `archon trigger add` line it prints. A file with the same name replaces the old one.
5. Delete from Archon's triggers directory only the files an earlier `pack bindings` run
   wrote for this repository that are not in the new list. Leave every other file.
6. `archon trigger check`, and fix what it reports.
7. `archon hold lift`, then check that what the hold kept has started.
8. `archon skill add --pack dynamous-community/archon-software-factory ~`, to replace this skill (leave out `~` when it is installed in the project).

Runs that started before the update finish on the pack revision they started with.

## What the pack does not do yet

- Nothing enters on its own unless the project sets `drain: auto`: every item is ordered by
  an operator, by hand, by label, or by approving a drain's list.
- The link stage waits only on a member of the item's work order or on what its order
  states; an outside item it names as `would_wait` and does not wait on. A member on the
  same files as another it names as `would_follow` (shadow) and does not wait on.
- A waiting item is told when what it waits on ends, not when it only sits.
- A work order is reported once, when its last member is done (`order-done`; the report is in
  that run's result and a notice). A member ended by hand starts no report: start
  `order-done` on the order's item.
- A plan that ends `stop` starts nothing and leaves no ask; the item shows as stopped. A
  host round, catch-up or landed check that ends `waiting` waits for the change's checks
  and starts again when they finish; an `overdue_wait` on it usually means the install does not observe them. A triage judgment that is not `build`, `narrow` or
  `split` leaves an ask, and its answer starts the next stage.
- Nothing lands without an answer unless the project set `land_gate: policy`. An answer
  `land` is carried out again, once and without an ask, when the change comes back to the
  gate with only merges of its landing branch since and nothing new on the host.
- A split member that waits on a ruling or a signal starts only when the split runs
  again, and a split does not create the landing branch.
- With a tracker, split members are filed as issues unless the project set
  `member_issues: off`; the issue the item came from closes when the order is reported (a PRD stays open for its verdict).
- Changes built side by side can conflict; the later one goes back to its builder.
- The discoveries drain files nothing without a tracker.
- A review may attach a screenshot to a finding; no real report has carried one yet.
