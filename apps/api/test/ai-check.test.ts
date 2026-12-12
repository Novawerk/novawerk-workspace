import { describe, expect, it, vi } from "vitest";

import type { AiCheckResult } from "@nw/contracts";

import { aboutPrompt, mentions, normalize, readAbout, recommendPrompt } from "../src/ai-check/check.js";
import { enginesFromEnv, fromClaude, openAICompatibleEngine, type AiEngine } from "../src/ai-check/engines.js";
import { ASKS_PER_IP_PER_HOUR, aiCheckRoutes } from "../src/ai-check/routes.js";

const query = { shop: "Café Lumière", city: "Berlin", category: "coffee and cake", lang: "de" as const };

describe("prompts", () => {
  it("asks by name, with the verdict line first, in the chosen language", () => {
    const p = aboutPrompt({ ...query, url: "https://lumiere.example" });
    expect(p).toContain('"Café Lumière" (coffee and cake) in Berlin');
    expect(p).toContain("https://lumiere.example");
    expect(p).toContain("VERDICT: UNKNOWN");
    expect(p).toContain("in German");
  });

  it("asks for recommendations without the shop's name", () => {
    const p = recommendPrompt({ ...query, lang: "zh" });
    expect(p).not.toContain("Lumière");
    expect(p).toContain("Berlin");
    expect(p).toContain("Simplified Chinese");
  });
});

describe("reading answers", () => {
  it("takes the verdict and drops its line", () => {
    expect(readAbout("VERDICT: KNOWN\nA café in Mitte.")).toEqual({ verdict: "known", about: "A café in Mitte." });
    expect(readAbout("**VERDICT: unknown**\nNothing.")).toEqual({ verdict: "unknown", about: "Nothing." });
  });

  it("guesses partly when the verdict is missing but there is text, unknown when empty", () => {
    expect(readAbout("Some café.").verdict).toBe("partly");
    expect(readAbout("").verdict).toBe("unknown");
  });

  it("finds the shop's name despite accents, case and spacing", () => {
    expect(normalize("Café Lumière!")).toBe("cafelumiere");
    expect(mentions("1. CAFE LUMIERE – great cake", "Café Lumière")).toBe(true);
    expect(mentions("1. Lumière Bakery", "Café Lumière")).toBe(true);
    expect(mentions("1. Café Einstein", "Café Lumière")).toBe(false);
    expect(mentions("1. 老北京饺子馆：很好吃", "老北京饺子馆")).toBe(true);
    expect(mentions("1. Kreuzberg Pizza", "Restaurant Berlin")).toBe(false);
  });
});

describe("engines", () => {
  it("reads Claude's text and the pages its searches returned", () => {
    const answer = fromClaude({
      stop_reason: "end_turn",
      content: [
        { type: "server_tool_use", id: "s1", name: "web_search", input: {} },
        {
          type: "web_search_tool_result",
          tool_use_id: "s1",
          content: [
            { type: "web_search_result", url: "https://a.example", title: "A", encrypted_content: "", page_age: null },
            { type: "web_search_result", url: "https://a.example", title: "A again", encrypted_content: "", page_age: null },
          ],
        },
        { type: "text", text: "VERDICT: KNOWN\n", citations: null },
        { type: "text", text: "A café.", citations: null },
      ],
    } as never);
    expect(answer).toEqual({ text: "VERDICT: KNOWN\nA café.", sources: [{ title: "A", url: "https://a.example" }] });
  });

  it("turns keys in env into engines", () => {
    const env: Record<string, string> = { ANTHROPIC_API_KEY: "k", PERPLEXITY_API_KEY: "p", AI_CHECK_PERPLEXITY_MODEL: "sonar-pro" };
    expect(enginesFromEnv((k) => env[k]).map((e) => [e.id, e.web])).toEqual([
      ["claude", false],
      ["claude-web", true],
      ["perplexity", true],
    ]);
    expect(enginesFromEnv(() => undefined)).toEqual([]);
  });

  it("calls an OpenAI-compatible API and keeps the pages it cites", async () => {
    const fetchImpl = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      expect(JSON.parse(String(init?.body))).toMatchObject({ model: "sonar" });
      return Response.json({ choices: [{ message: { content: " Hi " } }], citations: ["https://b.example"] });
    });
    const engine = openAICompatibleEngine(
      { id: "perplexity", label: "Perplexity", web: true, baseURL: "https://api.perplexity.ai/", apiKey: "p", model: "sonar" },
      fetchImpl as unknown as typeof fetch,
    );
    expect(await engine.ask("q")).toEqual({ text: "Hi", sources: [{ title: "https://b.example", url: "https://b.example" }] });
    expect(fetchImpl.mock.calls[0]![0]).toBe("https://api.perplexity.ai/chat/completions");
  });
});

function fakeEngine(over: Partial<AiEngine> = {}): AiEngine {
  return {
    id: "claude",
    label: "Claude",
    web: false,
    ask: vi.fn(async (prompt: string) =>
      prompt.includes("VERDICT")
        ? { text: "VERDICT: PARTLY\nA café, I think.", sources: [] }
        : { text: "1. Café Lumière: good cake\n2. Other", sources: [{ title: "S", url: "https://s.example" }] },
    ),
    ...over,
  };
}

function app(engines: AiEngine[]) {
  const logger = { error: vi.fn(), warn: vi.fn() };
  return { app: aiCheckRoutes({ aiCheck: { engines }, logger }), logger };
}

const post = (a: ReturnType<typeof app>["app"], body: unknown, ip = "1.2.3.4") =>
  a.request("/", { method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": ip }, body: JSON.stringify(body) });

describe("routes", () => {
  it("lists the engines, or answers 503 without any", async () => {
    const res = await app([fakeEngine()]).app.request("/engines");
    expect(await res.json()).toEqual({ engines: [{ id: "claude", label: "Claude", web: false }] });
    expect((await app([]).app.request("/engines")).status).toBe(503);
  });

  it("asks one engine both questions and reports what it knows", async () => {
    const res = await post(app([fakeEngine()]).app, { ...query, engine: "claude" });
    expect(res.status).toBe(200);
    const result = (await res.json()) as AiCheckResult;
    expect(result).toMatchObject({ id: "claude", verdict: "partly", recommended: true, about: "A café, I think." });
    expect(result.sources).toEqual([{ title: "S", url: "https://s.example" }]);
  });

  it("rejects bad input and unknown engines", async () => {
    const a = app([fakeEngine()]).app;
    expect((await post(a, { ...query, shop: "", engine: "claude" })).status).toBe(400);
    expect((await post(a, { ...query, engine: "nope" })).status).toBe(404);
  });

  it("answers 502 when the engine fails, and logs why", async () => {
    const { app: a, logger } = app([fakeEngine({ ask: async () => Promise.reject(new Error("boom")) })]);
    expect((await post(a, { ...query, engine: "claude" })).status).toBe(502);
    expect(logger.error).toHaveBeenCalled();
  });

  it("brakes one network after its hourly share", async () => {
    const a = app([fakeEngine()]).app;
    for (let i = 0; i < ASKS_PER_IP_PER_HOUR; i++) expect((await post(a, { ...query, engine: "claude" }, "9.9.9.9")).status).toBe(200);
    expect((await post(a, { ...query, engine: "claude" }, "9.9.9.9")).status).toBe(429);
    expect((await post(a, { ...query, engine: "claude" }, "8.8.8.8")).status).toBe(200);
  });
});
