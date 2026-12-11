# Answering asks and reading the report

Read with the `archon-software-factory` skill. Run every command from the project's checkout.

## Answering asks

Until the person tells you which asks you may answer, bring every ask to them, with the
option you would choose and why. Once they have told you, answer only those, and still bring
them any ask about landing unless they named which changes you may land; an ask whose answer
adds or changes something public (a format, an API, a stored shape); and any ask on an item
where a stage was already overruled. The project's rules
for this are in its attend policy: the file the `attend_policy` setting names in
`.archon/packs/dynamous-community.archon-software-factory.yaml`. Read it once a session.

```bash
archon workflow attention --json                 # open asks, each with its ref, options and recommendation
archon workflow answer --ref ask:<id> --choose <option id> --text "<the reason>" --as <your name>
```

Every answer carries a reason in `--text`. The next stage reads it as a decision already
made, `send-back` hands it to the builder as the instruction, and `drop` and `reshape`
write it on the pull request. `--recommended` takes the place of `--choose` when you agree
with the recommendation; it is refused on an ask that has none. An ask without a
recommendation says in the recommendation's place why the stage could not choose: decide it or bring it
to the person, do not pick at random. To keep an item waiting, leave its ask open.

An ask from a build, check, host, land-gate, land or landed stage starts with the item's
complexity as triage judged it (`Complexity at triage: involved. ...`), and so does the
summary attention shows. `involved` items come back from their checks far more often than
`ordinary` ones; weigh a `take-as-is` or a `land` on one with that in mind.

| Ask left by | Options |
|---|---|
| triage | `build`, `split`, `drop`, `reshape`. An answer in your own words starts triage again with it. |
| plan, split | The stage's own options for that question. Any answer starts the same stage again with it. |
| stage-build | `send-back`, `replan`, `take-as-is`, `drop`, `reshape`. |
| stage-check, stage-host | `send-back`, `one-more-round`, `replan`, `take-as-is`, `drop`, `reshape`. |
| landgate, land | `land`, `send-back`, `drop`, `reshape`. |
| landed | `fix`, `dismiss`. |
| link | `wait`, `start-anyway`, `drop`. Any answer starts the link stage again, which carries it out. |

Except for plan and split, each stage declares its options, so `archon workflow attention
--json` shows the same set on every ask of a stage, each with what it does and costs. The
choices the question itself is about are in the ask's context: pick the route, and name the
choice in `--text`.

| Option | What it starts |
|---|---|
| `send-back` | The same builder, in its checkout, with your text. Then the checks again. |
| `one-more-round` | The builder with what was returned, then one more check round (check ask) or host read (host ask). That round returns it only for a real defect, and asks again; anything smaller is left as follow-up and the change goes on. |
| `replan` | Plan, with your text, then delivery again. Use it when the approach is wrong, or the change should be cut differently. |
| `take-as-is` | After a build or check ask: the host round on the change as it is. After a host ask: the land gate. |
| `land` | The land stage. It merges only when the change still merges, its checks are green and the combined tree passes the land policy's check. |
| `wait` | On a link ask: the item keeps waiting, and goes on when what it waits on lands. |
| `build` | On a triage ask: the item is built as it stands; the link stage starts, then plan. |
| `split` | On a triage ask: the split stage cuts the item into members. |
| `start-anyway` | On a link ask: the link stage stops waiting and plan starts. |
| `drop` | The item ends, and a comment on its issue says why. On a delivery or landing ask, the pull request is closed without merging first; a triage or link ask has none. |
| `reshape` | The pull request is closed without merging and its branch kept. The item ends, and a comment on its issue says why and what has to happen first. Nothing more is built until it is shaped and ordered again. |

When a run left several asks, answer all of them: the start happens when the last one is
answered. A delivery or land run leaves one ask that lists all its questions, because answers
that chose different options start nothing: choose one option and answer each question in
your words. `archon workflow answer` prints what it started, or that nothing started.
Without an answer an item gets three check rounds and three host reads since it was last
planned; the third that would return the change asks instead (`archon workflow runs --item
<key>` shows the limits), unless, in the check stage, one narrowed round of named small fixes
settles it: the stage takes that round itself once (it ends `narrowed`) and asks after that. After one `send-back`,
`one-more-round` or narrowed round on top of those, prefer
`replan`, a split, or the person's ruling over another round.

A check returns a change only for a finding inside the item or caused by the change; what
is beside the item goes to discoveries. When a change grew across rounds and is returned
for what it grew, the usual answer is `send-back` with "remove what was added", not
another round of fixes.

The land gate asks before every merge unless the project set `land_gate: policy`. Its
ask's context says what the project's land policy would have done: "would have landed
this without asking" or "would have asked, because ...". That line is information for
your answer, not a decision: nothing lands until an answer chooses `land`.

An answer `land` is carried out once more without an ask when the landing did not go
through and the change comes back to the gate with only merges of its landing branch
since, the change itself unchanged (a file it no longer touches, which now holds the
landing branch's version, counts as unchanged), green checks, no new failing policy line and no new
review. So answer `land` on what you would land again after a catch-up; put a condition
the factory must check in the answer's words (for example "after X merges"), and the gate
asks again when it is not met.

An ask that is already answered no longer shows in attention. Its question, context and recommendation are in the asking run's result: `archon workflow get <run id> --json --verbose`, under `terminal_record.returns.value.asks`.

## Reading the report

Delivery keeps one comment on the pull request, headed `## Factory report:`, and replaces
it every round. Read it before you answer an ask or tell the person a change is ready.
In order: the open questions, the verdict's summary, a table of rounds, what must still
change (evidence folded), what the item asks for line by line (met, not met or not
checked, and whether that was run or read), notes that do not hold the change, and what
the project's own checks said. Findings with a file and a line are also posted on those
lines, one review per round. "Not checked" lines are yours to weigh before `land`.
