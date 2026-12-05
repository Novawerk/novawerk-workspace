// /admin/newsletter: write an issue, test it, approve it once, send it (src/newsletter-issues.ts).
//
//   GET    /newsletter/audience          how many confirmed subscribers an issue would go to now
//   GET    /newsletter/issues            list, newest first, with delivery counts
//   POST   /newsletter/issues            a new draft
//   GET    /newsletter/issues/:id
//   PATCH  /newsletter/issues/:id        edit subject / body while a draft
//   DELETE /newsletter/issues/:id        only a draft
//   POST   /newsletter/issues/:id/test   to the signed-in maintainer's own novawerk.io inbox
//   POST   /newsletter/issues/:id/send   { recipients }: approves a draft and starts sending, or
//                                        continues a send; answers with the progress. Call again
//                                        while `status` is `sending`.
//
// Maintainers only (ADMIN_ONLY in ../admin.ts).

import { zValidator } from "@hono/zod-validator";
import { and, desc, eq } from "drizzle-orm";
import { Hono } from "hono";

import { newsletterIssueInput, newsletterIssuePatch, newsletterIssueSendInput } from "@nw/contracts";
import { newsletterIssues, type Database, type NewsletterIssue } from "@nw/db";

import { notFound, notFoundIfInvalid, rejectInvalid, validationFailed } from "../../http.js";
import { approveIssue, countAudience, deliveryCounts, sendIssue, type DeliveryCounts } from "../../newsletter-issues.js";
import type { ApiEnv } from "../../types.js";
import { uuidParam, type AdminDeps } from "./shared.js";

/** How long one /send call keeps sending before it answers (the function may run 300 s). */
const SEND_BUDGET_MS = 60_000;

const NOT_SET_UP = { error: "Sending isn't set up here (no Resend key)." };

async function getIssue(db: Database, id: string): Promise<NewsletterIssue | undefined> {
  const [row] = await db.select().from(newsletterIssues).where(eq(newsletterIssues.id, id)).limit(1);
  return row;
}

const withCounts = (issue: NewsletterIssue, counts: DeliveryCounts) => ({ ...issue, deliveries: counts });

export function newsletterRoutes({ db, newsletterIssues: sender, logger }: AdminDeps) {
  return new Hono<ApiEnv>()
    .get("/audience", async (c) => c.json({ confirmed: await countAudience(db) }, 200))

    .get("/issues", async (c) => {
      const rows = await db.select().from(newsletterIssues).orderBy(desc(newsletterIssues.createdAt));
      const list = await Promise.all(rows.map(async (r) => withCounts(r, await deliveryCounts(db, r.id))));
      return c.json(list, 200);
    })

    .post("/issues", zValidator("json", newsletterIssueInput, rejectInvalid), async (c) => {
      const [row] = await db
        .insert(newsletterIssues)
        .values({ ...c.req.valid("json"), createdBy: c.get("member").id })
        .returning();
      return c.json(withCounts(row!, { sent: 0, failed: 0, sending: 0 }), 201);
    })

    .get("/issues/:id", zValidator("param", uuidParam, notFoundIfInvalid), async (c) => {
      const row = await getIssue(db, c.req.valid("param").id);
      return row ? c.json(withCounts(row, await deliveryCounts(db, row.id)), 200) : c.json(notFound, 404);
    })

    .patch(
      "/issues/:id",
      zValidator("param", uuidParam, notFoundIfInvalid),
      zValidator("json", newsletterIssuePatch, rejectInvalid),
      async (c) => {
        const { id } = c.req.valid("param");
        const [row] = await db
          .update(newsletterIssues)
          .set({ ...c.req.valid("json"), updatedAt: new Date() })
          .where(and(eq(newsletterIssues.id, id), eq(newsletterIssues.status, "draft")))
          .returning();
        if (row) return c.json(withCounts(row, { sent: 0, failed: 0, sending: 0 }), 200);
        return (await getIssue(db, id))
          ? c.json({ error: "Only a draft can be edited" }, 409)
          : c.json(notFound, 404);
      },
    )

    .delete("/issues/:id", zValidator("param", uuidParam, notFoundIfInvalid), async (c) => {
      const { id } = c.req.valid("param");
      const rows = await db
        .delete(newsletterIssues)
        .where(and(eq(newsletterIssues.id, id), eq(newsletterIssues.status, "draft")))
        .returning({ id: newsletterIssues.id });
      if (rows.length === 1) return c.json({ ok: true as const }, 200);
      return (await getIssue(db, id))
        ? c.json({ error: "Only a draft can be deleted" }, 409)
        : c.json(notFound, 404);
    })

    .post("/issues/:id/test", zValidator("param", uuidParam, notFoundIfInvalid), async (c) => {
      if (!sender) return c.json(NOT_SET_UP, 503);
      const issue = await getIssue(db, c.req.valid("param").id);
      if (!issue) return c.json(notFound, 404);
      const to = c.get("member").email.trim().toLowerCase();
      if (!to.endsWith("@novawerk.io")) {
        return c.json(validationFailed({ _form: ["A test goes to your own novawerk.io address, and your account has none."] }), 400);
      }
      try {
        await sender.sendTest({ subject: issue.subject, body: issue.body }, to);
      } catch (err) {
        logger.error("[newsletter] test send failed:", err);
        return c.json({ error: "Resend refused the test. Try again in a minute." }, 502);
      }
      return c.json({ ok: true as const, to }, 200);
    })

    .post(
      "/issues/:id/send",
      zValidator("param", uuidParam, notFoundIfInvalid),
      zValidator("json", newsletterIssueSendInput, rejectInvalid),
      async (c) => {
        if (!sender) return c.json(NOT_SET_UP, 503);
        const issue = await getIssue(db, c.req.valid("param").id);
        if (!issue) return c.json(notFound, 404);
        if (issue.status === "draft") {
          const audience = await countAudience(db);
          if (audience !== c.req.valid("json").recipients) {
            return c.json({ error: `The list changed: it has ${audience} confirmed subscribers now.`, confirmed: audience }, 409);
          }
          if (audience === 0) return c.json({ error: "Nobody is confirmed yet, so there is no one to send to." }, 409);
          await approveIssue(db, issue.id, c.get("member").id);
        }
        const progress = await sendIssue(db, issue, sender, { deadline: Date.now() + SEND_BUDGET_MS });
        if (progress.error) logger.error(`[newsletter] a batch of issue ${issue.id} failed:`, progress.error);
        return c.json(progress, 200);
      },
    );
}
