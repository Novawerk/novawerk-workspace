// The AI engines the "Does AI know your shop?" check asks (novawerk.io/lengsaeb).
//
// Each engine answers one prompt with plain text, and the pages it read when it searched. Claude
// runs twice: once from what it learned (no tools) and once with web search, because the two
// answers differ, and that difference is the point of GEO. Other engines join when their key is
// set; they speak the OpenAI-compatible chat API, so one adapter covers them.

import Anthropic from "@anthropic-ai/sdk";
import type { BetaMessage, MessageCreateParamsNonStreaming } from "@anthropic-ai/sdk/resources/beta/messages/messages";

import type { AiCheckEngine } from "@nw/contracts";

export interface EngineAnswer {
  text: string;
  sources: { title: string; url: string }[];
}

export interface AiEngine extends AiCheckEngine {
  ask(prompt: string, signal?: AbortSignal): Promise<EngineAnswer>;
}

/** The current default Claude model. */
export const CLAUDE_MODEL = "claude-opus-5-5";
const MAX_OUTPUT_TOKENS = 4000;

export function claudeEngines(apiKey: string, opts: { fetch?: typeof fetch } = {}): AiEngine[] {
  const client = new Anthropic({ apiKey, maxRetries: 1, ...(opts.fetch ? { fetch: opts.fetch } : {}) });
  const ask = async (prompt: string, web: boolean, signal?: AbortSignal): Promise<EngineAnswer> => {
    const params: MessageCreateParamsNonStreaming = {
      model: CLAUDE_MODEL,
      max_tokens: MAX_OUTPUT_TOKENS,
      output_config: { effort: "low" },
      // A declined request goes to the next model instead of ending empty.
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      messages: [{ role: "user", content: prompt }],
      ...(web ? { tools: [{ type: "web_search_20260318", name: "web_search", max_uses: 3 }] } : {}),
    };
    const message = await client.beta.messages.create(params, signal ? { signal } : undefined);
    return fromClaude(message);
  };
  return [
    { id: "claude", label: "Claude", web: false, ask: (p, s) => ask(p, false, s) },
    { id: "claude-web", label: "Claude (web search)", web: true, ask: (p, s) => ask(p, true, s) },
  ];
}

/** The text Claude wrote, and every page its searches returned (deduplicated). */
export function fromClaude(message: BetaMessage): EngineAnswer {
  if (message.stop_reason === "refusal") return { text: "", sources: [] };
  const text: string[] = [];
  const sources = new Map<string, string>();
  for (const block of message.content) {
    if (block.type === "text") text.push(block.text);
    else if (block.type === "web_search_tool_result" && Array.isArray(block.content)) {
      for (const r of block.content) if (!sources.has(r.url)) sources.set(r.url, r.title);
    }
  }
  return { text: text.join("").trim(), sources: [...sources].map(([url, title]) => ({ title, url })) };
}

export interface OpenAICompatibleEngineConfig {
  id: string;
  label: string;
  web: boolean;
  baseURL: string;
  apiKey: string;
  model: string;
}

/** OpenAI, Perplexity, Gemini and DeepSeek all take this request. */
export function openAICompatibleEngine(cfg: OpenAICompatibleEngineConfig, fetchImpl: typeof fetch = fetch): AiEngine {
  return {
    id: cfg.id,
    label: cfg.label,
    web: cfg.web,
    async ask(prompt, signal) {
      const res = await fetchImpl(`${cfg.baseURL.replace(/\/+$/, "")}/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${cfg.apiKey}` },
        body: JSON.stringify({ model: cfg.model, messages: [{ role: "user", content: prompt }] }),
        ...(signal ? { signal } : {}),
      });
      if (!res.ok) throw new Error(`${cfg.id}: HTTP ${res.status}`);
      const body = (await res.json()) as {
        choices?: { message?: { content?: string } }[];
        citations?: string[];
        search_results?: { title?: string; url?: string }[];
      };
      const text = body.choices?.[0]?.message?.content?.trim() ?? "";
      // Perplexity lists the pages it used.
      const sources = body.search_results?.length
        ? body.search_results.filter((r) => r.url).map((r) => ({ title: r.title ?? r.url!, url: r.url! }))
        : (body.citations ?? []).map((url) => ({ title: url, url }));
      return { text, sources };
    },
  };
}

type Get = (key: string) => string | undefined;

/**
 * Engines from env. ANTHROPIC_API_KEY gives the two Claude engines; each of OPENAI_API_KEY,
 * PERPLEXITY_API_KEY, GEMINI_API_KEY and DEEPSEEK_API_KEY adds one more (model overridable with
 * AI_CHECK_<NAME>_MODEL). None: the check answers 503.
 */
export function enginesFromEnv(get: Get): AiEngine[] {
  const engines: AiEngine[] = [];
  const anthropic = get("ANTHROPIC_API_KEY");
  if (anthropic) engines.push(...claudeEngines(anthropic));
  const others: (Omit<OpenAICompatibleEngineConfig, "apiKey" | "model"> & { key: string; model: string; name: string })[] = [
    { id: "chatgpt", name: "OPENAI", label: "ChatGPT", web: false, key: "OPENAI_API_KEY", baseURL: "https://api.openai.com/v1", model: "gpt-5-mini" },
    { id: "perplexity", name: "PERPLEXITY", label: "Perplexity", web: true, key: "PERPLEXITY_API_KEY", baseURL: "https://api.perplexity.ai", model: "sonar" },
    { id: "gemini", name: "GEMINI", label: "Gemini", web: false, key: "GEMINI_API_KEY", baseURL: "https://generativelanguage.googleapis.com/v1beta/openai", model: "gemini-2.5-flash" },
    { id: "deepseek", name: "DEEPSEEK", label: "DeepSeek", web: false, key: "DEEPSEEK_API_KEY", baseURL: "https://api.deepseek.com", model: "deepseek-chat" },
  ];
  for (const o of others) {
    const apiKey = get(o.key);
    if (!apiKey) continue;
    engines.push(
      openAICompatibleEngine({ id: o.id, label: o.label, web: o.web, baseURL: o.baseURL, apiKey, model: get(`AI_CHECK_${o.name}_MODEL`) ?? o.model }),
    );
  }
  return engines;
}

/** Local development without keys: canned answers, so the page can be built and tested. */
export function mockEngines(): AiEngine[] {
  const canned = (id: string, label: string, web: boolean, knows: boolean): AiEngine => ({
    id,
    label,
    web,
    async ask(prompt) {
      if (prompt.includes("VERDICT")) {
        return knows
          ? { text: "VERDICT: PARTLY\nA small place in the city. I am not sure about its opening hours.", sources: [] }
          : { text: "VERDICT: UNKNOWN\nI don't know this place.", sources: [] };
      }
      return {
        text: `1. Example Place: friendly and cheap.\n2. Another Place: popular with locals.`,
        sources: web ? [{ title: "Example listing", url: "https://example.org/" }] : [],
      };
    },
  });
  return [canned("claude", "Claude", false, false), canned("claude-web", "Claude (web search)", true, true)];
}
