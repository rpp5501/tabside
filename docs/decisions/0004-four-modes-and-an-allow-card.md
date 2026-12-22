# 0004: Four modes, an Allow card for each action, synthetic events

Status: `IMPLEMENTED` since 2026-12-18 (`f7eb030`). Recorded afterwards from the evidence below.

**Choice.** The user picks Look only, Guide, Dry run or Act. In Act, every click, entry and page load needs its own Allow. Actions are synthetic page events, not debugger input.

**Why.** Debugger input needs a further permission, which the code calls a separate decision ([act.js:4-5](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/extension/act.js#L4-L5)). The reason for four modes instead of the planned single switch ([PLAN.md:36](https://github.com/rpp5501/ai-side-panel/blob/e585770dadfd82f840171fff5a0bbc911deecd11/PLAN.md#L36)) is not written down.

**Cost.** Sites that accept only real input ignore the clicks.
