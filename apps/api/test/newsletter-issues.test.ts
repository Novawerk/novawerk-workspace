// /admin/newsletter: write, test, approve once, send to confirmed subscribers only.

import { eq } from "drizzle-orm";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { members, newsletterDeliveries, newsletterIssues, newsletterSubscribers, type Database } from "@nw/db";
import type { NewsletterIssueContent, NewsletterRecipient } from "@nw/email";

import { sendIssue, STALE_CLAIM_MS } from "../src/newsletter-issues.js";
import type { NewsletterIssueSender } from "../src/types.js";
import { TEST_MEMBERS, adminFetch, adminJson, createTestDb, makeApp, resetDb } from "./helpers.js";

let db: Database;
beforeAll(async () => {
  db = await createTestDb();
}, 60_000);

function fakeSender(fail?: (n: number) => boolean) {
  const batches: { issue: NewsletterIssueContent; to: string[]; key: string }[] = [];
  const tests: { issue: NewsletterIssueContent; to: string }[] = [];
  let calls = 0;
  const sender: NewsletterIssueSender = {
    sendBatch: vi.fn(async (issue: NewsletterIssueContent, recipients: NewsletterRecipient[], key: string) => {
      calls++;
      if (fail?.(calls)) throw new Error("Resend is down");
      batches.push({ issue, to: recipients.map((r) => r.email), key });
      return { mode: "sent" as const, ids: recipients.map((_, i) => `msg-${calls}-${i}`) };
    }),
    sendTest: vi.fn(async (issue: NewsletterIssueContent, to: string) => {
      tests.push({ issue, to });
    }),
  };
  return { sender, batches, tests };
}

const ISSUE = { subject: "December", body: "Hello.\n\nWe shipped things." };

beforeEach(async () => {
  await resetDb(db);
  await db.insert(members).values([...TEST_MEMBERS, { id: "lena", handle: "lena", displayName: "Lena", email: "lena@example.org", role: "maintainer" }]);
  await db.insert(newsletterSubscribers).values([
    { email: "a@example.org", confirmedAt: new Date("2026-09-01T11:00:00Z") },
    { email: "b@example.org", confirmedAt: new Date("2026-09-02T11:00:00Z") },
    { email: "pending@example.org" },
    { email: "gone@example.org", subscribed: false },
  ]);
});

