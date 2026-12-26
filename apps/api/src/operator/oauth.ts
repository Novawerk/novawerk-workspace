// How a maintainer connects Claude to the operator MCP server (NB-ADR-0015): OAuth 2.1 with PKCE,
// as Claude's connectors do it.
//
//   GET  /.well-known/oauth-protected-resource/operator/mcp   what guards the MCP server
//   GET  /.well-known/oauth-authorization-server              where to ask
//   POST /operator/register       Claude introduces itself. There is one client, so nothing is kept
//   GET  /operator/authorize      the consent page (maintainers, with their novawerk.io session)
//   POST /operator/authorize      Allow or Cancel
//   POST /operator/token          code or refresh token → tokens
//   GET  /operator                every maintainer's connections, and what was done through them
//   POST /operator/connections/:id/revoke
//
// Codes only ever go to Claude's own callback address: no other redirect is accepted, so a
// stranger's app can't be connected, however it registers.

import { zValidator } from "@hono/zod-validator";
import { desc, eq } from "drizzle-orm";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { getCookie } from "hono/cookie";
import { html } from "hono/html";
import { z } from "zod";

import { members, operatorActions, type Member } from "@nw/db";

import { SESSION_COOKIE, currentAccount } from "../auth.js";
import { notFoundIfInvalid } from "../http.js";
import type { ApiEnv, AppDeps, Logger } from "../types.js";
import {
  ACCESS_TTL_SECONDS,
  GrantError,
  OPERATOR_SCOPE,
  endConnection,
  exchangeCode,
  listConnections,
  mayOperate,
  operatorResource,
  refreshConnection,
  startConnection,
} from "./connections.js";

export const CLIENT_ID = "claude";
/** Claude's callback, on the web, the desktop and the phone. */
export const REDIRECT_URIS = ["https://claude.ai/api/mcp/auth_callback", "https://claude.com/api/mcp/auth_callback"];

type Deps = Pick<AppDeps, "db" | "env" | "notify"> & { logger: Logger };

export const protectedResourceUrl = (apiUrl: string) => `${apiUrl}/.well-known/oauth-protected-resource/operator/mcp`;

export function operatorWellKnownRoutes({ env }: Pick<Deps, "env">) {
  const { apiUrl } = env.publicUrls;
  return new Hono<ApiEnv>()
    .get("/oauth-protected-resource/operator/mcp", (c) =>
      c.json({
        resource: operatorResource(apiUrl),
        authorization_servers: [apiUrl],
        scopes_supported: [OPERATOR_SCOPE],
        bearer_methods_supported: ["header"],
        resource_name: "Novawerk operator",
      }),
    )
    .get("/oauth-authorization-server", (c) =>
      c.json({
        issuer: apiUrl,
        authorization_endpoint: `${apiUrl}/operator/authorize`,
        token_endpoint: `${apiUrl}/operator/token`,
        registration_endpoint: `${apiUrl}/operator/register`,
        response_types_supported: ["code"],
        grant_types_supported: ["authorization_code", "refresh_token"],
        code_challenge_methods_supported: ["S256"],
        token_endpoint_auth_methods_supported: ["none"],
        scopes_supported: [OPERATOR_SCOPE],
        authorization_response_iss_parameter_supported: true,
      }),
    );
}

const registration = z.object({ redirect_uris: z.array(z.string()).min(1).max(10) });

const authorizeInput = z.object({
  response_type: z.literal("code"),
  code_challenge: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  code_challenge_method: z.literal("S256"),
  state: z.string().max(2000).optional(),
  resource: z.string().max(500).optional(),
});

const tokenInput = z.discriminatedUnion("grant_type", [
  z.object({
    grant_type: z.literal("authorization_code"),
    code: z.string().min(1).max(200),
    redirect_uri: z.string().max(500),
    code_verifier: z.string().regex(/^[A-Za-z0-9._~-]{43,128}$/),
    resource: z.string().max(500).optional(),
  }),
  z.object({
    grant_type: z.literal("refresh_token"),
    refresh_token: z.string().min(1).max(300),
    resource: z.string().max(500).optional(),
  }),
]);

