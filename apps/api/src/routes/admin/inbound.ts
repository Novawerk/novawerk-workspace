// /admin/inbound: mail that reached info@novawerk.io, read from Resend. Nothing is stored here.
//
//   GET /inbound?limit=&after=   newest first, without the text
//   GET /inbound/:id             one email in full, with what an answer needs
//
// Answering goes through the outbox like any other email: POST /admin/outbox with `inReplyTo`.
// Maintainers only (ADMIN_ONLY in ../admin.ts).

import { zValidator } from "@hono/zod-validator";
import { Hono } from "hono";
import { z } from "zod";

import { notFound, notFoundIfInvalid, rejectInvalid } from "../../http.js";
import { bodyText, cameThroughList, fetchReceivedEmail, listReceivedEmails } from "../../inbound-mail.js";
import type { ApiEnv } from "../../types.js";
import { uuidParam, type AdminDeps } from "./shared.js";

export const inboundQuery = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(20),
  after: z.guid().optional(),
});

const OFF = "Reading info@ isn't set up here (RESEND_RECEIVING_API_KEY).";

export function inboundRoutes({ inboundMail, logger }: AdminDeps) {
  const failed = (err: unknown) => {
    logger.error("[api] could not read inbound mail:", err instanceof Error ? err.message : err);
    return { error: "Resend didn't answer. Try again in a moment." };
  };
  return new Hono<ApiEnv>()
    .get("/", zValidator("query", inboundQuery, rejectInvalid), async (c) => {
      if (!inboundMail) return c.json({ error: OFF }, 503);
      try {
        const page = await listReceivedEmails(inboundMail.resendApiKey, c.req.valid("query"), inboundMail.fetch);
        return c.json(
          {
            emails: page.data.map((e) => ({
              id: e.id,
              from: e.from,
              to: e.to ?? [],
              subject: e.subject ?? "",
              receivedAt: e.created_at,
              attachments: (e.attachments ?? []).map((a) => a.filename ?? "file"),
            })),
            hasMore: page.has_more ?? false,
          },
          200,
        );
      } catch (err) {
        return c.json(failed(err), 502);
      }
    })

    .get("/:id", zValidator("param", uuidParam, notFoundIfInvalid), async (c) => {
      if (!inboundMail) return c.json({ error: OFF }, 503);
      try {
        const email = await fetchReceivedEmail(c.req.valid("param").id, inboundMail.resendApiKey, inboundMail.fetch);
        return c.json(
          {
            id: email.id,
            from: email.from,
            to: email.to ?? [],
            replyTo: email.reply_to ?? [],
            subject: email.subject ?? "",
            text: bodyText(email),
            messageId: email.message_id ?? null,
            attachments: (email.attachments ?? []).map((a) => a.filename ?? "file"),
            /** False: it was sent straight to the receiving address, not to info@. Treat it as spam. */
            viaInfoGroup: cameThroughList(email, inboundMail.listId),
          },
          200,
        );
      } catch (err) {
        if (err instanceof Error && err.message === "Resend answered 404") return c.json(notFound, 404);
        return c.json(failed(err), 502);
      }
    });
}
