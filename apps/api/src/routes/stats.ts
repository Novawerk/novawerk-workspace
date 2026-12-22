// GET /stats/traffic: novawerk.io's visit counts for a dashboard outside the admin panel.
// `Authorization: Bearer $STATS_READ_KEY`, a key that can do nothing else. Totals only: no visit
// ids, no events, nothing from the inbox, the intake chats or the members. See docs/analytics.md.

import { createHash, timingSafeEqual } from "node:crypto";

import { zValidator } from "@hono/zod-validator";
import { Hono } from "hono";

import { trafficQuery, type TrafficStats } from "@nw/contracts";

import { loadTraffic } from "../analytics/traffic.js";
import { notFound, rejectInvalid } from "../http.js";
import type { ApiEnv, AppDeps } from "../types.js";

const digest = (value: string) => createHash("sha256").update(value).digest();

export function statsRoutes({ db, env }: Pick<AppDeps, "db" | "env">) {
  return new Hono<ApiEnv>()
    .use(async (c, next) => {
      if (!env.statsReadKey) return c.json(notFound, 404);
      const given = /^Bearer\s+(\S+)\s*$/i.exec(c.req.header("authorization") ?? "")?.[1];
      if (!given || !timingSafeEqual(digest(given), digest(env.statsReadKey))) {
        return c.json({ error: "Wrong or missing key" }, 401);
      }
      await next();
    })
    .get("/traffic", zValidator("query", trafficQuery, rejectInvalid), async (c) => {
      const { from, to } = c.req.valid("query");
      const stats: TrafficStats = await loadTraffic(db, from, to);
      return c.json(stats, 200, { "Cache-Control": "no-store" });
    });
}