const text = (value: unknown) => (typeof value === "string" ? value : undefined);
const fieldsOf = (source: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(source).flatMap(([key, value]) => (typeof value === "string" ? [[key, value]] : [])));

export function operatorOAuthRoutes({ db, env, notify, logger }: Deps) {
  const { apiUrl, webUrl } = env.publicUrls;
  const resource = operatorResource(apiUrl);
  const account = (c: Context) => currentAccount(db, getCookie(c, SESSION_COOKIE), env.sessionSecret);

  const page = (c: Context<ApiEnv>, title: string, content: unknown, status: 200 | 400 | 401 | 403 = 200) => {
    c.header("Cache-Control", "no-store");
    c.header("X-Frame-Options", "DENY");
    // form-action covers where a form's answer redirects to: Claude's callback.
    c.header(
      "Content-Security-Policy",
      "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'; form-action 'self' https://claude.ai https://claude.com",
    );
    // Not no-referrer: browsers would then send `Origin: null` with our own forms.
    c.header("Referrer-Policy", "same-origin");
    return c.html(
      html`<!doctype html>
        <html lang="en">
          <head>
            <meta charset="utf-8" />
            <meta name="viewport" content="width=device-width, initial-scale=1" />
            <meta name="robots" content="noindex" />
            <title>${title} · Novawerk</title>
            <style>
              :root { color-scheme: light dark; }
              body { font: 16px/1.5 system-ui, sans-serif; max-width: 42rem; margin: 3rem auto; padding: 0 1.25rem; }
              h1 { font-size: 1.5rem; line-height: 1.2; }
              button { font: inherit; padding: 0.6rem 1.2rem; margin-right: 0.5rem; cursor: pointer; }
              table { border-collapse: collapse; width: 100%; font-size: 0.875rem; }
              th, td { text-align: left; vertical-align: top; padding: 0.4rem 0.6rem 0.4rem 0; border-bottom: 1px solid #8884; overflow-wrap: anywhere; }
              .scroll { overflow-x: auto; }
            </style>
          </head>
          <body>
            <h1>${title}</h1>
            ${content}
          </body>
        </html>`,
      status,
    );
  };

  const signIn = (c: Context<ApiEnv>) =>
    page(
      c,
      "Sign in first",
      html`<p><a href="${webUrl}/sign-in" target="_blank" rel="noopener">Sign in on novawerk.io</a>, then <a href="${c.req.url.replace(/^https?:\/\/[^/]+/, "")}">come back here and continue</a>.</p>`,
      401,
    );
  const notAllowed = (c: Context<ApiEnv>, member: Member) =>
    page(c, "Maintainers only", html`<p>You are signed in as ${member.displayName}. Only a maintainer can let Claude run Novawerk.</p>`, 403);

  /** Our own page sent this form: another site can't press Allow for someone. */
  const ownForm = (c: Context) => c.req.header("origin") === new URL(apiUrl).origin;

  /** The checked request, or the answer that refuses it. Nothing redirects before the address is known to be Claude's. */
  const parse = (c: Context<ApiEnv>, raw: Record<string, string>) => {
    const redirectUri = raw.redirect_uri;
    if (raw.client_id !== CLIENT_ID || !redirectUri || !REDIRECT_URIS.includes(redirectUri)) {
      return { refused: page(c, "This isn't Claude", html`<p>Only Claude can be connected here. Nothing was changed.</p>`, 400) };
    }
    const back = (params: Record<string, string>) => {
      const url = new URL(redirectUri);
      for (const [key, value] of Object.entries({ ...params, iss: apiUrl, ...(raw.state ? { state: raw.state } : {}) })) {
        url.searchParams.set(key, value);
      }
      c.header("Cache-Control", "no-store");
      return c.redirect(url.toString(), 302);
    };
    const input = authorizeInput.safeParse(raw);
    if (!input.success) return { refused: back({ error: "invalid_request" }) };
    if (input.data.resource && input.data.resource !== resource) return { refused: back({ error: "invalid_target" }) };
    return { input: input.data, redirectUri, back };
  };

  const oauthError = (c: Context<ApiEnv>, error: string, description: string) => {
    c.header("Cache-Control", "no-store");
    return c.json({ error, error_description: description }, 400);
  };

  return new Hono<ApiEnv>()
    .use("*", async (c, next) => {
      // The MCP server under /operator/mcp has its own, larger limit.
      if (c.req.path.startsWith("/operator/mcp")) return next();
      return bodyLimit({ maxSize: 32 * 1024, onError: (x) => x.json({ error: "Request body too large" }, 413) })(c, next);
    })

    .post("/register", async (c) => {
      const input = registration.safeParse(await c.req.json().catch(() => null));
      if (!input.success) return oauthError(c, "invalid_client_metadata", "redirect_uris is required");
      if (!input.data.redirect_uris.every((uri) => REDIRECT_URIS.includes(uri))) {
        return oauthError(c, "invalid_redirect_uri", "Only Claude can connect here");
      }
      return c.json(
        {
          client_id: CLIENT_ID,
          client_name: "Claude",
          redirect_uris: input.data.redirect_uris,
          grant_types: ["authorization_code", "refresh_token"],
          response_types: ["code"],
          token_endpoint_auth_method: "none",
          scope: OPERATOR_SCOPE,
        },
        201,
      );
    })

    .get("/authorize", async (c) => {
      const raw = c.req.query();
      const request = parse(c, raw);
      if ("refused" in request) return request.refused;
      const member = await account(c);
      if (!member) return signIn(c);
      if (!mayOperate(member)) return notAllowed(c, member);
      const { response_type, code_challenge, code_challenge_method, state, resource: target } = request.input;
      const hidden = { client_id: CLIENT_ID, redirect_uri: request.redirectUri, response_type, code_challenge, code_challenge_method, state, resource: target };
      return page(
        c,
        "Let Claude run Novawerk?",
        html`<p>You are signed in as <b>${member.displayName}</b>. Claude (${new URL(request.redirectUri).host}) will work in the admin panel as you.</p>
          <ul>
            <li>It can read and change everything there: pitches, tasks, projects, partners, the ledger, members.</li>
            <li>It can read mail to info@novawerk.io and send email from it. It sends our fixed answers to pitches when you decide on one, and is told to show you any other email first.</li>
            <li>It can't make anyone a maintainer or change how you sign in.</li>
          </ul>
          <p>Every change is listed at <a href="/operator">${new URL(apiUrl).host}/operator</a>. You can disconnect it there at any time.</p>
          <form method="post" action="/operator/authorize">
            ${Object.entries(hidden).map(([name, value]) => (value === undefined ? "" : html`<input type="hidden" name="${name}" value="${value}" />`))}
            <button type="submit" name="decision" value="allow">Allow</button>
            <button type="submit" name="decision" value="cancel">Cancel</button>
          </form>`,
      );
    })

    .post("/authorize", async (c) => {
      if (!ownForm(c)) return c.json({ error: "Not allowed from this origin" }, 403);
      const form = fieldsOf(await c.req.parseBody());
      const request = parse(c, form);
      if ("refused" in request) return request.refused;
      const member = await account(c);
      if (!member) return signIn(c);
      if (!mayOperate(member)) return notAllowed(c, member);
      if (form.decision !== "allow") return request.back({ error: "access_denied" });
      const code = await startConnection(db, member.id, {
        codeChallenge: request.input.code_challenge,
        redirectUri: request.redirectUri,
      });
      // Someone at an unlocked laptop could press Allow for their own Claude: the team hears of each one.
      await notify({
        subject: `Claude was connected to the admin side by ${member.displayName.replace(/[\r\n]+/g, " ")}`,
        text: `${member.displayName} let Claude run Novawerk's admin side.\n\nWasn't you? Disconnect it: ${apiUrl}/operator\n`,
      }).catch((err: unknown) => logger.error("[operator] could not announce a connection:", err));
      return request.back({ code });
    })

    .post("/token", async (c) => {
      const form = fieldsOf(await c.req.parseBody());
      if (form.client_id !== undefined && form.client_id !== CLIENT_ID) return oauthError(c, "invalid_client", "Unknown client");
      if (text(form.grant_type) !== "authorization_code" && text(form.grant_type) !== "refresh_token") {
        return oauthError(c, "unsupported_grant_type", "authorization_code or refresh_token");
      }
      const input = tokenInput.safeParse(form);
      if (!input.success) return oauthError(c, "invalid_request", "A field is missing or malformed");
      if (input.data.resource && input.data.resource !== resource) return oauthError(c, "invalid_target", "Tokens here are for the operator only");
      const keys = { apiUrl, secret: env.sessionSecret };
      try {
        const tokens =
          input.data.grant_type === "authorization_code"
            ? await exchangeCode(db, { code: input.data.code, verifier: input.data.code_verifier, redirectUri: input.data.redirect_uri, ...keys })
            : await refreshConnection(db, { refreshToken: input.data.refresh_token, ...keys });
        c.header("Cache-Control", "no-store");
        return c.json({
          access_token: tokens.accessToken,
          token_type: "Bearer",
          expires_in: ACCESS_TTL_SECONDS,
          refresh_token: tokens.refreshToken,
          scope: OPERATOR_SCOPE,
        });
      } catch (err) {
        if (err instanceof GrantError) return oauthError(c, "invalid_grant", err.message);
        throw err;
      }
    })

    .get("/", async (c) => {
      const member = await account(c);
      if (!member) return signIn(c);
      if (!mayOperate(member)) return notAllowed(c, member);
      const connections = await listConnections(db);
      const actions = await db
        .select({ action: operatorActions, name: members.displayName })
        .from(operatorActions)
        .leftJoin(members, eq(members.id, operatorActions.memberId))
        .orderBy(desc(operatorActions.id))
        .limit(100);
      const when = (d: Date | null) => (d ? `${d.toISOString().slice(0, 16).replace("T", " ")} UTC` : "never");
      return page(
        c,
        "Claude as an operator",
        html`${connections.length === 0
            ? html`<p>Nothing is connected. In Claude, add a custom connector with the address <code>${resource}</code>.</p>`
            : connections.map(
                ({ connection: x, name }) =>
                  html`<form method="post" action="/operator/connections/${x.id}/revoke">
                    <p>${name}: connected ${when(x.createdAt)}, last used ${when(x.lastUsedAt)}. <button type="submit">Disconnect</button></p>
                  </form>`,
              )}
          <h2>What it changed</h2>
          ${actions.length === 0
            ? html`<p>Nothing yet.</p>`
            : html`<div class="scroll"><table>
                <tr><th>When</th><th>For</th><th>What</th><th>Why</th><th>Their OK</th><th>Result</th></tr>
                ${actions.map(
                  ({ action: a, name }) =>
                    html`<tr><td>${when(a.createdAt)}</td><td>${name ?? "someone who left"}</td><td>${a.path}</td><td>${a.reason}</td><td>${a.approval ?? ""}</td><td>${a.status ?? "unknown"}</td></tr>`,
                )}
              </table></div>`}`,
      );
    })

    .post("/connections/:id/revoke", zValidator("param", z.object({ id: z.uuid() }), notFoundIfInvalid), async (c) => {
      if (!ownForm(c)) return c.json({ error: "Not allowed from this origin" }, 403);
      const member = await account(c);
      if (!member) return signIn(c);
      if (!mayOperate(member)) return notAllowed(c, member);
      await endConnection(db, c.req.valid("param").id);
      return c.redirect("/operator", 303);
    });
}
