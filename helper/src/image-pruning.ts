export type Part = { type: "text"; text: string } | { type: "image_url"; image_url: { url: string } };
export type Message = { role: "user" | "assistant"; content: string | Part[]; reasoning_details?: unknown[] };
export type Tag = { auto: string } | undefined;
// Parallel to messages; tags[i][j] aligns with messages[i].content[j] when content is an array.
export type MessageTags = (Tag[] | undefined)[];

export const PRUNED_IMAGE_PLACEHOLDER =
  "[An earlier automatic screenshot of this view was removed to save space; a newer one follows later in this chat.]";

export function shouldPrune(completedTurns: number, every: number): boolean {
  return Number.isInteger(every) && every > 0 && completedTurns > 0 && completedTurns % every === 0;
}

export function requestBytes(messages: readonly Message[]): number {
  return Buffer.byteLength(JSON.stringify(messages), "utf8");
}

export function pruneSupersededAutoImages(
  messages: readonly Message[],
  tags: readonly (readonly Tag[] | undefined)[],
): { messages: Message[]; removed: number; removedBytes: number } {
  const lastUserMsgByKey = new Map<string, number>();
  for (let i = 0; i < messages.length; i++) {
    const msg = messages[i];
    const msgTags = tags[i];
    if (msg.role !== "user" || !Array.isArray(msg.content) || !msgTags) continue;
    for (let j = 0; j < msg.content.length; j++) {
      if (msg.content[j].type !== "image_url") continue;
      const key = msgTags[j]?.auto;
      if (typeof key === "string" && key.length > 0) lastUserMsgByKey.set(key, i);
    }
  }

  let removed = 0;
  let removedBytes = 0;
  const nextMessages: Message[] = [];
  for (let i = 0; i < messages.length; i++) {
    const msg = messages[i];
    const msgTags = tags[i];
    if (msg.role !== "user" || !Array.isArray(msg.content) || !msgTags) {
      nextMessages.push(msg);
      continue;
    }
    let changed = false;
    const nextContent = msg.content.map((part, j): Part => {
      if (part.type !== "image_url") return part;
      const key = msgTags[j]?.auto;
      if (typeof key !== "string" || key.length === 0) return part;
      const last = lastUserMsgByKey.get(key);
      if (last === undefined || last <= i) return part;
      changed = true;
      removed++;
      removedBytes += Buffer.byteLength(JSON.stringify(part), "utf8");
      return { type: "text", text: PRUNED_IMAGE_PLACEHOLDER };
    });
    nextMessages.push(changed ? { ...msg, content: nextContent } : msg);
  }

  return { messages: nextMessages, removed, removedBytes };
}
