# AI Side Panel wiki

Verified against `claude/project-thread-201znr` @ `f075060`

This page says how the wiki is organised and which source wins when two disagree. The commit above is pull request 7, which includes `main` @ `7ebb42c`. For a first start, go to [Running and troubleshooting](Running-and-troubleshooting.md).

| Question | Page |
| --- | --- |
| Which process sends what to which? | [Protocol](Protocol.md) |
| How are AI sessions started, resumed and stopped? | [Helper](Helper.md) |
| How do PDFs and page text get into a prompt? | [Documents and context](Documents-and-context.md) |
| How does the chat itself work: history, switching, watching, scheduled prompts? | [Side panel](Side-panel.md) |
| What can the AI read or do in my tabs? | [Browser tools and safety](Browser-tools-and-safety.md) |
| How is it tested, and what do the numbers say? | [Testing and measurements](Testing-and-measurements.md) |
| It doesn't start. What now? | [Running and troubleshooting](Running-and-troubleshooting.md) |
| Where do code, docs and plans contradict each other? | [Disagreements](Disagreements.md) |

## Which source wins

1. The code, and its tests. GitHub runs the build and the unit tests on every push ([test.yml:4-27](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/.github/workflows/test.yml#L4-L27)).
2. Recorded measurements, for the commit and machine they name.
3. [Decision records](../decisions/).
4. Plans: [PLAN.md](../../PLAN.md) and the notes kept outside the repo.

## Status words

- `IMPLEMENTED`: in the code at the commit above. Unmarked statements mean this.
- `MEASURED`: a recorded result exists.
- `ESTIMATE`: a guess with a reason.
- `PROPOSED`: planned, not in the code.

## What these pages cover

Each page covers only the commit in its own first line. Other branches were not compared.
