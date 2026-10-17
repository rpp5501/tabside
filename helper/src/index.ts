import { PROTOCOL_VERSION } from "../../shared/protocol.js";
import { onMessage, send } from "./nm.js";

// Phase 0 skeleton: answers hello only. Phase 1 (agent A) adds the ACP client and providers.
onMessage((msg) => {
  if (msg.type === "hello") send({ type: "hello_ack", version: PROTOCOL_VERSION });
});
