// The models an OpenAI-compatible service (NVIDIA NIM, OpenRouter) offers for chat, from its own GET /models.
export interface ApiModel {
  id: string;
  name: string; // "Maker: Model"; the panel groups its menu by maker
  image: boolean; // takes pictures
  reasoning: boolean; // takes OpenRouter's reasoning field
  efforts?: string[]; // reasoning levels, lowest first
  defaultEffort?: string;
  maxTokens?: number; // longest answer to ask for
}
/** How long a first chat waits for the list before it starts with the default model alone. */
export const API_MODEL_LIST_MS = 5_000;

const EFFORT_ORDER = ["none", "minimal", "low", "medium", "high", "xhigh", "max"];
// NVIDIA's list mixes in models that do not chat, and mostly gives only their names.
const NOT_CHAT = /embed|rerank|retriever|guard|clip|detector|gliner|translate|starcoder|reward|parse/i;
const SEES = /(^|[-_/])(vl|vlm|vision|omni)([-_]|$)|gemma-[3-9]|cosmos-reason/i;
const positive = (n: unknown): number | undefined => typeof n === "number" && n > 0 ? n : undefined;

/** One entry of the service's list, or undefined for a model that can't hold a chat. */
export function apiModel(m: any): ApiModel | undefined {
  if (!m || typeof m.id !== "string") return undefined;
  const endpoints = m.endpoints ?? m.supported_endpoints;
  if (Array.isArray(endpoints) && !endpoints.some((e: unknown) => String(e).endsWith("/chat/completions"))) return undefined;
  const context = positive(m.top_provider?.context_length) ?? positive(m.context_length) ?? positive(m.context_window);
  const longest = Math.min(positive(m.top_provider?.max_completion_tokens) ?? Infinity, context ? Math.floor(context / 4) : Infinity); // the rest is for the pages and the chat
  const maxTokens = Number.isFinite(longest) ? { maxTokens: longest } : {};
  if (m.architecture) { // OpenRouter
    const { input_modalities: input, output_modalities: output } = m.architecture;
    if (m.id.endsWith(":batch") || (Array.isArray(output) && !output.includes("text"))) return undefined;
    const r = m.reasoning, levels = r && (r.supported_efforts === null ? ["low", "medium", "high"] : r.supported_efforts);
    return { id: m.id, name: typeof m.name === "string" ? m.name : m.id.replace("/", ": "), image: Array.isArray(input) && input.includes("image"), reasoning: !!r, ...maxTokens,
      ...(Array.isArray(levels) && levels.length ? { efforts: EFFORT_ORDER.filter(e => levels.includes(e)) } : {}), ...(typeof r?.default_effort === "string" ? { defaultEffort: r.default_effort } : {}) };
  }
  if (NOT_CHAT.test(m.id)) return undefined;
  return { id: m.id, name: m.id.replace("/", ": "), image: m.model_type ? m.model_type === "vlm" : SEES.test(m.id), reasoning: false, ...maxTokens };
}

export async function listModels(chatUrl: string, key: string | undefined): Promise<ApiModel[]> {
  const found: ApiModel[] = [];
  let next: string | undefined = chatUrl.replace(/chat\/completions$/, "models");
  for (let page = 0; next && page < 10; page++) { // OpenRouter sends 500 at a time
    const response: Response = await fetch(next, { headers: key ? { Authorization: `Bearer ${key}` } : {}, signal: AbortSignal.timeout(30_000) });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const body: any = await response.json();
    if (!Array.isArray(body?.data)) throw new Error("not a model list");
    for (const entry of body.data) { const model = apiModel(entry); if (model) found.push(model); }
    const link: URL | undefined = typeof body.links?.next === "string" ? new URL(body.links.next, next) : undefined;
    next = link?.origin === new URL(chatUrl).origin ? link.href : undefined; // the key goes to no other site
  }
  return found;
}
