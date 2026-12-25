# Documentation

| Question | Answer |
| --- | --- |
| What is this and how do I start it? | [Project README](../README.md) |
| How do I install or repair it? | [Running and troubleshooting](wiki/Running-and-troubleshooting.md) |
| How does each part work? | [Wiki](wiki/Home.md) |
| What runs, in one picture? | [Diagram](diagrams/what-runs-today/what-runs-today.svg) |
| What happens when I ask a question? | [Diagram](diagrams/one-question/one-question.svg) |
| What stops the AI from clicking the wrong thing? | [Diagram](diagrams/before-the-ai-clicks/before-the-ai-clicks.svg) |
| Where do docs and code disagree? | [Disagreements](wiki/Disagreements.md) |
| Why was it built this way? | [Decisions](decisions/) |
| How do I let a terminal agent read my tab? | [External coding agents](external-mcp.md) |
| How is the Chrome Web Store release made? | [Store release](store/README.md) |
| What was measured? | [Testing and measurements](wiki/Testing-and-measurements.md) |

`research/` and `validation/` hold dated reports. They describe the day they were written, not the current code.

## Keeping this current

Wiki pages cite code at a fixed commit. The `repo-docs` skill's `check_docs.py` reports citations whose lines have changed. Run it with `--archive "docs/validation/*"`, because those reports are kept as history. The cited commit must stay reachable: after a squash merge, point the citations at the new commit. Diagrams are Archify JSON files. Edit the JSON, then render the SVG again.
