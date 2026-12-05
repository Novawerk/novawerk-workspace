// Newsletter issues: a maintainer writes one in the admin panel, sends a test to their own
// novawerk.io inbox, then approves it once. That approval is the issue's outbox gate: every
// confirmed subscriber gets it, each with their own unsubscribe link (@nw/email).
//
// - `draft` → `sending` on approval → `sent` once nobody is left.
// - Each email is a `newsletter_deliveries` row, claimed before the batch goes out. The pair
//   (issue, subscriber) is unique, so a retry or two clicks at once never email anyone twice.
// - One call sends batches of 100 until a deadline, then stops; the admin panel calls again until
//   nobody is left. A batch Resend refuses is marked `failed` and the call stops; the next call
//   retries those rows with the same idempotency key, so Resend drops any it did send.
// - Who counts is decided at each batch: someone who unsubscribes halfway gets nothing more, and
//   someone who confirms halfway gets it too.

import { createHash } from "node:crypto";

import { and, asc, count, eq, inArray, isNull, lt, or } from "drizzle-orm";

import {
  isConfirmedSubscriber,
  newsletterDeliveries,
  newsletterIssues,
  newsletterSubscribers,
  type Database,
  type NewsletterIssue,
} from "@nw/db";
import { NEWSLETTER_BATCH_SIZE } from "@nw/email";

import type { NewsletterIssueSender } from "./types.js";

/** A claim older than this with no answer is from a call that died: the next call retries it. */
export const STALE_CLAIM_MS = 10 * 60_000;

export interface DeliveryCounts {
  sent: number;
  failed: number;
  /** Claimed by a call still running (or one that died, until STALE_CLAIM_MS). */
  sending: number;
}

export interface SendProgress extends DeliveryCounts {
  status: NewsletterIssue["status"];
  /** Confirmed subscribers with no delivery yet. */
  remaining: number;
  /** Resend's message for the batch that failed in this call, if one did. */
  error: string | null;
}

/** Confirmed subscribers right now: the number the maintainer sees before approving. */
export async function countAudience(db: Database): Promise<number> {
  const [row] = await db.select({ n: count() }).from(newsletterSubscribers).where(isConfirmedSubscriber);
  return row?.n ?? 0;
}

export async function deliveryCounts(db: Database, issueId: string): Promise<DeliveryCounts> {
  const rows = await db
    .select({ status: newsletterDeliveries.status, n: count() })
    .from(newsletterDeliveries)
    .where(eq(newsletterDeliveries.issueId, issueId))
    .groupBy(newsletterDeliveries.status);
  const counts: DeliveryCounts = { sent: 0, failed: 0, sending: 0 };
  for (const r of rows) counts[r.status] = r.n;
  return counts;
}

/** Confirmed subscribers this issue hasn't reached or tried yet. */
async function remaining(db: Database, issueId: string): Promise<number> {
  const [row] = await db
    .select({ n: count() })
    .from(newsletterSubscribers)
    .leftJoin(
      newsletterDeliveries,
      and(eq(newsletterDeliveries.subscriberId, newsletterSubscribers.id), eq(newsletterDeliveries.issueId, issueId)),
    )
    .where(and(isConfirmedSubscriber, isNull(newsletterDeliveries.id)));
  return row?.n ?? 0;
}

/** The same subscribers in the same issue always get the same key: Resend drops a repeat. */
const batchKey = (issueId: string, subscriberIds: number[]) =>
  `newsletter-${issueId}-${createHash("sha256").update(subscriberIds.join(",")).digest("hex").slice(0, 32)}`;

/**
 * Approves a draft (draft → sending). False if it isn't a draft any more: someone else
 * approved it first, and the caller should just continue sending.
 */
export async function approveIssue(db: Database, issueId: string, memberId: string, now = new Date()): Promise<boolean> {
  const rows = await db
    .update(newsletterIssues)
    .set({ status: "sending", approvedBy: memberId, approvedAt: now, updatedAt: now })
    .where(and(eq(newsletterIssues.id, issueId), eq(newsletterIssues.status, "draft")))
    .returning({ id: newsletterIssues.id });
  return rows.length === 1;
}

