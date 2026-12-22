// The numbers behind GET /stats/traffic: page views and visits between two Berlin calendar days,
// both included. Counted like the Metrics page (metrics.ts).

import { and, asc, count, countDistinct, desc, eq, gte, isNotNull, lt, sql } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";

import type { TrafficStats } from "@nw/contracts";
import { analyticsEvents as ae, type Database } from "@nw/db";

import { TIME_ZONE, addDays, berlinDay, startOf } from "./metrics.js";

const TOP = 10;
/** Hours are only useful for a day or two; longer ranges leave them out. */
const MAX_HOURLY_DAYS = 2;

const berlinHour = sql<number>`extract(hour from ${ae.createdAt} at time zone ${sql.raw(`'${TIME_ZONE}'`)})::int`.mapWith(Number);

export async function loadTraffic(db: Database, from: string, to: string): Promise<TrafficStats> {
  const pageViews = and(
    eq(ae.name, "page_view"),
    eq(ae.source, "web"),
    gte(ae.createdAt, startOf(from)),
    lt(ae.createdAt, startOf(addDays(to, 1))),
  )!;
  const visits = countDistinct(ae.visitId);
  const counts = { visits, pageViews: count() };

  const topVisits = (column: AnyPgColumn) =>
    db
      .select({ key: sql<string>`${column}`, value: visits })
      .from(ae)
      .where(and(pageViews, isNotNull(column)))
      .groupBy(column)
      .orderBy(desc(visits), asc(column))
      .limit(TOP);

  const [daily, hourly, pages, referrers, countries, devices] = await Promise.all([
    db.select({ date: berlinDay, ...counts }).from(ae).where(pageViews).groupBy(berlinDay).orderBy(asc(berlinDay)),
    addDays(from, MAX_HOURLY_DAYS) > to
      ? db
          .select({ date: berlinDay, hour: berlinHour, ...counts })
          .from(ae)
          .where(pageViews)
          .groupBy(berlinDay, berlinHour)
          .orderBy(asc(berlinDay), asc(berlinHour))
      : [],
    db
      .select({ key: sql<string>`${ae.path}`, value: count() })
      .from(ae)
      .where(and(pageViews, isNotNull(ae.path)))
      .groupBy(ae.path)
      .orderBy(desc(count()), asc(ae.path))
      .limit(TOP),
    topVisits(ae.referrer),
    topVisits(ae.country),
    topVisits(ae.device),
  ]);
  return { from, to, timeZone: TIME_ZONE, daily, hourly, pages, referrers, countries, devices };
}
