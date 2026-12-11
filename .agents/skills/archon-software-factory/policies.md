# Policies: suggest them as the work shows them

A policy is a short document in the project that tells one stage what the project expects:
what a review checks, which tests a change needs, which changes may land without asking, what
gets filed from what the checks notice. The settings file
`.archon/packs/dynamous-community.archon-software-factory.yaml` names each one; the README's
"Policy files and project settings" lists the settings and which stage reads each. Beside
them, `rulings.md` holds questions the maintainers have already answered, one entry each, and
every stage reads it before it leaves an ask.

Most projects start with none. The factory then holds changes to the project's agent
guidance (`AGENTS.md` or `CLAUDE.md`) and the pack's short defaults in `policy/`. The right
policies come from the work: each ask the person answers, and each verdict they overrule, says
something the factory did not know.

## When to suggest one

Suggest a change, never make it unasked. Suggest it when you see:

- **The same kind of ask answered the same way.** Two asks with the same question shape and the
  same answer (a kind of change always lands, a kind of test is never wanted, a kind of item is
  always out of scope) is a ruling. Offer to add it to `rulings.md`.
- **An overrule.** The person sends back a change the checks approved, or lands one they
  returned. Ask what the checks should have held it to, and offer that as a line in the
  review, test or land policy.
- **The same finding returned round after round** on different items, which the person keeps
  dismissing or keeps agreeing with. Either way it belongs in a policy.
- **A land ask that is always answered `land`** for a kind of change: small, green, docs only,
  a path that never matters. Offer a land policy line for it, and say the land gate stays in
  shadow (`land_gate: shadow`) until its recorded judgments have matched the person's answers
  for a while; `land_gate: policy` lets it act.
- **A document the person points to** ("we have a guide for that") that no policy names.

## How to suggest it

Tell the person, in a few lines: what you saw (the asks or items, by key), the line you would
add, which file it goes in, and which stage reads it. Offer it as a choice, with your
recommendation. When they agree, write the change on a branch and open a pull request: a stage
reads the settings and policy files from the pushed branch, so a change takes effect once it is
merged. Keep a policy short and in the project's own words; a ruling is one entry: the
question, the answer, and the document it rests on when there is one.

Do not write a policy line from a single answer, and do not turn one item's decision into a
rule: a decision about one item is recorded on that item.
