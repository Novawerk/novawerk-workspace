// GET /stats/traffic: the read-only visit counts, and that its key opens nothing else.

import { beforeAll, beforeEach, describe, expect, it } from "vitest";

import type { TrafficStats } from "@nw/contracts";
import { analyticsEvents, type Database } from "@nw/db";

import { readEnv } from "../src/deps.js";
import { createTestDb, makeApp, resetDb } from "./helpers.js";

const KEY = "stats-read-key-0123456789-abcdefghij";
const visit = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

let db: Database;
beforeAll(async () => {
  db = await createTestDb();
}, 60_000);
beforeEach(async () => {
  await resetDb(db);
});

const get = (path: string, key: string | null = KEY, statsReadKey: string | undefined = KEY) =>
  makeApp(db, { env: statsReadKey ? { statsReadKey } : {} }).app.request(path, {
    headers: key ? { Authorization: `Bearer ${key}` } : {},
  });

const view = (n: number, path: string, createdAt: string, rest = {}) => ({
  source: "web" as const,
  name: "page_view",
  visitId: visit(n),
  path,
  props: {},
  createdAt: new Date(createdAt),
  ...rest,
});

describe("GET /stats/traffic", () => {
  it("counts visits and page views per Berlin day and hour", async () => {
    await db.insert(analyticsEvents).values([
      // 22:30 UTC on the 19th is 00:30 on the 20th in Berlin.
      view(1, "/", "2026-10-19T22:30:00Z", { referrer: "github.com", device: "desktop", country: "DE" }),
      view(1, "/submit", "2026-10-19T22:31:00Z", { device: "desktop", country: "DE" }),
      view(2, "/", "2026-10-19T09:00:00Z", { device: "mobile", country: "AT" }),
      view(3, "/", "2026-10-18T09:00:00Z"),
      { ...view(2, "/", "2026-10-19T09:01:00Z"), name: "cta_click" },
    ]);
    const res = await get("/stats/traffic?from=2026-10-19&to=2026-10-20");
    expect(res.status).toBe(200);
    expect((await res.json()) as TrafficStats).toEqual({
      from: "2026-10-19",
      to: "2026-10-20",
      timeZone: "Europe/Berlin",
      daily: [
        { date: "2026-10-19", visits: 1, pageViews: 1 },
        { date: "2026-10-20", visits: 1, pageViews: 2 },
      ],
      hourly: [
        { date: "2026-10-19", hour: 11, visits: 1, pageViews: 1 },
        { date: "2026-10-20", hour: 0, visits: 1, pageViews: 2 },
      ],
      pages: [
        { key: "/", value: 2 },
        { key: "/submit", value: 1 },
      ],
      referrers: [{ key: "github.com", value: 1 }],
      countries: [
        { key: "AT", value: 1 },
        { key: "DE", value: 1 },
      ],
      devices: [
        { key: "desktop", value: 1 },
        { key: "mobile", value: 1 },
      ],
    });
    const week = (await (await get("/stats/traffic?from=2026-10-14&to=2026-10-20")).json()) as TrafficStats;
    expect(week.daily).toHaveLength(3);
    expect(week.hourly).toEqual([]);
  });

  it("wants its key, and is off without one", async () => {
    const path = "/stats/traffic?from=2026-10-19&to=2026-10-20";
    expect((await get(path, null)).status).toBe(401);
    expect((await get(path, `${KEY}x`)).status).toBe(401);
    expect((await makeApp(db).app.request(path, { headers: { Authorization: `Bearer ${KEY}` } })).status).toBe(404);
  });

  it("opens nothing else", async () => {
    expect((await get("/admin/metrics?days=7")).status).toBe(401);
    expect((await get("/contrib/me")).status).toBe(401);
  });

  it("rejects ranges that make no sense", async () => {
    for (const query of ["", "from=2026-10-20&to=2026-10-19", "from=2024-01-01&to=2026-10-19", "from=2026-02-30&to=2026-10-19"]) {
      expect((await get(`/stats/traffic?${query}`)).status).toBe(400);
    }
  });

  it("refuses a short key at boot", () => {
    const base = { DATABASE_URL: "postgres://x", GOOGLE_CLIENT_ID: "x", SESSION_SECRET: "s".repeat(32) };
    expect(readEnv({ ...base, STATS_READ_KEY: KEY }).config.statsReadKey).toBe(KEY);
    expect(() => readEnv({ ...base, STATS_READ_KEY: "short" })).toThrow(/STATS_READ_KEY/);
  });
});