/**
 * Sends an approved issue in batches until nobody is left or `deadline` passes. Safe to call
 * again at any time, also from two places at once.
 */
export async function sendIssue(
  db: Database,
  issue: Pick<NewsletterIssue, "id" | "subject" | "body">,
  sender: NewsletterIssueSender,
  opts: { deadline: number; now?: () => Date } = { deadline: Date.now() + 60_000 },
): Promise<SendProgress> {
  const now = opts.now ?? (() => new Date());
  let error: string | null = null;

  // Failed batches, and claims a dead call left behind, go back in the queue.
  await db
    .delete(newsletterDeliveries)
    .where(
      and(
        eq(newsletterDeliveries.issueId, issue.id),
        or(
          eq(newsletterDeliveries.status, "failed"),
          and(
            eq(newsletterDeliveries.status, "sending"),
            lt(newsletterDeliveries.createdAt, new Date(now().getTime() - STALE_CLAIM_MS)),
          ),
        ),
      ),
    );

  while (Date.now() < opts.deadline) {
    const next = await db
      .select({ id: newsletterSubscribers.id, email: newsletterSubscribers.email, unsubscribeToken: newsletterSubscribers.unsubscribeToken })
      .from(newsletterSubscribers)
      .leftJoin(
        newsletterDeliveries,
        and(eq(newsletterDeliveries.subscriberId, newsletterSubscribers.id), eq(newsletterDeliveries.issueId, issue.id)),
      )
      .where(and(isConfirmedSubscriber, isNull(newsletterDeliveries.id)))
      .orderBy(asc(newsletterSubscribers.id))
      .limit(NEWSLETTER_BATCH_SIZE);
    if (next.length === 0) break;

    // Claim first. Rows another call claimed in between are not ours to send.
    const claimed = await db
      .insert(newsletterDeliveries)
      .values(next.map((s) => ({ issueId: issue.id, subscriberId: s.id, createdAt: now() })))
      .onConflictDoNothing()
      .returning({ id: newsletterDeliveries.id, subscriberId: newsletterDeliveries.subscriberId });
    if (claimed.length === 0) continue;
    const mine = new Set(claimed.map((c) => c.subscriberId));
    const batch = next.filter((s) => mine.has(s.id));
    const deliveryOf = new Map(claimed.map((c) => [c.subscriberId, c.id]));

    try {
      const result = await sender.sendBatch(
        { subject: issue.subject, body: issue.body },
        batch.map((s) => ({ email: s.email, unsubscribeToken: s.unsubscribeToken })),
        batchKey(issue.id, batch.map((s) => s.id)),
      );
      const ids = result.mode === "sent" ? result.ids : [];
      for (const [i, s] of batch.entries()) {
        await db
          .update(newsletterDeliveries)
          .set({ status: "sent", providerMessageId: ids[i] ?? null })
          .where(eq(newsletterDeliveries.id, deliveryOf.get(s.id)!));
      }
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
      await db
        .update(newsletterDeliveries)
        .set({ status: "failed", error: error.slice(0, 500) })
        .where(inArray(newsletterDeliveries.id, claimed.map((c) => c.id)));
      break;
    }
  }

  const counts = await deliveryCounts(db, issue.id);
  const left = await remaining(db, issue.id);
  let status: NewsletterIssue["status"] = "sending";
  if (left === 0 && counts.failed === 0 && counts.sending === 0) {
    const t = now();
    await db
      .update(newsletterIssues)
      .set({ status: "sent", sentAt: t, updatedAt: t })
      .where(and(eq(newsletterIssues.id, issue.id), eq(newsletterIssues.status, "sending")));
    status = "sent";
  }
  return { ...counts, status, remaining: left, error };
}

/** Unsubscribes one address on a maintainer's word (someone wrote to info@): only the marker stays. */
export async function unsubscribeById(db: Database, id: number): Promise<boolean> {
  const rows = await db
    .update(newsletterSubscribers)
    .set({ subscribed: false, confirmedAt: null, confirmTokenHash: null, confirmTokenExpiresAt: null })
    .where(eq(newsletterSubscribers.id, id))
    .returning({ id: newsletterSubscribers.id });
  return rows.length === 1;
}
