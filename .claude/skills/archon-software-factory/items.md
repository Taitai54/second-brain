# Where an item is, and splitting one

Read with the `archon-software-factory` skill. Run every command from the project's checkout.

## Where an item is

Where an item stands is never stored. It is the outcome of its last run plus its open asks.
Read both with `archon workflow runs --item <key>`.

| Last run ended | What happens next |
|---|---|
| order `ready` | Triage starts. `refused`: nothing; the result's `why` says what the order lacked. |
| order `work_order` | Each member listed in the order is ordered as its own item, part of this one. |
| triage `build`, `narrow` | The link stage starts. |
| link `place` | Plan starts; it never leaves asks (an item placed with a decision open ends `waiting`). `split`: the split starts again, on an item whose split waited on another item. |
| link `waiting` | Nothing until what it waits on ends; then the link stage runs again by itself. See below. An open ask means what it waits on will not land. |
| link `fold` | An ask is open: it overlaps another item. `dropped`: the item ended, and a comment on its issue says why. `none`: nothing changed. |
| triage `split` | The split starts. |
| triage, any other judgment | An ask is open, with the judgment, its reason and, for `shape`, the open questions. `build` starts the link stage, `split` the split stage, `drop` and `reshape` the close step; an answer in the person's own words starts triage again with it. |
| split `whole` / `whole_ask` / `split` / `waiting` | The link stage, then plan / nothing until its asks are answered / each member that starts now is ordered as its own item / nothing until what it waits on ends or its asks are answered. |
| plan `planned` | Build starts; it never leaves asks. `ask`: an ask is open. `stop`: nothing; the result says why. `dropped`: the item ended on an operator's answer, and a comment on its issue says why. |
| stage-build `built` / `built_for_host` / `built_for_land` | The checks / the host round / the catch-up stage. `replan`: plan starts with what the builder said (once on an item; after that it asks). `ask`: an ask is open. |
| stage-check `approve` / `return` | The host round / the builder. `narrowed`: the rounds were used up and the stage sent the change back once more by itself for fixes it named; the builder, then the checks. `replan`: plan starts with what the checks said (once on an item; after that it asks). `ask`: an ask is open. |
| stage-host `ready` / `return` / `behind` / `regenerate` | The land gate / the builder, then the host again / the builder brings it up to date, then the host again, costing no round / the builder runs the declared generator of each stale generated file, then the host again, costing no round. `ask`: an ask is open. |
| stage-host `waiting`, catchup `waiting`, landed `waiting` | The same stage again when the checks have finished: at the change's head, or for landed at a commit of its landing branch that contains the merge. The item waits (`Waiting for` in `archon workflow runs --item <key>`); past 90 minutes it is listed as `overdue_wait`. That usually means the install does not observe settled checks (the README's "CI waits"). |
| landgate `ask` | An ask is open; its context says what the land policy would have done. With the setting `land_gate: policy`, a change the policy lets land ends `land` and the land stage starts. `land` with `ruled` set in its result: the gate carried out an earlier answer `land` on the same change, which still covers it; `ruled` names that answer. |
| land `landed` | The landed check and the discoveries drain. `moved`: the landing branch moved after the combined-tree check, nothing was merged; the catch-up stage, then the land stage again. `behind`: the builder brings the change up to date with its landing branch, then the catch-up stage. `returned`: the builder, then the host round. `stop`, `ask`: an ask is open. `held`: the landing branch stayed red for a day while the change waited for its repair; an ask is open, and `land` waits again. While the branch is red, a land run that is not the repair shows as paused: it reads the branch every fifteen minutes and goes on when it is green. |
| catchup `ready` | The land stage, with no host round and no second land gate: the change is the one that was approved, and its checks are green. `changed`: the host round, then the land gate. |
| landed `broken_here` / `fix` | A fix is ordered as its own item, `<key>-fix-<n>`, which depends on the landed item. `unclear`, `broken_before`: the branch is red and not by this change, so it gets a repair: an issue labelled `factory-repair`, ordered with priority as `issue-<n>`, unless one is open already. Only when that fails is an ask open. `not_landed`: an ask is open (`fix` starts the check again, which ends `fix`; `dismiss` leaves it), and so is `waiting` when the check already waited once or had no merge commit to wait on. `clear`, `none`: only recorded. |
| close `dropped` / `reshape` | The item ended, and a comment on its issue says why and what has to happen first. The issue stays open; a new order opens the item again. `not_closed`: close the pull request by hand, then end the item. A failed run could not write the comment: `archon workflow resume <run id>`. |
| order-done `open` | Nothing: a member of the work order is still open. It runs on the work order's item each time a member lands, is dropped or goes back to shaping. `reported`: the order's report is in the result, and nothing was proposed. `proposed`: the members' shared branch is proposed against the base branch, and the land gate starts on the work order's item. `already`: reported before. |