describe("/admin/newsletter", () => {
  it("writes, edits and deletes drafts", async () => {
    const { app } = makeApp(db);
    const issue = await adminJson(app, "POST", "/admin/newsletter/issues", ISSUE, 201);
    expect(issue).toMatchObject({ ...ISSUE, status: "draft", createdBy: "ada", deliveries: { sent: 0, failed: 0, sending: 0 } });
    const edited = await adminJson(app, "PATCH", `/admin/newsletter/issues/${issue.id}`, { subject: "January" });
    expect(edited.subject).toBe("January");
    expect((await adminFetch(app, "POST", "/admin/newsletter/issues", { subject: " ", body: "x" })).status).toBe(400);
    expect(await adminJson(app, "GET", "/admin/newsletter/issues")).toHaveLength(1);
    await adminJson(app, "DELETE", `/admin/newsletter/issues/${issue.id}`);
    expect(await adminJson(app, "GET", "/admin/newsletter/issues")).toEqual([]);
  });

  it("counts only confirmed subscribers", async () => {
    expect(await adminJson(makeApp(db).app, "GET", "/admin/newsletter/audience")).toEqual({ confirmed: 2 });
  });

  it("sends a test only to the maintainer's own novawerk.io address", async () => {
    const { sender, tests } = fakeSender();
    const { app } = makeApp(db, { newsletterIssues: sender });
    const issue = await adminJson(app, "POST", "/admin/newsletter/issues", ISSUE, 201);
    expect(await adminJson(app, "POST", `/admin/newsletter/issues/${issue.id}/test`)).toEqual({ ok: true, to: "ada@novawerk.io" });
    expect(tests).toEqual([{ issue: ISSUE, to: "ada@novawerk.io" }]);
    const res = await adminFetch(app, "POST", `/admin/newsletter/issues/${issue.id}/test`, undefined, "lena");
    expect(res.status).toBe(400);
    expect(tests).toHaveLength(1);
  });

  it("answers 503 without a sender", async () => {
    const { app } = makeApp(db);
    const issue = await adminJson(app, "POST", "/admin/newsletter/issues", ISSUE, 201);
    expect((await adminFetch(app, "POST", `/admin/newsletter/issues/${issue.id}/send`, { recipients: 2 })).status).toBe(503);
  });

  it("refuses to send when the list changed since the maintainer looked", async () => {
    const { sender, batches } = fakeSender();
    const { app } = makeApp(db, { newsletterIssues: sender });
    const issue = await adminJson(app, "POST", "/admin/newsletter/issues", ISSUE, 201);
    const res = await adminFetch(app, "POST", `/admin/newsletter/issues/${issue.id}/send`, { recipients: 5 });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ confirmed: 2 });
    expect(batches).toEqual([]);
    expect((await adminJson(app, "GET", `/admin/newsletter/issues/${issue.id}`)).status).toBe("draft");
  });

  it("approves once and sends to confirmed subscribers only, then locks the issue", async () => {
    const { sender, batches } = fakeSender();
    const { app } = makeApp(db, { newsletterIssues: sender });
    const issue = await adminJson(app, "POST", "/admin/newsletter/issues", ISSUE, 201);
    const progress = await adminJson(app, "POST", `/admin/newsletter/issues/${issue.id}/send`, { recipients: 2 });
    expect(progress).toEqual({ status: "sent", sent: 2, failed: 0, sending: 0, remaining: 0, error: null });
    expect(batches).toHaveLength(1);
    expect(batches[0]!.to.sort()).toEqual(["a@example.org", "b@example.org"]);
    const after = await adminJson(app, "GET", `/admin/newsletter/issues/${issue.id}`);
    expect(after).toMatchObject({ status: "sent", approvedBy: "ada" });
    expect(after.sentAt).toBeTruthy();

    // Sending again reaches nobody twice; a sent issue can't be edited or deleted.
    await adminJson(app, "POST", `/admin/newsletter/issues/${issue.id}/send`, { recipients: 2 });
    expect(batches).toHaveLength(1);
    expect((await adminFetch(app, "PATCH", `/admin/newsletter/issues/${issue.id}`, { body: "x" })).status).toBe(409);
    expect((await adminFetch(app, "DELETE", `/admin/newsletter/issues/${issue.id}`)).status).toBe(409);
  });

  it("keeps a failed batch for the next call, with the same idempotency key", async () => {
    const { sender, batches } = fakeSender((n) => n === 1);
    const { app } = makeApp(db, { newsletterIssues: sender });
    const issue = await adminJson(app, "POST", "/admin/newsletter/issues", ISSUE, 201);
    const first = await adminJson(app, "POST", `/admin/newsletter/issues/${issue.id}/send`, { recipients: 2 });
    expect(first).toMatchObject({ status: "sending", sent: 0, failed: 2, error: "Resend is down" });
    const second = await adminJson(app, "POST", `/admin/newsletter/issues/${issue.id}/send`, { recipients: 2 });
    expect(second).toMatchObject({ status: "sent", sent: 2, failed: 0 });
    expect(batches).toHaveLength(1);
    const keys = vi.mocked(sender.sendBatch).mock.calls.map((c) => c[2]);
    expect(keys[0]).toBe(keys[1]);
  });

  it("unsubscribes someone who asked by email", async () => {
    const { app } = makeApp(db);
    const [row] = await db.select().from(newsletterSubscribers).where(eq(newsletterSubscribers.email, "a@example.org"));
    await adminJson(app, "POST", `/admin/subscribers/${row!.id}/unsubscribe`);
    expect(await adminJson(app, "GET", "/admin/newsletter/audience")).toEqual({ confirmed: 1 });
    expect((await adminFetch(app, "POST", "/admin/subscribers/99999/unsubscribe")).status).toBe(404);
  });
});

describe("sendIssue", () => {
  async function approved() {
    const [issue] = await db.insert(newsletterIssues).values({ ...ISSUE, status: "sending" }).returning();
    return issue!;
  }

  it("works through more than one batch", async () => {
    await db.insert(newsletterSubscribers).values(
      Array.from({ length: 150 }, (_, i) => ({ email: `p${i}@example.org`, confirmedAt: new Date() })),
    );
    const { sender, batches } = fakeSender();
    const progress = await sendIssue(db, await approved(), sender, { deadline: Date.now() + 30_000 });
    expect(progress).toMatchObject({ status: "sent", sent: 152, remaining: 0 });
    expect(batches.map((b) => b.to.length)).toEqual([100, 52]);
  });

  it("stops at the deadline and goes on next time", async () => {
    const { sender, batches } = fakeSender();
    const issue = await approved();
    expect(await sendIssue(db, issue, sender, { deadline: Date.now() - 1 })).toMatchObject({ status: "sending", remaining: 2 });
    expect(batches).toEqual([]);
    expect(await sendIssue(db, issue, sender, { deadline: Date.now() + 30_000 })).toMatchObject({ status: "sent", sent: 2 });
  });

  it("skips someone another call already claimed, and retries a claim a dead call left", async () => {
    const { sender, batches } = fakeSender();
    const issue = await approved();
    const [a] = await db.select().from(newsletterSubscribers).where(eq(newsletterSubscribers.email, "a@example.org"));
    await db.insert(newsletterDeliveries).values({ issueId: issue.id, subscriberId: a!.id });
    const running = await sendIssue(db, issue, sender, { deadline: Date.now() + 30_000 });
    expect(running).toMatchObject({ status: "sending", sent: 1, sending: 1, remaining: 0 });
    expect(batches.flatMap((b) => b.to)).toEqual(["b@example.org"]);

    const later = () => new Date(Date.now() + STALE_CLAIM_MS + 1000);
    const done = await sendIssue(db, issue, sender, { deadline: Date.now() + 30_000, now: later });
    expect(done).toMatchObject({ status: "sent", sent: 2 });
    expect(batches.flatMap((b) => b.to)).toEqual(["b@example.org", "a@example.org"]);
  });
});
