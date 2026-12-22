# AI Side Panel wiki

Verified against `main` @ `0b10760`

This page says how the wiki is organised and which source wins when two disagree. For a first start, go to [Running and troubleshooting](Running-and-troubleshooting.md).

| Question | Page |
| --- | --- |
| Which process sends what to which? | [Protocol](Protocol.md) |
| How are AI sessions started, resumed and stopped? | [Helper](Helper.md) |
| How do PDFs and page text get into a prompt? | [Documents and context](Documents-and-context.md) |
| How does the chat itself work: history, switching, watching? | [Side panel](Side-panel.md) |
| What can the AI read or do in my tabs? | [Browser tools and safety](Browser-tools-and-safety.md) |
| How is it tested, and what do the numbers say? | [Testing and measurements](Testing-and-measurements.md) |
| It doesn't start. What now? | [Running and troubleshooting](Running-and-troubleshooting.md) |
| Where do code, docs and plans contradict each other? | [Disagreements](Disagreements.md) |

## Which source wins

1. The code on `main`, and its tests. There is no CI.
2. Recorded measurements, for the commit and machine they name.
3. [Decision records](../decisions/).
4. Plans: [PLAN.md](../../PLAN.md) and the notes kept outside the repo.

## Status words

- `IMPLEMENTED`: in the code at the commit above. Unmarked statements mean this.
- `MEASURED`: a recorded result exists.
- `ESTIMATE`: a guess with a reason.
- `PROPOSED`: planned, not in the code.

## What is not on main yet

`codex/panel-wave5` @ `a51698c` is 42 commits ahead of `main` and contains all of it. It adds resumable tasks, focused PDF sections, loop detection, action verification and source-specific PDF citations. None of that is described here as working. See [Disagreements](Disagreements.md#work-that-is-not-on-main).
