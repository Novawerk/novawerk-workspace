// "Does AI know your shop?" (novawerk.io/lengsaeb): a free GEO check for local shops.
//
//   GET  /public/ai-check/engines → { engines: AiCheckEngine[] }
//   POST /public/ai-check         → AiCheckResult for one engine (the page asks each engine at once)
//
// Each engine gets two prompts: one by the shop's name (what does it know?) and one as a
// customer would ask, without the name (does the shop come up?). Nothing is stored.
// Every call costs money, so there is a per-IP and a per-instance daily brake.

import { zValidator } from "@hono/zod-validator";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";

import { aiCheckInput, type AiCheckResult } from "@nw/contracts";

import { notFound, rejectInvalidForm } from "../http.js";
import { FixedWindowLimiter, clientIp } from "../intake-chat/rate-limit.js";
import type { ApiEnv, Logger } from "../types.js";
import { aboutPrompt, mentions, readAbout, recommendPrompt } from "./check.js";
import type { AiEngine } from "./engines.js";

export interface AiCheckDeps {
  engines: AiEngine[];
}

/** Engine calls per client IP per hour: about ten checks. */
export const ASKS_PER_IP_PER_HOUR = 40;
/** Engine calls per warm instance per day: a ceiling on what a burst can cost. */
export const ASKS_PER_DAY = 400;
const ENGINE_TIMEOUT_MS = 150_000;

const OFF = "The AI check isn't set up here yet.";
const BUSY = "Too many checks right now. Please try again later.";

export function aiCheckRoutes({ aiCheck, logger }: { aiCheck?: AiCheckDeps | undefined; logger: Logger }) {
  const perIp = new FixedWindowLimiter(ASKS_PER_IP_PER_HOUR, 60 * 60_000);
  const perDay = new FixedWindowLimiter(ASKS_PER_DAY, 24 * 60 * 60_000);
  return new Hono<ApiEnv>()
    .use("*", bodyLimit({ maxSize: 8 * 1024, onError: (c) => c.json({ error: "Request body too large" }, 413) }))
    .get("/engines", (c) => {
      if (!aiCheck?.engines.length) return c.json({ error: OFF }, 503);
      return c.json({ engines: aiCheck.engines.map(({ id, label, web }) => ({ id, label, web })) }, 200);
    })
    .post("/", zValidator("json", aiCheckInput, rejectInvalidForm), async (c) => {
      if (!aiCheck?.engines.length) return c.json({ error: OFF }, 503);
      const q = c.req.valid("json");
      const engine = aiCheck.engines.find((e) => e.id === q.engine);
      if (!engine) return c.json(notFound, 404);
      if (!perIp.take(clientIp(c)) || !perDay.take("all")) return c.json({ error: BUSY }, 429);

      const signal = AbortSignal.timeout(ENGINE_TIMEOUT_MS);
      try {
        const [about, recommend] = await Promise.all([engine.ask(aboutPrompt(q), signal), engine.ask(recommendPrompt(q), signal)]);
        const { verdict, about: aboutText } = readAbout(about.text);
        const sources = [...about.sources, ...recommend.sources].filter(
          (s, i, all) => all.findIndex((t) => t.url === s.url) === i,
        );
        const result: AiCheckResult = {
          id: engine.id,
          label: engine.label,
          web: engine.web,
          verdict,
          recommended: mentions(recommend.text, q.shop),
          about: aboutText,
          recommendations: recommend.text,
          sources: sources.slice(0, 8),
        };
        return c.json(result, 200);
      } catch (err) {
        logger.error(`[ai-check] ${engine.id} failed:`, err);
        return c.json({ error: `${engine.label} didn't answer. Try again in a minute.` }, 502);
      }
    });
}
