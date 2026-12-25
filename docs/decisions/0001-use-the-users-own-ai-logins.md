# 0001: Use the user's own AI logins through ACP adapters

Status: `IMPLEMENTED` since 2026-10-17 (`edd811f`). Recorded afterwards from the evidence below.

**Choice.** A local helper starts each vendor's own adapter and speaks ACP to it. The project handles no vendor passwords, and the first three providers need no API key.

**Why.** The goal was to use existing Claude, ChatGPT and Gemini subscriptions. All three vendors' adapters were shown to speak ACP before work began ([PLAN.md:3-9](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/PLAN.md#L3-L9)).

**Cost.** Users need Node and a registered native host. Each adapter is a separate process that must be started, idled and stopped.

**Later change.** Since the store release, Claude, ChatGPT and Gemini also accept the user's own API key from Settings (`ownKey` in `helper/src/providers.ts`). Two API-key providers were added on the same interface for comparison ([openai-acp.ts:1-4](https://github.com/rpp5501/ai-side-panel/blob/f0750606a6f91dfb4acb25cd0a4cf77e243a54ed/helper/src/openai-acp.ts#L1-L4)).
