// Newsletter mail. Three pieces:
//
// - sendNewsletterConfirmation(): the double opt-in email. Like sendSignInCode() it can't wait
//   in the outbox (the person is on the page right now), so it is fixed: the wording never
//   changes, only the confirmation link goes in, and it goes to the address that just asked for
//   it. The API rate-limits it per address. NB-ADR-0011.
// - newsletterUnsubscribe(): the List-Unsubscribe headers and footer link for one subscriber,
//   on every issue.
// - newsletterIssueEmail() / sendNewsletterIssue() / sendNewsletterTest(): an issue a maintainer
//   wrote and approved once (apps/api/src/newsletter-issues.ts), to confirmed subscribers only,
//   and the test send to the maintainer's own novawerk.io inbox.

import { Resend } from "resend";

import { NEWSLETTER_CONFIRM_TTL_HOURS, NEWSLETTER_PATHS } from "@nw/contracts";

export interface NewsletterConfirmationOptions {
  /** If missing, the link is logged instead of sent (local development only). */
  resendApiKey?: string;
  /** Verified sender, e.g. "Novawerk <info@novawerk.io>". */
  from: string;
}

/** Where the API and the website live, e.g. https://api.novawerk.io and https://novawerk.io. */
export interface NewsletterUrls {
  apiUrl: string;
  webUrl: string;
}

