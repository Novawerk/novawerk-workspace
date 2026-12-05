import { describe, expect, it } from "vitest";

import {
  newsletterConfirmationEmail,
  newsletterConfirmUrl,
  newsletterIssueEmail,
  newsletterUnsubscribe,
  sendNewsletterConfirmation,
  sendNewsletterIssue,
  sendNewsletterTest,
} from "./newsletter.js";

const TOKEN = "a".repeat(43);
const opts = { from: "Novawerk <info@novawerk.io>" };

describe("sendNewsletterConfirmation", () => {
  it("only takes one address and a confirmation link", async () => {
    const link = newsletterConfirmUrl("https://api.novawerk.io", TOKEN);
    await expect(sendNewsletterConfirmation("a@example.org, b@example.org", link, opts)).rejects.toThrow(/single email address/);
    await expect(sendNewsletterConfirmation("a@example.org", "https://evil.example/x", opts)).rejects.toThrow(/confirmation link/);
    await expect(
      sendNewsletterConfirmation("a@example.org", `${link}&next=https://evil.example`, opts),
    ).rejects.toThrow(/confirmation link/);
    await expect(sendNewsletterConfirmation("a@example.org", "javascript:alert(1)", opts)).rejects.toThrow();
  });

  it("logs instead of sending when no API key is set", async () => {
    const link = newsletterConfirmUrl("http://localhost:8787/", TOKEN);
    expect(link).toBe(`http://localhost:8787/public/newsletter/confirm?token=${TOKEN}`);
    expect(await sendNewsletterConfirmation("a@example.org", link, opts)).toEqual({ mode: "logged" });
  });

  it("says the same thing every time, in both languages", () => {
    const { subject, text } = newsletterConfirmationEmail("https://api.novawerk.io/public/newsletter/confirm?token=x");
    expect(subject).toBe("Confirm your Novawerk newsletter subscription");
    expect(text).toContain("https://api.novawerk.io/public/newsletter/confirm?token=x");
    expect(text).toContain("72 hours");
    expect(text).toContain("订阅了 Novawerk 的通讯");
  });
});

describe("newsletterUnsubscribe", () => {
  const token = "0f8e7b1a-2c3d-4e5f-8a9b-0c1d2e3f4a5b";
  const urls = { apiUrl: "https://api.novawerk.io", webUrl: "https://novawerk.io/" };

  it("builds the one-click headers and the footer link", () => {
    const parts = newsletterUnsubscribe(token, urls);
    expect(parts.headers).toEqual({
      "List-Unsubscribe": `<https://api.novawerk.io/public/newsletter/unsubscribe?token=${token}>`,
      "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
    });
    expect(parts.url).toBe(`https://novawerk.io/newsletter/unsubscribe?token=${token}`);
    expect(parts.footerText).toContain(parts.url);
  });

  it("refuses anything that isn't a token", () => {
    expect(() => newsletterUnsubscribe("x>, <https://evil.example", urls)).toThrow(/unsubscribe token/);
  });
});

describe("newsletterIssueEmail", () => {
  const token = "0f8e7b1a-2c3d-4e5f-8a9b-0c1d2e3f4a5b";
  const urls = { apiUrl: "https://api.novawerk.io", webUrl: "https://novawerk.io" };
  const issue = {
    subject: "December at\nNovawerk",
    body: "Hello <b>friends</b>.\n\nSee https://novawerk.io/tasks, then reply.\r\n\r\nThanks",
  };

  it("makes paragraphs, escapes the text and links bare URLs only", () => {
    const { subject, text, html } = newsletterIssueEmail(issue, newsletterUnsubscribe(token, urls));
    expect(subject).toBe("December at Novawerk");
    expect(html).toContain("Hello &lt;b&gt;friends&lt;/b&gt;.");
    expect(html).not.toContain("<b>friends");
    expect(html).toContain('<a href="https://novawerk.io/tasks" style="color:#18181b;">https://novawerk.io/tasks</a>, then reply.');
    expect(html.match(/<p /g)).toHaveLength(3);
    expect(text).toContain("Hello <b>friends</b>.\n\nSee https://novawerk.io/tasks, then reply.\n\nThanks");
  });

  it("puts the reader's own unsubscribe link in the footer", () => {
    const { text, html } = newsletterIssueEmail(issue, newsletterUnsubscribe(token, urls));
    const url = `https://novawerk.io/newsletter/unsubscribe?token=${token}`;
    expect(text).toContain(url);
    expect(html).toContain(`href="${url}"`);
  });

  it("says it's a test when there is no reader", () => {
    expect(newsletterIssueEmail(issue, null).text).toContain("Test send");
  });
});

describe("sendNewsletterIssue / sendNewsletterTest", () => {
  const urls = { apiUrl: "https://api.novawerk.io", webUrl: "https://novawerk.io" };
  const issue = { subject: "Hi", body: "Hello" };
  const token = "0f8e7b1a-2c3d-4e5f-8a9b-0c1d2e3f4a5b";

  it("refuses bad recipients and too many at once", async () => {
    await expect(sendNewsletterIssue(issue, [{ email: "a@x.org, b@x.org", unsubscribeToken: token }], { ...opts, urls })).rejects.toThrow(
      /single email address/,
    );
    await expect(sendNewsletterIssue(issue, [{ email: "a@x.org", unsubscribeToken: "nope" }], { ...opts, urls })).rejects.toThrow(
      /unsubscribe token/,
    );
    const many = Array.from({ length: 101 }, () => ({ email: "a@x.org", unsubscribeToken: token }));
    await expect(sendNewsletterIssue(issue, many, { ...opts, urls })).rejects.toThrow(/at most 100/);
  });

  it("logs instead of sending when no API key is set", async () => {
    expect(await sendNewsletterIssue(issue, [{ email: "a@x.org", unsubscribeToken: token }], { ...opts, urls })).toEqual({ mode: "logged" });
  });

  it("only sends a test to a novawerk.io address", async () => {
    await expect(sendNewsletterTest(issue, "someone@example.org", opts)).rejects.toThrow(/novawerk.io/);
    await expect(sendNewsletterTest(issue, "evil@novawerk.io.example.org", opts)).rejects.toThrow(/novawerk.io/);
    expect(await sendNewsletterTest(issue, "Nova@Novawerk.io", opts)).toEqual({ mode: "logged" });
  });
});