A run's full result: `archon workflow get <run-id> --json`, under `terminal_record.returns.value`.
For a few seconds after a stage ends, the next one reads as admitted and not started.

## An item that stopped or failed

First read `archon workflow runs --item <key>`. When it says the item's change merged, the
item is done whatever its last run says: do nothing. Never order an item again that has a
change proposed; that plans and builds it a second time.

- **Its last stage failed, or was killed.** Resume it in place: `archon workflow resume <run-id>`.
  It keeps the run's id, inputs, source, configuration and checkout, skips the nodes that
  completed, and runs the rest; a run where no node completed runs again from its first node.
  While a hold keeps it, on the install, its project or its item, the resume is refused
  (`held`, naming the `holds`): lift that hold first (`archon hold list` shows them).
  When a resume is refused because its checkout is gone, or it was cancelled, start it again from
  its own record instead: `archon workflow run --supersedes <run-id>`, with no workflow name.
  Never start a stage by hand with `archon workflow run <stage> --item <key>` and nothing
  else: that run has none of the inputs the binding passes. Then read the item again and
  confirm the run is running.
- **Its last stage was cancelled or abandoned** (`cancelled: true`). Nothing decided the item
  by that: start the stage again from its record, `archon workflow run --supersedes <run-id>`,
  or end the item when the person says it is over.
- **Its asks were answered and nothing started.** The answers chose nothing a binding acts
  on. Read them with the item, then start the next stage from the last run's record as
  above, or end the item.
- **A run that observes it failed** (`kind: run_failed`, such as a landed check), or a run failed
  at launch. It does not stop the item. The entry names what clears it: a later run of that
  workflow (`archon workflow run --supersedes <run-id>`), a resume when it says the run is
  resumable, or an abandon.
- **Its run's process is gone.** The item read names the run with its `resume` and
  `abandon` commands. Resume it. Abandon only a run whose process you checked is gone.
- **A start was refused.** The item read says which binding and why. Fix the cause (a
  missing file a setting names, a provider with no credential), then restart the run that
  ended before it, as above.
- **A start limit is reached** (`Start limits: 2 of 2`). A returned change goes back to
  its builder twice without an operator; the third time the stage asks. Answer the ask.
  The count starts over when the item is planned again.
- **It ended where nothing starts** (a plan `stop`). Report it with the stage's reason. When
  the person says it is over, end it: `archon workflow end --item <key> --as <you> -- <reason>`.
  An ended item leaves attention, and a new order opens it again.

## An item that waits

The link stage, an agent, decides after triage whether an item can be built now, and
records the links itself. Never record or end a link by hand, and never treat `depends_on`
in an order as required: it is only what the person already knows. An item that waits
holds a `depends_on` link to each item it waits on: another member of its work order or
split, or what its order states. `archon workflow runs --item <key>` shows the links; the
last link run's result has the keys in `waits_on`.

When one of those items lands, the link stage runs again on the waiting item and plan
starts. When it ends without landing (dropped, sent back to shaping, judged as not to be
built, split, stopped in planning), the link stage leaves an ask: `wait`, `start-anyway` or `drop`. With no
recommendation it is the person's call, unless they told you how to rule on it.

Nothing tells a waiting item that what it waits on only sits: an unanswered ask, an issue
closed by hand. Report an item that has waited long, and move its blocker: order it, or
answer its ask.

## Splitting a large item

Triage starts the split by itself when it judges `split`. To split an epic or a PRD
directly, put its text in a file and run:

```bash
archon workflow run dynamous-community/archon-software-factory:split --item <key> --input-file item=<file>
```

`whole` starts the link stage and then plan on the item; `whole_ask` waits for its asks to be answered. `split` orders each member that starts now as
`<item key>-<member id>`, part of the item, exactly like a member of a work order; one that
depends on another member waits as above and goes on by itself. Members that wait on a
ruling or a signal stay in the run's result. Nothing watches a signal: when it has happened,
run the split again, or answer the ask if it left one. A split that started nothing and
waits on another item holds a `depends_on` to it, like a waiting link, and runs again by
itself when that item ends.

With the setting `member_issues` on (not set: on when the project has a tracker), each
member that starts now is also filed as an issue, linked to the issue the item came from,
and ordered from that issue, so its pull request closes it. A member the split could not
file is ordered as text; the split's `why` and a notice say which. Tell the person, and
offer to file it by hand. The issue the item came from closes when the work order is
reported (`order-done`), unless it is a PRD, which stays open for its verdict, or the
split kept members for later; then it stays open and
the person closes it when those are done.