const SINGLE_ADDRESS = /^[^\s@<>()[\]",;:]+@[^\s@<>()[\]",;:]+\.[^\s@<>()[\]",;:]+$/;
const CONFIRM_TOKEN = /^[A-Za-z0-9_-]{43}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** An http(s) origin with no trailing slash. Refuses anything else, so no link can point elsewhere. */
function origin(url: string): string {
  const parsed = new URL(url);
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") throw new Error(`Not a web address: ${url}`);
  return parsed.origin;
}

/** The link in the confirmation email. */
export function newsletterConfirmUrl(apiUrl: string, token: string): string {
  if (!CONFIRM_TOKEN.test(token)) throw new Error("newsletterConfirmUrl(): not a confirmation token.");
  return `${origin(apiUrl)}${NEWSLETTER_PATHS.confirm}?token=${token}`;
}

/** The email, in both our languages. Only the link varies. */
export function newsletterConfirmationEmail(confirmUrl: string): { subject: string; text: string } {
  return {
    subject: "Confirm your Novawerk newsletter subscription",
    text:
      `Someone, hopefully you, asked to get the Novawerk newsletter at this address.\n\n` +
      `To confirm, open this link:\n${confirmUrl}\n\n` +
      `It works for ${NEWSLETTER_CONFIRM_TTL_HOURS} hours. If you didn't ask, ignore this email. ` +
      `We won't add you, and we won't write again.\n\n` +
      `有人（希望是你）用这个邮箱订阅了 Novawerk 的通讯。\n` +
      `确认订阅请打开上面的链接，${NEWSLETTER_CONFIRM_TTL_HOURS} 小时内有效。` +
      `如果不是你本人操作，请忽略这封邮件，我们不会再给你写信。\n\n` +
      `Novawerk\nhttps://novawerk.io\n`,
  };
}

export async function sendNewsletterConfirmation(
  to: string,
  confirmUrl: string,
  opts: NewsletterConfirmationOptions,
): Promise<{ mode: "sent"; id: string } | { mode: "logged" }> {
  if (!SINGLE_ADDRESS.test(to.trim())) throw new Error(`sendNewsletterConfirmation(): "${to}" is not a single email address.`);
  const url = new URL(confirmUrl);
  if (
    url.pathname !== NEWSLETTER_PATHS.confirm ||
    [...url.searchParams.keys()].join() !== "token" ||
    !CONFIRM_TOKEN.test(url.searchParams.get("token") ?? "") ||
    url.hash ||
    url.username ||
    url.password
  ) {
    throw new Error("sendNewsletterConfirmation(): the link must be a newsletter confirmation link.");
  }
  const email = newsletterConfirmationEmail(`${origin(confirmUrl)}${url.pathname}${url.search}`);
  if (!opts.resendApiKey) {
    console.log(`[sendNewsletterConfirmation] RESEND_API_KEY not set — confirmation link for ${to}: ${confirmUrl}`);
    return { mode: "logged" };
  }
  const { data, error } = await new Resend(opts.resendApiKey).emails.send({
    from: opts.from,
    to: to.trim(),
    subject: email.subject,
    text: email.text,
  });
  if (error) throw new Error(`sendNewsletterConfirmation() failed at Resend: ${error.message}`);
  return { mode: "sent", id: data!.id };
}

export interface NewsletterUnsubscribe {
  /** Put both on every issue (RFC 2369 and RFC 8058 one-click). */
  headers: { "List-Unsubscribe": string; "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" };
  /** The footer link: a page on the website with an Unsubscribe button. */
  url: string;
  /** The footer, plain text, in both our languages. */
  footerText: string;
}

/**
 * The unsubscribe parts of one issue for one subscriber, from their `unsubscribeToken`.
 * The header points at the API, which unsubscribes on POST only: mail scanners that open links
 * with GET can't unsubscribe anyone.
 */
export function newsletterUnsubscribe(unsubscribeToken: string, urls: NewsletterUrls): NewsletterUnsubscribe {
  if (!UUID.test(unsubscribeToken)) throw new Error("newsletterUnsubscribe(): not an unsubscribe token.");
  const token = unsubscribeToken.toLowerCase();
  const url = `${origin(urls.webUrl)}${NEWSLETTER_PATHS.unsubscribe}?token=${token}`;
  return {
    headers: {
      "List-Unsubscribe": `<${origin(urls.apiUrl)}${NEWSLETTER_PATHS.unsubscribeApi}?token=${token}>`,
      "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
    },
    url,
    footerText:
      `You get this because you subscribed on novawerk.io. Unsubscribe: ${url}\n` +
      `你收到这封邮件，是因为你在 novawerk.io 订阅了通讯。退订：${url}\n`,
  };
}

// ─── Issues ──────────────────────────────────────────────────────────────────
// An issue is written by a maintainer in the admin panel and approved once for everyone
// (apps/api/src/newsletter-issues.ts). It goes only to confirmed subscribers, each with their
// own unsubscribe link and one-click headers.

export interface NewsletterIssueContent {
  subject: string;
  /** Plain text. Blank lines make paragraphs; bare http(s) links become links in the HTML part. */
  body: string;
}

const escapeHtml = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

/** Escapes the text, then turns bare http(s) links into anchors. Nothing else becomes markup. */
function linkify(text: string): string {
  return escapeHtml(text).replace(/https?:\/\/[^\s<>"']+[^\s<>"'.,;:!?)\]]/g, (url) => `<a href="${url}" style="color:#18181b;">${url}</a>`);
}

/** Flat, one line: a subject can't carry a newline into a mail header. */
const oneLine = (s: string) => s.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();

/**
 * One issue for one reader. `unsubscribe` is that subscriber's (newsletterUnsubscribe()); null
 * for a test send, which says so in the footer instead.
 */
export function newsletterIssueEmail(
  issue: NewsletterIssueContent,
  unsubscribe: NewsletterUnsubscribe | null,
): { subject: string; text: string; html: string } {
  const subject = oneLine(issue.subject);
  const paragraphs = issue.body
    .replace(/\r\n?/g, "\n")
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean);
  const footText = unsubscribe
    ? unsubscribe.footerText.trim()
    : "Test send. Subscribers get their own unsubscribe link here.";

  const text = [...paragraphs, "--", footText, "Novawerk · https://novawerk.io"].join("\n\n") + "\n";

  const font = "font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif";
  const body = paragraphs
    .map((p) => `<p style="margin:0 0 16px;font-size:16px;line-height:24px;color:#18181b;white-space:pre-line;">${linkify(p)}</p>`)
    .join("");
  const foot = unsubscribe
    ? `You get this because you subscribed on novawerk.io. <a href="${escapeHtml(unsubscribe.url)}" style="color:#52525b;">Unsubscribe</a><br>` +
      `你收到这封邮件，是因为你在 novawerk.io 订阅了通讯。<a href="${escapeHtml(unsubscribe.url)}" style="color:#52525b;">退订</a>`
    : escapeHtml(footText);
  const html =
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="color-scheme" content="light"><title>${escapeHtml(subject)}</title></head>` +
    `<body style="margin:0;padding:0;background:#ffffff;">` +
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#ffffff;"><tr><td align="center" style="padding:32px 16px;">` +
    `<table role="presentation" width="600" cellpadding="0" cellspacing="0" style="width:100%;max-width:600px;${font};">` +
    `<tr><td style="padding:0 0 24px;font-size:14px;font-weight:600;color:#18181b;">✦ Novawerk</td></tr>` +
    `<tr><td><h1 style="margin:0 0 24px;font-size:22px;line-height:30px;color:#18181b;">${escapeHtml(subject)}</h1>${body}</td></tr>` +
    `<tr><td style="padding:24px 0 0;border-top:1px solid #e4e4e7;font-size:13px;line-height:20px;color:#71717a;">${foot}</td></tr>` +
    `</table></td></tr></table></body></html>`;
  return { subject, text, html };
}

/** One email of a batch: who, and their unsubscribe token. */
export interface NewsletterRecipient {
  email: string;
  unsubscribeToken: string;
}

export interface NewsletterIssueOptions {
  /** If missing, the batch is logged instead of sent (local development only). */
  resendApiKey?: string;
  /** Verified sender, e.g. "Novawerk <info@novawerk.io>". */
  from: string;
  urls: NewsletterUrls;
  /** Resend deduplicates a retried batch with the same key. */
  idempotencyKey?: string;
}

/** Resend takes at most 100 emails per batch call. */
export const NEWSLETTER_BATCH_SIZE = 100;

/**
 * Sends one issue to up to 100 subscribers in one Resend batch call. Each email has its own
 * unsubscribe link and List-Unsubscribe headers. Resolves to the message ids, in order.
 * Throws if Resend refuses the batch: then none of it went out.
 */
export async function sendNewsletterIssue(
  issue: NewsletterIssueContent,
  recipients: NewsletterRecipient[],
  opts: NewsletterIssueOptions,
): Promise<{ mode: "sent"; ids: string[] } | { mode: "logged" }> {
  if (recipients.length === 0) return { mode: "sent", ids: [] };
  if (recipients.length > NEWSLETTER_BATCH_SIZE) throw new Error(`sendNewsletterIssue(): at most ${NEWSLETTER_BATCH_SIZE} recipients per call.`);
  const emails = recipients.map((r) => {
    if (!SINGLE_ADDRESS.test(r.email.trim())) throw new Error(`sendNewsletterIssue(): "${r.email}" is not a single email address.`);
    const unsubscribe = newsletterUnsubscribe(r.unsubscribeToken, opts.urls);
    const email = newsletterIssueEmail(issue, unsubscribe);
    return { from: opts.from, to: r.email.trim(), subject: email.subject, text: email.text, html: email.html, headers: unsubscribe.headers };
  });
  if (!opts.resendApiKey) {
    console.log(`[sendNewsletterIssue] RESEND_API_KEY not set — "${emails[0]!.subject}" to ${emails.length} subscriber(s)`);
    return { mode: "logged" };
  }
  const { data, error } = await new Resend(opts.resendApiKey).batch.send(
    emails,
    opts.idempotencyKey ? { idempotencyKey: opts.idempotencyKey } : undefined,
  );
  if (error) throw new Error(`sendNewsletterIssue() failed at Resend: ${error.message}`);
  return { mode: "sent", ids: data!.data.map((d) => d.id) };
}

/**
 * A test of one issue to a maintainer's own novawerk.io inbox, so they see it as readers will.
 * Like notifyTeam(), it refuses any other address.
 */
export async function sendNewsletterTest(
  issue: NewsletterIssueContent,
  to: string,
  opts: Omit<NewsletterIssueOptions, "urls" | "idempotencyKey">,
): Promise<{ mode: "sent"; id: string } | { mode: "logged" }> {
  const address = to.trim().toLowerCase();
  if (!SINGLE_ADDRESS.test(address) || !address.endsWith("@novawerk.io")) {
    throw new Error("sendNewsletterTest(): a test only goes to a novawerk.io address.");
  }
  const email = newsletterIssueEmail(issue, null);
  if (!opts.resendApiKey) {
    console.log(`[sendNewsletterTest] RESEND_API_KEY not set — test of "${email.subject}" for ${address}`);
    return { mode: "logged" };
  }
  const { data, error } = await new Resend(opts.resendApiKey).emails.send({
    from: opts.from,
    to: address,
    subject: `[Test] ${email.subject}`,
    text: email.text,
    html: email.html,
  });
  if (error) throw new Error(`sendNewsletterTest() failed at Resend: ${error.message}`);
  return { mode: "sent", id: data!.id };
}
